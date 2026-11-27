import { describe, expect, it } from 'vitest';

import type { CanonicalRowV1, DcrMetricResultV1 } from '../../science/contracts';
import { analyzeDcrEventV1 } from '../../science/dcr/analyze';
import { buildAuditExportRows } from '../../app/exportRows';
import {
  buildDcrBatchWorkbenchViewModelV1,
  filterDcrBatchEventsV1,
  type DcrBatchDatasetInputV1,
} from './batchWorkbench';

type ResultOptions = {
  eventId: string;
  metric: 'DCR_first_sample' | 'DCR_5s' | 'DCR_10s' | 'DCR_30s';
  calculationState?: DcrMetricResultV1['calculationState'];
  qcStatus?: DcrMetricResultV1['qcStatus'];
  resistanceOhm?: number | null;
  candidateOhm?: number | null;
  qcCodes?: string[];
  protocolRole?: DcrMetricResultV1['protocolRole'];
};

function result(options: ResultOptions): DcrMetricResultV1 {
  const requestedOffsetS =
    options.metric === 'DCR_first_sample' ? null : Number(options.metric.slice(4, -1));
  const reportedResistanceOhm = options.resistanceOhm === undefined ? 1 : options.resistanceOhm;
  const auditCandidateResistanceOhm =
    options.candidateOhm === undefined ? reportedResistanceOhm : options.candidateOhm;
  return {
    eventId: options.eventId,
    protocolRole: options.protocolRole ?? 'dcr_pulse',
    requestedMetric: options.metric,
    requestedOffsetS,
    actualElapsedFromTransitionS: requestedOffsetS ?? 0,
    transitionLatencyKnown: options.metric !== 'DCR_first_sample',
    transitionTimeBasis: 'step_boundary_tick',
    baselineRowId: `baseline-${options.eventId}`,
    targetRowIds: [`target-${options.eventId}-${options.metric}`],
    baselineVoltageV: 3,
    baselineCurrentA: 0,
    targetVoltageV: 3.1,
    targetCurrentA: 0.1,
    deltaVoltageV: 0.1,
    deltaCurrentA: 0.1,
    resistanceOhm: reportedResistanceOhm,
    diagnosticCandidateResistanceOhm: auditCandidateResistanceOhm,
    baselineWindowMedianV: 3,
    baselineLastPointMinusWindowMedianV: 0,
    baselineFittedTransitionVoltageV: 3,
    baselineLastPointMinusFittedV: 0,
    baselineVoltageDriftMvPerMin: 0,
    currentResolutionRatio: 1_000,
    voltageSnr: 100,
    pulseCurrentCv: 0,
    targetCurrentDeviationFraction: 0,
    relativeResistanceUncertainty: 0.01,
    calculationState: options.calculationState ?? 'computed',
    qcStatus: options.qcStatus ?? 'valid',
    qcCodes: options.qcCodes ?? [],
    qcFindings: [],
  };
}

function input(
  id: string,
  sourceFileHash: string,
  dcrResults: DcrMetricResultV1[],
): DcrBatchDatasetInputV1 {
  return {
    dataset: {
      id,
      fileName: `${id}.ndax`,
      fileSize: 100,
      importedAtIso: '2026-07-18T00:00:00.000Z',
      canonical: {
        sourceFileHash,
        canonicalDatasetHash: `canonical-${id}`,
        normalizationReceiptHash: `receipt-${id}`,
        metadata: {
          approvalState: 'provisional',
        },
      } as DcrBatchDatasetInputV1['dataset']['canonical'],
    },
    analysis: {
      dcrResults,
      configHash: `config-${id}`,
      analysisInputHash: `input-${id}`,
      resultHash: `result-${id}`,
      classification: {
        vendorProfileId: 'neware-bts8-dcr-30s-v1',
        approvalState: 'provisional',
        analysisKind: 'dcr',
        independentQualificationState: 'independent-qualified',
        independentQualificationReceiptId: 'receipt-id',
        independentQualificationReceiptHash: 'receipt-hash',
      },
      versions: {
        algorithmId: 'DCR_REST_TO_PULSE_EXACT_TICK',
        algorithmVersion: '1.0.0',
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
      },
    } as DcrBatchDatasetInputV1['analysis'],
  };
}

