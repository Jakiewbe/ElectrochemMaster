import type { CanonicalRowV1, CanonicalStepType, MeasurementResolutionSetV1 } from '../../science/contracts';
import {
  createRowId,
  hashCanonicalDataset,
  hashNormalizationReceipt,
  sha256Hex,
} from '../../science/hash';
import { unavailableMeasurementResolutionSet } from '../../science/measurementResolution';
import { appendItems } from '../../science/math/statistics';
import { ticksToSeconds } from '../../science/time';
import type { NewareNdaxMetadata, NewareProgramStep } from '../neware/ndax';
import type { NewareCanonicalDataset } from '../contracts';

export const LAND_CEX_PARSER_PROFILE_ID = 'land-cex-binary-v1' as const;
export const LAND_CEX_PARSER_VERSION = '0.5.0-provisional' as const;

const LAND_CEX_HEADER = [0x10, 0x11, 0x09, 0x88] as const;
const LAND_CEX_MARKER = [0xcc, 0xcc, 0xff, 0xff] as const;
const LAND_CEX_RECORD_BYTES = 16;
const LAND_CEX_FULL_SCALE_VOLTAGE_COUNTS = 32_256;
const LAND_CEX_VOLTAGE_RANGE_OFFSET = 0x18;
/** Counts per amp for LAND CEX current-range marker code 5 (1 mA range). */
export const LAND_CEX_CURRENT_COUNTS_PER_AMP = 32_256_000;
/** Counts per amp for LAND CEX current-range marker code 4 (10 mA range). */
export const LAND_CEX_10MA_RANGE_COUNTS_PER_AMP = 3_225_600;

type LandCexCurrentRangeSpec = {
  code: number;
  rangeMa: number;
  countsPerAmp: number;
  label: string;
};

const LAND_CEX_CURRENT_RANGE_SPECS: readonly LandCexCurrentRangeSpec[] = [
  { code: 1, rangeMa: 10_000, countsPerAmp: 3_225.6, label: '10 A' },
  { code: 2, rangeMa: 1_000, countsPerAmp: 32_256, label: '1 A' },
  { code: 3, rangeMa: 100, countsPerAmp: 322_560, label: '100 mA' },
  { code: 4, rangeMa: 10, countsPerAmp: LAND_CEX_10MA_RANGE_COUNTS_PER_AMP, label: '10 mA' },
  { code: 5, rangeMa: 1, countsPerAmp: LAND_CEX_CURRENT_COUNTS_PER_AMP, label: '1 mA' },
  { code: 6, rangeMa: 0.1, countsPerAmp: 322_560_000, label: '100 µA' },
  { code: 7, rangeMa: 0.01, countsPerAmp: 3_225_600_000, label: '10 µA' },
];

const LAND_CEX_RANGE_BY_CODE = new Map<number, LandCexCurrentRangeSpec>(
  LAND_CEX_CURRENT_RANGE_SPECS.map((spec) => [spec.code, spec]),
);

const LAND_CEX_GITT_PULSE_DURATION_OFFSET = 0x23c;
const LAND_CEX_GITT_POST_REST_DURATION_OFFSET = 0x274;
const LAND_CEX_GITT_STOP_VOLTAGE_OFFSET = 0x294;

export type LandCexRawRecord = {
  index: number;
  markerOffset: number;
  startsNewStepMarker: boolean;
  currentRangeCode: number | null;
  timeTick: number;
  voltageCode: number;
  voltageV: number;
  rawCurrentCode: number;
  rawCapacity: number;
  rawEnergy: number;
};

export type LandCexParseResult = {
  records: LandCexRawRecord[];
  metadata: NewareNdaxMetadata;
  warnings: string[];
};

export function resolveCurrentRangeMa(currentRangeCode: number | null): number | null {
  if (currentRangeCode === null) return null;
  return LAND_CEX_RANGE_BY_CODE.get(currentRangeCode)?.rangeMa ?? null;
}

function findRangeSpecByMa(currentRangeMa: number | null): LandCexCurrentRangeSpec | null {
  if (currentRangeMa === null || !Number.isFinite(currentRangeMa) || currentRangeMa <= 0) {
    return null;
  }
  return (
    LAND_CEX_CURRENT_RANGE_SPECS.find(
      (spec) => Math.abs(spec.rangeMa - currentRangeMa) <= spec.rangeMa * 1e-9,
    ) ?? null
  );
}

