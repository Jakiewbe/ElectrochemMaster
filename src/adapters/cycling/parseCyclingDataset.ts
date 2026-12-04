import { parseBiologicMpt } from '../biologic/mpt';
import { normalizeLandCex } from '../land/cex';
import { parseNewareNdax } from '../neware/ndax';
import { normalizeDecimalToken, parseLocalizedNumber } from '../shared';
import { isZipBytes, parseCyclerTabular } from '../tabular/cyclerTabular';
import {
  detectBranchCvHoldTail,
  type CapacityAccumulationConvention,
  type CycleBranchTrace,
  type CycleNumberSource,
  type CyclePolarity,
  type CyclingDataset,
  type CyclingDatasetMetadata,
  type CyclingSourceFormat,
} from '../../science/cycling';
import { sha256Hex } from '../../science/hash';
import { median } from '../../science/math/statistics';

type RawPhase = 'charge' | 'discharge' | 'rest';

interface NormalizedCyclingSample {
  timeS: number;
  stepTimeS: number | null;
  voltageV: number;
  currentMa: number;
  phase: RawPhase;
  stepOrdinal: number;
  stepToken: string;
  isExplicitCvStep: boolean;
  explicitCycle: number | null;
  rawQChgMah: number | null;
  rawQDchgMah: number | null;
}

interface ActiveStepSegment {
  polarity: CyclePolarity;
  stepOrdinal: number;
  stepToken: string;
  isExplicitCvStep: boolean;
  explicitCycle: number | null;
  samples: NormalizedCyclingSample[];
}

interface LogicalHalfCycle {
  cycleNumber: number;
  polarity: CyclePolarity;
  segments: ActiveStepSegment[];
}

export function deriveCyclingDatasetId(fileName: string): string {
  const cleanName = fileName.replace(/^.*[\\/]/, '').trim().toLowerCase();
  return `cyc-${sha256Hex(`cycling-dataset-id-v1\0${cleanName}`).slice(0, 16)}`;
}

function decodeTextPreview(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  const clean =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(clean);
  } catch {
    return new TextDecoder('gb18030').decode(clean);
  }
}

function isBiologicHeader(bytes: Uint8Array): boolean {
  const head = decodeTextPreview(bytes.subarray(0, Math.min(bytes.length, 256)));
  return head.replace(/^\uFEFF/, '').trimStart().startsWith('EC-Lab ASCII FILE');
}

function isLandCexMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 16 &&
    bytes[0] === 0x10 &&
    bytes[1] === 0x11 &&
    bytes[2] === 0x09 &&
    bytes[3] === 0x88
  );
}

function canonicalToRawPhase(stepType: string, currentMa: number): RawPhase {
  if (stepType === 'charge' || stepType === 'discharge' || stepType === 'rest') {
    return stepType;
  }
  if (Math.abs(currentMa) <= 1e-6) return 'rest';
  return currentMa > 0 ? 'charge' : 'discharge';
}

function phaseFromNewareStatus(status: string, currentMa: number): {
  phase: RawPhase;
  isExplicitCv: boolean;
} {
  const norm = status.trim().toLowerCase();
  const isExplicitCv = /^cv([_\-\s]|$)|constant\s*voltage|恒压/.test(norm);
  if (norm.includes('rest') || norm.includes('pause') || norm.includes('stop') || norm === 'sim') {
    return { phase: 'rest', isExplicitCv: false };
  }
  if (norm.includes('dchg') || norm.includes('disch') || norm.includes('dc_d') || norm.includes('放电')) {
    return { phase: 'discharge', isExplicitCv };
  }
  if (norm.includes('chg') || norm.includes('charg') || norm.includes('充电')) {
    return { phase: 'charge', isExplicitCv };
  }
  if (Math.abs(currentMa) <= 1e-6) return { phase: 'rest', isExplicitCv: false };
  return { phase: currentMa > 0 ? 'charge' : 'discharge', isExplicitCv };
}

