import { describe, expect, it } from 'vitest';
import { createPotentiostaticDemoDataset } from '../../adapters/potentiostatic/caDemo';
import { defaultSpectrumSettings } from '../../eis/spectrumState';
import type { EisSpectrumSettings, FitOutcome, SpectrumData } from '../../eis/types';
import {
  buildTransferenceOriginPayload,
  buildTransferenceWorkbookSheets,
  evaluateTransferenceDataset,
} from '../../workspaces/kinetics/transferenceExport';
import {
  IDEAL_RATIO_REFERENCE_LABEL,
  analyzeTransferenceTransient,
  evaluateBruceVincentCore,
  extractEisResistancePair,
  type CaTransientDataset,
} from './index';

function makeSyntheticCaDataset(params: {
  timeS: number[];
  currentA: number[];
  detectedDeltaVMv?: number | null;
  fileName?: string;
}): CaTransientDataset {
  return {
    datasetId: 'ca-synthetic-test',
    fileName: params.fileName ?? 'synthetic_ca.csv',
    sourcePath: params.fileName ?? 'synthetic_ca.csv',
    contentSignature: 'sig-synthetic-v1',
    sourceFormat: 'tabular_csv',
    timeS: params.timeS,
    currentA: params.currentA,
    potentialV: null,
    stepOnsetTimeS: 0,
    rawTimeOffsetS: 0,
    detectedDeltaVMv: params.detectedDeltaVMv ?? 10,
    headerInitialCurrentA: null,
    headerSampleIntervalS:
      params.timeS.length >= 2 ? params.timeS[1] - params.timeS[0] : 1,
    defaultPairedResistances: null,
    warnings: [],
  };
}

function makeMockEisSpectrum(pathKey: string): SpectrumData {
  return {
    metadata: {
      file_path: pathKey,
      technique: 'PEIS',
      instrument_model: 'VMP3',
      acquired_at: null,
      note: '',
      header: {},
      source_format: 'mpt',
    },
    freq_hz: [100000, 10000, 1000, 100, 10, 1],
    z_real_ohm: [20, 25, 45, 75, 95, 100],
    z_imag_ohm: [-1, -8, -22, -18, -6, -2],
    z_mod_ohm: [20, 26.2, 50.1, 77.1, 95.2, 100],
    phase_deg: [-2.8, -17.7, -26.0, -13.5, -3.6, -1.1],
  };
}

function makeCleanEisFit(
  modelKey: string,
  parameters: Record<string, number>,
  status: 'ok' | 'warn' | 'failed' = 'ok',
): FitOutcome {
  return {
    model_key: modelKey,
    model_label: modelKey,
    status,
    message: '',
    parameters,
    statistics: { rss: 1e-4 },
    predicted_real_ohm: null,
    predicted_imag_ohm: null,
    masked_points: 0,
    preprocess_actions: [],
    fallback_from: null,
    diagnosis_type: 'ok',
    diagnosis_severity: 'info',
    diagnosis_explanation: '',
    diagnosis_suggestions: [],
    confidence_intervals: {},
    correlation_matrix_max: null,
    applied_conditions: {
      requested_model_key: modelKey,
      resolved_model_key: modelKey,
      remove_inductive: true,
      f_min_hz: null,
      f_max_hz: null,
      excluded_indices: [],
      manual_splits: null,
      total_points: 6,
      used_points: 6,
      effective_f_min_hz: 1,
      effective_f_max_hz: 100000,
    },
  };
}

