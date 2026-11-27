import { describe, expect, it } from 'vitest';
import type { CanonicalRowV1, GittPulseInputV1, MaterialPresetV1 } from '../contracts';
import { analyzeGittPulse } from './analyze';
import { GITT_QC_POLICY_V1 } from './policy';

const RESOLUTION_NS = 1_000_000_000n;
const CURRENT_RESOLUTION_A = 1e-9;

function row(args: {
  id: string;
  stepId: string;
  stepType: CanonicalRowV1['canonicalStepType'];
  absoluteTimeS: number;
  stepTimeS: number;
  sequence: number;
  voltageV: number;
  currentA: number;
}): CanonicalRowV1 {
  return {
    sourceFileId: 'endpoint-selection-test',
    sourceFileHash: 'b'.repeat(64),
    instrumentId: 'test',
    channelId: '1',
    sourceStream: 'synthetic',
    sourceSheet: null,
    sourceRowIndex: BigInt(args.sequence),
    sourceRecordSequence: BigInt(args.sequence),
    parserVersion: 'test',
    elapsedTimeTicks: BigInt(args.absoluteTimeS),
    stepElapsedTimeTicks: BigInt(args.stepTimeS),
    timeResolutionNs: RESOLUTION_NS,
    recordSequence: BigInt(args.sequence),
    elapsedTimeS: args.absoluteTimeS,
    rowId: args.id,
    voltageV: args.voltageV,
    currentA: args.currentA,
    temperatureC: 25,
    vendorStepId: args.stepId,
    vendorStepType: args.stepType,
    analysisStepId: args.stepId,
    canonicalStepType: args.stepType,
    chargeCapacityAh: null,
    dischargeCapacityAh: null,
    netCapacityAh: null,
  };
}

const material: MaterialPresetV1 = {
  materialPresetId: 'endpoint-selection-test',
  materialFamily: 'layered_insertion',
  displayName: 'Endpoint selection test',
  molarMassGPerMol: 1,
  densityGPerCm3: 1,
  densitySource: 'test',
  densityMethod: 'test',
  densityStandardUncertainty: 0,
  molarVolumeCm3PerMol: 1,
  molarVolumeAuthority: 'derived_from_density',
  theoreticalSpecificCapacityMahPerG: 1_000,
  presetVersion: '1.0.0',
  userOverridden: false,
};

function makeInput(options: {
  pulseTimes?: number[];
  t0CurrentA?: number;
  t0VoltageV?: number;
  duplicateT0VoltageV?: number | null;
} = {}): GittPulseInputV1 {
  const pulseTimes = options.pulseTimes ?? [0, 10, 20];
  let sequence = 0;
  const preRestRows = [0, 1].map((time) => row({
    id: `pre-${time}`,
    stepId: 'pre-rest',
    stepType: 'rest',
    absoluteTimeS: time,
    stepTimeS: time,
    sequence: sequence++,
    voltageV: 3.1,
    currentA: 0,
  }));
  const pulseRows = pulseTimes.map((time) => row({
    id: `pulse-${time}`,
    stepId: 'pulse',
    stepType: 'charge',
    absoluteTimeS: 100 + time,
    stepTimeS: time,
    sequence: sequence++,
    voltageV: time === 0 ? options.t0VoltageV ?? 3.0 : 3.1 + time / 100,
    currentA: time === 0 ? options.t0CurrentA ?? 1e-6 : 1e-6,
  }));
  if (options.duplicateT0VoltageV !== undefined && options.duplicateT0VoltageV !== null) {
    pulseRows.push(row({
      id: 'pulse-0-duplicate',
      stepId: 'pulse',
      stepType: 'charge',
      absoluteTimeS: 100,
      stepTimeS: 0,
      sequence: sequence++,
      voltageV: options.duplicateT0VoltageV,
      currentA: 1e-6,
    }));
  }
  const postRestRows = [0, 1].map((time) => row({
    id: `post-${time}`,
    stepId: 'post-rest',
    stepType: 'rest',
    absoluteTimeS: 120 + time,
    stepTimeS: time,
    sequence: sequence++,
    voltageV: 3.2,
    currentA: 0,
  }));

  return {
    pulseId: 'endpoint-selection-test-pulse',
    preRestRows,
    pulseRows,
    postRestRows,
    material,
    config: {
      qcPolicyId: GITT_QC_POLICY_V1.id,
      voltageResolutionV: 1e-7,
      currentResolutionA: CURRENT_RESOLUTION_A,
      fitWindowOverride: null,
      qrefAh: 1,
      activeMassG: Math.PI / 4,
      electrodeDiameterCm: 1,
      activeMassStandardUncertaintyG: 0,
      electrodeDiameterStandardUncertaintyCm: 0,
    },
  } as GittPulseInputV1;
}