function extractBiologicSidecarColumns(bytes: Uint8Array, expectedCount: number): {
  explicitCycles: Array<number | null> | null;
  singleCapMah: Array<number | null> | null;
} {
  const text = decodeTextPreview(bytes);
  const lines = text.split(/\r\n|\n|\r/);
  let headerLineCount: number | null = null;
  for (let i = 1; i < Math.min(lines.length, 15); i += 1) {
    const m = /^Nb header lines\s*:\s*(\d+)/i.exec(lines[i].trim());
    if (m) {
      headerLineCount = Number(m[1]);
      break;
    }
  }
  if (headerLineCount === null || headerLineCount < 2) {
    return { explicitCycles: null, singleCapMah: null };
  }
  let headerIdx = headerLineCount - 1;
  if (headerIdx >= lines.length) return { explicitCycles: null, singleCapMah: null };
  if (lines[headerIdx].trim() === '' && headerIdx + 1 < lines.length) headerIdx += 1;

  const headerLine = lines[headerIdx];
  const preferTab = headerLine.includes('\t');
  const splitRow = (row: string) =>
    preferTab ? row.replace(/\r$/, '').split('\t') : row.trim().split(/\s+/);
  const headers = splitRow(headerLine).map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));

  const findCol = (names: string[]) => headers.findIndex((h) => names.includes(h));
  const timeCol = findCol(['time/s', 'time/ms', 'time/min', 'time/h']);
  const voltCol = findCol(['ewe/v', 'ecell/v', '<ewe>/v', 'ewe/mv', 'ecell/mv', '<ewe>/mv']);
  const curCol = findCol([
    '<i/ma>',
    '<i >/ma',
    '<i>/ma',
    'i/ma',
    '<i>/a',
    'i/a',
    '<i>/ua',
    'i/ua',
    '<i>/µa',
    'i/µa',
  ]);
  const cycleCol = findCol(['cycle number', 'cycle_number', 'cycle', 'half cycle']);
  const isHalfCycleCol = cycleCol !== -1 && headers[cycleCol] === 'half cycle';
  const singleCapCol = findCol([
    'q charge/discharge/ma.h',
    'q charge/discharge/mah',
    'capacity/ma.h',
    'capacity/mah',
  ]);

  if ((cycleCol === -1 && singleCapCol === -1) || timeCol === -1 || voltCol === -1 || curCol === -1) {
    return { explicitCycles: null, singleCapMah: null };
  }

  const explicitCycles: Array<number | null> = [];
  const singleCapMah: Array<number | null> = [];

  for (let idx = headerIdx + 1; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    if (!raw || raw.trim() === '') continue;
    const cells = splitRow(raw);
    const tTok = normalizeDecimalToken(cells[timeCol] ?? '');
    if (!tTok) continue;
    const tNum = Number(tTok);
    const vNum = parseLocalizedNumber(cells[voltCol]);
    const iNum = parseLocalizedNumber(cells[curCol]);
    if (!Number.isFinite(tNum) || !Number.isFinite(vNum) || !Number.isFinite(iNum)) continue;

    if (cycleCol !== -1) {
      const cVal = parseLocalizedNumber(cells[cycleCol]);
      if (Number.isFinite(cVal)) {
        const cyc = isHalfCycleCol ? Math.floor(Math.max(0, cVal) / 2) + 1 : Math.trunc(cVal);
        explicitCycles.push(cyc);
      } else {
        explicitCycles.push(null);
      }
    }
    if (singleCapCol !== -1) {
      const qVal = parseLocalizedNumber(cells[singleCapCol]);
      singleCapMah.push(Number.isFinite(qVal) ? Math.abs(qVal) : null);
    }
  }

  return {
    explicitCycles:
      cycleCol !== -1 && explicitCycles.length === expectedCount ? explicitCycles : null,
    singleCapMah:
      singleCapCol !== -1 && singleCapMah.length === expectedCount ? singleCapMah : null,
  };
}

const EXPLICIT_CYCLE_HEADERS = new Set([
  'cycle', 'cycle index', 'cycle number', 'cycle no', 'cycle id', 'cycle num',
  'cyc', 'cycles', '循环', '循环号', '循环序号', '循环次数', '圈数', '周次',
]);

function isExplicitCycleHeaderName(raw: string): boolean {
  const clean = raw
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[()[\]{}]/g, ' ')
    .replace(/[\s_\-/]+/g, ' ')
    .trim();
  return EXPLICIT_CYCLE_HEADERS.has(clean);
}

function splitDelimitedRowSimple(line: string, delimiter: ',' | '\t' | ';'): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function extractTabularTextExplicitCycles(
  bytes: Uint8Array,
  fileName: string,
  expectedCount: number,
): Array<number | null> | null {
  if (isZipBytes(bytes) || fileName.toLowerCase().endsWith('.xlsx')) {
    return null;
  }
  const text = decodeTextPreview(bytes);
  const lines = text.split(/\r\n|\n|\r/);
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 2) return null;

  const sampleHead = nonEmpty.slice(0, Math.min(20, nonEmpty.length)).join('\n');
  const delimiter: ',' | '\t' | ';' =
    sampleHead.includes('\t') ? '\t' : sampleHead.includes(';') && !sampleHead.includes(',') ? ';' : ',';

  let headerIdx = -1;
  let cycleCol = -1;
  for (let i = 0; i < Math.min(50, lines.length); i += 1) {
    if (!lines[i].trim()) continue;
    const cells = splitDelimitedRowSimple(lines[i], delimiter);
    const found = cells.findIndex(isExplicitCycleHeaderName);
    if (found !== -1 && cells.length >= 3) {
      headerIdx = i;
      cycleCol = found;
      break;
    }
  }
  if (headerIdx === -1 || cycleCol === -1) return null;

  const values: Array<number | null> = [];
  for (let i = headerIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    const cells = splitDelimitedRowSimple(line, delimiter);
    if (cells.length < 3) continue;
    // Skip non-data unit subheader rows where numeric columns are non-numeric
    const numericCount = cells.reduce((acc, cell, idx) => {
      if (idx === cycleCol) return acc;
      return Number.isFinite(parseLocalizedNumber(cell)) ? acc + 1 : acc;
    }, 0);
    if (numericCount < 2) continue;
    const rawCyc = parseLocalizedNumber(cells[cycleCol]);
    values.push(Number.isFinite(rawCyc) ? Math.trunc(rawCyc) : null);
  }

  return values.length === expectedCount ? values : null;
}

