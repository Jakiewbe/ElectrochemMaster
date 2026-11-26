import { describe, expect, it } from 'vitest';
import type { CanonicalRowV1, CanonicalStepType } from '../science/contracts';
import type { DcrBatchEventV1 } from '../product/dcr';
import {
  buildDirectDcrPlotRowsV1,
  DCR_PLOT_TIME_MINUTES_V1,
  downsampleDcrOverviewPointsV1,
  prepareDcrTraceRowsV1,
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
});
