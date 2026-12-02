import { describe, expect, it } from 'vitest';
import type { CanonicalRowV1 } from '../../science/contracts';
import type { NewareCanonicalDataset } from '../contracts';
import { buildNewareDcrEvents, classifyNewareProfile } from './events';
import { analyzeDcrEventV1 } from '../../science/dcr/analyze';

function row(
  id: string,
  stepId: string,
  stepType: CanonicalRowV1['canonicalStepType'],
  sequence: number,
  voltageV: number,
  currentA: number,
  options: {
    analysisStepId?: string;
    sourceFileId?: string;
    temperatureC?: number | null;
    stepElapsedTimeTicks?: bigint | null;
  } = {},
): CanonicalRowV1 {
  return {
    rowId: id,
    sourceFileId: options.sourceFileId ?? 'synthetic.ndax',
    sourceFileHash: 'a'.repeat(64),
    instrumentId: 'BTS85',
    channelId: '6',
    sourceStream: 'ndax:data.ndc:main',
    sourceSheet: null,
    sourceRowIndex: BigInt(sequence),
    sourceRecordSequence: BigInt(sequence),
    parserVersion: 'test',
    elapsedTimeTicks: BigInt(sequence),
    stepElapsedTimeTicks:
      options.stepElapsedTimeTicks !== undefined ? options.stepElapsedTimeTicks : BigInt(sequence),
    timeResolutionNs: 1_000_000_000n,
    recordSequence: BigInt(sequence),
    elapsedTimeS: sequence,
    voltageV,
    currentA,
    temperatureC: options.temperatureC ?? null,
    vendorStepId: stepId,
    vendorStepType: stepType,
    analysisStepId: options.analysisStepId ?? `step-${stepId}`,
    canonicalStepType: stepType,
    chargeCapacityAh: null,
    dischargeCapacityAh: null,
    netCapacityAh: null,
  };
}

function dataset(
  rows: CanonicalRowV1[],
  programSteps: NewareCanonicalDataset['metadata']['programSteps'] = [],
  remark: string | null = null,
): NewareCanonicalDataset {
  return {
    rows,
    metadata: {
      parserProfileId: 'neware-ndax-ndc17-v1',
      parserProfileVersion: '0.1.2-provisional',
      approvalState: 'provisional',
      instrumentId: 'BTS85',
      channelId: '6',
      testId: null,
      testGuid: null,
      clientVersion: null,
      serverVersion: null,
      firmwareVersion: null,
      activeMassMg: null,
      remark,
      currentRangeMa: 1,
      voltageRangeV: 5,
      sourceTimeResolutionNs: 1_000_000n,
      programSteps,
    },
    sourceFileHash: 'a'.repeat(64),
    canonicalDatasetHash: 'b'.repeat(64),
    normalizationReceiptHash: 'c'.repeat(64),
    warnings: [],
  };
}