function groupIntoActiveSegments(samples: readonly NormalizedCyclingSample[]): ActiveStepSegment[] {
  const segments: ActiveStepSegment[] = [];
  let current: ActiveStepSegment | null = null;
  let prevStepTimeS: number | null = null;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (s.phase === 'rest') {
      current = null;
      prevStepTimeS = null;
      continue;
    }

    const stepTimeReset =
      current !== null &&
      prevStepTimeS !== null &&
      s.stepTimeS !== null &&
      s.stepTimeS < prevStepTimeS - 1e-3;
    const cycleChanged =
      current !== null &&
      s.explicitCycle !== null &&
      current.explicitCycle !== null &&
      s.explicitCycle !== current.explicitCycle;
    const tokenChanged = current !== null && s.stepToken !== current.stepToken;
    const polarityChanged = current !== null && s.phase !== current.polarity;

    if (
      current === null ||
      polarityChanged ||
      cycleChanged ||
      tokenChanged ||
      stepTimeReset
    ) {
      current = {
        polarity: s.phase,
        stepOrdinal: s.stepOrdinal,
        stepToken: s.stepToken,
        isExplicitCvStep: s.isExplicitCvStep,
        explicitCycle: s.explicitCycle,
        samples: [s],
      };
      segments.push(current);
    } else {
      current.samples.push(s);
      if (s.isExplicitCvStep) current.isExplicitCvStep = true;
    }
    prevStepTimeS = s.stepTimeS;
  }

  return segments;
}

function buildLogicalHalfCycles(segments: readonly ActiveStepSegment[]): {
  halfCycles: LogicalHalfCycle[];
  hasExplicitCycles: boolean;
} {
  if (segments.length === 0) {
    return { halfCycles: [], hasExplicitCycles: false };
  }

  const explicitVals = segments
    .map((s) => s.explicitCycle)
    .filter((c): c is number => c !== null && Number.isFinite(c));
  const hasExplicitCycles = explicitVals.length >= Math.ceil(segments.length * 0.8);

  if (hasExplicitCycles) {
    const minCyc = Math.min(...explicitVals);
    const offset = minCyc <= 0 ? 1 - minCyc : 0;
    const halfCycles: LogicalHalfCycle[] = [];
    let lastCycle = 1;

    for (const seg of segments) {
      const cyc = seg.explicitCycle !== null ? Math.max(1, seg.explicitCycle + offset) : lastCycle;
      lastCycle = cyc;
      const prev = halfCycles[halfCycles.length - 1];
      if (prev && prev.cycleNumber === cyc && prev.polarity === seg.polarity) {
        prev.segments.push(seg);
      } else {
        halfCycles.push({
          cycleNumber: cyc,
          polarity: seg.polarity,
          segments: [seg],
        });
      }
    }
    return { halfCycles, hasExplicitCycles: true };
  }

  // Reconstruct cycles from alternating polarity transitions
  const mergedByPolarity: Array<{ polarity: CyclePolarity; segments: ActiveStepSegment[] }> = [];
  for (const seg of segments) {
    const prev = mergedByPolarity[mergedByPolarity.length - 1];
    if (prev && prev.polarity === seg.polarity) {
      prev.segments.push(seg);
    } else {
      mergedByPolarity.push({ polarity: seg.polarity, segments: [seg] });
    }
  }

  const firstPolarity = mergedByPolarity[0].polarity;
  let cycleNumber = 1;
  const halfCycles: LogicalHalfCycle[] = mergedByPolarity.map((item, idx) => {
    if (idx > 0 && item.polarity === firstPolarity) {
      cycleNumber += 1;
    }
    return {
      cycleNumber,
      polarity: item.polarity,
      segments: item.segments,
    };
  });

  return { halfCycles, hasExplicitCycles: false };
}

