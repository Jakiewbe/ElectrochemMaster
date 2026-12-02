import type { CanonicalRowV1, CanonicalStepType, MeasurementResolutionSetV1 } from '../../science/contracts';
import {
  createRowId,
  hashCanonicalDataset,
  hashNormalizationReceipt,
  sha256Hex,
} from '../../science/hash';
import {
  parseDecimalTimeToTicks,
  parseRoundedDecimalToNanoseconds,
  ticksToSeconds,
  type DecimalTimeUnit,
} from '../../science/time';
import type { NewareNdaxMetadata } from '../neware/ndax';
import type { NewareCanonicalDataset } from '../contracts';
import { deriveAdapterMeasurementResolution } from '../resolution';
import {
  inferDecadeCurrentRangeMa,
  inferStandardVoltageRangeV,
  normalizeDecimalToken,
  parseLocalizedNumber,
} from '../shared';

export const BIOLOGIC_MPT_PARSER_PROFILE_ID = 'biologic-mpt-ascii-v1' as const;
export const BIOLOGIC_MPT_PARSER_VERSION = '1.0.0-provisional' as const;

export type BiologicMptRawRecord = {
  index: number;
  timeRaw: string;
  timeUnit: DecimalTimeUnit;
  stepTimeS: number | null;
  voltageV: number;
  currentA: number;
  ns: number | null;
  mode: number | null;
  oxRed: number | null;
  temperatureC: number | null;
  qChargeAh: number | null;
  qDischargeAh: number | null;
  qNetAh: number | null;
};

export type BiologicMptParseResult = {
  records: BiologicMptRawRecord[];
  metadata: NewareNdaxMetadata;
  warnings: string[];
};

type BiologicMptPhase = 'rest' | 'charge' | 'discharge';

const TIME_RESOLUTION_CANDIDATES: readonly bigint[] = [
  1_000_000_000n,
  1_000_000n,
  1_000n,
  1n,
];

function stripBom(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3);
  }
  return bytes;
}

function decodeMptText(bytes: Uint8Array): string {
  const clean = stripBom(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(clean);
  } catch {
    // EC-Lab Windows exports frequently use Latin-1 / Windows-1252 for °C and µA,
    // which would mis-decode as CJK characters under GB18030 if tried blindly.
    const latin = new TextDecoder('windows-1252').decode(clean);
    const gb = new TextDecoder('gb18030').decode(clean);
    const hasChineseKeywords = /[\u4e00-\u9fff]*(?:时间|电压|电流|质量|活性|工步|循环|备注)/.test(gb);
    if (hasChineseKeywords) return gb;
    if (latin.includes('°') || latin.includes('µ') || latin.includes('EC-Lab ASCII FILE')) {
      return latin;
    }
    return gb;
  }
}

export function isBiologicMptBytes(bytes: Uint8Array): boolean {
  const head = decodeMptText(bytes.subarray(0, Math.min(bytes.length, 512))).trimStart();
  return head.startsWith('EC-Lab ASCII FILE');
}

function splitMptRow(line: string, preferTab: boolean): string[] {
  if (preferTab) return line.split('\t').map((cell) => cell.trim());
  return line.trim().split(/\s+/).map((cell) => cell.trim());
}