describe('Neware paper-method DCR adapter', () => {
  it('pairs a small discharge with the later larger discharge after Rest', () => {
    const input = dataset([
      row('rest-1', '1', 'rest', 1, 3.1, 0),
      row('small-1', '2', 'discharge', 2, 3.0, -0.1),
      row('small-2', '2', 'discharge', 3, 2.9, -0.1),
      row('rest-2', '3', 'rest', 4, 2.9, 0),
      row('large-1', '4', 'discharge', 5, 2.8, -0.5),
      row('large-2', '4', 'discharge', 6, 2.7, -0.5),
    ]);

    expect(classifyNewareProfile(input).vendorProfileId).toBe('neware-bts8-dcr-two-current-terminal-v1');
    const [event] = buildNewareDcrEvents(input);
    expect(event.config.calculationMethod).toBe('two_current_terminal_v1');
    expect(event.smallDischargeRows?.at(-1)?.rowId).toBe('small-2');
    expect(event.largeDischargeRows?.at(-1)?.rowId).toBe('large-2');
    expect(event.config.requestedMetrics).toEqual([{ kind: 'two_current_terminal', label: 'DCR_terminal' }]);
  });

  it('keeps a GITT program classified as GITT even when current noise creates a tiny later-current increase', () => {
    const input = dataset(
      [
        row('gitt-rest-1', '1', 'rest', 1, 3.1, 0),
        row('gitt-pulse-1', '2', 'discharge', 2, 3.0, -0.1),
        row('gitt-rest-2', '3', 'rest', 3, 3.0, 0),
        row('gitt-pulse-2', '2', 'discharge', 4, 2.9, -0.1001),
      ],
      [
        { stepId: 2, stepTypeCode: 2, recordIntervalMs: 10_000, durationMs: 1_200_000, currentMa: -0.1 },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 30_000, durationMs: 14_400_000, currentMa: 0 },
      ],
    );

    expect(classifyNewareProfile(input).vendorProfileId).toBe('neware-bts8-gitt-1200s-v1');
    expect(classifyNewareProfile(input).analysisKind).toBe('gitt');
    expect(buildNewareDcrEvents(input)).toEqual([]);
  });

  it('adaptively classifies non-1200s (e.g. 300s) GITT programs with loop evidence and builds pulses', async () => {
    const { buildNewareGittPulses } = await import('./events');
    const { createCf1MaterialPreset } = await import('../../science/material');
    const input = dataset(
      [
        row('r0', '1', 'rest', 0, 3.1, 0),
        row('r1', '1', 'rest', 120, 3.1, 0),
        row('p1-0', '2', 'discharge', 120, 3.0, -0.005),
        row('p1-1', '2', 'discharge', 420, 2.7, -0.005),
        row('r2-0', '3', 'rest', 420, 2.75, 0),
        row('r2-1', '3', 'rest', 14820, 2.95, 0),
      ],
      [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 5_000, durationMs: 120_000, currentMa: 0 },
        { stepId: 2, stepTypeCode: 2, recordIntervalMs: 5_000, durationMs: 300_000, currentMa: -5.84, stopVoltageV: 1.5 },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 5_000, durationMs: 14_400_000, currentMa: 0 },
        { stepId: 4, stepTypeCode: 5, recordIntervalMs: null, durationMs: null, currentMa: null, loop: { startStepId: 2, cycleCount: 1000 } },
      ],
    );

    const cls = classifyNewareProfile(input);
    expect(cls.vendorProfileId).toBe('neware-bts8-gitt-adaptive-v1');
    expect(cls.analysisKind).toBe('gitt');
    const pulses = buildNewareGittPulses(input, createCf1MaterialPreset(), 1.2, { activeMassGOverride: 0.001 });
    expect(pulses).toHaveLength(1);
    expect(pulses[0].pulseRows).toHaveLength(2);
  });

  it('supports bidirectional charge+discharge GITT sequences without programSteps fallback', async () => {
    const { buildNewareGittPulses } = await import('./events');
    const { createCf1MaterialPreset } = await import('../../science/material');
    const input = dataset([
      row('r1', '1', 'rest', 0, 3.0, 0),
      row('r1e', '1', 'rest', 600, 3.0, 0),
      row('c1', '2', 'charge', 600, 3.1, 0.001),
      row('c1e', '2', 'charge', 1200, 3.3, 0.001),
      row('r2', '3', 'rest', 1200, 3.25, 0),
      row('r2e', '3', 'rest', 3000, 3.22, 0),
      row('d1', '4', 'discharge', 3000, 3.1, -0.001),
      row('d1e', '4', 'discharge', 3600, 2.9, -0.001),
      row('r3', '5', 'rest', 3600, 2.95, 0),
      row('r3e', '5', 'rest', 5400, 3.0, 0),
    ]);

    const cls = classifyNewareProfile(input);
    expect(cls.vendorProfileId).toBe('neware-bts8-gitt-adaptive-v1');
    expect(cls.analysisKind).toBe('gitt');
    const pulses = buildNewareGittPulses(input, createCf1MaterialPreset(), 1.2, { activeMassGOverride: 0.001 });
    expect(pulses).toHaveLength(2);
    expect(pulses[0].pulseRows[0].canonicalStepType).toBe('charge');
    expect(pulses[1].pulseRows[0].canonicalStepType).toBe('discharge');
  });

  it('classifies bidirectional HPPC with SOC conditioning and builds paired single-pulse DCR events', () => {
    const input = dataset(
      [
        row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0', temperatureC: 25 }),
        row('r0b', '1', 'rest', 60, 3.80, 0, { analysisStepId: 's0', temperatureC: 25 }),
        row('d1a', '2', 'discharge', 60, 3.70, -1.0, { analysisStepId: 's1', temperatureC: 25.4 }),
        row('d1b', '2', 'discharge', 70, 3.65, -1.0, { analysisStepId: 's1', temperatureC: 25.6 }),
        row('r1a', '3', 'rest', 70, 3.72, 0, { analysisStepId: 's2' }),
        row('r1b', '3', 'rest', 110, 3.76, 0, { analysisStepId: 's2' }),
        row('c1a', '4', 'charge', 110, 3.84, 0.75, { analysisStepId: 's3', temperatureC: 25.2 }),
        row('c1b', '4', 'charge', 120, 3.88, 0.75, { analysisStepId: 's3', temperatureC: 25.4 }),
        row('r2a', '5', 'rest', 120, 3.80, 0, { analysisStepId: 's4' }),
        row('r2b', '5', 'rest', 180, 3.79, 0, { analysisStepId: 's4' }),
        // Long CC conditioning between HPPC cycles must be excluded from DCR events
        row('cc1', '6', 'discharge', 180, 3.70, -0.2, { analysisStepId: 's5' }),
        row('cc2', '6', 'discharge', 780, 3.50, -0.2, { analysisStepId: 's5' }),
        row('r3a', '1', 'rest', 780, 3.55, 0, { analysisStepId: 's6' }),
        row('r3b', '1', 'rest', 840, 3.58, 0, { analysisStepId: 's6' }),
        row('d2a', '2', 'discharge', 840, 3.48, -1.0, { analysisStepId: 's7' }),
        row('d2b', '2', 'discharge', 850, 3.43, -1.0, { analysisStepId: 's7' }),
        row('r4a', '3', 'rest', 850, 3.50, 0, { analysisStepId: 's8' }),
        row('r4b', '3', 'rest', 890, 3.54, 0, { analysisStepId: 's8' }),
        row('c2a', '4', 'charge', 890, 3.62, 0.75, { analysisStepId: 's9' }),
        row('c2b', '4', 'charge', 900, 3.66, 0.75, { analysisStepId: 's9' }),
      ],
      [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 1000, durationMs: 60_000, currentMa: 0 },
        { stepId: 2, stepTypeCode: 2, recordIntervalMs: 1000, durationMs: 10_000, currentMa: -1000, stopVoltageV: 2.5 },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 1000, durationMs: 40_000, currentMa: 0 },
        { stepId: 4, stepTypeCode: 1, recordIntervalMs: 1000, durationMs: 10_000, currentMa: 750, stopVoltageV: 4.2 },
        { stepId: 7, stepTypeCode: 5, recordIntervalMs: null, durationMs: null, currentMa: null, loop: { startStepId: 1, cycleCount: 10 } },
      ],
    );

    const cls = classifyNewareProfile(input);
    expect(cls.analysisKind).toBe('dcr');
    expect(cls.vendorProfileId).toBe('pulse-dcr-hppc-v1');
    expect(cls.dcrProtocolKind).toBe('hppc_bidirectional');

    const events = buildNewareDcrEvents(input);
    expect(events).toHaveLength(4);
    expect(events.map((e) => e.pulsePolarity)).toEqual(['discharge', 'charge', 'discharge', 'charge']);
    expect(events[0].hppcPairId).toBeTruthy();
    expect(events[0].hppcPairId).toBe(events[1].hppcPairId);
    expect(events[2].hppcPairId).toBe(events[3].hppcPairId);
    expect(events[0].hppcPairId).not.toBe(events[2].hppcPairId);
    expect(events[0].ocvBaselineV).toBeCloseTo(3.80, 6);
    expect(events[0].eventTimeS).toBe(60);
    expect(events[0].temperatureC).toBeCloseTo(25.5, 6);
    expect(events[0].earlyCutoffTerminated).toBe(false);

    const metrics = events[0].config.requestedMetrics;
    expect(metrics.some((m) => m.kind === 'first_sample')).toBe(true);
    expect(metrics.some((m) => m.kind === 'pulse_terminal' && m.label === 'DCR_pulse_end')).toBe(true);
    expect(
      metrics.filter((m) => m.kind === 'exact_time').map((m) => (m.kind === 'exact_time' ? m.label : '')),
    ).toEqual(['DCR_1s', 'DCR_2s', 'DCR_5s', 'DCR_10s', 'DCR_18s', 'DCR_30s']);
    for (const metric of metrics) {
      if (metric.kind === 'exact_time') {
        expect(metric.toleranceNs).toBe(250_000_000n);
      }
    }
  });

  it('classifies single-pulse DCIR separated by long CC conditioning without confusing CC conditioning as a pulse', () => {
    const input = dataset([
      row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0' }),
      row('r0b', '1', 'rest', 60, 3.80, 0, { analysisStepId: 's0' }),
      row('p1a', '2', 'discharge', 60, 3.72, -1.0, { analysisStepId: 's1' }),
      row('p1b', '2', 'discharge', 70, 3.68, -1.0, { analysisStepId: 's1' }),
      row('r1a', '3', 'rest', 70, 3.74, 0, { analysisStepId: 's2' }),
      row('r1b', '3', 'rest', 130, 3.76, 0, { analysisStepId: 's2' }),
      // Long CC conditioning between rest steps (600 s > 120 s and > 3 * 10 s)
      row('cc1', '4', 'discharge', 130, 3.70, -0.2, { analysisStepId: 's3' }),
      row('cc2', '4', 'discharge', 730, 3.45, -0.2, { analysisStepId: 's3' }),
      row('r2a', '5', 'rest', 730, 3.50, 0, { analysisStepId: 's4' }),
      row('r2b', '5', 'rest', 790, 3.54, 0, { analysisStepId: 's4' }),
      row('p2a', '6', 'discharge', 790, 3.45, -1.0, { analysisStepId: 's5' }),
      row('p2b', '6', 'discharge', 800, 3.40, -1.0, { analysisStepId: 's5' }),
      row('r3a', '7', 'rest', 800, 3.48, 0, { analysisStepId: 's6' }),
    ]);

    const cls = classifyNewareProfile(input);
    expect(cls.analysisKind).toBe('dcr');
    expect(cls.vendorProfileId).toBe('pulse-dcr-single-v1');
    expect(cls.dcrProtocolKind).toBe('single_pulse');

    const events = buildNewareDcrEvents(input);
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.eventId)).toEqual([
      `${'a'.repeat(64)}:dcr:s1`,
      `${'a'.repeat(64)}:dcr:s5`,
    ]);
    expect(events.every((e) => e.hppcPairId === null)).toBe(true);
  });

  it('detects earlyCutoffTerminated and supports explicit protocolOverride and single long GITT titration', () => {
    const earlyPulse = dataset(
      [
        row('r0', '1', 'rest', 0, 3.2, 0, { analysisStepId: 's0' }),
        row('r1', '1', 'rest', 60, 3.2, 0, { analysisStepId: 's0' }),
        row('p0', '2', 'discharge', 60, 2.8, -0.5, { analysisStepId: 's1' }),
        row('p1', '2', 'discharge', 72, 2.502, -0.5, { analysisStepId: 's1' }),
        row('r2', '3', 'rest', 72, 2.7, 0, { analysisStepId: 's2' }),
      ],
      [{ stepId: 2, stepTypeCode: 2, recordIntervalMs: 1000, durationMs: 30_000, currentMa: -500, stopVoltageV: 2.5 }],
    );

    const events = buildNewareDcrEvents(earlyPulse);
    expect(events).toHaveLength(1);
    expect(events[0].earlyCutoffTerminated).toBe(true);
    expect(events[0].config.expectedPulseDurationS).toBe(30);

    // Override single short pulse as GITT vs HPPC
    expect(classifyNewareProfile(earlyPulse, { protocolOverride: 'gitt' }).analysisKind).toBe('gitt');
    expect(classifyNewareProfile(earlyPulse, { protocolOverride: 'hppc' }).dcrProtocolKind).toBe('hppc_bidirectional');

    // Single long titration (>120s) without programSteps classifies as GITT
    const singleLongGitt = dataset([
      row('r0', '1', 'rest', 0, 3.8, 0, { analysisStepId: 's0', sourceFileId: 'halfcell_test.csv' }),
      row('r1', '1', 'rest', 120, 3.8, 0, { analysisStepId: 's0', sourceFileId: 'halfcell_test.csv' }),
      row('p0', '2', 'discharge', 120, 3.75, -0.001, { analysisStepId: 's1', sourceFileId: 'halfcell_test.csv' }),
      row('p1', '2', 'discharge', 420, 3.65, -0.001, { analysisStepId: 's1', sourceFileId: 'halfcell_test.csv' }),
      row('r2', '3', 'rest', 420, 3.68, 0, { analysisStepId: 's2', sourceFileId: 'halfcell_test.csv' }),
      row('r3', '3', 'rest', 1020, 3.71, 0, { analysisStepId: 's2', sourceFileId: 'halfcell_test.csv' }),
    ]);
    expect(classifyNewareProfile(singleLongGitt).analysisKind).toBe('gitt');
    expect(classifyNewareProfile(singleLongGitt).vendorProfileId).toBe('neware-bts8-gitt-adaptive-v1');
  });

  it('does not pair HPPC pulses across a 40s..800s (760s) rest gap even when rest rows span only 40s..50s', () => {
    const input = dataset([
      row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0' }),
      row('r0b', '1', 'rest', 30, 3.80, 0, { analysisStepId: 's0' }),
      row('d1a', '2', 'discharge', 30, 3.70, -1.0, { analysisStepId: 's1' }),
      row('d1b', '2', 'discharge', 40, 3.65, -1.0, { analysisStepId: 's1' }),
      // Rest rows are recorded only at 40s and 50s (10s internal span), while next charge starts at 800s (760s gap > 600s)
      row('r1a', '3', 'rest', 40, 3.72, 0, { analysisStepId: 's2' }),
      row('r1b', '3', 'rest', 50, 3.75, 0, { analysisStepId: 's2' }),
      row('c1a', '4', 'charge', 800, 3.84, 0.75, { analysisStepId: 's3' }),
      row('c1b', '4', 'charge', 810, 3.88, 0.75, { analysisStepId: 's3' }),
    ]);

    const cls = classifyNewareProfile(input);
    expect(cls.dcrProtocolKind).not.toBe('hppc_bidirectional');

    const hppcEvents = buildNewareDcrEvents(input, { protocolOverride: 'hppc' });
    expect(hppcEvents).toHaveLength(2);
    expect(hppcEvents.every((e) => e.hppcPairId === null)).toBe(true);
  });

  it('classifies short-pulse GITT with remark GITT and 300s post-rest as adaptive GITT rather than single-pulse DCIR', () => {
    const input = dataset(
      [
        row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0' }),
        row('r0b', '1', 'rest', 60, 3.80, 0, { analysisStepId: 's0' }),
        row('p1a', '2', 'discharge', 60, 3.74, -0.05, { analysisStepId: 's1' }),
        row('p1b', '2', 'discharge', 70, 3.70, -0.05, { analysisStepId: 's1' }),
        row('r1a', '3', 'rest', 70, 3.73, 0, { analysisStepId: 's2' }),
        row('r1b', '3', 'rest', 370, 3.77, 0, { analysisStepId: 's2' }),
      ],
      [],
      'GITT',
    );

    const cls = classifyNewareProfile(input);
    expect(cls.vendorProfileId).toBe('neware-bts8-gitt-adaptive-v1');
    expect(cls.analysisKind).toBe('gitt');
    expect(buildNewareDcrEvents(input)).toEqual([]);
  });

  it('marks two-current DCR transitionLatencyKnown false when pulse stepElapsedTimeTicks are null', () => {
    const input = dataset([
      row('rest-1', '1', 'rest', 1, 3.1, 0, { stepElapsedTimeTicks: 1n }),
      row('small-1', '2', 'discharge', 2, 3.0, -0.1, { stepElapsedTimeTicks: null }),
      row('small-2', '2', 'discharge', 3, 2.9, -0.1, { stepElapsedTimeTicks: null }),
      row('large-1', '3', 'discharge', 4, 2.7, -0.5, { stepElapsedTimeTicks: null }),
      row('large-2', '3', 'discharge', 5, 2.5, -0.5, { stepElapsedTimeTicks: null }),
    ]);
    const events = buildNewareDcrEvents(input);
    expect(events).toHaveLength(1);
    expect(events[0].config.transitionLatencyKnown).toBe(false);
    expect(events[0].config.transitionTimeBasis).toBe('first_post_record');
  });

  it('flags 9.8s pulse hitting stopVoltageV (2.501V vs 2.500V) as earlyCutoffTerminated and blocks DCR_10s', () => {
    const input = dataset(
      [
        row('r0a', '1', 'rest', 0, 3.50, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 0n }),
        row('r0b', '1', 'rest', 60_000, 3.50, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 60_000n }),
        row('p1a', '2', 'discharge', 60_000, 3.40, -0.5, { analysisStepId: 's1', stepElapsedTimeTicks: 0n }),
        row('p1b', '2', 'discharge', 65_000, 3.10, -0.5, { analysisStepId: 's1', stepElapsedTimeTicks: 5_000n }),
        row('p1c', '2', 'discharge', 69_800, 2.501, -0.5, { analysisStepId: 's1', stepElapsedTimeTicks: 9_800n }),
        row('r1a', '3', 'rest', 69_800, 2.95, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 0n }),
        row('r1b', '3', 'rest', 129_800, 3.10, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 60_000n }),
      ].map((r) => ({ ...r, timeResolutionNs: 1_000_000n, elapsedTimeS: Number(r.elapsedTimeTicks) / 1000 })),
      [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 1_000, durationMs: 60_000, currentMa: 0 },
        { stepId: 2, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 10_000, currentMa: -500, stopVoltageV: 2.5 },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 1_000, durationMs: 60_000, currentMa: 0 },
      ],
      'DCIR',
    );
    const [event] = buildNewareDcrEvents(input);
    expect(event.earlyCutoffTerminated).toBe(true);
    const results = analyzeDcrEventV1(event);
    const dcr10s = results.find((r) => r.requestedMetric === 'DCR_10s');
    expect(dcr10s?.calculationState).toBe('not_computable');
    expect(dcr10s?.resistanceOhm).toBeNull();
    expect(dcr10s?.qcCodes).toEqual(
      expect.arrayContaining(['target_sample_absent', 'pulse_truncated_before_target']),
    );
  });

  it('classifies loop-backed bidirectional adaptive GITT without remark as GITT while preserving loop-backed HPPC', () => {
    const bidirGitt = dataset(
      [
        row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 0n }),
        row('r0b', '1', 'rest', 60, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 60n }),
        row('d1a', '2', 'discharge', 60, 3.74, -0.05, { analysisStepId: 's1', stepElapsedTimeTicks: 0n }),
        row('d1b', '2', 'discharge', 70, 3.70, -0.05, { analysisStepId: 's1', stepElapsedTimeTicks: 10n }),
        row('r1a', '3', 'rest', 70, 3.73, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 0n }),
        row('r1b', '3', 'rest', 370, 3.77, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 300n }),
        row('c1a', '4', 'charge', 370, 3.81, 0.05, { analysisStepId: 's3', stepElapsedTimeTicks: 0n }),
        row('c1b', '4', 'charge', 380, 3.85, 0.05, { analysisStepId: 's3', stepElapsedTimeTicks: 10n }),
        row('r2a', '5', 'rest', 380, 3.82, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 0n }),
        row('r2b', '5', 'rest', 680, 3.79, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 300n }),
      ],
      [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 60_000, currentMa: 0 },
        { stepId: 2, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 10_000, currentMa: -50 },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 300_000, currentMa: 0 },
        { stepId: 4, stepTypeCode: 1, recordIntervalMs: 1_000, durationMs: 10_000, currentMa: 50 },
        { stepId: 5, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 300_000, currentMa: 0 },
        { stepId: 6, stepTypeCode: 5, recordIntervalMs: null, durationMs: null, currentMa: null, loop: { startStepId: 2, cycleCount: 5 } },
      ],
      null,
    );
    const gittCls = classifyNewareProfile(bidirGitt);
    expect(gittCls.vendorProfileId).toBe('neware-bts8-gitt-adaptive-v1');
    expect(gittCls.analysisKind).toBe('gitt');

    const loopHppc = dataset(
      [
        row('r0a', '1', 'rest', 0, 4.10, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 0n }),
        row('r0b', '1', 'rest', 120, 4.10, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 120n }),
        row('d1a', '2', 'discharge', 120, 4.02, -2.5, { analysisStepId: 's1', stepElapsedTimeTicks: 0n }),
        row('d1b', '2', 'discharge', 150, 3.96, -2.5, { analysisStepId: 's1', stepElapsedTimeTicks: 30n }),
        row('r1a', '3', 'rest', 150, 4.04, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 0n }),
        row('r1b', '3', 'rest', 190, 4.07, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 40n }),
        row('c1a', '4', 'charge', 190, 4.11, 1.875, { analysisStepId: 's3', stepElapsedTimeTicks: 0n }),
        row('c1b', '4', 'charge', 200, 4.15, 1.875, { analysisStepId: 's3', stepElapsedTimeTicks: 10n }),
        row('r2a', '5', 'rest', 200, 4.09, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 0n }),
        row('r2b', '5', 'rest', 260, 4.08, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 60n }),
        row('cond1', '6', 'discharge', 260, 4.00, -2.5, { analysisStepId: 's5', stepElapsedTimeTicks: 0n }),
        row('cond2', '6', 'discharge', 620, 3.92, -2.5, { analysisStepId: 's5', stepElapsedTimeTicks: 360n }),
      ],
      [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 120_000, currentMa: 0 },
        { stepId: 2, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 30_000, currentMa: -2500 },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 5_000, durationMs: 40_000, currentMa: 0 },
        { stepId: 4, stepTypeCode: 1, recordIntervalMs: 1_000, durationMs: 10_000, currentMa: 1875 },
        { stepId: 5, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 60_000, currentMa: 0 },
        { stepId: 6, stepTypeCode: 2, recordIntervalMs: 60_000, durationMs: 360_000, currentMa: -2500 },
        { stepId: 7, stepTypeCode: 5, recordIntervalMs: null, durationMs: null, currentMa: null, loop: { startStepId: 1, cycleCount: 9 } },
      ],
      null,
    );
    const hppcCls = classifyNewareProfile(loopHppc);
    expect(hppcCls.vendorProfileId).toBe('pulse-dcr-hppc-v1');
    expect(hppcCls.analysisKind).toBe('dcr');
    expect(hppcCls.dcrProtocolKind).toBe('hppc_bidirectional');
  });

  it('pairs subtle -1.00 mA -> -1.10 mA in explicit DCR context and avoids pairing variable-amplitude GITT separated by long rests', () => {
    const subtleDcr = dataset(
      [
        row('r1', '1', 'rest', 0, 3.1, 0),
        row('s1', '2', 'discharge', 10, 3.0, -0.001),
        row('s2', '2', 'discharge', 40, 2.98, -0.001),
        row('r2', '3', 'rest', 40, 2.99, 0),
        row('l1', '4', 'discharge', 45, 2.95, -0.0011),
        row('l2', '4', 'discharge', 75, 2.92, -0.0011),
      ],
      [],
      'DCR',
    );
    expect(classifyNewareProfile(subtleDcr).dcrProtocolKind).toBe('two_current_differential');
    expect(buildNewareDcrEvents(subtleDcr)).toHaveLength(1);
    expect(buildNewareDcrEvents(subtleDcr, { protocolOverride: 'dcr' })).toHaveLength(1);

    // Variable-amplitude GITT: Rest 60s -> -1 mA 30s -> Rest 60s -> -2 mA 30s -> Rest 60s (no DCR hint)
    const variableAmplitudeGitt = dataset([
      row('r0a', '1', 'rest', 0, 3.60, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 0n }),
      row('r0b', '1', 'rest', 60, 3.60, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 60n }),
      row('p1a', '2', 'discharge', 60, 3.55, -0.001, { analysisStepId: 's1', stepElapsedTimeTicks: 0n }),
      row('p1b', '2', 'discharge', 90, 3.50, -0.001, { analysisStepId: 's1', stepElapsedTimeTicks: 30n }),
      row('r1a', '3', 'rest', 90, 3.53, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 0n }),
      row('r1b', '3', 'rest', 150, 3.56, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 60n }),
      row('p2a', '4', 'discharge', 150, 3.46, -0.002, { analysisStepId: 's3', stepElapsedTimeTicks: 0n }),
      row('p2b', '4', 'discharge', 180, 3.36, -0.002, { analysisStepId: 's3', stepElapsedTimeTicks: 30n }),
      row('r2a', '5', 'rest', 180, 3.44, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 0n }),
      row('r2b', '5', 'rest', 240, 3.48, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 60n }),
    ]);
    const varCls = classifyNewareProfile(variableAmplitudeGitt);
    expect(varCls.analysisKind).toBe('gitt');
    expect(varCls.vendorProfileId).toBe('neware-bts8-gitt-adaptive-v1');
    expect(buildNewareDcrEvents(variableAmplitudeGitt)).toEqual([]);

    // Unhinted single short pulse (30s) followed by 600s long relaxation rest -> GITT, not unknown
    const unhintedSingleGitt = dataset([
      row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 0n }),
      row('r0b', '1', 'rest', 60, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 60n }),
      row('p1a', '2', 'discharge', 60, 3.74, -0.005, { analysisStepId: 's1', stepElapsedTimeTicks: 0n }),
      row('p1b', '2', 'discharge', 90, 3.68, -0.005, { analysisStepId: 's1', stepElapsedTimeTicks: 30n }),
      row('r1a', '3', 'rest', 90, 3.72, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 0n }),
      row('r1b', '3', 'rest', 690, 3.77, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 600n }),
    ]);
    const singleCls = classifyNewareProfile(unhintedSingleGitt);
    expect(singleCls.analysisKind).toBe('gitt');
    expect(singleCls.vendorProfileId).toBe('neware-bts8-gitt-adaptive-v1');

    // Exact 1.05x IEEE-754 boundary (-0.001 A -> -0.00105 A) still pairs in explicit DCR context
    const exact105Dcr = dataset(
      [
        row('r1', '1', 'rest', 0, 3.1, 0),
        row('s1', '2', 'discharge', 10, 3.0, -0.001),
        row('s2', '2', 'discharge', 40, 2.98, -0.001),
        row('r2', '3', 'rest', 40, 2.99, 0),
        row('l1', '4', 'discharge', 45, 2.95, -0.00105),
        row('l2', '4', 'discharge', 75, 2.92, -0.00105),
      ],
      [],
      'DCR',
    );
    expect(classifyNewareProfile(exact105Dcr).dcrProtocolKind).toBe('two_current_differential');
    expect(buildNewareDcrEvents(exact105Dcr)).toHaveLength(1);

    // GITT with programSteps where 2nd pulse is stepId=4 & durationMs=30_000 and 600s rest gap is NOT misclassified as DCR
    const programBackedGitt = dataset(
      [
        row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 0n }),
        row('r0b', '1', 'rest', 60, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 60n }),
        row('p1a', '2', 'discharge', 60, 3.74, -0.001, { analysisStepId: 's1', stepElapsedTimeTicks: 0n }),
        row('p1b', '2', 'discharge', 90, 3.68, -0.001, { analysisStepId: 's1', stepElapsedTimeTicks: 30n }),
        row('r1a', '3', 'rest', 90, 3.72, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 0n }),
        row('r1b', '3', 'rest', 690, 3.77, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 600n }),
        row('p2a', '4', 'discharge', 690, 3.70, -0.002, { analysisStepId: 's3', stepElapsedTimeTicks: 0n }),
        row('p2b', '4', 'discharge', 720, 3.60, -0.002, { analysisStepId: 's3', stepElapsedTimeTicks: 30n }),
        row('r2a', '5', 'rest', 720, 3.66, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 0n }),
        row('r2b', '5', 'rest', 1320, 3.72, 0, { analysisStepId: 's4', stepElapsedTimeTicks: 600n }),
      ],
      [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 1_000, durationMs: 60_000, currentMa: 0 },
        { stepId: 2, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 30_000, currentMa: -1 },
        { stepId: 3, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 600_000, currentMa: 0 },
        { stepId: 4, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 30_000, currentMa: -2 },
        { stepId: 5, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 600_000, currentMa: 0 },
      ],
      'GITT',
    );
    expect(classifyNewareProfile(programBackedGitt).analysisKind).toBe('gitt');
    expect(buildNewareDcrEvents(programBackedGitt)).toEqual([]);

    // Single-pulse GITT whose pulse is stepId=4 / 30s with 600s post-rest still classifies as adaptive GITT
    const singleStep4Gitt = dataset(
      [
        row('r0a', '1', 'rest', 0, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 0n }),
        row('r0b', '1', 'rest', 60, 3.80, 0, { analysisStepId: 's0', stepElapsedTimeTicks: 60n }),
        row('p1a', '4', 'discharge', 60, 3.74, -0.005, { analysisStepId: 's1', stepElapsedTimeTicks: 0n }),
        row('p1b', '4', 'discharge', 90, 3.68, -0.005, { analysisStepId: 's1', stepElapsedTimeTicks: 30n }),
        row('r1a', '5', 'rest', 90, 3.72, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 0n }),
        row('r1b', '5', 'rest', 690, 3.77, 0, { analysisStepId: 's2', stepElapsedTimeTicks: 600n }),
      ],
      [
        { stepId: 1, stepTypeCode: 4, recordIntervalMs: 1_000, durationMs: 60_000, currentMa: 0 },
        { stepId: 4, stepTypeCode: 2, recordIntervalMs: 1_000, durationMs: 30_000, currentMa: -5 },
        { stepId: 5, stepTypeCode: 4, recordIntervalMs: 10_000, durationMs: 600_000, currentMa: 0 },
      ],
    );
    expect(classifyNewareProfile(singleStep4Gitt).analysisKind).toBe('gitt');
  });
});