function rawSamplePolarityQ(sample: NormalizedCyclingSample, polarity: CyclePolarity): number | null {
  const val = polarity === 'charge' ? sample.rawQChgMah : sample.rawQDchgMah;
  return val !== null && Number.isFinite(val) && val >= 0 ? val : null;
}

function detectCapacityConvention(
  allSamples: readonly NormalizedCyclingSample[],
  halfCycles: readonly LogicalHalfCycle[],
): CapacityAccumulationConvention {
  let activeSampleCount = 0;
  let validRawCount = 0;
  let minRawQ = Infinity;
  let maxRawQ = -Infinity;
  let roughIntegratedMah = 0;

  for (const hc of halfCycles) {
    for (const seg of hc.segments) {
      for (let i = 0; i < seg.samples.length; i += 1) {
        const s = seg.samples[i];
        activeSampleCount += 1;
        const rq = rawSamplePolarityQ(s, hc.polarity);
        if (rq !== null) {
          validRawCount += 1;
          if (rq < minRawQ) minRawQ = rq;
          if (rq > maxRawQ) maxRawQ = rq;
        }
        if (i > 0) {
          const dt = seg.samples[i].timeS - seg.samples[i - 1].timeS;
          if (dt > 0 && dt < 3600) {
            roughIntegratedMah +=
              (0.5 * (Math.abs(seg.samples[i].currentMa) + Math.abs(seg.samples[i - 1].currentMa)) * dt) /
              3600;
          }
        }
      }
    }
  }

  if (
    activeSampleCount === 0 ||
    validRawCount < 0.5 * activeSampleCount ||
    (maxRawQ - minRawQ <= 1e-7 && roughIntegratedMah > 1e-5)
  ) {
    return 'integrated_current_time';
  }

  // Compare consecutive half-cycles of the same polarity across cycle boundaries
  let cumulativeTransitions = 0;
  let resetTransitions = 0;

  for (const polarity of ['charge', 'discharge'] as const) {
    const list = halfCycles.filter((hc) => hc.polarity === polarity);
    for (let i = 1; i < list.length; i += 1) {
      const prevSamples = list[i - 1].segments.flatMap((s) => s.samples);
      const currSamples = list[i].segments.flatMap((s) => s.samples);
      const prevQs = prevSamples
        .map((s) => rawSamplePolarityQ(s, polarity))
        .filter((q): q is number => q !== null);
      const currQs = currSamples
        .map((s) => rawSamplePolarityQ(s, polarity))
        .filter((q): q is number => q !== null);
      if (prevQs.length === 0 || currQs.length === 0) continue;

      const prevEnd = Math.max(...prevQs);
      const currStart = currQs[0];
      const currEnd = Math.max(...currQs);
      if (prevEnd <= 1e-6) continue;

      if (currStart >= 0.55 * prevEnd && currEnd >= 0.98 * prevEnd) {
        cumulativeTransitions += 1;
      } else if (currStart < 0.4 * prevEnd) {
        resetTransitions += 1;
      }
    }
  }

  if (cumulativeTransitions > 0 && cumulativeTransitions >= resetTransitions) {
    return 'experiment_cumulative';
  }

  // Distinguish per_cycle_reset vs per_step_or_half_cycle:
  // 1) Check if opposite-polarity steps within the same cycle hold the prior half-cycle's capacity
  let heldAcrossOppositePolarity = 0;
  let zeroedOnOppositePolarity = 0;
  for (let i = 1; i < halfCycles.length; i += 1) {
    const prev = halfCycles[i - 1];
    const curr = halfCycles[i];
    if (prev.cycleNumber !== curr.cycleNumber || prev.polarity === curr.polarity) continue;
    const prevQs = prev.segments
      .flatMap((s) => s.samples)
      .map((s) => rawSamplePolarityQ(s, prev.polarity))
      .filter((q): q is number => q !== null);
    if (prevQs.length === 0) continue;
    const prevEnd = Math.max(...prevQs);
    if (prevEnd <= 1e-6) continue;

    const heldQs = curr.segments
      .flatMap((s) => s.samples)
      .map((s) => (prev.polarity === 'charge' ? s.rawQChgMah : s.rawQDchgMah))
      .filter((q): q is number => q !== null && Number.isFinite(q));
    if (heldQs.length === 0) continue;
    const medHeld = median(heldQs);
    if (medHeld >= 0.8 * prevEnd) {
      heldAcrossOppositePolarity += 1;
    } else if (medHeld <= 0.1 * prevEnd) {
      zeroedOnOppositePolarity += 1;
    }
  }

  // 2) Check multi-segment same-polarity half-cycles (e.g. CC_Chg -> CV_Chg)
  let continuedAcrossSameCycleStep = 0;
  for (const hc of halfCycles) {
    if (hc.segments.length < 2) continue;
    const seg0Qs = hc.segments[0].samples
      .map((s) => rawSamplePolarityQ(s, hc.polarity))
      .filter((q): q is number => q !== null);
    const seg1Qs = hc.segments[1].samples
      .map((s) => rawSamplePolarityQ(s, hc.polarity))
      .filter((q): q is number => q !== null);
    if (seg0Qs.length > 0 && seg1Qs.length > 0) {
      const end0 = Math.max(...seg0Qs);
      if (end0 > 1e-6 && seg1Qs[0] >= 0.8 * end0) {
        continuedAcrossSameCycleStep += 1;
      }
    }
  }

  void allSamples;
  if (
    (heldAcrossOppositePolarity > 0 && heldAcrossOppositePolarity >= zeroedOnOppositePolarity) ||
    continuedAcrossSameCycleStep > 0
  ) {
    return 'per_cycle_reset';
  }

  return 'per_step_or_half_cycle';
}