/**
 * Conservatively infers the coarsest LAND CEX current range whose int16 quantization
 * lattice matches all decoded non-zero currents in a step (used when reopening
 * legacy saved projects that do not store stepCurrentRangeMaByStepId).
 */
export function inferConservativeLandCexStepRangeMa(
  currentsA: readonly number[],
  maxFileRangeMa: number | null,
): number | null {
  const nonZero = currentsA.filter((value) => Number.isFinite(value) && value !== 0);
  if (nonZero.length === 0) return null;
  for (const spec of LAND_CEX_CURRENT_RANGE_SPECS) {
    if (maxFileRangeMa !== null && Number.isFinite(maxFileRangeMa) && spec.rangeMa > maxFileRangeMa * (1 + 1e-9)) {
      continue;
    }
    const matchesLattice = nonZero.every((currentA) => {
      const scaled = currentA * spec.countsPerAmp;
      return Math.abs(scaled) <= 32_767.5 && Math.abs(scaled - Math.round(scaled)) <= 1e-4;
    });
    if (matchesLattice) return spec.rangeMa;
  }
  return null;
}

export function landCexCurrentResolutionEvidence(
  currentRangeMa: number | null,
): MeasurementResolutionSetV1['currentA'] {
  const spec = findRangeSpecByMa(currentRangeMa);
  if (spec === null) {
    return {
      value: null,
      basisValue: null,
      source: 'unavailable',
      provisional: true,
      message: 'LAND CEX current range could not be identified from supported record range codes.',
    };
  }
  if (spec.code === 4 || spec.code === 5) {
    return {
      value: 1 / spec.countsPerAmp,
      basisValue: spec.countsPerAmp,
      source: 'vendor_oracle_validated_raw_code_lsb',
      provisional: true,
      message:
        `LAND CEX range-specific signed current code uses ${spec.countsPerAmp} counts/A ` +
        `(observed ${spec.label} / ${spec.rangeMa} mA range); this is a code LSB, not an accuracy specification.`,
    };
  }
  return {
    value: 1 / spec.countsPerAmp,
    basisValue: spec.countsPerAmp,
    source: 'vendor_profile_declared',
    provisional: true,
    message:
      `LAND CEX range-specific signed current code uses ${spec.countsPerAmp} counts/A ` +
      `(${spec.label} / ${spec.rangeMa} mA range, decade-scaled from LANDdt-validated 1 mA / 10 mA code table; direct vendor export fixture pending for this range); ` +
      'this is a code LSB, not an accuracy specification.',
  };
}

type LandCexPhase = 'rest' | 'charge' | 'discharge';

function finiteFloat32(view: DataView, offset: number): number | null {
  if (offset < 0 || offset + 4 > view.byteLength) return null;
  const value = view.getFloat32(offset, true);
  return Number.isFinite(value) ? value : null;
}

function decodeCurrent(rawCode: number, currentRangeCode: number | null): number {
  if (rawCode === 0) return 0;
  const spec = currentRangeCode === null ? null : LAND_CEX_RANGE_BY_CODE.get(currentRangeCode) ?? null;
  if (!spec) {
    throw new Error(`land_cex_current_range_code_unrecognized:${currentRangeCode ?? 'missing'}`);
  }
  return rawCode / spec.countsPerAmp;
}

function hasHeader(bytes: Uint8Array): boolean {
  return LAND_CEX_HEADER.every((value, index) => bytes[index] === value);
}

function markerAt(bytes: Uint8Array, offset: number): boolean {
  return LAND_CEX_MARKER.every((value, index) => bytes[offset + index] === value);
}

function readActiveMassMg(view: DataView): number | null {
  const activeMassG = finiteFloat32(view, 0x1c);
  return activeMassG !== null && activeMassG > 0 ? activeMassG * 1000 : null;
}

