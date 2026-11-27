import type {
  CanonicalRowV1,
  DcrEventInputV1,
  DcrRequestedMetricV1,
} from '../contracts';
import {
  analyzeDcrEventV1,
  defaultDcrRequestedMetricsV1,
  standardSinglePulseDcrMetricsV1,
} from './analyze';
import { NANOSECONDS_PER_SECOND } from './policy';
import { recordStorageFloat32ResolutionEvidence } from '../measurementResolution';

type RowOptions = {
  id: string;
  absoluteTicks: bigint;
  stepTicks: bigint | null;
  sequence: bigint;
  voltageV: number;
  currentA: number;
  stepType: CanonicalRowV1['canonicalStepType'];
  stepId: string;
  resolutionNs?: bigint;
};

function row(options: RowOptions): CanonicalRowV1 {
  const resolutionNs = options.resolutionNs ?? NANOSECONDS_PER_SECOND;
  return {
    rowId: options.id,
    sourceFileId: 'source-1',
    sourceFileHash: 'a'.repeat(64),
    instrumentId: 'neware-test',
    channelId: '1',
    sourceStream: 'record',
    sourceSheet: null,
    sourceRowIndex: options.sequence,
    sourceRecordSequence: options.sequence,
    parserVersion: 'test',
    elapsedTimeTicks: options.absoluteTicks,
    stepElapsedTimeTicks: options.stepTicks,
    timeResolutionNs: resolutionNs,
    recordSequence: options.sequence,
    elapsedTimeS: Number(options.absoluteTicks * resolutionNs) / 1e9,
    voltageV: options.voltageV,
    currentA: options.currentA,
    temperatureC: null,
    vendorStepId: options.stepId,
    vendorStepType: options.stepType,
    analysisStepId: options.stepId,
    canonicalStepType: options.stepType,
    chargeCapacityAh: null,
    dischargeCapacityAh: null,
    netCapacityAh: null,
  };
}

function makeEvent(options: {
  currentA?: number;
  pulseVoltages?: number[];
  pulseOffsetsS?: number[];
  requestedMetrics?: DcrRequestedMetricV1[];
  latencyKnown?: boolean;
  expectedPulseDurationS?: number | null;
  currentResolutionA?: number | null;
  protocolRole?: DcrEventInputV1['protocolRole'];
} = {}): DcrEventInputV1 {
  const currentA = options.currentA ?? 0.1;
  const pulseOffsetsS = options.pulseOffsetsS ?? [0, 5, 10, 30];
  const defaultVoltages = currentA > 0 ? [3.01, 3.05, 3.06, 3.07] : [2.99, 2.95, 2.94, 2.93];
  const pulseVoltages = options.pulseVoltages ?? defaultVoltages.slice(0, pulseOffsetsS.length);
  const pulseType = currentA > 0 ? 'charge' : 'discharge';

  const preRestRows = [-60, -45, -30, -15, 0].map((offset, index) =>
    row({
      id: `rest-${index}`,
      absoluteTicks: BigInt(100 + offset),
      stepTicks: BigInt(60 + offset),
      sequence: BigInt(index),
      voltageV: 3,
      currentA: 0,
      stepType: 'rest',
      stepId: 'rest-1',
    }),
  );
  const pulseRows = pulseOffsetsS.map((offset, index) =>
    row({
      id: `pulse-${index}`,
      absoluteTicks: BigInt(100 + offset),
      stepTicks: BigInt(offset),
      sequence: BigInt(100 + index),
      voltageV: pulseVoltages[index],
      currentA,
      stepType: pulseType,
      stepId: 'pulse-1',
    }),
  );

  return {
    eventId: 'event-1',
    preRestRows,
    pulseRows,
    protocolRole: options.protocolRole ?? 'dcr_pulse',
    config: {
      qcPolicyId: 'DCR_QC_POLICY_1_0_0',
      currentResolutionA: options.currentResolutionA === undefined ? 1e-6 : options.currentResolutionA,
      voltageResolutionV: 1e-6,
      requestedMetrics: options.requestedMetrics ?? defaultDcrRequestedMetricsV1(),
      transitionLatencyKnown: options.latencyKnown ?? true,
      transitionTimeBasis: 'step_boundary_tick',
      expectedPulseDurationS: options.expectedPulseDurationS === undefined ? 30 : options.expectedPulseDurationS,
    },
  };
}

