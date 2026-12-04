import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeLandCex } from '../adapters/land/cex';
import { normalizeNewareNdax } from '../adapters/neware/normalize';
import { analyzeNewareDataset } from './analyze';
import { buildPulseOriginExportPayloadV1 } from './pulseOriginExport';
import type { GittDirectPlotSourceV1 } from './gittPlotExport';
import type { DcrDirectPlotSourceV1 } from './dcrPlotExport';
import type { UniversalGittSequenceProfileV1 } from '../product/gitt/universalGittProfile';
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

  it('packages multi-ion GITT labels, capacity/SOC X values, two-phase flags, and bidirectional HPPC SOC/ASR DCR payloads', () => {
    const naProfile = {
      schema: 'universal-gitt-sequence-profile-v1',
      profileVersion: '1.0.0',
      isCfxComparative: false,
      materialPresetId: 'hard_carbon',
      materialFamily: 'disordered_carbon',
      materialDisplayName: 'Hard Carbon',
      mobileIon: 'Na+',
      diffusivitySymbolPlain: 'D_Na',
      diffusivitySymbolUi: 'D_Na⁺',
      diffusivitySymbolOrigin: '\\i(D)\\-(Na\\+(+))',
      electrodeRole: 'anode',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'planar_equivalent',
      coatedSides: 1,
      particleRadiusUm: null,
      activeMassG: 0.002,
      qrefAh: 0.0006,
      twoPhaseDominant: false,
      branches: [],
      pulses: [
        {
          pulseId: 'p1',
          sourceOrder: 1,
          polarity: 'discharge',
          halfCycleIndex: 0,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: false,
          cumulativeSpecificCapacityMahPerG: 35,
          socPct: 90,
          halfCycleProgressPct: 20,
        },
        {
          pulseId: 'p2',
          sourceOrder: 2,
          polarity: 'discharge',
          halfCycleIndex: 0,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: true,
          cumulativeSpecificCapacityMahPerG: 140,
          socPct: 50,
          halfCycleProgressPct: 80,
        },
      ],
      summary: {} as UniversalGittSequenceProfileV1['summary'],
      advisories: [],
    } as unknown as UniversalGittSequenceProfileV1;

    const gittSource: GittDirectPlotSourceV1 = {
      sourceId: 'na1',
      fileName: 'Na-HardCarbon.ndax',
      mobileIon: 'Na+',
      sequenceProfile: naProfile,
      eligibleMedianPulseIds: new Set(['p1', 'p2']),
      bundle: {
        fullTraceRows: [],
        pulseResponseRows: [],
        tauVoltageRows: [],
        sqrtFitRows: [],
        regressionWindowRows: [],
        whVoltageRows: [
          { pulseId: 'p1', pulseOrder: 1, medianVoltageV: 0.52, whEndpointResultCm2PerS: 1.5e-11, deltaEtV: -0.05 } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
          { pulseId: 'p2', pulseOrder: 2, medianVoltageV: 0.09, whEndpointResultCm2PerS: 8.0e-13, deltaEtV: -0.03 } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
        ],
      },
    };

    const hppcSource: DcrDirectPlotSourceV1 = {
      sourceId: 'hppc1',
      fileName: 'HPPC-NCM.ndax',
      canonicalRows: [],
      electrodeAreaCm2: 2.0,
      events: [100, 80, 60, 40, 20].flatMap((soc, idx) => ([
        {
          eventId: `d-${idx}`,
          protocolKind: 'hppc_bidirectional',
          pulsePolarity: 'discharge',
          eventTimeMin: 10 + idx * 30,
          socPrePulsePct: soc,
          points: [{ key: '10s', reportedResistanceOhm: 0.03 + idx * 0.002 }],
        },
        {
          eventId: `c-${idx}`,
          protocolKind: 'hppc_bidirectional',
          pulsePolarity: 'charge',
          eventTimeMin: 12 + idx * 30,
          socPrePulsePct: soc,
          points: [{ key: '10s', reportedResistanceOhm: 0.025 + idx * 0.002 }],
        },
      ])) as unknown as DcrDirectPlotSourceV1['events'],
    };

    const payload = buildPulseOriginExportPayloadV1({
      scope: 'project',
      stylePreset: 'nature_clean',
      gittXAxisMode: 'specific_capacity',
      includeTwoPhasePoints: false,
      dcrXAxisMode: 'auto',
      dcrYAxisMode: 'asr_ohm_cm2',
      gittSources: [gittSource],
      dcrSources: [hppcSource],
    });

    const gs = payload.gitt_samples[0];
    expect(gs.mobile_ion).toBe('Na+');
    expect(gs.y_axis_label).toBe('\\i(D)\\-(Na\\+(+)) (cm\\+(2) s\\+(-1))');
    expect(gs.x_axis_mode).toBe('specific_capacity');
    expect(gs.x_axis_label).toBe('Specific Capacity (mAh g\\+(-1))');
    expect(gs.d_li_x_values).toEqual([35]);
    expect(gs.d_li_cm2_s).toEqual([1.5e-11]);
    expect(gs.d_li_two_phase_suspected).toEqual([false]);

    const ds = payload.dcr_samples[0];
    expect(ds.dcr_x_values).toHaveLength(10);
    expect(ds.dcr_x_label).toBe('SOC (%)');
    expect(ds.dcr_y_label).toBe('ASR (\\g(W)·cm\\+(2))');
    expect(ds.dcr_y_values?.[0]).toBeCloseTo(0.06, 6);
    expect(ds.dcr_polarity?.slice(0, 2)).toEqual(['discharge', 'charge']);
  });

  it('keeps Origin GITT SOC empty when uncalibrated, supports progress X-axis, exports plateau eta/R_app on linear scale, and enforces batch-uniform DCR X-axis', () => {
    const seqProfile = {
      schema: 'universal-gitt-sequence-profile-v1',
      profileVersion: '1.0.0',
      isCfxComparative: false,
      materialPresetId: 'lfp',
      materialFamily: 'olivine_two_phase',
      materialDisplayName: 'LFP',
      mobileIon: 'Li+',
      diffusivitySymbolPlain: 'D_Li',
      diffusivitySymbolUi: 'D_Li⁺',
      diffusivitySymbolOrigin: '\\i(D)\\-(Li\\+(+))',
      electrodeRole: 'cathode',
      cellConfiguration: 'half_cell',
      diffusionGeometryMode: 'planar_equivalent',
      coatedSides: 1,
      particleRadiusUm: null,
      activeMassG: 0.002,
      qrefAh: null,
      twoPhaseDominant: true,
      branches: [],
      pulses: [
        {
          pulseId: 'p1',
          sourceOrder: 1,
          polarity: 'discharge',
          halfCycleIndex: 1,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: false,
          displayEligible: true,
          overpotentialEligible: true,
          polarizationOverpotentialMv: 25,
          apparentPulseResistanceOhm: 12.5,
          cumulativeSpecificCapacityMahPerG: 20,
          socPct: null,
          halfCycleProgressPct: 20,
        },
        {
          pulseId: 'p2',
          sourceOrder: 2,
          polarity: 'discharge',
          halfCycleIndex: 1,
          branchId: 'discharge-1',
          twoPhasePlateauSuspected: true,
          displayEligible: false,
          overpotentialEligible: true,
          polarizationOverpotentialMv: 62,
          apparentPulseResistanceOhm: 31,
          cumulativeSpecificCapacityMahPerG: 90,
          socPct: null,
          halfCycleProgressPct: 80,
        },
      ],
      summary: {} as UniversalGittSequenceProfileV1['summary'],
      advisories: [],
    } as unknown as UniversalGittSequenceProfileV1;

    const gittSource: GittDirectPlotSourceV1 = {
      sourceId: 'lfp-1',
      fileName: 'LFP.ndax',
      mobileIon: 'Li+',
      sequenceProfile: seqProfile,
      eligibleMedianPulseIds: new Set(['p1']),
      bundle: {
        fullTraceRows: [],
        pulseResponseRows: [],
        tauVoltageRows: [],
        sqrtFitRows: [],
        regressionWindowRows: [],
        whVoltageRows: [
          { pulseId: 'p1', pulseOrder: 1, medianVoltageV: 3.55, whEndpointResultCm2PerS: 1e-11, deltaEsV: -0.02, deltaEtV: -0.045 } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
          { pulseId: 'p2', pulseOrder: 2, medianVoltageV: 3.41, whEndpointResultCm2PerS: null, deltaEsV: 0, deltaEtV: -0.062 } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
        ],
      },
    };

    const uncalSocPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      gittXAxisMode: 'soc',
      gittSources: [gittSource],
      dcrSources: [],
    });
    expect(uncalSocPayload.gitt_samples[0].d_li_x_values).toEqual([]);
    expect(uncalSocPayload.gitt_samples[0].d_li_cm2_s).toEqual([]);
    expect(uncalSocPayload.gitt_samples[0].y_scale).toBeUndefined();
    expect(uncalSocPayload.gitt_samples[0].y_metric_mode).toBeUndefined();

    const progressPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      gittXAxisMode: 'progress',
      gittSources: [gittSource],
      dcrSources: [],
    });
    expect(progressPayload.gitt_samples[0].x_axis_mode).toBe('progress');
    expect(progressPayload.gitt_samples[0].x_axis_label).toBe('Half-Cycle Progress (%)');
    expect(progressPayload.gitt_samples[0].d_li_x_values).toEqual([20]);

    const etaPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      gittYMetricMode: 'overpotential',
      gittSources: [gittSource],
      dcrSources: [],
    });
    expect(etaPayload.reverse_dli_y).toBe(false);
    expect(etaPayload.gitt_samples[0]).toMatchObject({
      y_metric_mode: 'overpotential',
      y_scale: 'linear',
      y_axis_label: 'Overpotential \\g(h) (mV)',
      median_voltage_v: [3.55, 3.41],
      d_li_cm2_s: [25, 62],
    });

    const rAppPayload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      gittYMetricMode: 'apparent_r',
      gittSources: [gittSource],
      dcrSources: [],
    });
    expect(rAppPayload.gitt_samples[0]).toMatchObject({
      y_metric_mode: 'apparent_r',
      y_scale: 'linear',
      y_axis_label: 'Apparent Pulse R (\\g(W))',
      median_voltage_v: [3.55, 3.41],
      d_li_cm2_s: [12.5, 31],
    });

    const hppcSource: DcrDirectPlotSourceV1 = {
      sourceId: 'hppc',
      fileName: 'HPPC.ndax',
      canonicalRows: [],
      events: [
        {
          eventId: 'h1',
          protocolKind: 'hppc_bidirectional',
          pulsePolarity: 'discharge',
          eventTimeMin: 10,
          socPrePulsePct: 90,
          points: [{ key: '10s', reportedResistanceOhm: 0.03 }],
        },
        {
          eventId: 'h2',
          protocolKind: 'hppc_bidirectional',
          pulsePolarity: 'charge',
          eventTimeMin: 12,
          socPrePulsePct: 40,
          points: [{ key: '10s', reportedResistanceOhm: 0.025 }],
        },
      ] as unknown as DcrDirectPlotSourceV1['events'],
    };
    const timeOnlyDcirSource: DcrDirectPlotSourceV1 = {
      sourceId: 'dcir',
      fileName: 'DCIR_time_only.ndax',
      canonicalRows: [],
      events: [
        {
          eventId: 'd1',
          protocolKind: 'single_pulse',
          pulsePolarity: 'discharge',
          eventTimeMin: 25,
          socPrePulsePct: null,
          points: [{ key: '10s', reportedResistanceOhm: 0.05 }],
        },
      ] as unknown as DcrDirectPlotSourceV1['events'],
    };

    const mixedDcrPayload = buildPulseOriginExportPayloadV1({
      scope: 'dcr',
      stylePreset: 'nature_clean',
      dcrXAxisMode: 'auto',
      gittSources: [],
      dcrSources: [hppcSource, timeOnlyDcirSource],
    });
    expect(mixedDcrPayload.dcr_samples[0].dcr_x_label).toBe('Time (min)');
    expect(mixedDcrPayload.dcr_samples[0].dcr_x_values).toEqual([10, 12]);
    expect(mixedDcrPayload.dcr_samples[1].dcr_x_label).toBe('Time (min)');
    expect(mixedDcrPayload.dcr_samples[1].dcr_x_values).toEqual([25]);

    const nullMedianPlateauSource: GittDirectPlotSourceV1 = {
      sourceId: 'lfp-null-median',
      fileName: 'LFP_NoCapCol.csv',
      mobileIon: 'Li+',
      sequenceProfile: {
        pulses: [
          {
            pulseId: 'p-flat',
            sourceOrder: 1,
            polarity: 'discharge',
            halfCycleIndex: 1,
            branchId: 'discharge-1',
            twoPhasePlateauSuspected: true,
            displayEligible: false,
            overpotentialEligible: true,
            polarizationOverpotentialMv: 63.25,
            apparentPulseResistanceOhm: 1.465,
            cumulativeSpecificCapacityMahPerG: null,
            socPct: null,
            halfCycleProgressPct: 50,
          },
        ],
        summary: {} as UniversalGittSequenceProfileV1['summary'],
        advisories: [],
      } as unknown as UniversalGittSequenceProfileV1,
      eligibleMedianPulseIds: new Set(),
      bundle: {
        fullTraceRows: [],
        pulseResponseRows: [],
        tauVoltageRows: [],
        sqrtFitRows: [],
        regressionWindowRows: [],
        whVoltageRows: [
          { pulseId: 'p-flat', pulseOrder: 1, medianVoltageV: null, whEndpointResultCm2PerS: null, deltaEsV: 0, deltaEtV: -0.06325 } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
        ],
      },
    };
    const flatEtaProgress = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      gittXAxisMode: 'progress',
      gittYMetricMode: 'overpotential',
      includeTwoPhasePoints: true,
      gittSources: [nullMedianPlateauSource],
      dcrSources: [],
    });
    expect(flatEtaProgress.gitt_samples[0].d_li_x_values).toEqual([50]);
    expect(flatEtaProgress.gitt_samples[0].d_li_cm2_s).toEqual([63.25]);
    expect(flatEtaProgress.gitt_samples[0].median_voltage_v).toEqual([null]);
  });

  it('uses D_app label for Zn sequenceProfile, filters spherical Fo-exceeded points when hidden, and avoids legacy fallback on infeasible adaptive_early_sqrt_t', () => {
    const znSource: GittDirectPlotSourceV1 = {
      sourceId: 'zn-origin',
      fileName: 'Zn-MnO2-GITT.csv',
      mobileIon: 'Zn2+',
      sequenceProfile: {
        mobileIon: 'Zn2+',
        diffusivitySymbolPlain: 'D_app',
        diffusivitySymbolUi: 'D_app (Zn²⁺/H⁺)',
        diffusivitySymbolOrigin: '\\i(D)\\-(app)',
        pulses: [
          {
            pulseId: 'p1',
            sourceOrder: 1,
            polarity: 'discharge',
            halfCycleIndex: 1,
            branchId: 'discharge-1',
            twoPhasePlateauSuspected: false,
            sphericalFoBoundaryExceeded: false,
            displayEligible: true,
            overpotentialEligible: true,
          },
          {
            pulseId: 'p2',
            sourceOrder: 2,
            polarity: 'discharge',
            halfCycleIndex: 1,
            branchId: 'discharge-1',
            twoPhasePlateauSuspected: false,
            sphericalFoBoundaryExceeded: true,
            displayEligible: true,
            overpotentialEligible: true,
          },
        ],
      } as unknown as UniversalGittSequenceProfileV1,
      eligibleMedianPulseIds: new Set(['p1', 'p2']),
      bundle: {
        fullTraceRows: [],
        pulseResponseRows: [{ pulseId: 'p1', pulseOrder: 1, segment: 'pulse', timeMinutes: 1, voltageV: 1.38 }],
        tauVoltageRows: [10, 20, 30].map((t) => ({ pulseId: 'p1', pulseOrder: 1, sqrtTauSqrtS: Math.sqrt(t), voltageV: 1.4 - 0.01 * Math.sqrt(t) })),
        sqrtFitRows: [10, 20, 30].map((t) => ({
          pulseId: 'p1',
          pulseOrder: 1,
          timeS: t,
          sqrtTimeSqrtS: Math.sqrt(t),
          voltageV: 1.4 - 0.01 * Math.sqrt(t),
          inAutomaticFitWindow: false,
          usedByLegacyFirst5: true,
          usedByCfx10s: true,
          usedByAdaptiveEarly: false,
          usedByCfx4To25: false,
          usedByCfx1To64: true,
          usedByManual: false,
          fitSelectionSource: null,
          fitSlopeVPerSqrtS: null,
          fitInterceptV: null,
          fitRSquared: null,
        })),
        regressionWindowRows: [],
        whVoltageRows: [
          { pulseId: 'p1', pulseOrder: 1, medianVoltageV: 1.38, whEndpointResultCm2PerS: 2e-11, deltaEsV: -0.02, deltaEtV: -0.04 } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
          { pulseId: 'p2', pulseOrder: 2, medianVoltageV: 1.32, whEndpointResultCm2PerS: 9e-10, deltaEsV: -0.02, deltaEtV: -0.05 } as GittDirectPlotSourceV1['bundle']['whVoltageRows'][number],
        ],
      },
    };
    const payload = buildPulseOriginExportPayloadV1({
      scope: 'gitt',
      stylePreset: 'nature_clean',
      includeSphericalFoExceededPoints: false,
      gittSources: [znSource],
      dcrSources: [],
    });
    expect(payload.gitt_samples[0].y_axis_label).toBe('\\i(D)\\-(app) (cm\\+(2) s\\+(-1))');
    expect(payload.gitt_samples[0].d_li_cm2_s).toEqual([2e-11]);
    expect(payload.gitt_samples[0].tau_fit_slope).toBeUndefined();
    expect(payload.gitt_samples[0].tau_fit_sqrt_s).toBeUndefined();
    expect(payload.gitt_samples[0].tau_fit_omitted).toBe(true);
  });
});
