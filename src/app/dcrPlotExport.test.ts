import { describe, expect, it } from 'vitest';
import type { CanonicalRowV1, CanonicalStepType } from '../science/contracts';
import type { DcrBatchEventV1 } from '../product/dcr';
import {
  buildDirectDcrPlotRowsV1,
  DCR_PLOT_TIME_MINUTES_V1,
  downsampleDcrOverviewPointsV1,
  prepareDcrTraceRowsV1,
  resolveBatchDcrEffectiveXModeV1,
  resolveDcrPulseZoomWindowMinV1,
} from './dcrPlotExport';

function row(
  timeS: number,
  voltageV: number,
  sequence: number,
  stepType: CanonicalStepType = 'rest',
  stepId = `step-${sequence}`,
  currentA = 0,
): CanonicalRowV1 {
  return {
    sourceFileId: 'source', sourceFileHash: 'hash', instrumentId: null, channelId: null,
    sourceStream: 'test', sourceSheet: null, sourceRowIndex: BigInt(sequence),
    sourceRecordSequence: BigInt(sequence), parserVersion: 'test', elapsedTimeTicks: BigInt(sequence),
    stepElapsedTimeTicks: BigInt(sequence), timeResolutionNs: 1_000_000_000n,
    recordSequence: BigInt(sequence), elapsedTimeS: timeS, rowId: `row-${sequence}`,
    voltageV, currentA, temperatureC: null, vendorStepId: null, vendorStepType: null,
    analysisStepId: stepId, canonicalStepType: stepType, chargeCapacityAh: null,
    dischargeCapacityAh: null, netCapacityAh: null,
  };
}

function event(eventId: string, resistanceOhm: number | null): DcrBatchEventV1 {
  return {
    eventKey: `dataset\u0000${eventId}`, eventId,
    dataset: {
      datasetId: 'dataset', fileName: 'dcr.ndax', fileSize: 1,
      importedAtIso: '2026-01-01T00:00:00.000Z', sourceFileHash: 'hash',
      canonicalDatasetHash: 'canonical', normalizationReceiptHash: 'receipt', configHash: 'config',
      analysisInputHash: 'input', resultHash: 'result', parserApprovalState: 'provisional',
      vendorProfileId: 'test', independentQualificationState: 'not-qualified', algorithmId: 'test',
      algorithmVersion: 'test', qcPolicyId: 'test',
    },
    state: 'usable', sourceResultCount: 1,
    points: [{
      key: 'terminal', requestedMetric: 'DCR_terminal', displayLabel: 'terminal', requestedOffsetS: null,
      state: resistanceOhm === null ? 'missing' : 'usable', scientificResult: null, sourceResults: [],
      sourceResultCount: 0, productIssueCodes: [], calculationState: resistanceOhm === null ? 'not_computable' : 'computed',
      qcStatus: resistanceOhm === null ? 'rejected' : 'valid', qcCodes: [], reportedResistanceOhm: resistanceOhm,
      comparisonResistanceOhm: resistanceOhm, auditCandidateResistanceOhm: null, actualElapsedFromTransitionS: null,
      transitionLatencyKnown: true, transitionTimeBasis: 'step_boundary_tick', baselineRowId: null, targetRowIds: [],
    }],
  };
}