function readObservedGittProgramSteps(view: DataView): NewareProgramStep[] {
  const pulseDurationS = finiteFloat32(view, LAND_CEX_GITT_PULSE_DURATION_OFFSET);
  const postRestDurationS = finiteFloat32(view, LAND_CEX_GITT_POST_REST_DURATION_OFFSET);
  const stopVoltageV = finiteFloat32(view, LAND_CEX_GITT_STOP_VOLTAGE_OFFSET);
  if (
    pulseDurationS === null ||
    postRestDurationS === null ||
    stopVoltageV === null ||
    pulseDurationS <= 0 ||
    postRestDurationS <= 0 ||
    stopVoltageV <= 0
  ) {
    return [];
  }
  return [
    {
      stepId: 2,
      stepTypeCode: 2,
      recordIntervalMs: null,
      durationMs: pulseDurationS * 1000,
      currentMa: null,
      stopVoltageV,
      stopVoltageRaw: null,
    },
    {
      stepId: 3,
      stepTypeCode: 4,
      recordIntervalMs: null,
      durationMs: postRestDurationS * 1000,
      currentMa: null,
    },
  ];
}

function parseCandidateRows(
  view: DataView,
  startOffset: number,
  endOffset: number,
  markerOffset: number,
  startsNewStepMarker: boolean,
  voltageRangeV: number,
  currentRangeCode: number | null,
): LandCexRawRecord[] | null {
  if (startOffset >= endOffset || (endOffset - startOffset) % LAND_CEX_RECORD_BYTES !== 0) return null;
  const rows: LandCexRawRecord[] = [];
  let previousTimeTick = -1;
  for (let offset = startOffset; offset < endOffset; offset += LAND_CEX_RECORD_BYTES) {
    const timeTick = view.getUint32(offset, true);
    const voltageCode = view.getUint16(offset + 4, true);
    const voltageV = voltageCode / (LAND_CEX_FULL_SCALE_VOLTAGE_COUNTS / voltageRangeV);
    const rawCurrentCode = view.getInt16(offset + 6, true);
    const rawCapacity = finiteFloat32(view, offset + 8);
    const rawEnergy = finiteFloat32(view, offset + 12);
    if (
      timeTick <= previousTimeTick ||
      !Number.isFinite(voltageV) ||
      voltageV < 0 ||
      voltageV >= voltageRangeV ||
      rawCapacity === null ||
      rawEnergy === null
    ) {
      return null;
    }
    rows.push({
      index: rows.length,
      markerOffset,
      startsNewStepMarker: startsNewStepMarker && rows.length === 0,
      currentRangeCode,
      timeTick,
      voltageCode,
      voltageV,
      rawCurrentCode,
      rawCapacity,
      rawEnergy,
    });
    previousTimeTick = timeTick;
  }
  return rows;
}

function detectProcedure(bytes: Uint8Array): string | null {
  let ascii = '';
  for (const byte of bytes) ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ' ';
  if (ascii.includes('DCR')) return 'DCR';
  if (/GITT/i.test(ascii)) return 'GITT';
  return null;
}

function metadataForCex(
  view: DataView,
  bytes: Uint8Array,
  records: LandCexRawRecord[],
  voltageRangeV: number,
): NewareNdaxMetadata {
  const remark = detectProcedure(bytes);
  const currentRangeCodes = new Set(
    records.filter((record) => record.rawCurrentCode !== 0).map((record) => record.currentRangeCode),
  );
  const currentRangeMa = Math.max(
    0,
    ...[...currentRangeCodes].map((code) => resolveCurrentRangeMa(code) ?? 0),
  ) || null;
  return {
    parserProfileId: LAND_CEX_PARSER_PROFILE_ID,
    parserProfileVersion: LAND_CEX_PARSER_VERSION,
    approvalState: 'provisional',
    instrumentId: 'LAND',
    channelId: null,
    testId: null,
    testGuid: null,
    clientVersion: null,
    serverVersion: null,
    firmwareVersion: null,
    activeMassMg: readActiveMassMg(view),
    remark,
    currentRangeMa,
    voltageRangeV,
    sourceTimeResolutionNs: 10_000_000n,
    programSteps: remark === 'GITT' ? readObservedGittProgramSteps(view) : [],
  };
}