describe('loaded t=0 Endpoint selection', () => {
  it('does not fallback to the first positive-time point when t=0 is absent', () => {
    const result = analyzeGittPulse(makeInput({ pulseTimes: [10, 20] }));

    expect(result.deltaEtV).toBeNull();
    expect(result.metricValueCm2PerS).toBeNull();
    expect(result.qcCodes).toContain('ENDPOINT_LOADED_T0_MISSING');
    expect((result as unknown as { legacyFirstPositiveDeltaEtV: number }).legacyFirstPositiveDeltaEtV).toBeDefined();
  });

  it('rejects t=0 with zero current as not loaded', () => {
    const result = analyzeGittPulse(makeInput({ t0CurrentA: 0 }));

    expect(result.deltaEtV).toBeNull();
    expect(result.metricValueCm2PerS).toBeNull();
    expect(result.qcCodes).toContain('ENDPOINT_T0_NOT_LOADED');
  });

  it('uses the existing current resolution as the loaded-current boundary', () => {
    const result = analyzeGittPulse(makeInput({ t0CurrentA: CURRENT_RESOLUTION_A / 2 }));

    expect(result.deltaEtV).toBeNull();
    expect(result.metricValueCm2PerS).toBeNull();
    expect(result.qcCodes).toContain('ENDPOINT_T0_NOT_LOADED');
  });

  it('rejects t=0 with an incompatible current direction', () => {
    const result = analyzeGittPulse(makeInput({ t0CurrentA: -1e-6 }));

    expect(result.deltaEtV).toBeNull();
    expect(result.metricValueCm2PerS).toBeNull();
    expect(result.qcCodes).toContain('ENDPOINT_T0_DIRECTION_CONFLICT');
  });

  it('uses the existing physical-time duplicate merge for duplicate t=0 rows', () => {
    const result = analyzeGittPulse(makeInput({ t0VoltageV: 3.0, duplicateT0VoltageV: 3.2 }));

    expect(result.pulseStartVoltageV).toBeCloseTo(3.1, 12);
    expect((result as unknown as { pulseT0VoltageV: number }).pulseT0VoltageV).toBeCloseTo(3.1, 12);
  });

  it('separates onset, early polarization, and legacy first-positive drops', () => {
    const result = analyzeGittPulse(makeInput());
    const audit = result as unknown as {
      onsetObservedDropV: number;
      earlyPolarizationDropV: number;
      preRestToFirstPositiveDropV: number;
      initialObservedDropV: number;
    };

    expect(audit.preRestToFirstPositiveDropV).toBeCloseTo(
      audit.onsetObservedDropV + audit.earlyPolarizationDropV,
      12,
    );
    expect(audit.initialObservedDropV).toBeCloseTo(audit.preRestToFirstPositiveDropV, 12);
  });

  it('excludes unloaded 0 mA switching row sharing t=0 physical tick instead of averaging iR in half', () => {
    const input = makeInput({ t0VoltageV: 3.68, t0CurrentA: -1e-3, pulseTimes: [0, 10, 20] });
    // Overwrite preRest to 3.70 V and pulse rows to -1 mA so onset iR drop is 20 mV
    input.preRestRows = input.preRestRows.map((r) => ({ ...r, voltageV: 3.70, currentA: 0 }));
    input.pulseRows = [
      row({ id: 'pulse-unloaded-boundary', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 100, stepTimeS: 0, sequence: 100, voltageV: 3.70, currentA: 0 }),
      row({ id: 'pulse-loaded-0', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 100, stepTimeS: 0, sequence: 101, voltageV: 3.68, currentA: -1e-3 }),
      row({ id: 'pulse-loaded-10', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 110, stepTimeS: 10, sequence: 102, voltageV: 3.66, currentA: -1e-3 }),
      row({ id: 'pulse-loaded-20', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 120, stepTimeS: 20, sequence: 103, voltageV: 3.65, currentA: -1e-3 }),
    ];
    input.postRestRows = input.postRestRows.map((r) => ({ ...r, voltageV: 3.69, currentA: 0 }));

    const result = analyzeGittPulse(input);
    expect(result.pulseStartVoltageV).toBeCloseTo(3.68, 12);
    expect(result.onsetObservedDropV).toBeCloseTo(0.02, 12);
    expect(result.deltaEtV).toBeCloseTo(-0.03, 12);
    expect(result.qcCodes).toContain('ENDPOINT_T0_MIXED_UNLOADED_FILTERED');
    expect(result.primaryComparisonEligibility).toBe('included_with_warnings');
  });

  it('flags delayed first pulse sample when stepElapsedTimeTicks is null and transition has unrecorded gap', () => {
    const input = makeInput({ pulseTimes: [0, 10, 20] });
    input.pulseRows = input.pulseRows.map((r, index) => ({
      ...r,
      stepElapsedTimeTicks: null,
      elapsedTimeTicks: BigInt(102 + index * 10),
      elapsedTimeS: 102 + index * 10,
    }));
    // preRest ends at 1 s, first loaded pulse sample starts at 102 s -> 101 s gap
    const result = analyzeGittPulse(input);
    expect(result.calculationState).toBe('computed');
    expect(result.qcCodes).toContain('ENDPOINT_T0_DELAYED_FIRST_SAMPLE');
    expect(result.primaryEndpointQcStatus).toBe('review');
  });

  it('filters unloaded t=0 switching row even when its stepElapsedTimeTicks is null alongside loaded 0n row, and flags 0.10 s delayed CEX start', () => {
    const input = makeInput({ pulseTimes: [0, 10, 20] });
    input.preRestRows = input.preRestRows.map((r) => ({ ...r, voltageV: 3.7, currentA: 0 }));
    input.pulseRows = [
      row({ id: 'pulse-unloaded-null', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 100, stepTimeS: 0, sequence: 100, voltageV: 3.7, currentA: 0 }),
      row({ id: 'pulse-loaded-0', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 100, stepTimeS: 0, sequence: 101, voltageV: 3.68, currentA: -1e-3 }),
      row({ id: 'pulse-loaded-10', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 110, stepTimeS: 10, sequence: 102, voltageV: 3.66, currentA: -1e-3 }),
      row({ id: 'pulse-loaded-20', stepId: 'pulse', stepType: 'discharge', absoluteTimeS: 120, stepTimeS: 20, sequence: 103, voltageV: 3.65, currentA: -1e-3 }),
    ];
    input.pulseRows[0] = { ...input.pulseRows[0], stepElapsedTimeTicks: null };
    input.postRestRows = input.postRestRows.map((r) => ({ ...r, voltageV: 3.69, currentA: 0 }));

    const mixedResult = analyzeGittPulse(input);
    expect(mixedResult.pulseStartVoltageV).toBeCloseTo(3.68, 12);
    expect(mixedResult.qcCodes).toContain('ENDPOINT_T0_MIXED_UNLOADED_FILTERED');

    // 0.10 s unrecorded gap with stepElapsedTimeTicks: null still triggers ENDPOINT_T0_DELAYED_FIRST_SAMPLE
    const subTolGapInput = makeInput({ pulseTimes: [0, 10, 20] });
    subTolGapInput.preRestRows = [
      { ...subTolGapInput.preRestRows[0], elapsedTimeTicks: 0n, timeResolutionNs: 1_000_000n, elapsedTimeS: 0 },
      { ...subTolGapInput.preRestRows[1], elapsedTimeTicks: 10_000n, timeResolutionNs: 1_000_000n, elapsedTimeS: 10 },
    ];
    subTolGapInput.pulseRows = subTolGapInput.pulseRows.map((r, idx) => ({
      ...r,
      stepElapsedTimeTicks: null,
      elapsedTimeTicks: BigInt(10_100 + idx * 10_000),
      timeResolutionNs: 1_000_000n,
      elapsedTimeS: 10.1 + idx * 10,
    }));
    subTolGapInput.postRestRows = subTolGapInput.postRestRows.map((r, idx) => ({
      ...r,
      elapsedTimeTicks: BigInt(40_100 + idx * 10_000),
      timeResolutionNs: 1_000_000n,
      elapsedTimeS: 40.1 + idx * 10,
    }));
    const delayedSmallGap = analyzeGittPulse(subTolGapInput);
    expect(delayedSmallGap.qcCodes).toContain('ENDPOINT_T0_DELAYED_FIRST_SAMPLE');
  });
});