describe('direct DCR plot export & trace alignment', () => {
  it('preserves exact floating-point sub-minute timestamps and strips leading OCV rest by default', () => {
    const canonicalRows = [
      row(0, 2.92, 1, 'rest', 's-ocv'),
      row(7200, 3.02, 2, 'rest', 's-ocv'),
      row(7200, 3.00, 3, 'discharge', 's-low-1', -0.0002),
      row(9000, 2.42, 4, 'discharge', 's-low-1', -0.0002),
      row(10800, 2.90, 5, 'rest', 's-rest-1', 0),
      row(10805, 2.55, 6, 'discharge', 's-high-1', -0.001),
      row(10830, 2.27, 7, 'discharge', 's-high-1', -0.001),
    ];
    const events = [
      event('hash:dcr:s-high-1', 189.2),
      event('hash:dcr:s-high-2', 189.5),
      event('hash:dcr:s-high-3', 184.8),
      event('hash:dcr:s-high-4', 194.0),
    ];

    const trimmed = buildDirectDcrPlotRowsV1([{
      sourceId: 'dataset',
      fileName: 'dcr.ndax',
      canonicalRows,
      events,
    }]);

    expect(trimmed.timeVoltage).toHaveLength(5);
    expect(trimmed.timeVoltage[0]).toEqual({
      'dcr.ndax | Time / min': 0,
      'dcr.ndax | Voltage / V': 3.00,
    });
    expect(trimmed.timeVoltage[3]['dcr.ndax | Time / min']).toBeCloseTo(60 + 5 / 60, 10);
    expect(trimmed.timeVoltage[4]['dcr.ndax | Time / min']).toBeCloseTo(60.5, 10);
    expect(trimmed.timeDcr).toEqual([
      { 'dcr.ndax | Time / min': 50, 'dcr.ndax | DCR / Ω': 189.2 },
      { 'dcr.ndax | Time / min': 150, 'dcr.ndax | DCR / Ω': 189.5 },
      { 'dcr.ndax | Time / min': 250, 'dcr.ndax | DCR / Ω': 184.8 },
      { 'dcr.ndax | Time / min': 350, 'dcr.ndax | DCR / Ω': 194.0 },
    ]);
    expect(DCR_PLOT_TIME_MINUTES_V1).toEqual([50, 150, 250, 350]);

    const rawElapsed = buildDirectDcrPlotRowsV1(
      [{ sourceId: 'dataset', fileName: 'dcr.ndax', canonicalRows, events }],
      { trimInitialRest: false },
    );
    expect(rawElapsed.timeVoltage).toHaveLength(7);
    expect(rawElapsed.timeVoltage[0]['dcr.ndax | Time / min']).toBe(0);
    expect(rawElapsed.timeVoltage.at(-1)?.['dcr.ndax | Time / min']).toBeCloseTo(180.5, 10);
  });

  it('computes pulse zoom window through post-pulse recovery rest and preserves 30s spikes during downsampling', () => {
    const rows: CanonicalRowV1[] = [
      row(0, 3.05, 1, 'rest', 'step-ocv'),
      row(5400, 3.05, 2, 'rest', 'step-ocv'),
      row(5405, 3.03, 3, 'discharge', 'step-low', -0.0001),
      row(25740, 2.63, 4, 'discharge', 'step-high-4', -0.0005),
      row(25920, 1.86, 5, 'discharge', 'step-high-4', -0.0005),
      row(25925, 1.89, 6, 'rest', 'step-post-rest', 0),
      row(27720, 2.45, 7, 'rest', 'step-post-rest', 0),
    ];
    for (let k = 0; k < 2100; k += 1) {
      rows.push(row(27725 + k * 60, Math.max(0, 2.44 - k * 0.0012), 8 + k, 'discharge', 'step-tail', -0.0001));
    }
    const events = [event('hash:dcr:step-high-4', 335)];
    const prepared = prepareDcrTraceRowsV1(rows, { trimInitialRest: true });
    expect(prepared.trimmedInitialRest).toBe(true);
    expect(prepared.initialRestDurationMin).toBeCloseTo(90.083333, 4);

    const zoomEndMin = resolveDcrPulseZoomWindowMinV1(prepared, events);
    // 27720 - 5405 = 22315 s = 371.9167 min + 12 min = 383.9167 min
    expect(zoomEndMin).toBeCloseTo(22315 / 60 + 12, 4);

    const fullSampled = downsampleDcrOverviewPointsV1(prepared, zoomEndMin, { windowMode: 'full', maxPoints: 800 });
    expect(fullSampled.some((p) => p.voltageV === 1.86)).toBe(true);
    expect(fullSampled.at(-1)?.voltageV).toBe(0);

    const zoomSampled = downsampleDcrOverviewPointsV1(prepared, zoomEndMin, { windowMode: 'pulse_zoom', maxPoints: 800 });
    expect(zoomSampled.every((p) => p.timeMinutes <= zoomEndMin + 1e-6)).toBe(true);
    expect(zoomSampled.some((p) => p.voltageV === 1.86)).toBe(true);
  });

  it('keeps a missing DCR value blank instead of writing zero', () => {
    const result = buildDirectDcrPlotRowsV1([{
      sourceId: 'dataset', fileName: 'dcr.ndax', canonicalRows: [],
      events: [event('1', 0.18), event('2', 0.19), event('3', 0.21)],
    }]);
    expect(result.timeDcr.at(-1)).toEqual({
      'dcr.ndax | Time / min': 350,
      'dcr.ndax | DCR / Ω': null,
    });
  });

  it('exports all >4 single-pulse events without truncation, supports SOC/OCV/Pulse#/ASR, and splits bidirectional HPPC branches', () => {
    const makeSinglePulseEvent = (
      idx: number,
      timeMin: number,
      r10s: number,
      r30s: number,
      overrides: Partial<DcrBatchEventV1> = {},
    ): DcrBatchEventV1 => ({
      ...event(`sp-${idx}`, r10s),
      protocolKind: 'single_pulse',
      pulsePolarity: 'discharge',
      eventTimeMin: timeMin,
      ocvBaselineV: 4.1 - idx * 0.15,
      socPrePulsePct: 100 - idx * 20,
      points: [
        { ...event(`sp-${idx}`, r10s).points[0], key: '10s', requestedMetric: 'DCR_10s', displayLabel: '10 s', reportedResistanceOhm: r10s, comparisonResistanceOhm: r10s },
        { ...event(`sp-${idx}`, r30s).points[0], key: '30s', requestedMetric: 'DCR_30s', displayLabel: '30 s', reportedResistanceOhm: r30s, comparisonResistanceOhm: r30s },
      ],
      ...overrides,
    });

    const singlePulseEvents = [
      makeSinglePulseEvent(0, 120, 0.041, 0.052),
      makeSinglePulseEvent(1, 160, 0.039, 0.048),
      makeSinglePulseEvent(2, 200, 0.037, 0.045),
      makeSinglePulseEvent(3, 240, 0.043, 0.055),
      makeSinglePulseEvent(4, 280, 0.051, 0.068),
    ];
    const singlePulseSource = {
      sourceId: 'sp',
      fileName: 'coin_dcir.ndax',
      canonicalRows: [
        row(0, 4.1, 1, 'rest', 's-rest'),
        row(3600, 4.1, 2, 'discharge', 's-1', -0.002),
      ],
      events: singlePulseEvents,
      electrodeAreaCm2: 1.5,
    };

    const autoSingle = buildDirectDcrPlotRowsV1([singlePulseSource]);
    expect(autoSingle.timeDcr).toHaveLength(5);
    expect(autoSingle.timeDcr.map((r) => r['coin_dcir.ndax | Time / min'])).toEqual([60, 100, 140, 180, 220]);
    expect(autoSingle.timeDcr.map((r) => r['coin_dcir.ndax | DCR / Ω'])).toEqual([0.041, 0.039, 0.037, 0.043, 0.051]);

    const asrOcv = buildDirectDcrPlotRowsV1([singlePulseSource], {
      dcrXAxisMode: 'ocv',
      dcrMetricKey: '30s',
      dcrYAxisMode: 'asr_ohm_cm2',
    });
    expect(asrOcv.timeDcr[0]['coin_dcir.ndax | OCV / V']).toBeCloseTo(4.1, 6);
    expect(asrOcv.timeDcr[4]['coin_dcir.ndax | ASR / Ω·cm²']).toBeCloseTo(0.068 * 1.5, 6);

    const pulseIdxRows = buildDirectDcrPlotRowsV1([singlePulseSource], { dcrXAxisMode: 'pulse_index' });
    expect(pulseIdxRows.timeDcr.map((r) => r['coin_dcir.ndax | Pulse #'])).toEqual([1, 2, 3, 4, 5]);

    const hppcEvents: DcrBatchEventV1[] = [
      makeSinglePulseEvent(0, 20, 0.031, 0.039, { protocolKind: 'hppc_bidirectional', pulsePolarity: 'discharge', socPrePulsePct: 100 }),
      makeSinglePulseEvent(1, 22, 0.028, 0.034, { protocolKind: 'hppc_bidirectional', pulsePolarity: 'charge', socPrePulsePct: 100 }),
      makeSinglePulseEvent(2, 60, 0.026, 0.032, { protocolKind: 'hppc_bidirectional', pulsePolarity: 'discharge', socPrePulsePct: 50 }),
      makeSinglePulseEvent(3, 62, 0.024, 0.029, { protocolKind: 'hppc_bidirectional', pulsePolarity: 'charge', socPrePulsePct: 50 }),
      makeSinglePulseEvent(4, 100, 0.042, 0.055, { protocolKind: 'hppc_bidirectional', pulsePolarity: 'discharge', socPrePulsePct: 10 }),
      makeSinglePulseEvent(5, 102, 0.035, 0.044, { protocolKind: 'hppc_bidirectional', pulsePolarity: 'charge', socPrePulsePct: 10 }),
    ];
    const hppcAuto = buildDirectDcrPlotRowsV1([{
      sourceId: 'hppc',
      fileName: 'full_hppc.ndax',
      canonicalRows: [],
      events: hppcEvents,
    }]);
    expect(Object.keys(hppcAuto.timeDcr[0])).toEqual([
      'full_hppc.ndax (DChg) | SOC / %',
      'full_hppc.ndax (DChg) | DCR / Ω',
      'full_hppc.ndax (Regen Chg) | SOC / %',
      'full_hppc.ndax (Regen Chg) | DCR / Ω',
    ]);
    expect(hppcAuto.timeDcr).toHaveLength(3);
    expect(hppcAuto.timeDcr[2]).toEqual({
      'full_hppc.ndax (DChg) | SOC / %': 10,
      'full_hppc.ndax (DChg) | DCR / Ω': 0.042,
      'full_hppc.ndax (Regen Chg) | SOC / %': 10,
      'full_hppc.ndax (Regen Chg) | DCR / Ω': 0.035,
    });
  });

  it('resolves batch DCR auto X-axis uniformly across mixed HPPC+SOC, time-only DCIR, and legacy CFx sources', () => {
    const hppcSource = {
      sourceId: 'hppc',
      fileName: 'hppc.ndax',
      canonicalRows: [],
      events: [
        {
          ...event('h1', 0.03),
          protocolKind: 'hppc_bidirectional' as const,
          pulsePolarity: 'discharge' as const,
          eventTimeMin: 10,
          socPrePulsePct: 90,
          points: [{ ...event('h1', 0.03).points[0], key: '10s' as const }],
        },
        {
          ...event('h2', 0.028),
          protocolKind: 'hppc_bidirectional' as const,
          pulsePolarity: 'charge' as const,
          eventTimeMin: 12,
          socPrePulsePct: 40,
          points: [{ ...event('h2', 0.028).points[0], key: '10s' as const }],
        },
      ],
    };

    const timeOnlyDcir = {
      sourceId: 'dcir',
      fileName: 'dcir_time_only.ndax',
      canonicalRows: [],
      events: [
        {
          ...event('d1', 0.05),
          protocolKind: 'single_pulse' as const,
          pulsePolarity: 'discharge' as const,
          eventTimeMin: 30,
          socPrePulsePct: null,
          points: [{ ...event('d1', 0.05).points[0], key: '10s' as const }],
        },
      ],
    };

    const multiSocSinglePulse = {
      sourceId: 'dcir-soc',
      fileName: 'dcir_soc.ndax',
      canonicalRows: [],
      events: [
        {
          ...event('ds1', 0.04),
          protocolKind: 'single_pulse' as const,
          pulsePolarity: 'discharge' as const,
          eventTimeMin: 20,
          socPrePulsePct: 80,
          points: [{ ...event('ds1', 0.04).points[0], key: '10s' as const }],
        },
        {
          ...event('ds2', 0.045),
          protocolKind: 'single_pulse' as const,
          pulsePolarity: 'discharge' as const,
          eventTimeMin: 60,
          socPrePulsePct: 30,
          points: [{ ...event('ds2', 0.045).points[0], key: '10s' as const }],
        },
      ],
    };

    const legacyCfxSource = {
      sourceId: 'cfx',
      fileName: 'cfx.ndax',
      canonicalRows: [],
      events: [event('c1', 120), event('c2', 130)],
    };

    expect(resolveBatchDcrEffectiveXModeV1([hppcSource, timeOnlyDcir])).toBe('actual_time');
    expect(resolveBatchDcrEffectiveXModeV1([hppcSource, multiSocSinglePulse])).toBe('soc');
    expect(resolveBatchDcrEffectiveXModeV1([legacyCfxSource, timeOnlyDcir])).toBe('actual_time');
    expect(resolveBatchDcrEffectiveXModeV1([legacyCfxSource])).toBe('legacy_cfx_time');

    const mixedRows = buildDirectDcrPlotRowsV1([hppcSource, timeOnlyDcir]);
    expect(Object.keys(mixedRows.timeDcr[0])).toEqual([
      'hppc.ndax (DChg) | Time / min',
      'hppc.ndax (DChg) | DCR / Ω',
      'hppc.ndax (Regen Chg) | Time / min',
      'hppc.ndax (Regen Chg) | DCR / Ω',
      'dcir_time_only.ndax | Time / min',
      'dcir_time_only.ndax | DCR / Ω',
    ]);

    // Non-CFx <=4-pulse differential DCR keeps measured 12 min timestamp instead of remapping to 50 min
    const nonCfxDiff = {
      sourceId: 'ncm-diff',
      fileName: 'NCM811_DCR_12min.ndax',
      canonicalRows: [row(0, 4.0, 1, 'discharge', 's-1', -0.0005)],
      events: [{
        ...event('n1', 0.05),
        protocolKind: 'two_current_differential' as const,
        pulsePolarity: 'discharge' as const,
        eventTimeMin: 12,
      }],
    };
    expect(resolveBatchDcrEffectiveXModeV1([nonCfxDiff])).toBe('actual_time');
    const actualRows = buildDirectDcrPlotRowsV1([nonCfxDiff]);
    expect(actualRows.timeDcr[0]).toEqual({
      'NCM811_DCR_12min.ndax | Time / min': 12,
      'NCM811_DCR_12min.ndax | DCR / Ω': 0.05,
    });
  });
});
