import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeLandCex } from '../../adapters/land/cex';
import { normalizeNewareNdax } from '../../adapters/neware/normalize';
import { analyzeNewareDataset, type WorkbenchSettings } from '../../app/analyze';
import type { CanonicalRowV1, GittResultV1 } from '../../science/contracts';
import { createCf1MaterialPreset } from '../../science/material';
import {
  buildGittOverviewVoltagePointsV1,
  buildGittPlotExportBundleV1,
  buildGittPulsePlotModelV1,
  formatTauFitEquation,
  isCfxDisplayComparisonPointEligible,
  isWhVoltageMetricPointEligible,
  rowsThroughCfxMedianVoltageFloor,
  selectShortTimeDiffusionPlotFit,
  visibleGittOverviewEntryIds,
} from './literaturePlotModel';

function row(
  rowId: string,
  stepId: string,
  stepType: CanonicalRowV1['canonicalStepType'],
  elapsedS: number,
  stepElapsedS: number,
  voltageV: number,
): CanonicalRowV1 {
  return {
    rowId,
    sourceFileId: 'fixture.ndax',
    sourceFileHash: 'source',
    instrumentId: null,
    channelId: null,
    sourceStream: 'record',
    sourceSheet: null,
    sourceRowIndex: BigInt(elapsedS),
    sourceRecordSequence: BigInt(elapsedS),
    parserVersion: 'test',
    elapsedTimeTicks: BigInt(elapsedS),
    stepElapsedTimeTicks: BigInt(stepElapsedS),
    timeResolutionNs: 1_000_000_000n,
    recordSequence: BigInt(elapsedS),
    elapsedTimeS: elapsedS,
    voltageV,
    currentA: stepType === 'rest' ? 0 : -0.001,
    temperatureC: null,
    vendorStepId: null,
    vendorStepType: null,
    analysisStepId: stepId,
    canonicalStepType: stepType,
    chargeCapacityAh: null,
    dischargeCapacityAh: null,
    netCapacityAh: null,
  };
}

describe('GITT WH voltage comparison eligibility', () => {
  it('uses the independent product display eligibility for the main comparison plot', () => {
    expect(isCfxDisplayComparisonPointEligible({ displayComparisonEligibility: 'included' })).toBe(true);
    expect(isCfxDisplayComparisonPointEligible({ displayComparisonEligibility: 'excluded_comparison_target_median' })).toBe(false);
    expect(isCfxDisplayComparisonPointEligible({ displayComparisonEligibility: 'excluded_protocol_cutoff' })).toBe(false);
  });

  it('rejects a finite squared-ratio result when endpoint voltage changes have opposite directions', () => {
    expect(isWhVoltageMetricPointEligible({
      metricValueCm2PerS: 1e-12,
      medianVoltageV: 2.8,
      deltaEtV: -0.4,
      deltaEsV: 0.02,
    })).toBe(false);
  });

  it('keeps a finite result when both endpoint changes have the same direction', () => {
    expect(isWhVoltageMetricPointEligible({
      metricValueCm2PerS: 1e-12,
      medianVoltageV: 2.8,
      deltaEtV: -0.4,
      deltaEsV: -0.02,
    })).toBe(true);
  });

  it('does not use post-rest voltage when the NDAX mid-voltage is unavailable', () => {
    expect(isWhVoltageMetricPointEligible({
      metricValueCm2PerS: 1e-12,
      medianVoltageV: null,
      deltaEtV: -0.4,
      deltaEsV: -0.02,
    })).toBe(false);
  });
});