const standardMetrics = [
  'DCR_first_sample',
  'DCR_5s',
  'DCR_10s',
  'DCR_30s',
] as const;

describe('DCR batch workbench view model', () => {
  it('groups standard points by event and keeps valid, review, and missing states distinct', () => {
    const firstEvent = standardMetrics.map((metric) => result({ eventId: 'event-1', metric }));
    const secondEvent = [
      result({ eventId: 'event-2', metric: 'DCR_first_sample', qcStatus: 'review', resistanceOhm: 0.2, qcCodes: ['transition_latency_unknown'] }),
      result({ eventId: 'event-2', metric: 'DCR_5s', calculationState: 'not_computable', qcStatus: null, resistanceOhm: null, candidateOhm: 0.5, qcCodes: ['target_sample_absent'] }),
      result({ eventId: 'event-2', metric: 'DCR_10s', qcStatus: 'rejected', resistanceOhm: 0.6, candidateOhm: 0.6, qcCodes: ['polarity_inconsistent'] }),
    ];

    const model = buildDcrBatchWorkbenchViewModelV1([
      input('dataset-a', 'a'.repeat(64), [...firstEvent, ...secondEvent]),
    ]);

    expect(model.counts).toMatchObject({
      datasetCount: 1,
      eventCount: 2,
      standardPointCount: 8,
      usablePointCount: 4,
      reviewPointCount: 1,
      missingPointCount: 3,
      comparisonPointCount: 5,
      reportedPointCount: 5,
      rejectedSciencePointCount: 1,
      notComputableSciencePointCount: 1,
      absentStandardPointCount: 1,
    });

    const event = model.events[1];
    expect(event.eventKey).toBe('dataset-a\u0000event-2');
    expect(event.state).toBe('missing');
    expect(event.dataset).toMatchObject({
      sourceFileHash: 'a'.repeat(64),
      canonicalDatasetHash: 'canonical-dataset-a',
      analysisInputHash: 'input-dataset-a',
      algorithmId: 'DCR_REST_TO_PULSE_EXACT_TICK',
    });
    expect(event.points.map((point) => point.state)).toEqual(['review', 'missing', 'missing', 'missing']);
    expect(event.points[0]).toMatchObject({
      reportedResistanceOhm: 0.2,
      comparisonResistanceOhm: 0.2,
      qcStatus: 'review',
    });
    expect(event.points[1]).toMatchObject({
      reportedResistanceOhm: null,
      auditCandidateResistanceOhm: 0.5,
      calculationState: 'not_computable',
      comparisonResistanceOhm: null,
    });
    expect(event.points[2]).toMatchObject({
      reportedResistanceOhm: null,
      auditCandidateResistanceOhm: 0.6,
      qcStatus: 'rejected',
      comparisonResistanceOhm: null,
    });
    expect(event.points[3]).toMatchObject({
      scientificResult: null,
      productIssueCodes: ['standard_metric_not_returned'],
      comparisonResistanceOhm: null,
    });
  });

  it('keeps duplicate product inputs missing instead of selecting or averaging a scientific result', () => {
    const duplicate = [
      result({ eventId: 'event-1', metric: 'DCR_first_sample', resistanceOhm: 0.1 }),
      result({ eventId: 'event-1', metric: 'DCR_first_sample', resistanceOhm: 0.2 }),
    ];
    const model = buildDcrBatchWorkbenchViewModelV1([input('dataset-a', 'a'.repeat(64), duplicate)]);
    const firstPoint = model.events[0].points[0];

    expect(firstPoint).toMatchObject({
      state: 'missing',
      scientificResult: null,
      sourceResultCount: 2,
      productIssueCodes: ['duplicate_standard_metric_result'],
      reportedResistanceOhm: null,
      comparisonResistanceOhm: null,
    });
    expect(firstPoint.sourceResults).toEqual(duplicate);
    expect(model.counts.duplicateStandardPointCount).toBe(1);
  });

  it('provides filter-ready event data and cautious, protocol-scoped insights', () => {
    const valid = standardMetrics.map((metric) => result({ eventId: 'event-valid', metric }));
    const review = [
      result({ eventId: 'event-review', metric: 'DCR_first_sample', qcStatus: 'review', qcCodes: ['transition_latency_unknown'] }),
    ];
    const model = buildDcrBatchWorkbenchViewModelV1([
      input('dataset-a', 'a'.repeat(64), valid),
      input('dataset-b', 'b'.repeat(64), review),
    ]);

    expect(filterDcrBatchEventsV1(model, { eventStates: ['usable'] }).map((event) => event.eventId)).toEqual(['event-valid']);
    expect(filterDcrBatchEventsV1(model, { containsPointStates: ['review'] }).map((event) => event.eventId)).toEqual(['event-review']);
    expect(filterDcrBatchEventsV1(model, { qcCodes: ['transition_latency_unknown'] }).map((event) => event.eventId)).toEqual(['event-review']);
    expect(filterDcrBatchEventsV1(model, { datasetIds: ['dataset-a'] }).map((event) => event.eventId)).toEqual(['event-valid']);
    expect(model.filterFacets).toMatchObject({
      pointStates: { usable: 4, review: 1, missing: 3 },
      eventStates: { usable: 1, review: 0, missing: 1 },
      qcCodes: ['transition_latency_unknown'],
    });
    expect(model.insights).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'dcr_batch_scope' }),
        expect.objectContaining({ code: 'dcr_batch_provisional_profile', tone: 'caution' }),
        expect.objectContaining({ code: 'dcr_batch_review_points', tone: 'caution' }),
        expect.objectContaining({ code: 'dcr_batch_missing_points', tone: 'caution' }),
      ]),
    );
    expect(model.insights[0].message).not.toContain('本征');
  });

  it('does not create an event from conditioning results and reports an empty batch cautiously', () => {
    const conditioning = result({
      eventId: 'conditioning-event',
      metric: 'DCR_first_sample',
      protocolRole: 'conditioning',
    });
    const model = buildDcrBatchWorkbenchViewModelV1([input('dataset-a', 'a'.repeat(64), [conditioning])]);

    expect(model.events).toEqual([]);
    expect(model.datasets[0]).toMatchObject({
      sourceResultCount: 1,
      includedPulseResultCount: 0,
      excludedNonPulseResultCount: 1,
    });
    expect(model.insights).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'dcr_batch_no_events' })]));
  });

  it('projects extended single-pulse/HPPC metrics and event metadata when extended points are present', () => {
    const extendedMetrics = [
      { metric: 'DCR_first_sample', offsetS: null, ohm: 0.025 },
      { metric: 'DCR_1s', offsetS: 1, ohm: 0.028 },
      { metric: 'DCR_2s', offsetS: 2, ohm: 0.030 },
      { metric: 'DCR_5s', offsetS: 5, ohm: 0.034 },
      { metric: 'DCR_10s', offsetS: 10, ohm: 0.038 },
      { metric: 'DCR_18s', offsetS: 18, ohm: 0.041 },
      { metric: 'DCR_30s', offsetS: 30, ohm: 0.045 },
      { metric: 'DCR_pulse_end', offsetS: null, ohm: 0.045 },
    ] as const;

    const hppcResults: DcrMetricResultV1[] = extendedMetrics.map((item) => ({
      ...result({
        eventId: 'hppc-1',
        metric: 'DCR_5s',
        resistanceOhm: item.ohm,
        candidateOhm: item.ohm,
      }),
      requestedMetric: item.metric,
      requestedOffsetS: item.offsetS,
      pulsePolarity: 'discharge',
      ocvBaselineV: 3.85,
      eventTimeS: 1200,
      socPrePulsePct: 80,
      temperatureC: 25,
      earlyCutoffTerminated: false,
      hppcPairId: 'pair-0',
    }));

    const baseInput = input('dataset-hppc', 'c'.repeat(64), hppcResults);
    baseInput.analysis.classification.dcrProtocolKind = 'hppc_bidirectional';
    const model = buildDcrBatchWorkbenchViewModelV1([baseInput]);

    expect(model.events).toHaveLength(1);
    const event = model.events[0];
    expect(event.points).toHaveLength(8);
    expect(event.points.map((p) => p.key)).toEqual([
      'first_sample',
      '1s',
      '2s',
      '5s',
      '10s',
      '18s',
      '30s',
      'pulse_end',
    ]);
    expect(event).toMatchObject({
      protocolKind: 'hppc_bidirectional',
      pulsePolarity: 'discharge',
      ocvBaselineV: 3.85,
      eventTimeMin: 20,
      socPrePulsePct: 80,
      temperatureC: 25,
      earlyCutoffTerminated: false,
      hppcPairId: 'pair-0',
    });
  });

  it('leaves socPrePulsePct null for multi-event datasets without socTrajectory or calibrated socBasis, and populates SOC only when calibrated', () => {
    const makeCanonicalRow = (
      seq: number,
      rowId: string,
      stepId: string,
      vendorStepId: string,
      stepType: 'rest' | 'discharge',
      elapsedS: number,
      stepElapsedS: number,
      voltageV: number,
      currentA: number,
      dischargeCapacityAh: number,
    ) => ({
      sourceFileId: 'd.ndax',
      sourceFileHash: 'd'.repeat(64),
      instrumentId: 'BTS8',
      channelId: '1',
      sourceStream: 'test',
      sourceSheet: null,
      sourceRowIndex: BigInt(seq),
      sourceRecordSequence: BigInt(seq),
      parserVersion: '0.1.2-provisional' as const,
      elapsedTimeTicks: BigInt(elapsedS),
      stepElapsedTimeTicks: BigInt(stepElapsedS),
      timeResolutionNs: 1_000_000_000n,
      recordSequence: BigInt(seq),
      elapsedTimeS: elapsedS,
      rowId,
      voltageV,
      currentA,
      temperatureC: 25,
      vendorStepId,
      vendorStepType: stepType === 'rest' ? 'Rest' : 'CC_DChg',
      analysisStepId: stepId,
      canonicalStepType: stepType,
      chargeCapacityAh: 0,
      dischargeCapacityAh,
      netCapacityAh: -dischargeCapacityAh,
    });
    const canonicalRows = [
      makeCanonicalRow(0, 'baseline-e1', 'rest-1', '1', 'rest', 0, 0, 4.1, 0, 0),
      makeCanonicalRow(1, 'dis-start', 'dis-1', '2', 'discharge', 0, 0, 4.05, -0.5, 0),
      makeCanonicalRow(2, 'dis-end', 'dis-1', '2', 'discharge', 3600, 3600, 3.85, -0.5, 0.5),
      makeCanonicalRow(3, 'baseline-e2', 'rest-2', '3', 'rest', 3600, 0, 3.9, 0, 0.5),
    ];
    const eventsResults = [
      result({ eventId: 'e1', metric: 'DCR_10s', resistanceOhm: 0.03 }),
      result({ eventId: 'e2', metric: 'DCR_10s', resistanceOhm: 0.04 }),
    ];
    const uncalibrated = input('ds-uncal', 'd'.repeat(64), eventsResults);
    uncalibrated.dataset.canonical.rows = canonicalRows;

    const uncalibratedModel = buildDcrBatchWorkbenchViewModelV1([uncalibrated]);
    expect(uncalibratedModel.events.map((e) => e.socPrePulsePct)).toEqual([null, null]);

    const calibratedModel = buildDcrBatchWorkbenchViewModelV1([
      {
        ...uncalibrated,
        socBasis: { qrefAh: 2.0, initialSocPct: 100 },
      },
    ]);
    expect(calibratedModel.events[0].socPrePulsePct).toBeCloseTo(100, 6);
    expect(calibratedModel.events[1].socPrePulsePct).toBeCloseTo(75, 6);
  });

  it('excludes polarity_inconsistent and below-resolution rejected DCR metrics from reported, comparison, and audit export formal values', () => {
    const mkRow = (
      id: string,
      tick: number,
      voltageV: number,
      currentA: number,
      stepType: 'rest' | 'discharge',
      stepId: string,
    ): CanonicalRowV1 => ({
      sourceFileId: 'rej.ndax',
      sourceFileHash: 'e'.repeat(64),
      instrumentId: 'BTS8',
      channelId: '1',
      sourceStream: 'test',
      sourceSheet: null,
      sourceRowIndex: BigInt(tick),
      sourceRecordSequence: BigInt(tick),
      parserVersion: '0.1.2-provisional',
      elapsedTimeTicks: BigInt(tick),
      stepElapsedTimeTicks: BigInt(tick),
      timeResolutionNs: 1_000_000_000n,
      recordSequence: BigInt(tick),
      elapsedTimeS: tick,
      rowId: id,
      voltageV,
      currentA,
      temperatureC: 25,
      vendorStepId: stepId,
      vendorStepType: stepType === 'rest' ? 'Rest' : 'CC_DChg',
      analysisStepId: stepId,
      canonicalStepType: stepType,
      chargeCapacityAh: 0,
      dischargeCapacityAh: 0,
      netCapacityAh: 0,
    });
    const preRestRows = [
      mkRow('r1', 0, 3.6, 0, 'rest', 'r-0'),
      mkRow('r2', 30, 3.6, 0, 'rest', 'r-0'),
    ];
    const polarityBad = analyzeDcrEventV1({
      eventId: 'ev-polarity',
      preRestRows,
      pulseRows: [
        mkRow('p-0', 30, 3.601, -0.1, 'discharge', 'p-1'),
        mkRow('p-1', 35, 3.602, -0.1, 'discharge', 'p-1'),
      ].map((r, i) => ({ ...r, stepElapsedTimeTicks: BigInt(i * 5) })),
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 1e-6,
        voltageResolutionV: 1e-6,
        requestedMetrics: [{ kind: 'first_sample' }],
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
      },
    });
    const lowResolutionBad = analyzeDcrEventV1({
      eventId: 'ev-lowres',
      preRestRows,
      pulseRows: [
        mkRow('q-0', 30, 3.59, -0.05, 'discharge', 'p-2'),
        mkRow('q-1', 35, 3.58, -0.05, 'discharge', 'p-2'),
      ].map((r, i) => ({ ...r, stepElapsedTimeTicks: BigInt(i * 5) })),
      protocolRole: 'dcr_pulse',
      config: {
        qcPolicyId: 'DCR_QC_POLICY_1_0_0',
        currentResolutionA: 0.01,
        voltageResolutionV: 1e-6,
        requestedMetrics: [{ kind: 'first_sample' }],
        transitionLatencyKnown: true,
        transitionTimeBasis: 'step_boundary_tick',
        expectedPulseDurationS: null,
      },
    });

    expect(polarityBad[0].qcStatus).toBe('rejected');
    expect(polarityBad[0].qcCodes).toContain('polarity_inconsistent');
    expect(lowResolutionBad[0].qcStatus).toBe('rejected');
    expect(lowResolutionBad[0].qcCodes).toContain('delta_current_below_resolution_requirement');

    const dsInput = input('ds-rej', 'e'.repeat(64), [...polarityBad, ...lowResolutionBad]);
    const model = buildDcrBatchWorkbenchViewModelV1([dsInput]);
    for (const ev of model.events) {
      const pt = ev.points[0];
      expect(pt.state).toBe('missing');
      expect(pt.reportedResistanceOhm).toBeNull();
      expect(pt.comparisonResistanceOhm).toBeNull();
      expect(pt.auditCandidateResistanceOhm).not.toBeNull();
    }

    const workbenchLoaded = {
      ...dsInput.dataset,
      canonical: {
        ...dsInput.dataset.canonical,
        rows: preRestRows,
        warnings: [],
      },
    };
    const exportRows = buildAuditExportRows(
      workbenchLoaded as Parameters<typeof buildAuditExportRows>[0],
      dsInput.analysis as Parameters<typeof buildAuditExportRows>[1],
    );
    expect(exportRows).toHaveLength(2);
    for (const row of exportRows) {
      expect(row.formalValue).toBeNull();
      expect(row.auditCandidateValue).not.toBeNull();
    }
  });
});