function estimateGlobalActiveDtMedian(halfCycles: readonly LogicalHalfCycle[]): number {
  const dts: number[] = [];
  for (const hc of halfCycles) {
    for (const seg of hc.segments) {
      for (let i = 1; i < seg.samples.length; i += 1) {
        const dt = seg.samples[i].timeS - seg.samples[i - 1].timeS;
        if (Number.isFinite(dt) && dt > 1e-6) {
          dts.push(dt);
        }
      }
    }
  }
  return dts.length > 0 ? median(dts) : 0;
}

function materializeBranches(params: {
  halfCycles: readonly LogicalHalfCycle[];
  convention: CapacityAccumulationConvention;
  warnings: string[];
}): CycleBranchTrace[] {
  const { halfCycles, convention, warnings } = params;
  const globalDtMed = estimateGlobalActiveDtMedian(halfCycles);
  const prevCumulativeRawEnd: Record<CyclePolarity, number | null> = {
    charge: null,
    discharge: null,
  };
  let emittedGapWarning = false;

  return halfCycles.map((hc, branchOrder) => {
    const timeS: number[] = [];
    const voltageV: number[] = [];
    const currentMa: number[] = [];
    const capacityMah: number[] = [];
    const stepIndices: number[] = [];
    let hadTimeGap = false;
    let explicitCvStartIndex: number | null = null;

    if (convention === 'integrated_current_time') {
      let runningQ = 0;
      for (const seg of hc.segments) {
        if (!stepIndices.includes(seg.stepOrdinal)) stepIndices.push(seg.stepOrdinal);
        if (seg.isExplicitCvStep && explicitCvStartIndex === null && voltageV.length > 0) {
          explicitCvStartIndex = voltageV.length - 1;
        }
        const segDts: number[] = [];
        for (let i = 1; i < seg.samples.length; i += 1) {
          const dt = seg.samples[i].timeS - seg.samples[i - 1].timeS;
          if (dt > 1e-6) segDts.push(dt);
        }
        const refDt = segDts.length >= 3 ? median(segDts) : globalDtMed;

        for (let i = 0; i < seg.samples.length; i += 1) {
          const s = seg.samples[i];
          if (i > 0) {
            const prev = seg.samples[i - 1];
            const dt = s.timeS - prev.timeS;
            if (dt > 0) {
              if (refDt > 0 && dt > 10 * refDt && dt > 1.0) {
                hadTimeGap = true;
                if (!emittedGapWarning) {
                  warnings.push(
                    `time_gap_detected: 第 ${hc.cycleNumber} 圈 ${hc.polarity} 步内存在异常采样间隔 (${dt.toFixed(1)} s > 10×中位间隔 ${refDt.toFixed(2)} s)，积分已跳过缺口。`,
                  );
                  emittedGapWarning = true;
                }
              } else {
                runningQ += (0.5 * (Math.abs(s.currentMa) + Math.abs(prev.currentMa)) * dt) / 3600;
              }
            }
          }
          timeS.push(s.timeS);
          voltageV.push(s.voltageV);
          currentMa.push(s.currentMa);
          capacityMah.push(runningQ);
        }
      }
    } else if (convention === 'experiment_cumulative') {
      const flatSamples: NormalizedCyclingSample[] = [];
      for (const seg of hc.segments) {
        if (!stepIndices.includes(seg.stepOrdinal)) stepIndices.push(seg.stepOrdinal);
        if (seg.isExplicitCvStep && explicitCvStartIndex === null && flatSamples.length > 0) {
          explicitCvStartIndex = flatSamples.length - 1;
        }
        for (const s of seg.samples) flatSamples.push(s);
      }

      const firstRaw = rawSamplePolarityQ(flatSamples[0], hc.polarity) ?? 0;
      const prevEnd = prevCumulativeRawEnd[hc.polarity];
      let baseQ: number;
      if (prevEnd !== null && firstRaw >= prevEnd - 1e-6) {
        baseQ = prevEnd;
      } else {
        const dt0 =
          flatSamples[0].stepTimeS !== null && flatSamples[0].stepTimeS > 0
            ? flatSamples[0].stepTimeS
            : 0;
        const estFirstStepMah = (Math.abs(flatSamples[0].currentMa) * dt0) / 3600;
        baseQ = firstRaw <= Math.max(1e-4, 2.5 * estFirstStepMah) ? 0 : firstRaw;
      }

      let maxRawSeen = firstRaw;
      let runningBranchQ = 0;
      for (let i = 0; i < flatSamples.length; i += 1) {
        const s = flatSamples[i];
        const rq = rawSamplePolarityQ(s, hc.polarity);
        if (rq !== null) {
          if (rq > maxRawSeen) maxRawSeen = rq;
          runningBranchQ = Math.max(runningBranchQ, rq - baseQ);
        }
        timeS.push(s.timeS);
        voltageV.push(s.voltageV);
        currentMa.push(s.currentMa);
        capacityMah.push(runningBranchQ);
      }
      prevCumulativeRawEnd[hc.polarity] = Math.max(prevEnd ?? 0, maxRawSeen);
    } else {
      // per_step_or_half_cycle or per_cycle_reset
      let branchOffsetQ = 0;
      let prevSegEndRawQ = 0;

      for (let sIdx = 0; sIdx < hc.segments.length; sIdx += 1) {
        const seg = hc.segments[sIdx];
        if (!stepIndices.includes(seg.stepOrdinal)) stepIndices.push(seg.stepOrdinal);
        if (seg.isExplicitCvStep && explicitCvStartIndex === null && voltageV.length > 0) {
          explicitCvStartIndex = voltageV.length - 1;
        }

        const firstSegRaw = rawSamplePolarityQ(seg.samples[0], hc.polarity) ?? 0;
        // If a multi-segment half-cycle (e.g. CC_Chg -> CV_Chg) reset Q near 0 on segment 2,
        // carry forward the completed capacity of segment 1; if it continued accumulating, keep offset 0.
        if (sIdx > 0 && prevSegEndRawQ > 1e-6 && firstSegRaw < 0.3 * prevSegEndRawQ) {
          branchOffsetQ += prevSegEndRawQ;
        }

        let segMaxRaw = 0;
        let lastQ = capacityMah.length > 0 ? capacityMah[capacityMah.length - 1] : 0;
        for (const s of seg.samples) {
          const rq = rawSamplePolarityQ(s, hc.polarity);
          if (rq !== null) {
            if (rq > segMaxRaw) segMaxRaw = rq;
            lastQ = Math.max(lastQ, branchOffsetQ + rq);
          }
          timeS.push(s.timeS);
          voltageV.push(s.voltageV);
          currentMa.push(s.currentMa);
          capacityMah.push(lastQ);
        }
        prevSegEndRawQ = segMaxRaw;
      }
    }

    const detectedCv = detectBranchCvHoldTail(voltageV, currentMa);
    let hasCvHoldTail = false;
    let cvTailStartIndex: number | null = null;
    if (explicitCvStartIndex !== null && explicitCvStartIndex >= 2 && explicitCvStartIndex < voltageV.length - 1) {
      hasCvHoldTail = true;
      cvTailStartIndex = explicitCvStartIndex;
    } else if (detectedCv.hasCvHoldTail && detectedCv.cvTailStartIndex !== null) {
      hasCvHoldTail = true;
      cvTailStartIndex = detectedCv.cvTailStartIndex;
    }

    return {
      cycleNumber: hc.cycleNumber,
      polarity: hc.polarity,
      branchOrder,
      stepIndices,
      timeS,
      voltageV,
      currentMa,
      capacityMah,
      hasCvHoldTail,
      cvTailStartIndex,
      hadTimeGap,
    };
  });
}