describe('GITT overview visibility', () => {
  it('shows only the selected file by default and all files when explicitly requested', () => {
    expect(visibleGittOverviewEntryIds(['a', 'b'], 'b', false)).toEqual(['b']);
    expect(visibleGittOverviewEntryIds(['a', 'b'], 'b', true)).toEqual(['a', 'b']);
  });

  it('extends the trace past terminal cutoff until the first median voltage below the comparison target', () => {
    const traceRows = [
      row('pre-1', 'step-1', 'rest', 0, 0, 2.8),
      row('pulse-1', 'step-2', 'discharge', 1, 0, 2.7),
      row('post-1', 'step-3', 'rest', 2, 0, 2.6),
      row('pre-2', 'step-4', 'rest', 3, 0, 2.6),
      row('pulse-2', 'step-5', 'discharge', 4, 0, 1.6),
      row('post-2', 'step-6', 'rest', 5, 0, 1.7),
      row('tail', 'step-7', 'rest', 6, 0, 1.6),
    ];
    const profile = {
      profile: { comparisonTargetMedianVoltageV: 1.5 },
      pulses: [
        { sourcePulseId: 'pulse-1', medianVoltageV: 1.8, polarization: { equivalentSpecificCurrentMahPerG: 500 } },
        { sourcePulseId: 'pulse-2', medianVoltageV: 1.49, polarization: { equivalentSpecificCurrentMahPerG: 500 } },
      ],
    } as never;
    const program = {
      allEvents: [
        { sourcePulseId: 'pulse-2', pulseAnalysisStepId: 'step-5', postRestAnalysisStepId: 'step-6' },
      ],
    } as never;
    const retained = rowsThroughCfxMedianVoltageFloor(
      traceRows,
      program,
      profile,
    );

    expect(retained.map((sourceRow) => sourceRow.rowId)).toEqual([
      'pre-1', 'pulse-1', 'post-1', 'pre-2', 'pulse-2', 'post-2',
    ]);
  });
});

const rows = [
  row('pre-0', 'neware-step-1', 'rest', 0, 0, 3.01),
  row('pre-60', 'neware-step-1', 'rest', 60, 60, 3),
  row('pulse-0', 'neware-step-2', 'discharge', 60, 0, 2.98),
  row('pulse-1', 'neware-step-2', 'discharge', 61, 1, 2.96),
  row('pulse-4', 'neware-step-2', 'discharge', 64, 4, 2.92),
  row('post-0', 'neware-step-3', 'rest', 64, 0, 2.99),
  row('post-60', 'neware-step-3', 'rest', 124, 60, 2.995),
];

const result = {
  pulseId: 'source:gitt:neware-step-2',
  preRestEndPotentialV: 3,
  pulseT0VoltageV: 2.98,
  pulseT0CurrentA: -0.001,
  endpointStartTimeS: 0,
  firstPositivePulseTimeS: 1,
  firstPositivePulseVoltageV: 2.96,
  pulseStartVoltageV: 2.98,
  pulseBaselineExtrapolatedV: 2.98,
  pulseEndVoltageV: 2.92,
  medianVoltageV: 2.95,
  postRestEndPotentialV: 2.995,
  deltaEtV: -0.06,
  deltaEsV: -0.005,
  preRestLastRawVoltageV: 3,
  postRestLastRawVoltageV: 2.995,
  deltaEsRawV: -0.005,
  restEstimatorDifferencePreV: 0,
  restEstimatorDifferencePostV: 0,
  legacyFirstPositiveDeltaEtV: -0.04,
  legacyFirstPositiveEndpointMetricValueCm2PerS: 1e-10,
  deltaEtDefinitionDifferenceV: -0.02,
  endpointDRatioVsLegacy: 0.8,
  regressionCandidateMetricValueCm2PerS: 8e-11,
  regressionWindows: [
    {
      windowId: 'legacy_first_5',
      windowLabel: 'Legacy first 5 points',
      kind: 'legacy_first_5',
      requestedStartS: null,
      requestedEndS: null,
      actualStartS: 1,
      actualEndS: 4,
      pointCount: 2,
      uniqueTimePointCount: 2,
      fitDurationS: 3,
      fitEndFractionOfPulse: 0.03,
      slopeVPerSqrtS: -0.04,
      interceptV: 3,
      rSquared: 0.99,
      rmseV: 0.001,
      slopeStdError: 0.001,
      curvatureMetric: 0,
      maxNormalizedResidual: 0.01,
      monotonicityRatio: 1,
      durbinWatson: 2,
      metricValueCm2PerS: 8e-11,
      windowCoverageIncomplete: false,
      samplingCoverage: 'not_applicable',
      linearityClass: 'acceptable_review',
      status: 'review',
      warnings: [],
    },
    {
      windowId: 'cfx_10s',
      windowLabel: 'CFx 10 s (0 < t ≤ 64 s)',
      kind: 'fixed_time',
      requestedStartS: 0,
      requestedEndS: 64,
      actualStartS: 1,
      actualEndS: 4,
      pointCount: 2,
      uniqueTimePointCount: 2,
      fitDurationS: 3,
      fitEndFractionOfPulse: 0.03,
      slopeVPerSqrtS: -0.04,
      interceptV: 3,
      rSquared: 0.99,
      rmseV: 0.001,
      slopeStdError: 0.001,
      curvatureMetric: 0,
      maxNormalizedResidual: 0.01,
      monotonicityRatio: 1,
      durbinWatson: 2,
      metricValueCm2PerS: 7e-11,
      windowCoverageIncomplete: false,
      samplingCoverage: 'infeasible',
      linearityClass: 'acceptable_review',
      status: 'infeasible',
      warnings: ['fit_point_count_below_minimum'],
    },
    {
      windowId: 'cfx_4_25s',
      windowLabel: 'CFx 4–25 s',
      kind: 'fixed_time',
      requestedStartS: 4,
      requestedEndS: 25,
      actualStartS: 4,
      actualEndS: 4,
      pointCount: 1,
      uniqueTimePointCount: 1,
      fitDurationS: 0,
      fitEndFractionOfPulse: 0.04,
      slopeVPerSqrtS: null,
      interceptV: null,
      rSquared: null,
      rmseV: null,
      slopeStdError: null,
      curvatureMetric: null,
      maxNormalizedResidual: null,
      monotonicityRatio: null,
      durbinWatson: null,
      metricValueCm2PerS: null,
      windowCoverageIncomplete: true,
      samplingCoverage: 'not_applicable',
      linearityClass: 'unavailable',
      status: 'infeasible',
      warnings: ['fit_point_count_below_minimum'],
    },
  ],
  regressionWindowSensitivity: { log10DRange: null, finitePositiveWindowCount: 1 },
  fitDiagnostics: {
    fitContributingRowIds: ['pulse-1', 'pulse-4'],
    actualFitWindow: { startS: 1, endS: 4 },
    slopeVPerSqrtS: -0.04,
    interceptV: 3,
  },
} as unknown as GittResultV1;