export function parseLandCex(input: ArrayBuffer | Uint8Array): LandCexParseResult {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!hasHeader(bytes)) throw new Error('land_cex_signature_invalid');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength <= LAND_CEX_VOLTAGE_RANGE_OFFSET) {
    throw new Error('land_cex_voltage_range_missing');
  }
  // The vendor DLL confirms byte 0x18 = 5/6 for the supported 5 V/6 V profiles.
  const voltageRangeV = view.getUint8(LAND_CEX_VOLTAGE_RANGE_OFFSET);
  if (voltageRangeV !== 5 && voltageRangeV !== 6) {
    throw new Error(`land_cex_voltage_range_unrecognized:${voltageRangeV}`);
  }
  const markerOffsets: number[] = [];
  for (let offset = 0; offset + LAND_CEX_RECORD_BYTES <= bytes.byteLength; offset += LAND_CEX_RECORD_BYTES) {
    if (markerAt(bytes, offset)) markerOffsets.push(offset);
  }

  const records: LandCexRawRecord[] = [];
  let activeCurrentRangeCode: number | null = null;
  for (let index = 0; index < markerOffsets.length; index += 1) {
    const markerOffset = markerOffsets[index];
    const nextMarkerOffset = markerOffsets[index + 1] ?? bytes.byteLength;
    const markerType = view.getUint8(markerOffset + 4);
    if (markerType === 0x22) {
      activeCurrentRangeCode = view.getUint8(markerOffset + 9);
    } else if (markerType === 0x44) {
      activeCurrentRangeCode = null;
      continue;
    } else if (markerType !== 0x33) {
      continue;
    }
    const startOffset = markerOffset + LAND_CEX_RECORD_BYTES;
    const remainderBytes = (nextMarkerOffset - startOffset) % LAND_CEX_RECORD_BYTES;
    if (remainderBytes > 0) {
      const wholeEndOffset = nextMarkerOffset - remainderBytes;
      if (markerType === 0x22) {
        throw new Error(`land_cex_truncated_eof:offset=${wholeEndOffset}:remainder=${remainderBytes}`);
      }
      if (
        wholeEndOffset > startOffset &&
        parseCandidateRows(
          view,
          startOffset,
          wholeEndOffset,
          markerOffset,
          false,
          voltageRangeV,
          activeCurrentRangeCode,
        ) !== null
      ) {
        throw new Error(`land_cex_truncated_eof:offset=${wholeEndOffset}:remainder=${remainderBytes}`);
      }
    }
    const segmentRows = parseCandidateRows(
      view,
      startOffset,
      nextMarkerOffset,
      markerOffset,
      markerType === 0x22,
      voltageRangeV,
      activeCurrentRangeCode,
    );
    if (segmentRows) {
      appendItems(records, segmentRows);
    } else if (index === markerOffsets.length - 1 && markerType === 0x22 && nextMarkerOffset > startOffset) {
      throw new Error(`land_cex_corrupted_final_step:offset=${markerOffset}`);
    }
  }
  records.sort((left, right) => left.timeTick - right.timeTick || left.markerOffset - right.markerOffset);
  if (records.length === 0) throw new Error('land_cex_contains_no_valid_records');
  for (const record of records) {
    if (record.rawCurrentCode !== 0 && resolveCurrentRangeMa(record.currentRangeCode) === null) {
      throw new Error(`land_cex_current_range_code_unrecognized:${record.currentRangeCode ?? 'missing'}`);
    }
  }
  return {
    records: records.map((record, index) => ({ ...record, index })),
    metadata: metadataForCex(view, bytes, records, voltageRangeV),
    warnings: [
      'LAND CEX binary mapping is provisional and validated only for the observed V7 profile.',
      'Loaded current is decoded from the signed +6/+7 raw current code using its +9 current-range code (codes 1..7 spanning 10 A down to 10 uA); the 10 mA and 1 mA scales are checked against LANDdt Current/mA export.',
      'The capacity float field is now confirmed as cumulative Ah storage; the energy field is retained as raw evidence and is not used by the science core.',
      'Observed GITT pulse/rest durations and stop voltage are imported from validated CEX header fields as protocol evidence only; CanonicalRow trace values remain the production source.',
      'Current code-LSB evidence is range-specific; voltage-resolution evidence remains unavailable, and the binary profile remains provisional.',
    ],
  };
}

function phaseOf(record: LandCexRawRecord): LandCexPhase {
  if (record.rawCurrentCode === 0) return 'rest';
  return record.rawCurrentCode < 0 ? 'discharge' : 'charge';
}

function canonicalStepType(phase: LandCexPhase): CanonicalStepType {
  return phase;
}

function decodedRecordCurrentA(record: LandCexRawRecord): number {
  return decodeCurrent(record.rawCurrentCode, record.currentRangeCode);
}

function relativeCurrentDifference(leftA: number, rightA: number): number {
  const scale = Math.max(Math.abs(leftA), Math.abs(rightA));
  return scale > 0 ? Math.abs(leftA - rightA) / scale : 0;
}