function toCyclingMetadata(meta: {
  instrumentId: string | null;
  channelId: string | null;
  activeMassMg: number | null;
  currentRangeMa: number | null;
  voltageRangeV: number | null;
  remark: string | null;
  parserProfileId: string;
}): CyclingDatasetMetadata {
  return {
    instrumentId: meta.instrumentId,
    channelId: meta.channelId,
    activeMassMg: meta.activeMassMg,
    currentRangeMa: meta.currentRangeMa,
    voltageRangeV: meta.voltageRangeV,
    remark: meta.remark,
    parserProfileId: meta.parserProfileId,
  };
}

export async function parseCyclingDatasetBytes(
  fileName: string,
  bytes: Uint8Array,
): Promise<CyclingDataset> {
  const contentSignature = sha256Hex(bytes);
  const datasetId = deriveCyclingDatasetId(fileName);
  const lowerName = fileName.trim().toLowerCase();

  let sourceFormat: CyclingSourceFormat;
  let cycleNumberSource: CycleNumberSource = 'reconstructed_polarity';
  let samples: NormalizedCyclingSample[] = [];
  let metadata: CyclingDatasetMetadata;
  let warnings: string[] = [];

  if (lowerName.endsWith('.ndax')) {
    sourceFormat = 'neware_ndax';
    const parsed = await parseNewareNdax(bytes);
    warnings = [...parsed.warnings];
    const t0Ms = parsed.records.length > 0 ? parsed.records[0].timestampMs : 0n;
    samples = parsed.records.map((rec) => {
      const { phase, isExplicitCv } = phaseFromNewareStatus(rec.status, rec.currentMa);
      const signedCurrentMa =
        phase === 'rest' ? 0 : phase === 'discharge' ? -Math.abs(rec.currentMa) : Math.abs(rec.currentMa);
      return {
        timeS: Number(rec.timestampMs - t0Ms) * 1e-3,
        stepTimeS: rec.stepTimeMs * 1e-3,
        voltageV: rec.voltageV,
        currentMa: signedCurrentMa,
        phase,
        stepOrdinal: rec.stepOrdinal,
        stepToken: `${rec.stepOrdinal}:${rec.stepIndex}:${rec.status}`,
        isExplicitCvStep: isExplicitCv,
        explicitCycle: Number.isFinite(rec.cycle) && rec.cycle > 0 ? Math.trunc(rec.cycle) : null,
        rawQChgMah: Number.isFinite(rec.chargeCapacityAh) ? rec.chargeCapacityAh * 1000 : null,
        rawQDchgMah: Number.isFinite(rec.dischargeCapacityAh) ? rec.dischargeCapacityAh * 1000 : null,
      };
    });
    cycleNumberSource = 'vendor_step_cycle';
    metadata = toCyclingMetadata(parsed.metadata);
  } else if (lowerName.endsWith('.cex') || isLandCexMagic(bytes)) {
    sourceFormat = 'land_cex';
    const canonical = await normalizeLandCex(bytes, fileName);
    warnings = [...canonical.warnings];
    let stepOrd = 0;
    let prevStepId = '';
    samples = canonical.rows.map((row) => {
      if (row.analysisStepId !== prevStepId) {
        stepOrd += 1;
        prevStepId = row.analysisStepId;
      }
      const stepTimeS =
        row.stepElapsedTimeTicks !== null
          ? (Number(row.stepElapsedTimeTicks) * Number(row.timeResolutionNs)) / 1e9
          : null;
      const currentMa = row.currentA * 1000;
      return {
        timeS: row.elapsedTimeS,
        stepTimeS,
        voltageV: row.voltageV,
        currentMa,
        phase: canonicalToRawPhase(row.canonicalStepType, currentMa),
        stepOrdinal: stepOrd,
        stepToken: row.analysisStepId,
        isExplicitCvStep: false,
        explicitCycle: null,
        rawQChgMah: row.chargeCapacityAh !== null ? row.chargeCapacityAh * 1000 : null,
        rawQDchgMah: row.dischargeCapacityAh !== null ? row.dischargeCapacityAh * 1000 : null,
      };
    });
    cycleNumberSource = 'reconstructed_polarity';
    metadata = toCyclingMetadata(canonical.metadata);
  } else if (lowerName.endsWith('.mpt') || isBiologicHeader(bytes)) {
    sourceFormat = 'biologic_mpt';
    const parsed = parseBiologicMpt(bytes);
    warnings = [...parsed.warnings];
    const sidecar = extractBiologicSidecarColumns(bytes, parsed.records.length);
    const timeScaleOf = (u: string) => (u === 'ms' ? 1e-3 : u === 'min' ? 60 : u === 'h' ? 3600 : 1);
    const rawT0 = parsed.records.length > 0 ? parseLocalizedNumber(parsed.records[0].timeRaw) : 0;
    const t0S = Number.isFinite(rawT0)
      ? rawT0 * timeScaleOf(parsed.records[0].timeUnit)
      : 0;
    let stepOrd = 0;
    let prevNs: number | null = null;
    let prevPhase: RawPhase | null = null;

    samples = parsed.records.map((rec, idx) => {
      const currentMa = rec.currentA * 1000;
      const phase: RawPhase =
        rec.mode === 3 || Math.abs(rec.currentA) <= 1e-9
          ? 'rest'
          : rec.currentA > 0
            ? 'charge'
            : 'discharge';
      if (prevPhase === null || phase !== prevPhase || (rec.ns !== null && rec.ns !== prevNs)) {
        stepOrd += 1;
        prevPhase = phase;
        prevNs = rec.ns;
      }
      const singleCap = sidecar.singleCapMah ? sidecar.singleCapMah[idx] : null;
      const rawQChgMah =
        rec.qChargeAh !== null ? rec.qChargeAh * 1000 : phase === 'charge' ? singleCap : null;
      const rawQDchgMah =
        rec.qDischargeAh !== null ? rec.qDischargeAh * 1000 : phase === 'discharge' ? singleCap : null;
      const rawT = parseLocalizedNumber(rec.timeRaw);
      return {
        timeS: (Number.isFinite(rawT) ? rawT : 0) * timeScaleOf(rec.timeUnit) - t0S,
        stepTimeS: rec.stepTimeS,
        voltageV: rec.voltageV,
        currentMa,
        phase,
        stepOrdinal: stepOrd,
        stepToken: `${stepOrd}:${rec.ns ?? ''}:${phase}`,
        isExplicitCvStep: rec.mode === 2,
        explicitCycle: sidecar.explicitCycles ? sidecar.explicitCycles[idx] : null,
        rawQChgMah,
        rawQDchgMah,
      };
    });
    cycleNumberSource = sidecar.explicitCycles ? 'explicit_column' : 'reconstructed_polarity';
    metadata = toCyclingMetadata(parsed.metadata);
  } else {
    const parsed = await parseCyclerTabular(bytes, fileName);
    warnings = [...parsed.warnings];
    sourceFormat =
      parsed.sourceFormat === 'xlsx'
        ? 'tabular_xlsx'
        : parsed.sourceFormat === 'tsv'
          ? 'tabular_tsv'
          : parsed.sourceFormat === 'txt'
            ? 'tabular_txt'
            : 'tabular_csv';
    const explicitCycles = extractTabularTextExplicitCycles(bytes, fileName, parsed.records.length);
    const t0Ns = parsed.records.length > 0 ? parsed.records[0].timeNs : 0n;
    let stepOrd = 0;
    let prevKey = '';

    samples = parsed.records.map((rec, idx) => {
      const key = `${rec.vendorStepId ?? ''}:${rec.canonicalStepType}`;
      if (key !== prevKey) {
        stepOrd += 1;
        prevKey = key;
      }
      const isExplicitCv =
        rec.vendorStepType !== null &&
        /^cv([_\-\s]|$)|constant\s*voltage|恒压/i.test(rec.vendorStepType.trim());
      const currentMa = rec.currentA * 1000;
      return {
        timeS: Number(rec.timeNs - t0Ns) / 1e9,
        stepTimeS: rec.stepTimeNs !== null ? Number(rec.stepTimeNs) / 1e9 : null,
        voltageV: rec.voltageV,
        currentMa,
        phase: canonicalToRawPhase(rec.canonicalStepType, currentMa),
        stepOrdinal: stepOrd,
        stepToken: `${stepOrd}:${rec.vendorStepId ?? ''}:${rec.vendorStepType ?? ''}`,
        isExplicitCvStep: isExplicitCv,
        explicitCycle: explicitCycles ? explicitCycles[idx] : null,
        rawQChgMah: rec.chargeCapacityAh !== null ? rec.chargeCapacityAh * 1000 : null,
        rawQDchgMah: rec.dischargeCapacityAh !== null ? rec.dischargeCapacityAh * 1000 : null,
      };
    });
    cycleNumberSource = explicitCycles ? 'explicit_column' : 'reconstructed_polarity';
    metadata = toCyclingMetadata(parsed.metadata);
  }

  const segments = groupIntoActiveSegments(samples);
  if (segments.length === 0) {
    throw new Error('cycling_dataset_no_active_charge_discharge_steps');
  }

  const { halfCycles, hasExplicitCycles } = buildLogicalHalfCycles(segments);
  if (!hasExplicitCycles) {
    cycleNumberSource = 'reconstructed_polarity';
  }

  const capacityConvention = detectCapacityConvention(samples, halfCycles);
  const branches = materializeBranches({
    halfCycles,
    convention: capacityConvention,
    warnings,
  });

  const cycleNumbers = [...new Set(branches.map((b) => b.cycleNumber))].sort((a, b) => a - b);
  const firstActivePolarity = branches.length > 0 ? branches[0].polarity : null;

  return {
    schemaVersion: 'cycling-dataset-v1',
    datasetId,
    fileName: fileName.replace(/^.*[\\/]/, ''),
    contentSignature,
    sourceFormat,
    capacityConvention,
    cycleNumberSource,
    totalRecords: samples.length,
    cycleNumbers,
    firstActivePolarity,
    branches,
    metadata,
    warnings,
  };
}