describe('literature GITT plot model', () => {
  it('builds the full pre-rest, pulse, and post-rest diagnostic timeline', () => {
    const model = buildGittPulsePlotModelV1(rows, result);
    expect(model).not.toBeNull();
    expect(model?.timeline.map((point) => point.segment)).toEqual([
      'pre_rest',
      'pre_rest',
      'pulse',
      'pulse',
      'pulse',
      'post_rest',
      'post_rest',
    ]);
    expect(model?.pulseStartMinutes).toBeCloseTo(1, 12);
    expect(model?.pulseEndMinutes).toBeCloseTo(64 / 60, 12);
    expect(model?.preRestEndPotentialV).toBe(3);
    expect(model?.pulseStartVoltageV).toBe(2.98);
    expect(model?.postRestEndPotentialV).toBe(2.995);
  });

  it('uses the production fit receipt to mark E-sqrt(t) points and line endpoints', () => {
    const model = buildGittPulsePlotModelV1(rows, result);
    expect(model?.sqrtTimePoints.map((point) => point.sqrtTimeSqrtS)).toEqual([0, 1, 2]);
    expect(model?.sqrtTimePoints.map((point) => point.inFitWindow)).toEqual([false, true, true]);
    expect(model?.fitLine).toEqual({
      startSqrtTime: 1,
      endSqrtTime: 2,
      startVoltageV: 2.96,
      endVoltageV: 2.92,
    });
  });

  it('exports an unfitted tau-voltage series after removing the t=0 point', () => {
    const model = buildGittPulsePlotModelV1(rows, result);
    expect(model?.tauVoltagePoints).toEqual([
      { id: 'pulse-1', tauS: 1, voltageV: 2.96 },
      { id: 'pulse-4', tauS: 4, voltageV: 2.92 },
    ]);
  });

  it('preserves endpoints and voltage extrema while downsampling a full profile', () => {
    const manyRows = Array.from({ length: 100 }, (_, index) =>
      row(`row-${index}`, 'overview', 'rest', index, index, index === 50 ? 2 : 3 + index / 1_000),
    );
    const points = buildGittOverviewVoltagePointsV1(manyRows, 20);
    expect(points[0].id).toBe('row-0');
    expect(points.at(-1)?.id).toBe('row-99');
    expect(points.some((point) => point.id === 'row-50')).toBe(true);
  });

  it('exports direct plotting data without fitting tau-voltage points', () => {
    const bundle = buildGittPlotExportBundleV1(
      rows,
      [result],
      new Map([[result.pulseId, 1]]),
    );
    expect(bundle.fullTraceRows).toHaveLength(rows.length);
    expect(bundle.pulseResponseRows.map((point) => point.segment)).toContain('pulse');
    expect(bundle.sqrtFitRows.filter((point) => point.inAutomaticFitWindow)).toHaveLength(2);
    expect(bundle.sqrtFitRows.filter((point) => point.usedByLegacyFirst5)).toHaveLength(2);
    expect(bundle.regressionWindowRows).toHaveLength(3);
    expect(bundle.sqrtFitRows.filter((point) => point.usedByCfx10s)).toHaveLength(2);
    expect(bundle.tauVoltageRows).toEqual([
      { pulseId: result.pulseId, pulseOrder: 1, sqrtTauSqrtS: 1, voltageV: 2.96 },
      { pulseId: result.pulseId, pulseOrder: 1, sqrtTauSqrtS: 2, voltageV: 2.92 },
    ]);
    expect(bundle.whVoltageRows).toEqual([
      expect.objectContaining({
        pulseOrder: 1,
        medianVoltageV: 2.95,
        postRestEndPotentialV: 2.995,
        pulseT0VoltageV: 2.98,
        firstPositivePulseVoltageV: 2.96,
        legacyFirstPositiveDeltaEtV: -0.04,
        endpointDRatioVsLegacy: 0.8,
        regressionCandidateResultCm2PerS: 8e-11,
        cfx10sResultCm2PerS: 7e-11,
      }),
    ]);
  });

  it('fits the exact first 5 positive-time points with matching OLS slope, intercept, and equation without mixing windows', () => {
    const fivePtRows: CanonicalRowV1[] = [
      row('pre-0', 'step-pre', 'rest', 0, 0, 3.25),
      row('pre-1', 'step-pre', 'rest', 60, 60, 3.25),
      row('p-0', 'step-pulse', 'discharge', 60, 0, 2.76),
      row('p-10', 'step-pulse', 'discharge', 70, 10, 3.17677 - 0.07491 * Math.sqrt(10)),
      row('p-20', 'step-pulse', 'discharge', 80, 20, 3.17677 - 0.07491 * Math.sqrt(20)),
      row('p-30', 'step-pulse', 'discharge', 90, 30, 3.17677 - 0.07491 * Math.sqrt(30)),
      row('p-40', 'step-pulse', 'discharge', 100, 40, 3.17677 - 0.07491 * Math.sqrt(40)),
      row('p-50', 'step-pulse', 'discharge', 110, 50, 3.17677 - 0.07491 * Math.sqrt(50)),
      row('p-60', 'step-pulse', 'discharge', 120, 60, 2.4205),
      row('p-600', 'step-pulse', 'discharge', 660, 600, 2.420),
      row('p-1200', 'step-pulse', 'discharge', 1260, 1200, 2.420),
      row('post-0', 'step-post', 'rest', 1260, 0, 2.85),
    ];

    const mismatchedResult = {
      ...result,
      pulseId: 'source:gitt:step-pulse',
      regressionWindows: [
        {
          ...result.regressionWindows[0],
          windowId: 'legacy_first_5',
          actualStartS: 10,
          actualEndS: 50,
          pointCount: 5,
          uniqueTimePointCount: 5,
          slopeVPerSqrtS: -0.052,
          interceptV: 2.78,
          rSquared: 0.94,
        },
        {
          ...result.regressionWindows[1],
          windowId: 'cfx_10s',
          actualStartS: 10,
          actualEndS: 60,
          pointCount: 6,
          uniqueTimePointCount: 6,
          slopeVPerSqrtS: -0.043,
          interceptV: 2.74,
          rSquared: 0.88,
        },
      ],
      fitDiagnostics: {
        fitContributingRowIds: ['p-10', 'p-20', 'p-30', 'p-40', 'p-50'],
        actualFitWindow: { startS: 10, endS: 50 },
        slopeVPerSqrtS: -0.052,
        interceptV: 2.78,
        rSquared: 0.94,
      },
    } as unknown as GittResultV1;

    const model = buildGittPulsePlotModelV1(fivePtRows, mismatchedResult);
    expect(model).not.toBeNull();
    expect(model?.fitWindowLabel).toBe('10–50 s');
    expect(model?.fitPointCount).toBe(5);
    expect(model?.fitIsManual).toBe(false);
    expect(model?.fitSlopeVPerSqrtS).toBeCloseTo(-0.07491, 8);
    expect(model?.fitInterceptV).toBeCloseTo(3.17677, 8);
    expect(model?.fitRSquared).toBeCloseTo(1, 8);
    expect(formatTauFitEquation(model!.fitSlopeVPerSqrtS!, model!.fitInterceptV!)).toBe('Y=-0.07491τ¹ᐟ²+3.17677');
    expect(formatTauFitEquation(-0.05, -0.12345)).toBe('Y=-0.05000τ¹ᐟ²-0.12345');
    expect(formatTauFitEquation(-4e-6, 3.1)).toBe('Y=-4.00e-6τ¹ᐟ²+3.10000');
    expect(formatTauFitEquation(-0, -0)).toBe('Y=0.00000τ¹ᐟ²+0.00000');
    expect(model?.sqrtTimePoints.filter((p) => p.inFitWindow).map((p) => p.timeS)).toEqual([10, 20, 30, 40, 50]);

    const bundle = buildGittPlotExportBundleV1(fivePtRows, [mismatchedResult], new Map([[mismatchedResult.pulseId, 2]]));
    const autoFitRows = bundle.sqrtFitRows.filter((r) => r.inAutomaticFitWindow);
    expect(autoFitRows.map((r) => r.timeS)).toEqual([10, 20, 30, 40, 50]);
    expect(autoFitRows[0].fitSlopeVPerSqrtS).toBeCloseTo(-0.07491, 8);
    expect(autoFitRows[0].fitInterceptV).toBeCloseTo(3.17677, 8);
    expect(autoFitRows[0].fitRSquared).toBeCloseTo(1, 8);
  });

  it('honors an explicit user manual regression window when present', () => {
    const manualRows: CanonicalRowV1[] = [
      row('p-0', 'step-pulse', 'discharge', 0, 0, 2.95),
      row('p-10', 'step-pulse', 'discharge', 10, 10, 2.80),
      row('p-20', 'step-pulse', 'discharge', 20, 20, 2.72),
      row('p-30', 'step-pulse', 'discharge', 30, 30, 2.66),
      row('p-40', 'step-pulse', 'discharge', 40, 40, 2.61),
    ];
    const manualResult = {
      ...result,
      pulseId: 'source:gitt:step-pulse',
      regressionWindows: [
        ...result.regressionWindows,
        {
          ...result.regressionWindows[1],
          windowId: 'manual',
          windowLabel: 'Manual 20–40 s',
          kind: 'fixed_time',
          requestedStartS: 20,
          requestedEndS: 40,
          actualStartS: 20,
          actualEndS: 40,
          pointCount: 3,
          uniqueTimePointCount: 3,
          slopeVPerSqrtS: -0.0593,
          interceptV: 2.985,
          rSquared: 0.9991,
        },
      ],
    } as unknown as GittResultV1;

    const model = buildGittPulsePlotModelV1(manualRows, manualResult);
    expect(model?.fitWindowLabel).toBe('20–40 s');
    expect(model?.fitRSquared).toBe(0.9991);
    expect(model?.sqrtTimePoints.filter((p) => p.inFitWindow).map((p) => p.timeS)).toEqual([20, 30, 40]);
    expect(selectShortTimeDiffusionPlotFit([], manualResult).rSquared).toBe(0.9991);
  });
});

