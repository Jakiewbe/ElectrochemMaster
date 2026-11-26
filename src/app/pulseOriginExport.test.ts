import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeLandCex } from '../adapters/land/cex';
import { normalizeNewareNdax } from '../adapters/neware/normalize';
import { analyzeNewareDataset } from './analyze';
import { buildPulseOriginExportPayloadV1 } from './pulseOriginExport';
import type { GittDirectPlotSourceV1 } from './gittPlotExport';
import type { DcrDirectPlotSourceV1 } from './dcrPlotExport';
import {
  buildLinearAxisTicks,
  resolveReferenceLabelPositions,
} from '../components/workbench/GittLiteratureDiagnostics';
import {
  buildGittPlotExportBundleV1,
  isCfxDisplayComparisonPointEligible,
  isWhVoltageMetricPointEligible,
  rowsThroughCfxMedianVoltageFloor,
} from '../product/gitt';
import { createCf1MaterialPreset } from '../science/material';

describe('buildPulseOriginExportPayloadV1', () => {
  it('defaults reverse_dli_y to true and packages short-time tau linear fit window instead of full 1200s plateau', () => {
    const slope = -0.025;
    const intercept = 2.75;
    const gittSource: GittDirectPlotSourceV1 = {
      sourceId: 'g1',
      fileName: 'CFx-GITT-200mA-1.00mg.ndax',
      eligibleMedianPulseIds: new Set(['p1', 'p2']),
      bundle: {
        fullTraceRows: [
          { rowId: 'r2', timeMinutes: 20, voltageV: 2.5, currentA: -0.001, analysisStepId: 's1', stepType: 'discharge' },
          { rowId: 'r1', timeMinutes: 0, voltageV: 3.0, currentA: 0, analysisStepId: 's0', stepType: 'rest' },
        ],
        pulseResponseRows: [
          { pulseId: 'p1', pulseOrder: 1, segment: 'pre_rest', timeMinutes: 0, voltageV: 2.9 },
          { pulseId: 'p1', pulseOrder: 1, segment: 'pulse', timeMinutes: 10, voltageV: 2.5 },
          { pulseId: 'p1', pulseOrder: 1, segment: 'post_rest', timeMinutes: 50, voltageV: 2.82 },
        ],
        tauVoltageRows: [
          { pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: 34.64, voltageV: 2.48 },
          { pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: 7, voltageV: 2.575 },
          { pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: 5, voltageV: 2.625 },
          { pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: 3, voltageV: 2.675 },
        ],
        sqrtFitRows: [
          {
            pulseId: 'p1',
            pulseOrder: 1,
            timeS: 0,
            sqrtTimeSqrtS: 0,
            voltageV: 2.8,
            inAutomaticFitWindow: false,
            usedByLegacyFirst5: false,
            usedByCfx10s: false,
            usedByCfx4To25: false,
            usedByCfx1To64: false,
            usedByManual: false,
            fitSlopeVPerSqrtS: slope,
            fitInterceptV: intercept,
            fitRSquared: 0.9685,
          },
          {
            pulseId: 'p1',
            pulseOrder: 1,
            timeS: 49,
            sqrtTimeSqrtS: 7,
            voltageV: 2.575,
            inAutomaticFitWindow: true,
            usedByLegacyFirst5: true,
            usedByCfx10s: true,
            usedByCfx4To25: false,
            usedByCfx1To64: true,
            usedByManual: false,
            fitSlopeVPerSqrtS: slope,
            fitInterceptV: intercept,
            fitRSquared: 0.9685,
          },
          {
            pulseId: 'p1',
            pulseOrder: 1,
            timeS: 9,
            sqrtTimeSqrtS: 3,
            voltageV: 2.675,
            inAutomaticFitWindow: true,
            usedByLegacyFirst5: true,
            usedByCfx10s: true,
            usedByCfx4To25: true,
            usedByCfx1To64: true,
            usedByManual: false,
            fitSlopeVPerSqrtS: slope,
            fitInterceptV: intercept,
            fitRSquared: 0.9685,
          },
          {
            pulseId: 'p1',
            pulseOrder: 1,
            timeS: 25,
            sqrtTimeSqrtS: 5,
            voltageV: 2.625,
            inAutomaticFitWindow: true,
            usedByLegacyFirst5: true,
            usedByCfx10s: true,
            usedByCfx4To25: true,
            usedByCfx1To64: true,
            usedByManual: false,
            fitSlopeVPerSqrtS: slope,
            fitInterceptV: intercept,
            fitRSquared: 0.9685,
          },
          {
            pulseId: 'p1',
            pulseOrder: 1,
            timeS: 1200,
            sqrtTimeSqrtS: 34.64,
            voltageV: 2.48,
            inAutomaticFitWindow: false,
            usedByLegacyFirst5: false,
            usedByCfx10s: false,
            usedByCfx4To25: false,
            usedByCfx1To64: false,
            usedByManual: false,
            fitSlopeVPerSqrtS: slope,
            fitInterceptV: intercept,
            fitRSquared: 0.9685,
          },
          {
            pulseId: 'p2',
            pulseOrder: 2,
            timeS: 16,
            sqrtTimeSqrtS: 4,
            voltageV: 2.5,
            inAutomaticFitWindow: true,
            usedByLegacyFirst5: true,
            usedByCfx10s: true,
            usedByCfx4To25: true,
            usedByCfx1To64: true,
            usedByManual: false,
            fitSlopeVPerSqrtS: -0.05,
            fitInterceptV: 2.7,
            fitRSquared: 0.91,
          },
        ],
        regressionWindowRows: [],
        whVoltageRows: [
          {
            pulseId: 'p1',
            pulseOrder: 1,
            medianVoltageV: 2.82,
            postRestEndPotentialV: 2.82,
            whEndpointResultCm2PerS: 1.5e-11,
            deltaEsV: -0.08,
            deltaEtV: -0.22,
          } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
          {
            pulseId: 'p2',
            pulseOrder: 2,
            medianVoltageV: 2.65,
            postRestEndPotentialV: 2.65,
            whEndpointResultCm2PerS: 9.2e-12,
            deltaEsV: -0.06,
            deltaEtV: -0.19,
          } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
          {
            pulseId: 'p3_ineligible',
            pulseOrder: 3,
            medianVoltageV: 1.4,
            postRestEndPotentialV: 1.4,
            whEndpointResultCm2PerS: 1.0e-12,
            deltaEsV: -0.05,
            deltaEtV: -0.15,
          } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
        ],
      },
    };

    const payload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      gittSources: [gittSource],
      dcrSources: [],
    });

    expect(payload.scope).toBe('gitt');
    expect(payload.style_preset).toBe('nature_clean');
    expect(payload.reverse_dli_y).toBe(true);
    expect(payload.dcr_samples).toHaveLength(0);
    expect(payload.gitt_samples).toHaveLength(1);

    const sample = payload.gitt_samples[0];
    expect(sample.label).toBe('CFx-GITT-200mA-1.00mg');
    expect(sample.time_min).toEqual([0, 20]);
    expect(sample.pulse_start_time_min).toBe(10);
    expect(sample.pulse_response.pre_rest_time_min).toEqual([0]);
    expect(sample.pulse_response.pulse_time_min).toEqual([10]);
    expect(sample.pulse_response.post_rest_time_min).toEqual([50]);
    expect(sample.tau_sqrt_s).toEqual([3, 5, 7, 34.64]);
    expect(sample.tau_fit_sqrt_s).toEqual([3, 5, 7]);
    expect(sample.tau_fit_voltage_v?.map((v) => Number(v.toFixed(6)))).toEqual([2.675, 2.625, 2.575]);
    expect(sample.tau_fit_r2).toBe(0.9685);
    expect(sample.tau_fit_window_label).toBe('9–49 s');
    expect(sample.median_voltage_v).toEqual([2.82, 2.65]);
    expect(sample.d_li_cm2_s).toEqual([1.5e-11, 9.2e-12]);
    expect(sample.d_li_polarity).toEqual(['discharge', 'discharge']);
    expect(sample.pulse_delta_es_v).toBe(-0.08);
    expect('common_voltage_v' in (sample as Record<string, unknown>)).toBe(false);

    const nonReversedPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      reverseDliY: false,
      gittSources: [gittSource],
      dcrSources: [],
    });
    expect(nonReversedPayload.reverse_dli_y).toBe(false);
  });

  it('falls back to usedByLegacyFirst5 when inAutomaticFitWindow has fewer than 2 points', () => {
    const gittSource: GittDirectPlotSourceV1 = {
      sourceId: 'g2',
      fileName: 'Sample-B-GITT-1.00mg.cex',
      eligibleMedianPulseIds: new Set(['p2']),
      bundle: {
        fullTraceRows: [],
        pulseResponseRows: [
          { pulseId: 'p2', pulseOrder: 2, segment: 'pulse', timeMinutes: 245, voltageV: 2.5 },
        ],
        tauVoltageRows: [
          { pulseId: 'p2', pulseOrder: 2, sqrtTauSqrtS: 6, voltageV: 2.62 },
          { pulseId: 'p2', pulseOrder: 2, sqrtTauSqrtS: 8, voltageV: 2.58 },
          { pulseId: 'p2', pulseOrder: 2, sqrtTauSqrtS: 34.64, voltageV: 2.51 },
        ],
        sqrtFitRows: [
          {
            pulseId: 'p2',
            pulseOrder: 2,
            timeS: 36,
            sqrtTimeSqrtS: 6,
            voltageV: 2.62,
            inAutomaticFitWindow: true,
            usedByLegacyFirst5: true,
            usedByCfx10s: true,
            usedByCfx4To25: false,
            usedByCfx1To64: true,
            usedByManual: false,
            fitSlopeVPerSqrtS: -0.02,
            fitInterceptV: 2.74,
            fitRSquared: 0.942,
          },
          {
            pulseId: 'p2',
            pulseOrder: 2,
            timeS: 64,
            sqrtTimeSqrtS: 8,
            voltageV: 2.58,
            inAutomaticFitWindow: false,
            usedByLegacyFirst5: true,
            usedByCfx10s: false,
            usedByCfx4To25: false,
            usedByCfx1To64: false,
            usedByManual: false,
            fitSlopeVPerSqrtS: -0.02,
            fitInterceptV: 2.74,
            fitRSquared: 0.942,
          },
          {
            pulseId: 'p2',
            pulseOrder: 2,
            timeS: 1200,
            sqrtTimeSqrtS: 34.64,
            voltageV: 2.51,
            inAutomaticFitWindow: false,
            usedByLegacyFirst5: false,
            usedByCfx10s: false,
            usedByCfx4To25: false,
            usedByCfx1To64: false,
            usedByManual: false,
            fitSlopeVPerSqrtS: -0.02,
            fitInterceptV: 2.74,
            fitRSquared: 0.942,
          },
        ],
        regressionWindowRows: [],
        whVoltageRows: [],
      },
    };

    const payload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'classic_heavy',
      gittSources: [gittSource],
      dcrSources: [],
    });

    expect(payload.reverse_dli_y).toBe(true);
    expect(payload.gitt_samples[0].tau_fit_sqrt_s).toEqual([6, 8]);
    expect(payload.gitt_samples[0].tau_fit_voltage_v?.map((v) => Number(v.toFixed(6)))).toEqual([2.62, 2.58]);
    expect(payload.gitt_samples[0].tau_fit_r2).toBe(0.942);
    expect(payload.gitt_samples[0].tau_fit_window_label).toBe('36–64 s');
  });

  it('packages DCR trace (trimming leading OCV rest by default), pulse zoom window, and terminal resistance time points for dcr scope', () => {
    const dcrSource: DcrDirectPlotSourceV1 = {
      sourceId: 'd1',
      fileName: 'Sample-B-DCR-1.00mg.ndax',
      canonicalRows: [
        { elapsedTimeS: 7800, voltageV: 2.75, canonicalStepType: 'discharge', analysisStepId: 's-low' } as DcrDirectPlotSourceV1['canonicalRows'][number],
        { elapsedTimeS: 0, voltageV: 3.05, canonicalStepType: 'rest', analysisStepId: 's-ocv' } as DcrDirectPlotSourceV1['canonicalRows'][number],
        { elapsedTimeS: 7200, voltageV: 3.048, canonicalStepType: 'discharge', analysisStepId: 's-low' } as DcrDirectPlotSourceV1['canonicalRows'][number],
        { elapsedTimeS: 10830, voltageV: 2.67, canonicalStepType: 'discharge', analysisStepId: 's-high-1' } as DcrDirectPlotSourceV1['canonicalRows'][number],
      ],
      events: [
        { eventId: 'h:dcr:s-high-1', points: [{ key: 'terminal', reportedResistanceOhm: 10.5 }] } as unknown as DcrDirectPlotSourceV1['events'][number],
        { eventId: 'h:dcr:s-high-2', points: [{ key: 'terminal', reportedResistanceOhm: 12.1 }] } as unknown as DcrDirectPlotSourceV1['events'][number],
      ],
    };

    const payload = buildPulseOriginExportPayloadV1({
      scope: 'dcr',
      stylePreset: 'acs_modern',
      gittSources: [],
      dcrSources: [dcrSource],
    });

    expect(payload.scope).toBe('dcr');
    expect(payload.reverse_dli_y).toBe(true);
    expect(payload.dcr_trim_initial_rest).toBe(true);
    expect(payload.gitt_samples).toHaveLength(0);
    expect(payload.dcr_samples).toHaveLength(1);
    expect(payload.dcr_samples[0].label).toBe('Sample-B-DCR-1.00mg');
    expect(payload.dcr_samples[0].time_min).toEqual([0, 10, 60.5]);
    expect(payload.dcr_samples[0].pulse_zoom_end_min).toBe(60.5);
    expect(payload.dcr_samples[0].dcr_time_min).toEqual([50, 150]);
    expect(payload.dcr_samples[0].dcr_ohm).toEqual([10.5, 12.1]);

    const rawPayload = buildPulseOriginExportPayloadV1({
      scope: 'dcr',
      stylePreset: 'acs_modern',
      dcrTrimInitialRest: false,
      gittSources: [],
      dcrSources: [dcrSource],
    });
    expect(rawPayload.dcr_trim_initial_rest).toBe(false);
    expect(rawPayload.dcr_samples[0].time_min).toEqual([0, 120, 130, 180.5]);
  });

  it('spaces colliding Epre / Et,0 loaded / Epost / Eτ reference labels by >= 13px within plot bounds', () => {
    const minY = 40;
    const maxY = 276;
    const laidOut = resolveReferenceLabelPositions(
      [
        { label: 'Epre', rawY: 41.2 },
        { label: 'Et,0 loaded', rawY: 42.0 },
        { label: 'Epost', rawY: 41.6 },
        { label: 'Eτ', rawY: 278.0 },
      ],
      minY,
      maxY,
      14,
    );

    expect(laidOut.map((item) => item.label)).toEqual(['Epre', 'Epost', 'Et,0 loaded', 'Eτ']);
    for (let i = 0; i < laidOut.length; i += 1) {
      expect(laidOut[i].labelY).toBeGreaterThanOrEqual(minY);
      expect(laidOut[i].labelY).toBeLessThanOrEqual(maxY);
      if (i > 0) {
        expect(laidOut[i].labelY - laidOut[i - 1].labelY).toBeGreaterThanOrEqual(13);
      }
    }
  });

  it('generates 4–6 clean intermediate numeric ticks on time, sqrt(tau), and voltage axes', () => {
    const timelineTicks = buildLinearAxisTicks(0, 523.24, 5);
    expect(timelineTicks.ticks).toEqual([0, 100, 200, 300, 400, 500]);

    const tauTicks = buildLinearAxisTicks(0, 36.4, 5);
    expect(tauTicks.ticks.length).toBeGreaterThanOrEqual(4);
    expect(tauTicks.ticks.length).toBeLessThanOrEqual(6);
    expect(tauTicks.ticks[0]).toBe(0);

    const voltageTicks = buildLinearAxisTicks(2.335, 3.356, 5);
    expect(voltageTicks.ticks.length).toBeGreaterThanOrEqual(4);
    expect(voltageTicks.ticks.length).toBeLessThanOrEqual(6);
    expect(voltageTicks.ticks).toEqual([2.4, 2.6, 2.8, 3, 3.2]);
  });

  const externalNdaxPath = process.env.ECM_TEST_NDAX_GITT_PATH ?? '';
  const externalCexPath = process.env.ECM_TEST_CEX_GITT_PATH ?? '';

  it.skipIf(!externalNdaxPath || !externalCexPath || !existsSync(externalNdaxPath) || !existsSync(externalCexPath))(
    'builds end-to-end Origin payloads for external GITT files when provided via env vars',
    async () => {
      const settings = {
        electrodeDiameterCm: 1.2,
        electrodeDiameterStandardUncertaintyCm: null,
        activeMassStandardUncertaintyG: null,
        currentResolutionA: null,
        voltageResolutionV: null,
        material: createCf1MaterialPreset(),
        initialSocPct: null,
        initialSocSource: 'unknown' as const,
        datasetStartsAtFreshCell: false,
      };
      const ndaxDs = await normalizeNewareNdax(
        readFileSync(externalNdaxPath),
        'sample-a-gitt.ndax',
      );
      const cexDs = await normalizeLandCex(
        readFileSync(externalCexPath),
        'sample-b-gitt.cex',
      );

      const makeSource = (
        id: string,
        fileName: string,
        ds: Awaited<ReturnType<typeof normalizeNewareNdax>>,
      ): GittDirectPlotSourceV1 => {
        const analysis = analyzeNewareDataset(ds, settings);
        const program = analysis.cfxLiterature1200s?.programExecution ?? null;
        const profile = analysis.cfxLiterature1200s?.comparativeProfile ?? null;
        const diagId =
          profile?.pulses.find((p) => p.eventClassification === 'complete_1200s_standard_rest' && p.sourceOrder > 1)?.sourcePulseId ??
          profile?.pulses[0]?.sourcePulseId ??
          analysis.gittResults[0]?.pulseId ??
          null;
        const pulseById = new Map((profile?.pulses ?? []).map((p) => [p.sourcePulseId, p]));
        const eligibleMedianPulseIds = new Set(
          analysis.gittResults
            .filter((r) => isCfxDisplayComparisonPointEligible(pulseById.get(r.pulseId)) && isWhVoltageMetricPointEligible(r))
            .map((r) => r.pulseId),
        );
        const fullBundle = buildGittPlotExportBundleV1(
          rowsThroughCfxMedianVoltageFloor(ds.rows, program, profile),
          analysis.gittResults,
          new Map((profile?.pulses ?? []).map((p) => [p.sourcePulseId, p.sourceOrder])),
        );
        return {
          sourceId: id,
          fileName,
          eligibleMedianPulseIds,
          bundle: {
            ...fullBundle,
            pulseResponseRows: diagId === null ? [] : fullBundle.pulseResponseRows.filter((r) => r.pulseId === diagId),
            tauVoltageRows: diagId === null ? [] : fullBundle.tauVoltageRows.filter((r) => r.pulseId === diagId),
            sqrtFitRows: diagId === null ? [] : fullBundle.sqrtFitRows.filter((r) => r.pulseId === diagId),
          },
        };
      };

      const payload = buildPulseOriginExportPayloadV1({
        scope: 'gitt',
        stylePreset: 'nature_clean',
        gittSources: [
          makeSource('sample-a', 'sample-a-gitt.ndax', ndaxDs),
          makeSource('sample-b', 'sample-b-gitt.cex', cexDs),
        ],
        dcrSources: [],
      });

      expect(payload.reverse_dli_y).toBe(true);
      expect(payload.gitt_samples).toHaveLength(2);

      for (const sample of payload.gitt_samples) {
        expect(sample.tau_fit_sqrt_s).toHaveLength(5);
        expect(sample.tau_fit_slope).not.toBeNull();
        expect(sample.tau_fit_slope!).toBeLessThan(0);
        expect(sample.tau_fit_intercept).not.toBeNull();
        expect(sample.tau_fit_is_manual).toBeUndefined();
      }
    },
    45_000,
  );

  it('passes tau_fit_is_manual=true only for valid manual windows (including t=0) and omits it on automatic fallback', () => {
    const manualBundle = {
      fullTraceRows: [],
      pulseResponseRows: [{ pulseId: 'p1', pulseOrder: 1, segment: 'pulse' as const, timeMinutes: 1, voltageV: 3.0 }],
      tauVoltageRows: [10, 20, 30, 40].map((t) => ({ pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: Math.sqrt(t), voltageV: 3.0 - 0.05 * Math.sqrt(t) })),
      sqrtFitRows: [0, 10, 20, 30, 40].map((t) => ({
        pulseId: 'p1',
        pulseOrder: 1,
        timeS: t,
        sqrtTimeSqrtS: Math.sqrt(t),
        voltageV: 3.0 - 0.05 * Math.sqrt(t),
        inAutomaticFitWindow: true,
        usedByLegacyFirst5: t > 0,
        usedByCfx10s: t > 0,
        usedByCfx4To25: false,
        usedByCfx1To64: t > 0,
        usedByManual: true,
        fitSelectionSource: 'manual' as const,
        fitSlopeVPerSqrtS: -0.05,
        fitInterceptV: 3.0,
        fitRSquared: 1.0,
      })),
      regressionWindowRows: [],
      whVoltageRows: [],
    };
    const manualPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'classic_heavy',
      gittSources: [{ sourceId: 'm1', fileName: 'manual.cex', bundle: manualBundle, eligibleMedianPulseIds: new Set() }],
      dcrSources: [],
    });
    expect(manualPayload.gitt_samples[0].tau_fit_sqrt_s?.[0]).toBe(0);
    expect(manualPayload.gitt_samples[0].tau_fit_slope).toBeCloseTo(-0.05, 8);
    expect(manualPayload.gitt_samples[0].tau_fit_intercept).toBeCloseTo(3.0, 8);
    expect(manualPayload.gitt_samples[0].tau_fit_is_manual).toBe(true);

    const autoAfterRejectedManualBundle = {
      ...manualBundle,
      sqrtFitRows: manualBundle.sqrtFitRows.map((row) => ({
        ...row,
        inAutomaticFitWindow: row.timeS > 0,
        usedByManual: false,
        fitSelectionSource: 'automatic' as const,
      })),
    };
    const autoPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'classic_heavy',
      gittSources: [{ sourceId: 'a1', fileName: 'auto.cex', bundle: autoAfterRejectedManualBundle, eligibleMedianPulseIds: new Set() }],
      dcrSources: [],
    });
    expect(autoPayload.gitt_samples[0].tau_fit_is_manual).toBeUndefined();
  });
});