function isStepCurrentSplit(
  records: LandCexRawRecord[],
  index: number,
  currentGroupRecords: LandCexRawRecord[],
  phase: LandCexPhase,
): boolean {
  if (phase === 'rest') return false;
  const next = records[index];
  const prevRecord = currentGroupRecords[currentGroupRecords.length - 1];
  const prevA = decodedRecordCurrentA(prevRecord);
  const nextA = decodedRecordCurrentA(next);
  // Same decoded physical current across 0x22 range-switch markers belongs to the same step.
  if (relativeCurrentDifference(prevA, nextA) < 0.04) return false;

  // Recovering immediately from a 1-sample 0x33 glitch back to the prior sample in the group is not a new step.
  const preSpikeRecord =
    currentGroupRecords.length >= 2 ? currentGroupRecords[currentGroupRecords.length - 2] : null;
  if (
    !next.startsNewStepMarker &&
    preSpikeRecord !== null &&
    relativeCurrentDifference(decodedRecordCurrentA(preSpikeRecord), nextA) < 0.03
  ) {
    return false;
  }

  // Do not split a continuous 0x33 pulse on an isolated single-sample spike that immediately reverts.
  const following = index + 1 < records.length ? records[index + 1] : null;
  if (
    !next.startsNewStepMarker &&
    following !== null &&
    phaseOf(following) === phase &&
    relativeCurrentDifference(prevA, decodedRecordCurrentA(following)) < 0.03
  ) {
    return false;
  }

  return true;
}

function groupRecords(records: LandCexRawRecord[]): Array<{ phase: LandCexPhase; records: LandCexRawRecord[] }> {
  const groups: Array<{ phase: LandCexPhase; records: LandCexRawRecord[] }> = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const phase = phaseOf(record);
    const current = groups[groups.length - 1];
    // Keep isolated 1-sample 0x33 zero-drops or sign-flips inside an active CC pulse
    // when the immediately following sample returns to the same polarity and current (<3%).
    const isIsolatedPhaseGlitch =
      current !== undefined &&
      current.phase !== 'rest' &&
      current.phase !== phase &&
      !record.startsNewStepMarker &&
      i + 1 < records.length &&
      phaseOf(records[i + 1]) === current.phase &&
      relativeCurrentDifference(
        decodedRecordCurrentA(current.records[current.records.length - 1]),
        decodedRecordCurrentA(records[i + 1]),
      ) < 0.03;

    if (isIsolatedPhaseGlitch) {
      current.records.push(record);
      continue;
    }
    if (
      !current ||
      current.phase !== phase ||
      isStepCurrentSplit(records, i, current.records, phase)
    ) {
      groups.push({ phase, records: [record] });
    } else {
      current.records.push(record);
    }
  }
  return groups;
}