const externalNdaxPath = process.env.ECM_TEST_NDAX_GITT_PATH ?? '';
const externalCexPath = process.env.ECM_TEST_CEX_GITT_PATH ?? '';

function realFileSettings(): WorkbenchSettings {
  return {
    electrodeDiameterCm: 1.2,
    electrodeDiameterStandardUncertaintyCm: null,
    activeMassStandardUncertaintyG: null,
    currentResolutionA: null,
    voltageResolutionV: null,
    material: createCf1MaterialPreset(),
    initialSocPct: null,
    initialSocSource: 'unknown',
    datasetStartsAtFreshCell: false,
  };
}

describe('GITT first-5-point diffusion fit verification', () => {
  it.skipIf(!externalNdaxPath || !existsSync(externalNdaxPath))(
    'fits the first 5 positive points with finite slope and intercept on external NDAX GITT file',
    async () => {
      const dataset = await normalizeNewareNdax(
        readFileSync(externalNdaxPath),
        'sample-a-gitt.ndax',
      );
      const analysis = analyzeNewareDataset(dataset, realFileSettings());
      const profile = analysis.cfxLiterature1200s?.comparativeProfile;
      const diagPulse =
        profile?.pulses.find((p) => p.eventClassification === 'complete_1200s_standard_rest' && p.sourceOrder > 1) ??
        profile?.pulses[0];
      expect(diagPulse).toBeDefined();
      const pulse2Result = analysis.gittResults.find((r) => r.pulseId === diagPulse?.sourcePulseId) ?? analysis.gittResults[1];
      const model2 = buildGittPulsePlotModelV1(dataset.rows, pulse2Result);
      expect(model2).not.toBeNull();
      expect(model2?.fitPointCount).toBe(5);
      expect(model2?.fitSlopeVPerSqrtS).not.toBeNull();
      expect(model2?.fitSlopeVPerSqrtS!).toBeLessThan(0);
      expect(model2?.fitInterceptV).not.toBeNull();
    },
    30_000,
  );

  it.skipIf(!externalCexPath || !existsSync(externalCexPath))(
    'fits the first 5 positive points with finite slope and intercept on external CEX GITT file',
    async () => {
      const dataset = await normalizeLandCex(
        readFileSync(externalCexPath),
        'sample-b-gitt.cex',
      );
      const analysis = analyzeNewareDataset(dataset, realFileSettings());
      const profile = analysis.cfxLiterature1200s?.comparativeProfile;
      const diagPulse =
        profile?.pulses.find((p) => p.eventClassification === 'complete_1200s_standard_rest' && p.sourceOrder > 1) ??
        profile?.pulses[0];
      expect(diagPulse).toBeDefined();
      const targetResult = analysis.gittResults.find((r) => r.pulseId === diagPulse?.sourcePulseId) ?? analysis.gittResults[0];
      const model = buildGittPulsePlotModelV1(dataset.rows, targetResult);
      expect(model).not.toBeNull();
      expect(model?.fitPointCount).toBe(5);
      expect(model?.fitSlopeVPerSqrtS).not.toBeNull();
      expect(model?.fitSlopeVPerSqrtS!).toBeLessThan(0);
      expect(model?.fitInterceptV).not.toBeNull();
    },
    30_000,
  );

  it('keeps manual 0–40 s window identical across Web fitLine and sqrtFitRows, and falls back to first <=5 positive points when manual is infeasible', () => {
    const manualRows: CanonicalRowV1[] = [
      row('m-pre', 'step-pre', 'rest', 0, 0, 3.2),
      ...[0, 10, 20, 30, 40].map((t, idx) =>
        row(`r-${idx}`, 'step-pulse', 'discharge', 10 + t, t, 3.0 - 0.05 * Math.sqrt(t)),
      ),
      row('m-post', 'step-post', 'rest', 60, 0, 3.1),
    ];
    const manualResult = {
      ...result,
      pulseId: 'source:gitt:step-pulse',
      regressionWindows: [{
        ...result.regressionWindows[0],
        windowId: 'manual',
        windowLabel: 'Manual 0–40 s',
        kind: 'fixed_time' as const,
        requestedStartS: 0,
        requestedEndS: 40,
        actualStartS: 0,
        actualEndS: 40,
        pointCount: 5,
        uniqueTimePointCount: 5,
        fitDurationS: 40,
        fitEndFractionOfPulse: 1,
        slopeVPerSqrtS: -0.05,
        interceptV: 3.0,
        rSquared: 1.0,
        status: 'valid' as const,
      }],
    };
    const manualModel = buildGittPulsePlotModelV1(manualRows, manualResult);
    const manualBundle = buildGittPlotExportBundleV1(manualRows, [manualResult]);
    expect(manualModel?.fitIsManual).toBe(true);
    expect(manualModel?.fitLine?.startSqrtTime).toBe(0);
    const selectedManualRows = manualBundle.sqrtFitRows.filter((item) => item.inAutomaticFitWindow);
    expect(selectedManualRows[0]?.timeS).toBe(0);
    expect(selectedManualRows).toHaveLength(5);
    expect(selectedManualRows.every((item) => item.fitSelectionSource === 'manual' && item.usedByManual)).toBe(true);

    const rejectedRows: CanonicalRowV1[] = [
      row('rm-pre', 'step-pre', 'rest', 0, 0, 3.2),
      ...[0, 1, 2, 3].map((t, idx) =>
        row(`rm-${idx}`, 'step-pulse', 'discharge', 10 + t, t, 3.0 - 0.08 * Math.sqrt(t)),
      ),
      row('rm-post', 'step-post', 'rest', 20, 0, 3.1),
    ];
    const rejectedManualResult = {
      ...result,
      pulseId: 'source:gitt:step-pulse',
      regressionWindows: [{
        ...result.regressionWindows[0],
        windowId: 'manual',
        windowLabel: 'Manual 0–3 s',
        kind: 'fixed_time' as const,
        requestedStartS: 0,
        requestedEndS: 3,
        actualStartS: null,
        actualEndS: null,
        pointCount: 0,
        uniqueTimePointCount: 0,
        fitDurationS: null,
        fitEndFractionOfPulse: null,
        slopeVPerSqrtS: null,
        interceptV: null,
        rSquared: null,
        status: 'infeasible' as const,
      }],
    };
    const rejectedBundle = buildGittPlotExportBundleV1(rejectedRows, [rejectedManualResult]);
    const autoFallbackRows = rejectedBundle.sqrtFitRows.filter((item) => item.inAutomaticFitWindow);
    expect(autoFallbackRows.map((item) => item.timeS)).toEqual([1, 2, 3]);
    expect(autoFallbackRows.every((item) => item.fitSelectionSource === 'automatic' && !item.usedByManual)).toBe(true);
  });

  it('honors activeAuxiliarySlopeWindowId for non-CFx adaptive_early_sqrt_t and returns empty fit when infeasible', () => {
    const nonCfxRows: CanonicalRowV1[] = [
      row('nc-pre', 'step-pre', 'rest', 0, 0, 3.8),
      ...[0, 2, 4, 6, 9, 12, 15, 60].map((t, idx) =>
        row(`nc-${idx}`, 'step-pulse', 'discharge', 10 + t, t, 3.76 - 0.01 * Math.sqrt(t)),
      ),
      row('nc-post', 'step-post', 'rest', 80, 0, 3.765),
    ];
    const validAdaptiveResult = {
      ...result,
      pulseId: 'source:gitt:step-pulse',
      activeAuxiliarySlopeWindowId: 'adaptive_early_sqrt_t' as const,
      regressionWindows: [{
        ...result.regressionWindows[0],
        windowId: 'adaptive_early_sqrt_t',
        windowLabel: 'Early √t (0 < t ≤ 15 s)',
        kind: 'fixed_time' as const,
        requestedStartS: 0,
        requestedEndS: 15,
        actualStartS: 2,
        actualEndS: 15,
        pointCount: 6,
        uniqueTimePointCount: 6,
        fitDurationS: 13,
        fitEndFractionOfPulse: 0.25,
        slopeVPerSqrtS: -0.01,
        interceptV: 3.76,
        rSquared: 1.0,
        status: 'valid' as const,
      }],
    };
    const adaptiveModel = buildGittPulsePlotModelV1(nonCfxRows, validAdaptiveResult);
    const adaptiveBundle = buildGittPlotExportBundleV1(nonCfxRows, [validAdaptiveResult]);
    expect(adaptiveModel?.fitPointCount).toBe(6);
    expect(adaptiveModel?.fitWindowLabel).toBe('2–15 s');
    const selectedAuto = adaptiveBundle.sqrtFitRows.filter((item) => item.inAutomaticFitWindow);
    expect(selectedAuto.map((item) => item.timeS)).toEqual([2, 4, 6, 9, 12, 15]);

    const infeasibleAdaptiveResult = {
      ...validAdaptiveResult,
      regressionWindows: [{
        ...validAdaptiveResult.regressionWindows[0],
        actualStartS: null,
        actualEndS: null,
        pointCount: 1,
        uniqueTimePointCount: 1,
        slopeVPerSqrtS: null,
        interceptV: null,
        rSquared: null,
        status: 'infeasible' as const,
      }],
    };
    const infeasibleModel = buildGittPulsePlotModelV1(nonCfxRows, infeasibleAdaptiveResult);
    const infeasibleBundle = buildGittPlotExportBundleV1(nonCfxRows, [infeasibleAdaptiveResult]);
    expect(infeasibleModel?.fitLine).toBeNull();
    expect(infeasibleModel?.fitPointCount).toBe(0);
    expect(infeasibleBundle.sqrtFitRows.filter((item) => item.inAutomaticFitWindow)).toHaveLength(0);
  });
});