function normalizeColumnName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function findColumnIndex(headers: string[], candidates: readonly string[]): number {
  const normalized = headers.map(normalizeColumnName);
  for (const candidate of candidates) {
    const idx = normalized.indexOf(candidate);
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseHeaderMassMg(lines: string[]): number | null {
  for (const pattern of [
    /Mass of active material\s*:\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(mg|g|ug|µg)?/i,
    /Characteristic mass\s*:\s*([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(mg|g|ug|µg)?/i,
  ]) {
    for (const line of lines) {
      const match = pattern.exec(line);
      if (!match) continue;
      const value = parseLocalizedNumber(match[1]);
      if (!Number.isFinite(value) || value <= 0) continue;
      const unit = (match[2] ?? 'mg').toLowerCase();
      if (unit === 'g') return value * 1000;
      if (unit === 'ug' || unit === 'µg') return value / 1000;
      return value;
    }
  }
  return null;
}

function parseHeaderCurrentRangeMa(lines: string[]): number | null {
  for (const line of lines) {
    const match = /^I Range\s*:\s*([+-]?[\d.,]+)\s*(uA|µA|mA|A)/i.exec(line.trim());
    if (!match) continue;
    const value = parseLocalizedNumber(match[1]);
    if (!Number.isFinite(value) || value <= 0) continue;
    const unit = match[2].toLowerCase();
    if (unit === 'a') return value * 1000;
    if (unit === 'ua' || unit === 'µa') return value / 1000;
    return value;
  }
  return null;
}

function parseHeaderRemark(lines: string[]): { remark: string | null; device: string | null } {
  const remarkParts: string[] = [];
  let device: string | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;
    const key = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const val = trimmed.slice(colonIdx + 1).trim();
    if (!val) continue;
    if (key === 'device') {
      device = val;
    } else if (key === 'comments' || key === 'electrode surface area' || key === 'technique') {
      remarkParts.push(`${trimmed.slice(0, colonIdx).trim()}: ${val}`);
    }
  }
  if (remarkParts.length === 0) {
    const techniqueLine = lines.find((line, idx) => idx >= 2 && !line.includes(':') && line.trim().length > 0);
    if (techniqueLine) remarkParts.push(techniqueLine.trim());
  }
  return {
    remark: remarkParts.length > 0 ? remarkParts.join(' | ') : null,
    device,
  };
}

function inferCurrentRangeMa(declaredRangeMa: number | null, records: BiologicMptRawRecord[]): number | null {
  return inferDecadeCurrentRangeMa(records, declaredRangeMa);
}

function inferVoltageRangeV(records: BiologicMptRawRecord[]): number | null {
  return inferStandardVoltageRangeV(records);
}

function parseRoundedNanoseconds(rawValue: string, unit: DecimalTimeUnit): bigint {
  return parseRoundedDecimalToNanoseconds(rawValue, unit);
}

function inferTimeTicks(records: BiologicMptRawRecord[]): {
  timeResolutionNs: bigint;
  ticks: bigint[];
  stepTicks: Array<bigint | null>;
  roundedToNs: boolean;
} {
  for (const candidateNs of TIME_RESOLUTION_CANDIDATES) {
    try {
      const ticks = records.map((record) =>
        parseDecimalTimeToTicks(record.timeRaw, candidateNs, {
          unit: record.timeUnit,
          allowNegative: true,
        }),
      );
      const stepTicks = records.map((record) => {
        if (record.stepTimeS === null || !Number.isFinite(record.stepTimeS) || record.stepTimeS < 0) {
          return null;
        }
        return parseDecimalTimeToTicks(String(record.stepTimeS), candidateNs, {
          unit: 's',
          allowNegative: false,
        });
      });
      return { timeResolutionNs: candidateNs, ticks, stepTicks, roundedToNs: false };
    } catch {
      // Try finer resolution candidate.
    }
  }
  const ticks = records.map((record) => parseRoundedNanoseconds(record.timeRaw, record.timeUnit));
  const stepTicks = records.map((record) => {
    if (record.stepTimeS === null || !Number.isFinite(record.stepTimeS) || record.stepTimeS < 0) {
      return null;
    }
    return parseRoundedNanoseconds(String(record.stepTimeS), 's');
  });
  return { timeResolutionNs: 1n, ticks, stepTicks, roundedToNs: true };
}

export function parseBiologicMpt(input: ArrayBuffer | Uint8Array): BiologicMptParseResult {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const text = decodeMptText(bytes);
  const rawLines = text.split(/\r\n|\n|\r/);
  if (rawLines.length === 0 || !rawLines[0].replace(/^\uFEFF/, '').trim().startsWith('EC-Lab ASCII FILE')) {
    throw new Error('biologic_mpt_signature_invalid');
  }

  let headerLineCount: number | null = null;
  for (let i = 1; i < Math.min(rawLines.length, 15); i += 1) {
    const match = /^Nb header lines\s*:\s*(\d+)/i.exec(rawLines[i].trim());
    if (match) {
      headerLineCount = Number(match[1]);
      break;
    }
  }
  if (headerLineCount === null || !Number.isInteger(headerLineCount) || headerLineCount < 2) {
    throw new Error('biologic_mpt_header_lines_missing');
  }

  let headerIdx = headerLineCount - 1;
  if (headerIdx >= rawLines.length) {
    throw new Error('biologic_mpt_header_truncated');
  }
  if (rawLines[headerIdx].trim() === '' && headerIdx + 1 < rawLines.length) {
    headerIdx += 1;
  }

  const headerLine = rawLines[headerIdx];
  const preferTab = headerLine.includes('\t');
  const headers = splitMptRow(headerLine, preferTab);

  let timeCol = findColumnIndex(headers, ['time/s']);
  let timeUnit: DecimalTimeUnit = 's';
  if (timeCol === -1) {
    timeCol = findColumnIndex(headers, ['time/ms']);
    timeUnit = 'ms';
  }
  if (timeCol === -1) {
    timeCol = findColumnIndex(headers, ['time/min']);
    timeUnit = 'min';
  }
  if (timeCol === -1) {
    timeCol = findColumnIndex(headers, ['time/h']);
    timeUnit = 'h';
  }
  if (timeCol === -1) {
    throw new Error('biologic_mpt_missing_time_column');
  }

  let voltageCol = findColumnIndex(headers, ['ewe/v', 'ecell/v', '<ewe>/v']);
  let voltageScale = 1;
  if (voltageCol === -1) {
    voltageCol = findColumnIndex(headers, ['ewe/mv', 'ecell/mv', '<ewe>/mv']);
    voltageScale = 1e-3;
  }
  if (voltageCol === -1) {
    throw new Error('biologic_mpt_missing_voltage_column');
  }

  let currentCol = findColumnIndex(headers, ['<i/ma>', '<i >/ma', '<i>/ma', 'i/ma']);
  let currentScale = 1e-3;
  if (currentCol === -1) {
    currentCol = findColumnIndex(headers, ['<i>/a', 'i/a']);
    currentScale = 1;
  }
  if (currentCol === -1) {
    currentCol = findColumnIndex(headers, ['<i>/ua', 'i/ua', '<i>/µa', 'i/µa']);
    currentScale = 1e-6;
  }
  if (currentCol === -1) {
    throw new Error('biologic_mpt_missing_current_column');
  }

  let stepTimeCol = findColumnIndex(headers, ['step time/s', 't_step/s', 'step_time/s', 'step time', 't_step']);
  let stepTimeUnit: DecimalTimeUnit = 's';
  if (stepTimeCol === -1) {
    stepTimeCol = findColumnIndex(headers, ['step time/ms', 't_step/ms', 'step_time/ms']);
    stepTimeUnit = 'ms';
  }
  if (stepTimeCol === -1) {
    stepTimeCol = findColumnIndex(headers, ['step time/min', 't_step/min', 'step_time/min']);
    stepTimeUnit = 'min';
  }
  if (stepTimeCol === -1) {
    stepTimeCol = findColumnIndex(headers, ['step time/h', 't_step/h', 'step_time/h']);
    stepTimeUnit = 'h';
  }

  const nsCol = findColumnIndex(headers, ['ns']);
  const modeCol = findColumnIndex(headers, ['mode']);
  const oxRedCol = findColumnIndex(headers, ['ox/red']);
  const tempCol = findColumnIndex(headers, ['temperature/°c', 'temperature/c', 't/°c', 'temperature/℃']);
  const qChgCol = findColumnIndex(headers, ['q charge/ma.h', 'q charge/mah']);
  const qDchgCol = findColumnIndex(headers, ['q discharge/ma.h', 'q discharge/mah']);
  const qNetCol = findColumnIndex(headers, ['(q-qo)/ma.h', '(q-qo)/mah', '(q-qo)/c']);
  const qNetScale = qNetCol !== -1 && normalizeColumnName(headers[qNetCol]).endsWith('/c') ? 1 / 3600 : 1e-3;

  const metadataLines = rawLines.slice(0, headerIdx);
  const activeMassMg = parseHeaderMassMg(metadataLines);
  const declaredCurrentRangeMa = parseHeaderCurrentRangeMa(metadataLines);
  const { remark, device } = parseHeaderRemark(metadataLines);

  const records: BiologicMptRawRecord[] = [];
  for (let lineIdx = headerIdx + 1; lineIdx < rawLines.length; lineIdx += 1) {
    const rawLine = rawLines[lineIdx];
    if (!rawLine || rawLine.trim() === '') continue;
    const cells = splitMptRow(rawLine, preferTab);
    const timeRaw = normalizeDecimalToken(cells[timeCol] ?? '');
    if (!timeRaw) continue;
    const timeNumeric = Number(timeRaw);
    const voltageRaw = parseLocalizedNumber(cells[voltageCol]);
    const currentRaw = parseLocalizedNumber(cells[currentCol]);
    if (!Number.isFinite(timeNumeric) || !Number.isFinite(voltageRaw) || !Number.isFinite(currentRaw)) {
      continue;
    }

    const stepTimeRaw = stepTimeCol !== -1 ? parseLocalizedNumber(cells[stepTimeCol]) : Number.NaN;
    const stepTimeS = Number.isFinite(stepTimeRaw)
      ? stepTimeUnit === 'ms'
        ? stepTimeRaw * 1e-3
        : stepTimeUnit === 'min'
          ? stepTimeRaw * 60
          : stepTimeUnit === 'h'
            ? stepTimeRaw * 3600
            : stepTimeRaw
      : null;

    const nsRaw = nsCol !== -1 ? parseLocalizedNumber(cells[nsCol]) : Number.NaN;
    const modeRaw = modeCol !== -1 ? parseLocalizedNumber(cells[modeCol]) : Number.NaN;
    const oxRedRaw = oxRedCol !== -1 ? parseLocalizedNumber(cells[oxRedCol]) : Number.NaN;
    const tempRaw = tempCol !== -1 ? parseLocalizedNumber(cells[tempCol]) : Number.NaN;
    const qChgRaw = qChgCol !== -1 ? parseLocalizedNumber(cells[qChgCol]) : Number.NaN;
    const qDchgRaw = qDchgCol !== -1 ? parseLocalizedNumber(cells[qDchgCol]) : Number.NaN;
    const qNetRaw = qNetCol !== -1 ? parseLocalizedNumber(cells[qNetCol]) : Number.NaN;

    records.push({
      index: records.length,
      timeRaw,
      timeUnit,
      stepTimeS,
      voltageV: voltageRaw * voltageScale,
      currentA: currentRaw * currentScale,
      ns: Number.isFinite(nsRaw) ? nsRaw : null,
      mode: Number.isFinite(modeRaw) ? modeRaw : null,
      oxRed: Number.isFinite(oxRedRaw) ? oxRedRaw : null,
      temperatureC: Number.isFinite(tempRaw) ? tempRaw : null,
      qChargeAh: Number.isFinite(qChgRaw) ? qChgRaw * 1e-3 : null,
      qDischargeAh: Number.isFinite(qDchgRaw) ? qDchgRaw * 1e-3 : null,
      qNetAh: Number.isFinite(qNetRaw) ? qNetRaw * qNetScale : null,
    });
  }

  if (records.length === 0) {
    throw new Error('biologic_mpt_contains_no_valid_records');
  }

  const warnings: string[] = [
    'BioLogic EC-Lab .mpt ASCII profile is provisional.',
  ];
  if (declaredCurrentRangeMa === null) {
    warnings.push('BioLogic I Range header was absent or non-numeric; current full-scale range is inferred from peak observed current.');
  }

  return {
    records,
    metadata: {
      parserProfileId: BIOLOGIC_MPT_PARSER_PROFILE_ID,
      parserProfileVersion: BIOLOGIC_MPT_PARSER_VERSION,
      approvalState: 'provisional',
      instrumentId: device ?? 'BioLogic',
      channelId: null,
      testId: null,
      testGuid: null,
      clientVersion: 'EC-Lab',
      serverVersion: null,
      firmwareVersion: null,
      activeMassMg,
      remark,
      currentRangeMa: inferCurrentRangeMa(declaredCurrentRangeMa, records),
      voltageRangeV: inferVoltageRangeV(records),
      sourceTimeResolutionNs: 1_000_000n,
      programSteps: [],
    },
    warnings,
  };
}

function phaseOfRecord(record: Pick<BiologicMptRawRecord, 'mode' | 'currentA'>): BiologicMptPhase {
  // EC-Lab mode 3 is OCV / Rest regardless of sub-microampere potentiostat leakage current.
  if (record.mode === 3) return 'rest';
  if (Math.abs(record.currentA) <= 1e-9) return 'rest';
  return record.currentA > 0 ? 'charge' : 'discharge';
}

function vendorStepLabel(phase: BiologicMptPhase): string {
  if (phase === 'rest') return 'Rest';
  return phase === 'charge' ? 'CC_Chg' : 'CC_DChg';
}

export async function normalizeBiologicMpt(
  input: ArrayBuffer | Uint8Array,
  sourceFileId: string,
): Promise<NewareCanonicalDataset> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const sourceFileHash = sha256Hex(bytes);
  const parsed = parseBiologicMpt(bytes);
  const { timeResolutionNs, ticks, stepTicks, roundedToNs } = inferTimeTicks(parsed.records);
  const warnings = roundedToNs
    ? [...parsed.warnings, 'BioLogic time/s values contained sub-nanosecond digits and were rounded to 1 ns ticks.']
    : parsed.warnings;

  const metadata: NewareNdaxMetadata = {
    ...parsed.metadata,
    sourceTimeResolutionNs: timeResolutionNs,
  };

  const firstRawTick = ticks[0];
  let segmentOrdinal = -1;
  let prevNs: number | null = null;
  let prevPhase: BiologicMptPhase | null = null;
  let prevStepTick: bigint | null = null;
  let groupStartTick: bigint | null = firstRawTick;

  let trackedChargeAh = 0;
  let trackedDischargeAh = 0;
  let prevQNetAh: number | null = null;

  const rows: CanonicalRowV1[] = [];
  for (let i = 0; i < parsed.records.length; i += 1) {
    const record = parsed.records[i];
    const rawTick = ticks[i];
    const prevRawTick = i > 0 ? ticks[i - 1] : rawTick;
    const stepTick = stepTicks[i];
    const phase = phaseOfRecord(record);
    const nsChanged = record.ns !== prevNs;
    const phaseChanged = phase !== prevPhase;
    const stepTickReset = prevStepTick !== null && stepTick !== null && stepTick < prevStepTick;
    if (segmentOrdinal < 0 || nsChanged || phaseChanged || stepTickReset) {
      segmentOrdinal += 1;
      prevNs = record.ns;
      prevPhase = phase;
      if (stepTick !== null && stepTick >= 0n) {
        groupStartTick = rawTick >= stepTick ? rawTick - stepTick : 0n;
      } else if (i === 0 || rawTick === prevRawTick) {
        groupStartTick = rawTick;
      } else {
        groupStartTick = null;
      }
    }
    prevStepTick = stepTick;

    const elapsedTimeTicks = rawTick - firstRawTick;
    const stepElapsedTimeTicks = groupStartTick === null ? null : rawTick - groupStartTick;

    let chargeCapacityAh: number | null = record.qChargeAh;
    let dischargeCapacityAh: number | null = record.qDischargeAh;
    let netCapacityAh: number | null = null;
    if (chargeCapacityAh !== null || dischargeCapacityAh !== null) {
      const chg = chargeCapacityAh ?? 0;
      const dchg = dischargeCapacityAh ?? 0;
      chargeCapacityAh = chg;
      dischargeCapacityAh = dchg;
      netCapacityAh = record.qNetAh ?? chg - dchg;
    } else if (record.qNetAh !== null) {
      if (prevQNetAh !== null) {
        const deltaQ = record.qNetAh - prevQNetAh;
        if (deltaQ > 0) trackedChargeAh += deltaQ;
        else if (deltaQ < 0) trackedDischargeAh += -deltaQ;
      } else if (record.qNetAh > 0) {
        trackedChargeAh = record.qNetAh;
      } else if (record.qNetAh < 0) {
        trackedDischargeAh = -record.qNetAh;
      }
      prevQNetAh = record.qNetAh;
      chargeCapacityAh = trackedChargeAh;
      dischargeCapacityAh = trackedDischargeAh;
      netCapacityAh = record.qNetAh;
    }

    const source = {
      sourceFileId,
      sourceFileHash,
      instrumentId: metadata.instrumentId,
      channelId: metadata.channelId,
      sourceStream: 'biologic:mpt:ascii',
      sourceSheet: null,
      sourceRowIndex: BigInt(i),
      sourceRecordSequence: BigInt(i),
      parserVersion: metadata.parserProfileVersion,
    };

    const canonicalStepType: CanonicalStepType = phase;
    rows.push({
      ...source,
      elapsedTimeTicks,
      stepElapsedTimeTicks,
      timeResolutionNs,
      recordSequence: BigInt(i),
      elapsedTimeS: ticksToSeconds(elapsedTimeTicks, timeResolutionNs),
      rowId: createRowId(source),
      voltageV: record.voltageV,
      currentA: phase === 'rest' ? 0 : record.currentA,
      temperatureC: record.temperatureC,
      vendorStepId: record.ns !== null ? String(record.ns) : String(segmentOrdinal),
      vendorStepType: vendorStepLabel(phase),
      analysisStepId: `biologic-step-${segmentOrdinal}`,
      canonicalStepType,
      chargeCapacityAh,
      dischargeCapacityAh,
      netCapacityAh,
    });
  }

  const measurementResolution: MeasurementResolutionSetV1 = deriveAdapterMeasurementResolution(metadata);
  return {
    rows,
    metadata,
    sourceFileHash,
    canonicalDatasetHash: hashCanonicalDataset(rows),
    normalizationReceiptHash: hashNormalizationReceipt({
      sourceFileHash,
      parserVersion: metadata.parserProfileVersion,
      vendorProfileId: metadata.parserProfileId,
      vendorProfileVersion: metadata.parserProfileVersion,
      unitEvidence: {
        voltage: 'BioLogic EC-Lab Ewe/V or Ecell/V column imported directly in V (or mV scaled by 1e-3).',
        current: 'BioLogic EC-Lab current column (<I>/mA, I/mA, I/A, I/uA) scaled to A.',
        capacity: 'BioLogic Q charge/Q discharge/(Q-Qo) scaled from mAh to Ah when present.',
      },
      signEvidence: 'BioLogic EC-Lab signed current preserved: positive is charge, negative is discharge, |I| <= 1e-9 A is rest.',
      timeEvidence: `BioLogic time column parsed with exact ${timeResolutionNs.toString()} ns integer tick resolution.`,
      capacityEvidence: 'Vendor capacity columns retained separately when present.',
      resolutionEvidence: measurementResolution,
    }),
    warnings,
  };
}