export async function normalizeLandCex(
  input: ArrayBuffer | Uint8Array,
  sourceFileId: string,
): Promise<NewareCanonicalDataset> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const sourceFileHash = sha256Hex(bytes);
  const parsed = parseLandCex(bytes);
  const timeResolutionNs = parsed.metadata.sourceTimeResolutionNs;
  const groups = groupRecords(parsed.records);
  const firstTimeTick = parsed.records[0].timeTick;
  let chargeCapacityAh = 0;
  let dischargeCapacityAh = 0;
  let recordIndex = 0;
  const rows: CanonicalRowV1[] = [];
  const stepCurrentRangeMaByStepId: Record<string, number> = {};
  groups.forEach((group, groupIndex) => {
    const analysisStepId = `land-step-${groupIndex}`;
    let groupMaxRangeMa: number | null = null;
    const groupStartTick = group.records[0].timeTick;
    const prevGroupLastTick =
      groupIndex > 0 ? groups[groupIndex - 1].records[groups[groupIndex - 1].records.length - 1].timeTick : null;
    // LAND CEX stores only cumulative elapsed ticks with no command-transition timestamp;
    // any unrecorded gap before the first loaded sample makes transition latency unknown.
    const hasUnrecordedTransitionGap =
      prevGroupLastTick !== null && groupStartTick > prevGroupLastTick;
    for (const record of group.records) {
      if (record.rawCurrentCode !== 0) {
        const rangeMa = resolveCurrentRangeMa(record.currentRangeCode);
        if (rangeMa !== null && rangeMa > 0) {
          groupMaxRangeMa = groupMaxRangeMa === null ? rangeMa : Math.max(groupMaxRangeMa, rangeMa);
        }
      }
      const capacityAh = record.rawCapacity;
      if (group.phase === 'charge') chargeCapacityAh = capacityAh;
      if (group.phase === 'discharge') dischargeCapacityAh = capacityAh;
      const elapsedTimeTicks = BigInt(record.timeTick - firstTimeTick);
      const source = {
        sourceFileId,
        sourceFileHash,
        instrumentId: parsed.metadata.instrumentId,
        channelId: parsed.metadata.channelId,
        sourceStream: 'land:cex:binary',
        sourceSheet: null,
        sourceRowIndex: BigInt(recordIndex),
        sourceRecordSequence: BigInt(recordIndex),
        parserVersion: parsed.metadata.parserProfileVersion,
      };
      rows.push({
        ...source,
        elapsedTimeTicks,
        stepElapsedTimeTicks: hasUnrecordedTransitionGap ? null : BigInt(record.timeTick - groupStartTick),
        timeResolutionNs,
        recordSequence: BigInt(recordIndex),
        elapsedTimeS: ticksToSeconds(elapsedTimeTicks, timeResolutionNs),
        rowId: createRowId(source),
        voltageV: record.voltageV,
        currentA: decodeCurrent(record.rawCurrentCode, record.currentRangeCode),
        temperatureC: null,
        vendorStepId: group.phase === 'rest' ? '3' : '2',
        vendorStepType: group.phase === 'rest' ? 'Rest' : group.phase === 'discharge' ? 'DChg' : 'Chg',
        analysisStepId,
        canonicalStepType: canonicalStepType(group.phase),
        chargeCapacityAh,
        dischargeCapacityAh,
        netCapacityAh: chargeCapacityAh - dischargeCapacityAh,
      });
      recordIndex += 1;
    }
    if (groupMaxRangeMa !== null) {
      stepCurrentRangeMaByStepId[analysisStepId] = groupMaxRangeMa;
    }
  });

  const measurementResolution: MeasurementResolutionSetV1 = {
    currentA: landCexCurrentResolutionEvidence(parsed.metadata.currentRangeMa),
    voltageV: unavailableMeasurementResolutionSet().voltageV,
  };
  return {
    rows,
    metadata: parsed.metadata,
    sourceFileHash,
    canonicalDatasetHash: hashCanonicalDataset(rows),
    normalizationReceiptHash: hashNormalizationReceipt({
      sourceFileHash,
      parserVersion: parsed.metadata.parserProfileVersion,
      vendorProfileId: parsed.metadata.parserProfileId,
      vendorProfileVersion: parsed.metadata.parserProfileVersion,
      unitEvidence: {
        voltage: `LAND CEX V7 header byte 0x18 declares the ${parsed.metadata.voltageRangeV} V range; record +4/+5 is an unsigned voltage count. Official LAND DLL confirms voltageV = voltageCode / (32256 / voltageRangeV).`,
        current: 'LAND CEX signed raw current code at +6/+7 is decoded with the current-range code at marker +9 across decimal ranges (code 1: 10 A / 3225.6, code 2: 1 A / 32256, code 3: 100 mA / 322560, code 4: 10 mA / 3225600, code 5: 1 mA / 32256000, code 6: 100 uA / 322560000, code 7: 10 uA / 3225600000 counts/A).',
        capacity: 'LAND CEX V7 float32 field +8 is cumulative capacity in Ah storage units; no additional scale is applied.',
        energy: 'Observed LAND CEX float32 field +12 is retained as raw energy evidence; it is not used by the science core.',
      },
      signEvidence: 'Signed 16-bit field +6/+7 is decoded directly: zero indicates rest, negative indicates discharge, positive indicates charge; raw current counts/A are directly oracle-validated against official LANDdt for ranges 4–5 (10 mA / 1 mA) and decade-scaled from that table for provisional ranges 1–3 and 6–7 while the profile remains provisional.',
      timeEvidence: 'LAND CEX V7 uint32 record field +0 is elapsed time in 10 ms ticks; official LAND Rec.StepTime confirms the scale.',
      capacityEvidence: 'Raw cumulative capacity is retained through canonical rows as an independent evidence field; it is not used to reconstruct current when the validated raw current code is present.',
      resolutionEvidence: measurementResolution,
    }),
    warnings: parsed.warnings,
    stepCurrentRangeMaByStepId,
  };
}