describe('DCR_REST_TO_PULSE_EXACT_TICK V1', () => {
  it('computes signed positive resistance for Rest -> charge and keeps the duplicate boundary rows distinct', () => {
    const event = makeEvent();
    const results = analyzeDcrEventV1(event);
    expect(results).toHaveLength(4);

    const first = results[0];
    expect(first.requestedMetric).toBe('DCR_first_sample');
    expect(first.baselineRowId).toBe('rest-4');
    expect(first.targetRowIds).toEqual(['pulse-0']);
    expect(first.actualElapsedFromTransitionS).toBe(0);
    expect(first.deltaCurrentA).toBeCloseTo(0.1, 15);
    expect(first.deltaVoltageV).toBeCloseTo(0.01, 15);
    expect(first.resistanceOhm).toBeCloseTo(0.1, 12);
    expect(first.qcStatus).toBe('valid');
    expect(first.baselineWindowMedianV).toBe(3);
    expect(first.baselineLastPointMinusWindowMedianV).toBe(0);
    expect(first.baselineFittedTransitionVoltageV).toBe(3);
    expect(first.baselineVoltageDriftMvPerMin).toBe(0);
    expect(first.currentResolutionRatio).toBeCloseTo(100_000, 8);
    expect(first.voltageSnr).toBeGreaterThan(10);
    expect(first.pulseCurrentCv).toBe(0);
    expect(first.targetCurrentDeviationFraction).toBe(0);
    expect(first.relativeResistanceUncertainty).not.toBeNull();

    expect(results[1].resistanceOhm).toBeCloseTo(0.5, 12);
    expect(results[2].resistanceOhm).toBeCloseTo(0.6, 12);
    expect(results[3].resistanceOhm).toBeCloseTo(0.7, 12);
  });

  it('computes signed positive resistance for Rest -> discharge', () => {
    const results = analyzeDcrEventV1(makeEvent({ currentA: -0.1 }));
    expect(results[0].deltaCurrentA).toBeCloseTo(-0.1, 15);
    expect(results[0].deltaVoltageV).toBeCloseTo(-0.01, 15);
    expect(results[0].resistanceOhm).toBeCloseTo(0.1, 12);
    expect(results[1].resistanceOhm).toBeCloseTo(0.5, 12);
  });

  it('computes with automatic record-storage bounds but never promotes them to valid', () => {
    const event = makeEvent({ requestedMetrics: [{ kind: 'first_sample' }] });
    const currentEvidence = recordStorageFloat32ResolutionEvidence(0.05, 'Current');
    const voltageEvidence = recordStorageFloat32ResolutionEvidence(5, 'Voltage');
    event.config.currentResolutionA = currentEvidence.value;
    event.config.voltageResolutionV = voltageEvidence.value;
    event.config.currentResolutionEvidence = currentEvidence;
    event.config.voltageResolutionEvidence = voltageEvidence;

    const [result] = analyzeDcrEventV1(event);
    expect(result.calculationState).toBe('computed');
    expect(result.resistanceOhm).toBeCloseTo(0.1, 12);
    expect(result.qcStatus).toBe('review');
    expect(result.qcCodes).toEqual(
      expect.arrayContaining([
        'current_resolution_inferred_from_record_storage',
        'voltage_resolution_inferred_from_record_storage',
      ]),
    );
  });

  it('reports a polarity-inconsistent signed result without taking an absolute value', () => {
    const [result] = analyzeDcrEventV1(
      makeEvent({ requestedMetrics: [{ kind: 'first_sample' }], pulseVoltages: [2.99, 2.95, 2.94, 2.93] }),
    );
    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('rejected');
    expect(result.resistanceOhm).toBeCloseTo(-0.1, 12);
    expect(result.diagnosticCandidateResistanceOhm).toBeCloseTo(-0.1, 12);
    expect(result.qcCodes).toContain('polarity_inconsistent');
  });

  it('does not replace absent 0.1 s, 1 s, or 3 s samples with a neighbour', () => {
    const requestedMetrics: DcrRequestedMetricV1[] = [
      { kind: 'exact_time', offsetTicks: 1n, offsetResolutionNs: 100_000_000n, label: 'DCR_0.1s' },
      { kind: 'exact_time', offsetTicks: 1n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_1s' },
      { kind: 'exact_time', offsetTicks: 3n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_3s' },
    ];
    const results = analyzeDcrEventV1(makeEvent({ requestedMetrics }));
    for (const result of results) {
      expect(result.calculationState).toBe('not_computable');
      expect(result.qcStatus).toBeNull();
      expect(result.resistanceOhm).toBeNull();
      expect(result.qcCodes).toContain('target_sample_absent');
    }
  });

  it('uses exact integer nanoseconds rather than floating-point/nearest matching', () => {
    const event = makeEvent({
      requestedMetrics: [
        { kind: 'exact_time', offsetTicks: 5n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_5s' },
      ],
    });
    event.pulseRows = event.pulseRows.map((pulseRow, index) => {
      if (index !== 1) return pulseRow;
      return row({
        id: 'pulse-near-5s',
        absoluteTicks: 104_999_999_999n,
        stepTicks: 4_999_999_999n,
        resolutionNs: 1n,
        sequence: 101n,
        voltageV: 3.05,
        currentA: 0.1,
        stepType: 'charge',
        stepId: 'pulse-1',
      });
    });
    const [result] = analyzeDcrEventV1(event);
    expect(result.calculationState).toBe('not_computable');
    expect(result.qcCodes).toContain('target_sample_absent');
  });

  it('aggregates duplicate exact ticks only within resolution and rejects conflicting duplicates', () => {
    const withinResolution = makeEvent({
      requestedMetrics: [
        { kind: 'exact_time', offsetTicks: 5n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_5s' },
      ],
    });
    withinResolution.pulseRows.push(
      row({
        id: 'pulse-5-duplicate',
        absoluteTicks: 105n,
        stepTicks: 5n,
        sequence: 999n,
        voltageV: 3.0500005,
        currentA: 0.1000005,
        stepType: 'charge',
        stepId: 'pulse-1',
      }),
    );
    const [aggregated] = analyzeDcrEventV1(withinResolution);
    expect(aggregated.calculationState).toBe('computed');
    expect(aggregated.targetRowIds).toEqual(['pulse-1', 'pulse-5-duplicate']);
    expect(aggregated.targetVoltageV).toBeCloseTo(3.05000025, 12);

    const conflicting = makeEvent({
      requestedMetrics: [
        { kind: 'exact_time', offsetTicks: 5n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_5s' },
      ],
    });
    conflicting.pulseRows.push(
      row({
        id: 'pulse-5-conflict',
        absoluteTicks: 105n,
        stepTicks: 5n,
        sequence: 999n,
        voltageV: 3.06,
        currentA: 0.1,
        stepType: 'charge',
        stepId: 'pulse-1',
      }),
    );
    const [rejected] = analyzeDcrEventV1(conflicting);
    expect(rejected.calculationState).toBe('not_computable');
    expect(rejected.qcStatus).toBe('rejected');
    expect(rejected.qcCodes).toContain('duplicate_target_tick_conflict');
  });

  it('marks results before a truncated end for review and later targets not computable', () => {
    const results = analyzeDcrEventV1(
      makeEvent({
        pulseOffsetsS: [0, 5, 10, 20],
        pulseVoltages: [3.01, 3.05, 3.06, 3.065],
        expectedPulseDurationS: 30,
      }),
    );
    expect(results[0].calculationState).toBe('computed');
    expect(results[0].qcStatus).toBe('review');
    expect(results[0].qcCodes).toContain('pulse_truncated_after_target');
    expect(results[1].qcStatus).toBe('review');

    const thirtySeconds = results[3];
    expect(thirtySeconds.calculationState).toBe('not_computable');
    expect(thirtySeconds.qcStatus).toBeNull();
    expect(thirtySeconds.qcCodes).toEqual(expect.arrayContaining(['target_sample_absent', 'pulse_truncated_before_target']));
  });

  it('reports the direct ratio while diagnosing inadequate delta-current resolution', () => {
    const [result] = analyzeDcrEventV1(
      makeEvent({ requestedMetrics: [{ kind: 'first_sample' }], currentResolutionA: 0.01 }),
    );
    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('rejected');
    expect(result.resistanceOhm).toBeCloseTo(0.1, 12);
    expect(result.diagnosticCandidateResistanceOhm).toBeCloseTo(0.1, 12);
    expect(result.qcCodes).toContain('delta_current_below_resolution_requirement');
  });

  it('diagnoses an anomalous last baseline point without silently replacing it by the window median', () => {
    const event = makeEvent({
      requestedMetrics: [{ kind: 'first_sample' }],
      pulseVoltages: [3.03, 3.05, 3.06, 3.07],
    });
    event.preRestRows[event.preRestRows.length - 1] = {
      ...event.preRestRows[event.preRestRows.length - 1],
      voltageV: 3.02,
    };
    const [result] = analyzeDcrEventV1(event);
    expect(result.baselineVoltageV).toBe(3.02);
    expect(result.baselineWindowMedianV).toBe(3);
    expect(result.baselineLastPointMinusWindowMedianV).toBeCloseTo(0.02, 15);
    expect(result.diagnosticCandidateResistanceOhm).toBeCloseTo(0.1, 12);
    expect(result.resistanceOhm).toBeCloseTo(0.1, 12);
    expect(result.qcCodes).toContain('baseline_last_point_deviation');
  });

  it('reports the direct ratio while diagnosing unstable pulse current', () => {
    const event = makeEvent({ requestedMetrics: [{ kind: 'first_sample' }] });
    event.pulseRows = event.pulseRows.map((pulseRow, index) => ({
      ...pulseRow,
      currentA: [0.08, 0.1, 0.12, 0.14][index],
    }));
    const [result] = analyzeDcrEventV1(event);
    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('rejected');
    expect(result.resistanceOhm).toBeCloseTo(0.125, 12);
    expect(result.qcCodes).toContain('pulse_current_cv');
  });

  it('keeps first-sample results at review when transition latency is unknown', () => {
    const [result] = analyzeDcrEventV1(
      makeEvent({ requestedMetrics: [{ kind: 'first_sample' }], latencyKnown: false }),
    );
    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('review');
    expect(result.qcCodes).toContain('transition_latency_unknown');
  });

  it('does not emit DCR results for conditioning or unclassified steps', () => {
    expect(analyzeDcrEventV1(makeEvent({ protocolRole: 'conditioning' }))).toEqual([]);
    expect(analyzeDcrEventV1(makeEvent({ protocolRole: 'unknown' }))).toEqual([]);
  });
});

describe('DCR_TWO_CURRENT_TERMINAL V1', () => {
  it('uses the terminal voltage of the small- and large-current discharge stages', () => {
    const event: DcrEventInputV1 = {
      eventId: 'paper-event-1',
      preRestRows: [],
      pulseRows: [],
      smallDischargeRows: [
        row({ id: 'small-1', absoluteTicks: 200n, stepTicks: 0n, sequence: 200n, voltageV: 3.0, currentA: -0.1, stepType: 'discharge', stepId: 'small' }),
        row({ id: 'small-2', absoluteTicks: 210n, stepTicks: 10n, sequence: 201n, voltageV: 2.98, currentA: -0.1, stepType: 'discharge', stepId: 'small' }),
        row({ id: 'small-3', absoluteTicks: 220n, stepTicks: 20n, sequence: 202n, voltageV: 2.95, currentA: -0.1, stepType: 'discharge', stepId: 'small' }),
      ],
      largeDischargeRows: [
        row({ id: 'large-1', absoluteTicks: 260n, stepTicks: 0n, sequence: 260n, voltageV: 2.8, currentA: -0.5, stepType: 'discharge', stepId: 'large' }),
        row({ id: 'large-2', absoluteTicks: 270n, stepTicks: 10n, sequence: 261n, voltageV: 2.7, currentA: -0.5, stepType: 'discharge', stepId: 'large' }),
        row({ id: 'large-3', absoluteTicks: 280n, stepTicks: 20n, sequence: 262n, voltageV: 2.6, currentA: -0.5, stepType: 'discharge', stepId: 'large' }),
      ],
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [{ kind: 'two_current_terminal', label: 'DCR_terminal' }],
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
        calculationMethod: 'two_current_terminal_v1',
      },
    };

    const [result] = analyzeDcrEventV1(event);
    expect(result.calculationState).toBe('computed');
    expect(result.qcStatus).toBe('valid');
    expect(result.requestedMetric).toBe('DCR_terminal');
    expect(result.smallTerminalRowId).toBe('small-3');
    expect(result.largeTerminalRowId).toBe('large-3');
    expect(result.smallTerminalVoltageV).toBe(2.95);
    expect(result.largeTerminalVoltageV).toBe(2.6);
    expect(result.smallCurrentA).toBe(-0.1);
    expect(result.largeCurrentA).toBe(-0.5);
    expect(result.deltaVoltageV).toBeCloseTo(0.35, 12);
    expect(result.deltaCurrentA).toBeCloseTo(0.4, 12);
    expect(result.resistanceOhm).toBeCloseTo(0.875, 12);
  });

  it('orders terminal rows by physical time when tick resolutions differ', () => {
    const event: DcrEventInputV1 = {
      eventId: 'paper-event-resolution',
      preRestRows: [],
      pulseRows: [],
      smallDischargeRows: [
        row({ id: 'small-1', absoluteTicks: 1_000n, stepTicks: 0n, sequence: 1n, resolutionNs: 1_000_000n, voltageV: 3.0, currentA: -0.1, stepType: 'discharge', stepId: 'small' }),
        row({ id: 'small-2', absoluteTicks: 2n, stepTicks: 1n, sequence: 2n, resolutionNs: 1_000_000_000n, voltageV: 2.9, currentA: -0.1, stepType: 'discharge', stepId: 'small' }),
      ],
      largeDischargeRows: [
        row({ id: 'large-1', absoluteTicks: 1_000n, stepTicks: 0n, sequence: 3n, resolutionNs: 1_000_000n, voltageV: 2.8, currentA: -0.5, stepType: 'discharge', stepId: 'large' }),
        row({ id: 'large-2', absoluteTicks: 2n, stepTicks: 1n, sequence: 4n, resolutionNs: 1_000_000_000n, voltageV: 2.7, currentA: -0.5, stepType: 'discharge', stepId: 'large' }),
      ],
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [{ kind: 'two_current_terminal', label: 'DCR_terminal' }],
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
        calculationMethod: 'two_current_terminal_v1',
      },
    };

    const [result] = analyzeDcrEventV1(event);
    expect(result.smallTerminalRowId).toBe('small-2');
    expect(result.largeTerminalRowId).toBe('large-2');
    expect(result.resistanceOhm).toBeCloseTo(0.5, 12);
  });

  it('rejects an invalid terminal record instead of silently using an earlier row', () => {
    const event: DcrEventInputV1 = {
      eventId: 'paper-event-invalid-terminal',
      preRestRows: [],
      pulseRows: [],
      smallDischargeRows: [
        row({ id: 'small-valid', absoluteTicks: 1n, stepTicks: 0n, sequence: 1n, voltageV: 3.0, currentA: -0.1, stepType: 'discharge', stepId: 'small' }),
        row({ id: 'small-invalid-terminal', absoluteTicks: 2n, stepTicks: 1n, sequence: 2n, voltageV: Number.NaN, currentA: -0.1, stepType: 'discharge', stepId: 'small' }),
      ],
      largeDischargeRows: [
        row({ id: 'large-terminal', absoluteTicks: 2n, stepTicks: 1n, sequence: 3n, voltageV: 2.5, currentA: -0.5, stepType: 'discharge', stepId: 'large' }),
      ],
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [{ kind: 'two_current_terminal', label: 'DCR_terminal' }],
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
        calculationMethod: 'two_current_terminal_v1',
      },
    };

    const [result] = analyzeDcrEventV1(event);
    expect(result.calculationState).toBe('not_computable');
    expect(result.resistanceOhm).toBeNull();
    expect(result.qcCodes).toContain('small_current_terminal_invalid');
  });

  it('does not reinterpret legacy timepoint metrics as terminal-voltage DCR', () => {
    const event = makeEvent({ requestedMetrics: [{ kind: 'first_sample' }] });
    event.smallDischargeRows = [row({ id: 'small', absoluteTicks: 1n, stepTicks: 0n, sequence: 1n, voltageV: 3, currentA: -0.1, stepType: 'discharge', stepId: 'small' })];
    event.largeDischargeRows = [row({ id: 'large', absoluteTicks: 2n, stepTicks: 0n, sequence: 2n, voltageV: 2.8, currentA: -0.5, stepType: 'discharge', stepId: 'large' })];
    event.config.calculationMethod = 'two_current_terminal_v1';

    expect(analyzeDcrEventV1(event)).toEqual([]);
  });
});


describe('DCR tolerance matching, pulse_terminal, metadata passthrough, and charge differential', () => {
  it('provides standardSinglePulseDcrMetricsV1 and matches jittered ticks within toleranceNs', () => {
    const metrics = standardSinglePulseDcrMetricsV1(250_000_000n);
    expect(metrics.map((m) => (m.kind === 'first_sample' ? 'DCR_first_sample' : m.label))).toEqual([
      'DCR_first_sample',
      'DCR_1s',
      'DCR_2s',
      'DCR_5s',
      'DCR_10s',
      'DCR_18s',
      'DCR_30s',
      'DCR_pulse_end',
    ]);

    const msNs = 1_000_000n;
    const preRestRows = [-60_000, -30_000, 0].map((offsetMs, index) =>
      row({
        id: `rest-j-${index}`,
        absoluteTicks: BigInt(100_000 + offsetMs),
        stepTicks: BigInt(60_000 + offsetMs),
        sequence: BigInt(index + 1),
        voltageV: 3.7,
        currentA: 0,
        stepType: 'rest',
        stepId: 'rest-j',
        resolutionNs: msNs,
      }),
    );
    const pulseOffsetsMs = [0, 997, 2003, 4998, 10002, 17997, 29998, 30005];
    const pulseRows = pulseOffsetsMs.map((offsetMs, index) =>
      row({
        id: `pulse-j-${index}`,
        absoluteTicks: BigInt(100_000 + offsetMs),
        stepTicks: BigInt(offsetMs),
        sequence: BigInt(100 + index),
        voltageV: 3.7 - 0.1 * (0.02 + index * 0.005),
        currentA: -0.1,
        stepType: 'discharge',
        stepId: 'pulse-j',
        resolutionNs: msNs,
      }),
    );

    const results = analyzeDcrEventV1({
      eventId: 'jitter-dcr',
      preRestRows,
      pulseRows,
      protocolRole: 'dcr_pulse',
      pulsePolarity: 'discharge',
      ocvBaselineV: 3.702,
      eventTimeS: 100,
      socPrePulsePct: 60,
      temperatureC: 25,
      earlyCutoffTerminated: false,
      hppcPairId: 'pair-60',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: metrics,
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
      },
    });

    expect(results).toHaveLength(8);
    expect(results[1].requestedMetric).toBe('DCR_1s');
    expect(results[1].actualElapsedFromTransitionS).toBeCloseTo(0.997, 9);
    expect(results[1].resistanceOhm).toBeCloseTo(0.025, 12);
    expect(results[7].requestedMetric).toBe('DCR_pulse_end');
    expect(results[7].actualElapsedFromTransitionS).toBeCloseTo(30.005, 9);
    expect(results[7].resistanceOhm).toBeCloseTo(0.055, 12);
    expect(results[7].pulsePolarity).toBe('discharge');
    expect(results[7].ocvBaselineV).toBe(3.702);
    expect(results[7].socPrePulsePct).toBe(60);
    expect(results[7].hppcPairId).toBe('pair-60');
  });

  it('breaks tolerance ties in favor of the earlier sample and enforces strict equality when toleranceNs is omitted or <= 0', () => {
    const msNs = 1_000_000n;
    const preRestRows = [-60_000, -30_000, 0].map((offsetMs, index) =>
      row({
        id: `rest-t-${index}`,
        absoluteTicks: BigInt(100_000 + offsetMs),
        stepTicks: BigInt(60_000 + offsetMs),
        sequence: BigInt(index + 1),
        voltageV: 3.0,
        currentA: 0,
        stepType: 'rest',
        stepId: 'rest-t',
        resolutionNs: msNs,
      }),
    );
    const pulseRows = [
      row({
        id: 'p-early',
        absoluteTicks: 100_995n,
        stepTicks: 995n,
        sequence: 10n,
        voltageV: 2.95,
        currentA: -0.1,
        stepType: 'discharge',
        stepId: 'pulse-t',
        resolutionNs: msNs,
      }),
      row({
        id: 'p-late',
        absoluteTicks: 101_005n,
        stepTicks: 1005n,
        sequence: 11n,
        voltageV: 2.9,
        currentA: -0.1,
        stepType: 'discharge',
        stepId: 'pulse-t',
        resolutionNs: msNs,
      }),
    ];

    const [tieResult, zeroTolResult, strictResult] = analyzeDcrEventV1({
      eventId: 'tie-dcr',
      preRestRows,
      pulseRows,
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [
          { kind: 'exact_time', offsetTicks: 1n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_1s_tol', toleranceNs: 10_000_000n },
          { kind: 'exact_time', offsetTicks: 1n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_1s_zero', toleranceNs: 0n },
          { kind: 'exact_time', offsetTicks: 1n, offsetResolutionNs: NANOSECONDS_PER_SECOND, label: 'DCR_1s_strict' },
        ],
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
      },
    });

    expect(tieResult.calculationState).toBe('computed');
    expect(tieResult.targetRowIds).toEqual(['p-early']);
    expect(tieResult.resistanceOhm).toBeCloseTo(0.5, 12);
    expect(zeroTolResult.calculationState).toBe('not_computable');
    expect(strictResult.calculationState).toBe('not_computable');
  });

  it('supports charge-pair two-current differential DCR only when allowChargeDifferential is true', () => {
    const chargeEvent: DcrEventInputV1 = {
      eventId: 'charge-diff',
      preRestRows: [],
      pulseRows: [],
      smallDischargeRows: [
        row({ id: 'cs-1', absoluteTicks: 10n, stepTicks: 0n, sequence: 1n, voltageV: 3.10, currentA: 0.2, stepType: 'charge', stepId: 'cs' }),
        row({ id: 'cs-2', absoluteTicks: 20n, stepTicks: 10n, sequence: 2n, voltageV: 3.12, currentA: 0.2, stepType: 'charge', stepId: 'cs' }),
      ],
      largeDischargeRows: [
        row({ id: 'cl-1', absoluteTicks: 30n, stepTicks: 0n, sequence: 3n, voltageV: 3.25, currentA: 0.8, stepType: 'charge', stepId: 'cl' }),
        row({ id: 'cl-2', absoluteTicks: 40n, stepTicks: 10n, sequence: 4n, voltageV: 3.30, currentA: 0.8, stepType: 'charge', stepId: 'cl' }),
      ],
      protocolRole: 'dcr_pulse',
      pulsePolarity: 'charge',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [{ kind: 'two_current_terminal', label: 'DCR_terminal' }],
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
        calculationMethod: 'two_current_terminal_v1',
      },
    };

    const [defaultRejected] = analyzeDcrEventV1(chargeEvent);
    expect(defaultRejected.calculationState).toBe('not_computable');
    expect(defaultRejected.qcCodes).toContain('small_current_step_type_invalid');

    chargeEvent.config.allowChargeDifferential = true;
    const [chargeComputed] = analyzeDcrEventV1(chargeEvent);
    expect(chargeComputed.calculationState).toBe('computed');
    expect(chargeComputed.qcStatus).toBe('valid');
    expect(chargeComputed.pulsePolarity).toBe('charge');
    expect(chargeComputed.resistanceOhm).toBeCloseTo(0.3, 12);

    const mixedEvent: DcrEventInputV1 = {
      ...chargeEvent,
      largeDischargeRows: [
        row({ id: 'dl-1', absoluteTicks: 30n, stepTicks: 0n, sequence: 3n, voltageV: 2.8, currentA: -0.8, stepType: 'discharge', stepId: 'dl' }),
      ],
    };
    const [mixedRejected] = analyzeDcrEventV1(mixedEvent);
    expect(mixedRejected.calculationState).toBe('not_computable');
    expect(mixedRejected.qcCodes).toContain('differential_polarity_mismatch');
  });

  it('withholds DCR_10s via early-cutoff exact-time gate when pulse truncates at 9.8s even within 250ms tolerance', () => {
    const msNs = 1_000_000n;
    const preRestRows = [-60_000, -30_000, 0].map((offsetMs, index) =>
      row({
        id: `rest-ec-${index}`,
        absoluteTicks: BigInt(100_000 + offsetMs),
        stepTicks: BigInt(60_000 + offsetMs),
        sequence: BigInt(index + 1),
        voltageV: 3.6,
        currentA: 0,
        stepType: 'rest',
        stepId: 'rest-ec',
        resolutionNs: msNs,
      }),
    );
    const pulseRows = [0, 5_000, 9_800].map((offsetMs, index) =>
      row({
        id: `pulse-ec-${index}`,
        absoluteTicks: BigInt(100_000 + offsetMs),
        stepTicks: BigInt(offsetMs),
        sequence: BigInt(100 + index),
        voltageV: [3.5, 3.4, 2.501][index],
        currentA: -0.5,
        stepType: 'discharge',
        stepId: 'pulse-ec',
        resolutionNs: msNs,
      }),
    );

    const results = analyzeDcrEventV1({
      eventId: 'early-cutoff-9800ms',
      preRestRows,
      pulseRows,
      protocolRole: 'dcr_pulse',
      earlyCutoffTerminated: true,
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: standardSinglePulseDcrMetricsV1(250_000_000n),
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: 10,
      },
    });

    const dcr5s = results.find((r) => r.requestedMetric === 'DCR_5s');
    expect(dcr5s?.calculationState).toBe('computed');
    expect(dcr5s?.qcCodes).toContain('pulse_truncated_after_target');

    const dcr10s = results.find((r) => r.requestedMetric === 'DCR_10s');
    expect(dcr10s?.calculationState).toBe('not_computable');
    expect(dcr10s?.resistanceOhm).toBeNull();
    expect(dcr10s?.qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'pulse_truncated_before_target']),
    );

    // Also gate when expectedPulseDurationS is 30s and pulse stops at 9.8s even without explicit flag
    const implicitTruncated = analyzeDcrEventV1({
      eventId: 'implicit-truncated-9800ms',
      preRestRows,
      pulseRows,
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: standardSinglePulseDcrMetricsV1(250_000_000n),
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: 30,
      },
    });
    const dcr10sImplicit = implicitTruncated.find((r) => r.requestedMetric === 'DCR_10s');
    expect(dcr10sImplicit?.calculationState).toBe('not_computable');
    expect(dcr10sImplicit?.qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'pulse_truncated_before_target']),
    );
  });

  it('withholds exact-time metrics when transitionLatencyKnown is false and pre-rest to first-pulse gap exceeds toleranceNs', () => {
    const preRestRows = [-60, -30, 0].map((offset, index) =>
      row({
        id: `rest-lat-${index}`,
        absoluteTicks: BigInt(100 + offset),
        stepTicks: BigInt(60 + offset),
        sequence: BigInt(index + 1),
        voltageV: 3.6,
        currentA: 0,
        stepType: 'rest',
        stepId: 'rest-lat',
      }),
    );
    const pulseRows = [1, 5, 10].map((offset, index) =>
      row({
        id: `pulse-lat-${index}`,
        absoluteTicks: BigInt(100 + offset),
        stepTicks: null,
        sequence: BigInt(100 + index),
        voltageV: [3.5, 3.45, 3.4][index],
        currentA: -0.5,
        stepType: 'discharge',
        stepId: 'pulse-lat',
      }),
    );

    const results = analyzeDcrEventV1({
      eventId: 'unknown-latency-gap',
      preRestRows,
      pulseRows,
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [
          { kind: 'first_sample' },
          {
            kind: 'exact_time',
            offsetTicks: 1n,
            offsetResolutionNs: NANOSECONDS_PER_SECOND,
            toleranceNs: 250_000_000n,
            label: 'DCR_1s',
          },
        ],
        transitionLatencyKnown: false,
        transitionTimeBasis: 'first_post_record',
        expectedPulseDurationS: 10,
      },
    });

    expect(results[0].calculationState).toBe('computed');
    expect(results[0].qcCodes).toContain('transition_latency_unknown');
    expect(results[1].calculationState).toBe('not_computable');
    expect(results[1].resistanceOhm).toBeNull();
    expect(results[1].qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'transition_latency_exceeds_tolerance']),
    );
  });

  it('withholds DCR_1s when transition latency (0.20s) + target offset (0.20s) worst-case error (0.40s) exceeds 0.25s tolerance', () => {
    const msNs = 1_000_000n;
    const preRestRows = [0, 10_000].map((tMs, index) =>
      row({
        id: `rest-wc-${index}`,
        absoluteTicks: BigInt(tMs),
        stepTicks: BigInt(tMs),
        sequence: BigInt(index + 1),
        voltageV: 3.7,
        currentA: 0,
        stepType: 'rest',
        stepId: 'rest-wc',
        resolutionNs: msNs,
      }),
    );
    const pulseRows = [
      row({
        id: 'pulse-wc-0',
        absoluteTicks: 10_200n,
        stepTicks: null,
        sequence: 10n,
        voltageV: 3.65,
        currentA: -0.1,
        stepType: 'discharge',
        stepId: 'pulse-wc',
        resolutionNs: msNs,
      }),
      row({
        id: 'pulse-wc-14',
        absoluteTicks: 11_400n,
        stepTicks: null,
        sequence: 11n,
        voltageV: 3.50,
        currentA: -0.1,
        stepType: 'discharge',
        stepId: 'pulse-wc',
        resolutionNs: msNs,
      }),
    ];
    const results = analyzeDcrEventV1({
      eventId: 'worst-case-latency-plus-offset',
      preRestRows,
      pulseRows,
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [
          {
            kind: 'exact_time',
            offsetTicks: 1n,
            offsetResolutionNs: NANOSECONDS_PER_SECOND,
            toleranceNs: 250_000_000n,
            label: 'DCR_1s',
          },
        ],
        transitionLatencyKnown: false,
        transitionTimeBasis: 'first_post_record',
        expectedPulseDurationS: null,
      },
    });
    expect(results[0].calculationState).toBe('not_computable');
    expect(results[0].resistanceOhm).toBeNull();
    expect(results[0].qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'transition_latency_exceeds_tolerance']),
    );
  });

  it('selects an admissible 11.05s sample within tolerance on both transition bounds even when a 11.27s sample fails worst-case latency', () => {
    const msNs = 1_000_000n;
    const preRestRows = [0, 10_000].map((tMs, index) =>
      row({
        id: `rest-adm-${index}`,
        absoluteTicks: BigInt(tMs),
        stepTicks: BigInt(tMs),
        sequence: BigInt(index + 1),
        voltageV: 3.7,
        currentA: 0,
        stepType: 'rest',
        stepId: 'rest-adm',
        resolutionNs: msNs,
      }),
    );
    const pulseRows = [
      row({ id: 'pulse-adm-0', absoluteTicks: 10_200n, stepTicks: null, sequence: 10n, voltageV: 3.65, currentA: -0.1, stepType: 'discharge', stepId: 'pulse-adm', resolutionNs: msNs }),
      row({ id: 'pulse-adm-1105', absoluteTicks: 11_050n, stepTicks: null, sequence: 11n, voltageV: 3.60, currentA: -0.1, stepType: 'discharge', stepId: 'pulse-adm', resolutionNs: msNs }),
      row({ id: 'pulse-adm-1127', absoluteTicks: 11_270n, stepTicks: null, sequence: 12n, voltageV: 3.55, currentA: -0.1, stepType: 'discharge', stepId: 'pulse-adm', resolutionNs: msNs }),
    ];
    const [result] = analyzeDcrEventV1({
      eventId: 'admissible-sample-1105',
      preRestRows,
      pulseRows,
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [
          { kind: 'exact_time', offsetTicks: 1n, offsetResolutionNs: NANOSECONDS_PER_SECOND, toleranceNs: 250_000_000n, label: 'DCR_1s' },
        ],
        transitionLatencyKnown: false,
        transitionTimeBasis: 'first_post_record',
        expectedPulseDurationS: null,
      },
    });
    expect(result.calculationState).toBe('computed');
    expect(result.targetRowIds).toEqual(['pulse-adm-1105']);
    expect(result.resistanceOhm).toBeCloseTo(1.0, 12);
  });

  it('allows gap in (tol, 2*tol] when a midpoint sample satisfies tolerance on both transition bounds, and rejects when absent', () => {
    const msNs = 1_000_000n;
    const preRestRows = [0, 10_000].map((tMs, index) =>
      row({
        id: `rest-mid-${index}`,
        absoluteTicks: BigInt(tMs),
        stepTicks: BigInt(tMs),
        sequence: BigInt(index + 1),
        voltageV: 3.7,
        currentA: 0,
        stepType: 'rest',
        stepId: 'rest-mid',
        resolutionNs: msNs,
      }),
    );
    const makePulse = (targetMs: number) => [
      row({
        id: 'pulse-mid-0',
        absoluteTicks: 10_400n,
        stepTicks: null,
        sequence: 10n,
        voltageV: 3.65,
        currentA: -0.1,
        stepType: 'discharge',
        stepId: 'pulse-mid',
        resolutionNs: msNs,
      }),
      row({
        id: `pulse-mid-${targetMs}`,
        absoluteTicks: BigInt(targetMs),
        stepTicks: null,
        sequence: 11n,
        voltageV: 3.6,
        currentA: -0.1,
        stepType: 'discharge',
        stepId: 'pulse-mid',
        resolutionNs: msNs,
      }),
    ];
    const baseConfig = {
      qcPolicyId: 'DCR_QC_POLICY_1_0_0' as const,
      currentResolutionA: 1e-6,
      voltageResolutionV: 1e-6,
      requestedMetrics: [
        {
          kind: 'exact_time' as const,
          offsetTicks: 1n,
          offsetResolutionNs: NANOSECONDS_PER_SECOND,
          toleranceNs: 250_000_000n,
          label: 'DCR_1s',
        },
      ],
      transitionLatencyKnown: false,
      transitionTimeBasis: 'first_post_record' as const,
      expectedPulseDurationS: null,
    };

    const [admissible] = analyzeDcrEventV1({
      eventId: 'gap-mid-admissible',
      preRestRows,
      pulseRows: makePulse(11_200),
      protocolRole: 'dcr_pulse',
      config: baseConfig,
    });
    expect(admissible.calculationState).toBe('computed');
    expect(admissible.targetRowIds).toEqual(['pulse-mid-11200']);
    expect(admissible.resistanceOhm).toBeCloseTo(1.0, 12);

    const [absent] = analyzeDcrEventV1({
      eventId: 'gap-mid-absent',
      preRestRows,
      pulseRows: makePulse(11_400),
      protocolRole: 'dcr_pulse',
      config: baseConfig,
    });
    expect(absent.calculationState).toBe('not_computable');
    expect(absent.resistanceOhm).toBeNull();
    expect(absent.qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'transition_latency_exceeds_tolerance']),
    );
  });
});