describe('Evans–Vincent–Bruce transference solver & physical QC guards', () => {
  it('reproduces exact closed-form analytical solutions (symmetric 0.500000 and asymmetric 0.41015625)', () => {
    const sym = evaluateBruceVincentCore({
      deltaVMv: 10,
      i0A: 100e-6,
      issA: 50e-6,
      r0Ohm: 20,
      rssOhm: 40,
    });
    expect(sym.qcStatus).toBe('pass');
    expect(sym.tPlusBv).not.toBeNull();
    expect(sym.tPlusBv!).toBeCloseTo(0.5, 12);
    expect(sym.rawUnclampedTPlus!).toBeCloseTo(0.5, 12);
    expect(sym.tPlusIdeal!).toBeCloseTo(0.5, 12);
    expect(sym.idealReferenceLabel).toBe(IDEAL_RATIO_REFERENCE_LABEL);

    const asym = evaluateBruceVincentCore({
      deltaVMv: 10,
      i0A: 120e-6,
      issA: 45e-6,
      r0Ohm: 25,
      rssOhm: 80,
    });
    expect(asym.qcStatus).toBe('pass');
    expect(asym.tPlusBv).not.toBeNull();
    expect(asym.tPlusBv!).toBeCloseTo(0.41015625, 12);
    expect(asym.rawUnclampedTPlus!).toBeCloseTo(0.41015625, 12);
    expect(asym.tPlusIdeal!).toBeCloseTo(0.375, 12);

    // Negative polarization step (-10 mV with negative currents) yields identical t_+
    const negPolarity = evaluateBruceVincentCore({
      deltaVMv: -10,
      i0A: -120e-6,
      issA: -45e-6,
      r0Ohm: 25,
      rssOhm: 80,
    });
    expect(negPolarity.qcStatus).toBe('pass');
    expect(negPolarity.tPlusBv!).toBeCloseTo(0.41015625, 12);
  });

  it('never clamps t_+ >= 1 or <= 0 to [0, 1], rejecting tPlusBv while exposing rawUnclampedTPlus in diagnostics', () => {
    // Exact algebraic raw value = (57.5 * (10 - 2)) / (100 * (10 - 6)) = 460 / 400 = 1.150
    const overUnity = evaluateBruceVincentCore({
      deltaVMv: 10,
      i0A: 100e-6,
      issA: 57.5e-6,
      r0Ohm: 20,
      rssOhm: 6e-3 / 57.5e-6,
    });
    expect(overUnity.qcStatus).toBe('rejected');
    expect(overUnity.qcCodes).toContain('unphysical_t_plus_out_of_unit_interval');
    expect(overUnity.tPlusBv).toBeNull();
    expect(overUnity.rawUnclampedTPlus).not.toBeNull();
    expect(overUnity.rawUnclampedTPlus!).toBeCloseTo(1.15, 10);
    expect(overUnity.diagnostics.join(' ')).toContain('1.150');

    // Exact t_+ = 1.0 boundary is also rejected (pure single-ion requires < 1 in BV model or explicit review)
    const exactUnity = evaluateBruceVincentCore({
      deltaVMv: 10,
      i0A: 100e-6,
      issA: 100e-6,
      r0Ohm: 20,
      rssOhm: 20,
    });
    expect(exactUnity.qcStatus).toBe('rejected');
    expect(exactUnity.tPlusBv).toBeNull();
    expect(exactUnity.rawUnclampedTPlus).toBeCloseTo(1.0, 12);
  });

  it('rejects ohmic collapse, ill-conditioned denominators (< 2% bias margin), and reversed currents', () => {
    // Initial interfacial voltage drop I0 * R0 = 12 mV > 10 mV applied bias
    const collapse = evaluateBruceVincentCore({
      deltaVMv: 10,
      i0A: 100e-6,
      issA: 40e-6,
      r0Ohm: 120,
      rssOhm: 120,
    });
    expect(collapse.qcStatus).toBe('rejected');
    expect(collapse.qcCodes).toContain('interfacial_drop_exceeds_bias');
    expect(collapse.tPlusBv).toBeNull();

    // Ill-conditioned denominator: (10 mV - 50 µA * 198 Ω) / 10 mV = 0.1 mV / 10 mV = 1.0% < 2.0%
    const illCond = evaluateBruceVincentCore({
      deltaVMv: 10,
      i0A: 100e-6,
      issA: 50e-6,
      r0Ohm: 50,
      rssOhm: 198,
    });
    expect(illCond.qcStatus).toBe('rejected');
    expect(illCond.qcCodes).toContain('ill_conditioned_denominator');
    expect(illCond.tPlusBv).toBeNull();

    // Sign reversal between I0 and Iss
    const reversed = evaluateBruceVincentCore({
      deltaVMv: 10,
      i0A: 100e-6,
      issA: -15e-6,
      r0Ohm: 20,
      rssOhm: 40,
    });
    expect(reversed.qcStatus).toBe('rejected');
    expect(reversed.qcCodes).toContain('non_positive_or_reversed_current');
    expect(reversed.tPlusBv).toBeNull();

    // Bias > 25 mV marks review ('large_polarization_bias')
    const largeBias = evaluateBruceVincentCore({
      deltaVMv: 50,
      i0A: 500e-6,
      issA: 250e-6,
      r0Ohm: 20,
      rssOhm: 40,
    });
    expect(largeBias.qcStatus).toBe('review');
    expect(largeBias.qcCodes).toContain('large_polarization_bias');
    expect(largeBias.tPlusBv!).toBeCloseTo(0.5, 10);
  });

  it('rejects unreached steady-state drift (> 15%), flags moderate drift (3%–15%), and recovers delayed I0 via short-time log extrapolation', () => {
    // 1. Moderate drift (~9.8% in last 15% window) -> 'review' ('moderate_steady_state_drift')
    const modDecayT: number[] = [];
    const modDecayI: number[] = [];
    for (let k = 0; k <= 100; k += 1) {
      const t = k * 10;
      modDecayT.push(t);
      modDecayI.push(20e-6 + 80e-6 * Math.exp(-t / 900));
    }
    const modRes = analyzeTransferenceTransient(
      makeSyntheticCaDataset({ timeS: modDecayT, currentA: modDecayI }),
      { deltaVMv: 10, manualR0Ohm: 20, manualRssOhm: 40 },
    );
    expect(modRes.qcStatus).toBe('review');
    expect(modRes.qcCodes).toContain('moderate_steady_state_drift');

    // 2. Severe unreached steady-state (~38% drift in last 15% window > 15%) -> 'rejected'
    const fastDecayT: number[] = [];
    const fastDecayI: number[] = [];
    for (let k = 0; k <= 100; k += 1) {
      const t = k * 10;
      fastDecayT.push(t);
      fastDecayI.push(5e-6 + 95e-6 * Math.exp(-t / 420));
    }
    const unreachedDs = makeSyntheticCaDataset({ timeS: fastDecayT, currentA: fastDecayI });
    const unreachedRes = analyzeTransferenceTransient(unreachedDs, {
      deltaVMv: 10,
      manualR0Ohm: 20,
      manualRssOhm: 40,
    });
    expect(unreachedRes.qcStatus).toBe('rejected');
    expect(unreachedRes.qcCodes).toContain('steady_state_not_reached');
    expect(unreachedRes.tPlusBv).toBeNull();

    // Coarse initial sampling (first sample at t1 = 4.0 s > 2.0 s) on single-exponential decay
    // I(t) = 50 µA + 50 µA * exp(-t / 60): true I0 = 100 µA, Iss = 50 µA
    const delayedT: number[] = [];
    const delayedI: number[] = [];
    for (let t = 4; t <= 2400; t += 4) {
      delayedT.push(t);
      delayedI.push(50e-6 + 50e-6 * Math.exp(-t / 60));
    }
    const delayedDs = makeSyntheticCaDataset({ timeS: delayedT, currentA: delayedI });
    const extrapRes = analyzeTransferenceTransient(delayedDs, {
      deltaVMv: 10,
      i0Mode: 'short_time_log_extrapolation',
      manualR0Ohm: 20,
      manualRssOhm: 40,
    });
    expect(extrapRes.qcCodes).toContain('coarse_initial_sampling');
    expect(extrapRes.qcStatus).toBe('review');
    expect(extrapRes.i0Source).toBe('short_time_log_extrapolation');
    expect(extrapRes.i0EffA).toBeCloseTo(100e-6, 7);
    expect(extrapRes.tPlusBv!).toBeCloseTo(0.5, 4);
  });

  it('enforces EIS fit freshness (needsRefit interception), shared interfacial mode, custom circuits, and blocking rejection', () => {
    const demoDs = createPotentiostaticDemoDataset();
    const sPre = makeMockEisSpectrum('cell_pre_eis.mpt');
    const sPost = makeMockEisSpectrum('cell_post_eis.mpt');

    const fitPreDouble = makeCleanEisFit('zview_double_rq_qrwo', {
      Rs: 60,
      Rsei: 15,
      Q1: 1e-6,
      n1: 0.9,
      Rct: 25,
      Q2: 1e-5,
      n2: 0.85,
      Wo_R: 20,
      Wo_T: 5,
      Wo_P: 0.5,
    });
    const fitPostDouble = makeCleanEisFit('zview_double_rq_qrwo', {
      Rs: 61,
      Rsei: 18,
      Q1: 1e-6,
      n1: 0.9,
      Rct: 27,
      Q2: 1e-5,
      n2: 0.85,
      Wo_R: 22,
      Wo_T: 5,
      Wo_P: 0.5,
    });

    const cleanSettingsMap: Record<string, EisSpectrumSettings> = {
      'cell_pre_eis.mpt': { ...defaultSpectrumSettings(), modelKey: 'zview_double_rq_qrwo' },
      'cell_post_eis.mpt': { ...defaultSpectrumSettings(), modelKey: 'zview_double_rq_qrwo' },
    };

    // 1. Clean paired double-arc fit under total_interfacial: R0 = 15+25 = 40 Ω, Rss = 18+27 = 45 Ω
    const cleanEval = evaluateTransferenceDataset({
      dataset: demoDs,
      config: {
        resistanceSource: 'eis_pair',
        beforeEisKey: 'cell_pre_eis.mpt',
        afterEisKey: 'cell_post_eis.mpt',
        interfacialResistanceMode: 'total_interfacial',
      },
      eisSpectra: [sPre, sPost],
      eisFitsByKey: {
        'cell_pre_eis.mpt': fitPreDouble,
        'cell_post_eis.mpt': fitPostDouble,
      },
      eisSettingsByKey: cleanSettingsMap,
      eisDirtyByKey: {},
    });
    expect(cleanEval.qcStatus).toBe('pass');
    expect(cleanEval.r0Ohm).toBe(40);
    expect(cleanEval.rssOhm).toBe(45);
    expect(cleanEval.rb0Ohm).toBe(60);
    expect(cleanEval.rbSsOhm).toBe(61);
    expect(cleanEval.tPlusBv!).toBeCloseTo(0.4709, 3);

    // 2. Stale EIS fit via eisDirtyByKey === true -> strictly intercepted, never computes with stale parameters!
    const dirtyFlagEval = evaluateTransferenceDataset({
      dataset: demoDs,
      config: {
        resistanceSource: 'eis_pair',
        beforeEisKey: 'cell_pre_eis.mpt',
        afterEisKey: 'cell_post_eis.mpt',
      },
      eisSpectra: [sPre, sPost],
      eisFitsByKey: {
        'cell_pre_eis.mpt': fitPreDouble,
        'cell_post_eis.mpt': fitPostDouble,
      },
      eisSettingsByKey: cleanSettingsMap,
      eisDirtyByKey: { 'cell_post_eis.mpt': true },
    });
    expect(dirtyFlagEval.qcStatus).toBe('rejected');
    expect(dirtyFlagEval.qcCodes).toContain('stale_eis_fit');
    expect(dirtyFlagEval.tPlusBv).toBeNull();
    expect(dirtyFlagEval.rawUnclampedTPlus).toBeNull();
    expect(dirtyFlagEval.r0Ohm).toBeNull();
    expect(dirtyFlagEval.rssOhm).toBeNull();

    // 3. Stale EIS fit via modified spectrum settings (fMaxHz changed after single fit, dirtyFlag undefined)
    const driftedSettingsEval = evaluateTransferenceDataset({
      dataset: demoDs,
      config: {
        resistanceSource: 'eis_pair',
        beforeEisKey: 'cell_pre_eis.mpt',
        afterEisKey: 'cell_post_eis.mpt',
      },
      eisSpectra: [sPre, sPost],
      eisFitsByKey: {
        'cell_pre_eis.mpt': fitPreDouble,
        'cell_post_eis.mpt': fitPostDouble,
      },
      eisSettingsByKey: {
        ...cleanSettingsMap,
        'cell_pre_eis.mpt': { ...cleanSettingsMap['cell_pre_eis.mpt'], fMaxHz: 5000 },
      },
      eisDirtyByKey: {},
    });
    expect(driftedSettingsEval.qcStatus).toBe('rejected');
    expect(driftedSettingsEval.qcCodes).toContain('stale_eis_fit');
    expect(driftedSettingsEval.tPlusBv).toBeNull();

    // 4. Custom circuit pureDcRp - Rs & pure blocking electrode rejection
    const customPair = extractEisResistancePair({
      beforeFit: {
        model_key: 'custom:R0-(R1||Q1)-(R2||Q2)',
        status: 'ok',
        parameters: { R0: 20, R1: 15, Q1_T: 1e-6, Q1_P: 0.9, R2: 25, Q2_T: 1e-5, Q2_P: 0.85 },
      },
      afterFit: {
        model_key: 'custom:R0-(R1||Q1)-(R2||Q2)',
        status: 'ok',
        parameters: { R0: 21, R1: 18, Q1_T: 1e-6, Q1_P: 0.9, R2: 27, Q2_T: 1e-5, Q2_P: 0.85 },
      },
      interfacialMode: 'total_interfacial',
    });
    expect(customPair.ok).toBe(true);
    expect(customPair.r0Ohm).toBe(40);
    expect(customPair.rssOhm).toBe(45);

    const blockingPair = extractEisResistancePair({
      beforeFit: {
        model_key: 'blocking',
        status: 'ok',
        parameters: { Rs: 20, Q: 1e-5, n: 0.92 },
      },
      afterFit: {
        model_key: 'custom:R0-Q1',
        status: 'ok',
        parameters: { R0: 20, Q1_T: 1e-5, Q1_P: 0.92 },
      },
      interfacialMode: 'total_interfacial',
    });
    expect(blockingPair.ok).toBe(false);
    expect(blockingPair.qcCodes).toContain('blocking_or_missing_interfacial_resistance');

    // 5. Workbook sheets & Origin JSON payload export structure
    const sheets = buildTransferenceWorkbookSheets(demoDs, cleanEval);
    expect(sheets.map((s) => s.name)).toEqual([
      'BV_Summary',
      'BV_Transient_Trace',
      'BV_Log_Decay_Diag',
    ]);
    const originPayload = buildTransferenceOriginPayload(demoDs, cleanEval, 'nature_clean');
    expect(originPayload.schema_version).toBe('transference_origin_v1');
    expect(originPayload.style_preset).toBe('nature_clean');
    expect(originPayload.t_plus_bv!).toBeCloseTo(cleanEval.tPlusBv!, 8);
  });
});
