import { describe, expect, it, vi } from 'vitest';
import * as eisBridge from '../../eis/bridge';
import {
  computeActiveFitPointMask,
  defaultSpectrumSettings,
  getSpectrumFitBadgeState,
  modelHasInductorElement,
  spectrumKey,
} from '../../eis/spectrumState';
import type { BatchSummary, FitOutcome, SpectrumData } from '../../eis/types';
import { prepareOperandoDemoSession, runOperandoDemoTauriFit } from '../../shell/sessionDemoHelper';
import {
  DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
  evaluateConductivityArrheniusFromCrossModal,
} from '../crossModal/ConductivityArrheniusSection';
import { createDefaultEisDerivedState, evaluateEisDerivedBundle } from './EisDerivedViews';
import { buildDrtCacheSignature, buildDrtOptionTag } from './eisShared';
import { validateDrtLambdaConfig } from './useEisExportAndDrtActions';

function makeSpec(filePath: string, tempC?: number): SpectrumData {
  return {
    metadata: {
      file_path: filePath,
      technique: 'A.C. Impedance',
      instrument_model: 'Test',
      acquired_at: null,
      note: tempC !== undefined ? `${tempC}C` : '',
      header: tempC !== undefined ? { Temperature: `${tempC} C` } : {},
      source_format: 'txt',
    },
    freq_hz: [1e5, 1e4, 1e3, 100, 10, 1],
    z_real_ohm: [5.0, 5.2, 8.0, 20.0, 35.0, 45.0],
    z_imag_ohm: [1.2, -0.5, -4.0, -10.0, -6.0, -2.0],
    z_mod_ohm: [5.14, 5.22, 8.94, 22.36, 35.51, 45.04],
    phase_deg: [13.5, -5.5, -26.5, -26.5, -9.7, -2.5],
  };
}

function makeCleanFit(modelKey: string, parameters: Record<string, number>, fMaxHz: number | null = null): FitOutcome {
  return {
    model_key: modelKey,
    model_label: modelKey,
    status: 'ok',
    message: '',
    parameters,
    statistics: {},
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
      remove_inductive: !modelHasInductorElement(modelKey),
      f_min_hz: null,
      f_max_hz: fMaxHz,
      excluded_indices: [],
      manual_splits: null,
      total_points: 6,
      used_points: 6,
      effective_f_min_hz: 1,
      effective_f_max_hz: 1e5,
    },
  };
}

describe('Round 1 Codex review regression guards', () => {
  it('excludes single-fit spectrum whose settings changed without explicit dirtyFlag=true in CrossModal Arrhenius', () => {
    const s25 = makeSpec('cell_25C.txt', 25);
    const s40 = makeSpec('cell_40C.txt', 40);
    const s60 = makeSpec('cell_60C.txt', 60);
    const f25 = makeCleanFit('zview_segmented_rq_rwo', { Rs: 100 }, null);
    const f40 = makeCleanFit('zview_segmented_rq_rwo', { Rs: 50 }, null);
    const f60 = makeCleanFit('zview_segmented_rq_rwo', { Rs: 25 }, null);

    // User edited fMaxHz on s40 after single-fit (dirtyByKey[k40] is undefined, NOT true!)
    const editedSettings40 = { ...defaultSpectrumSettings(), fMaxHz: 10000 };
    const badge40 = getSpectrumFitBadgeState(f40, editedSettings40, undefined);
    expect(badge40.needsRefit).toBe(true);

    const bundle = evaluateConductivityArrheniusFromCrossModal({
      eisPoints: [
        {
          idx: 0,
          key: s25.metadata.file_path,
          fileName: 'cell_25C.txt',
          sampleId: 'cell',
          hasExplicitSampleId: true,
          shortLabel: '25C',
          voltageV: null,
          temperatureC: 25,
          timeMin: null,
          fit: f25,
          isDirty: getSpectrumFitBadgeState(f25, defaultSpectrumSettings(), undefined).needsRefit,
          metricVal: 100,
        },
        {
          idx: 1,
          key: s40.metadata.file_path,
          fileName: 'cell_40C.txt',
          sampleId: 'cell',
          hasExplicitSampleId: true,
          shortLabel: '40C',
          voltageV: null,
          temperatureC: 40,
          timeMin: null,
          fit: f40,
          isDirty: badge40.needsRefit,
          metricVal: 50,
        },
        {
          idx: 2,
          key: s60.metadata.file_path,
          fileName: 'cell_60C.txt',
          sampleId: 'cell',
          hasExplicitSampleId: true,
          shortLabel: '60C',
          voltageV: null,
          temperatureC: 60,
          timeMin: null,
          fit: f60,
          isDirty: getSpectrumFitBadgeState(f60, defaultSpectrumSettings(), undefined).needsRefit,
          metricVal: 25,
        },
      ],
      eisSpectra: [s25, s40, s60],
      state: DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
    });

    // Stale s40 is excluded -> only 2 clean spectra remain (< 3 required), so fitResult is null!
    expect(
      bundle.excludedSamples.some(
        (ex) => ex.key === s40.metadata.file_path && ex.reasonCode === 'fit_dirty',
      ),
    ).toBe(true);
    expect(bundle.fitResult).toBeNull();
  });

  it('tracks live refitted Rs and L dynamically in EisDerivedViews without locking initial defaults', () => {
    const sp = makeSpec('cap_test.txt');
    const fit1 = makeCleanFit('zview_inductive_double_lrqqrwo', { Rs: 5, L: 1e-6, Rsei: 10, Q1: 1e-5, n1: 0.9, Rct: 30, Q2: 1e-4, n2: 0.85 });
    const state = {
      ...createDefaultEisDerivedState(sp, fit1),
      capMode: 'interfacial_sub_rs_l' as const,
    };
    expect(state.subRsOhm).toBe('');
    expect(state.subInductanceH).toBe('');

    const ev1 = evaluateEisDerivedBundle({ spectrum: sp, fit: fit1, isFitDirty: false, state });
    expect(ev1.complexCap.appliedSubtractedRsOhm).toBe(5);
    expect(ev1.complexCap.appliedSubtractedInductanceH).toBe(1e-6);

    // Refit updates Rs: 5 -> 8, L: 1e-6 -> 2e-6 on the exact same derived state
    const fit2 = makeCleanFit('zview_inductive_double_lrqqrwo', { Rs: 8, L: 2e-6, Rsei: 10, Q1: 1e-5, n1: 0.9, Rct: 30, Q2: 1e-4, n2: 0.85 });
    const ev2 = evaluateEisDerivedBundle({ spectrum: sp, fit: fit2, isFitDirty: false, state });
    expect(ev2.complexCap.appliedSubtractedRsOhm).toBe(8);
    expect(ev2.complexCap.appliedSubtractedInductanceH).toBe(2e-6);

    // Custom circuit top-level L1 and R0 are also resolved automatically
    const fitCustom = makeCleanFit('custom:L1-R0-(R1||Q1)', { L1: 3e-6, R0: 6.5, R1: 20, Q1_T: 1e-5, Q1_P: 0.9 });
    const evCustom = evaluateEisDerivedBundle({ spectrum: sp, fit: fitCustom, isFitDirty: false, state });
    expect(evCustom.complexCap.appliedSubtractedRsOhm).toBe(6.5);
    expect(evCustom.complexCap.appliedSubtractedInductanceH).toBe(3e-6);
  });

  it('retains Z_imag > 0 points in computeActiveFitPointMask when custom circuit contains L element', () => {
    const sp = makeSpec('ind_mask.txt'); // index 0 has z_imag_ohm = +1.2 > 0
    expect(modelHasInductorElement('custom:L1-R0-(R1||Q1)')).toBe(true);
    expect(modelHasInductorElement('custom:R0+parallel(L_lead, R1)')).toBe(true);
    expect(modelHasInductorElement('custom:R0+parallel(R1, Q1)')).toBe(false);
    expect(modelHasInductorElement('custom:R0-Tlm1-Tlms2')).toBe(false);

    const indMask = computeActiveFitPointMask(sp, {
      ...defaultSpectrumSettings(),
      modelKey: 'custom:L1-R0-(R1||Q1)',
      removeInductive: true,
    });
    expect(indMask[0]).toBe(true);

    const nonIndMask = computeActiveFitPointMask(sp, {
      ...defaultSpectrumSettings(),
      modelKey: 'custom:R0-(R1||Q1)',
      removeInductive: true,
    });
    expect(nonIndMask[0]).toBe(false);
  });

  it('rejects empty or invalid manual DRT lambda and invalidates option tags on parameter changes', () => {
    for (const bad of ['', '   ', 'abc', '0', '-2', 'NaN']) {
      const v = validateDrtLambdaConfig('manual', bad);
      expect(v.ok).toBe(false);
    }
    const okManual = validateDrtLambdaConfig('manual', '2.5e-4');
    expect(okManual).toEqual({ ok: true, lambda: 2.5e-4 });
    expect(validateDrtLambdaConfig('gcv', '')).toEqual({ ok: true, lambda: null });
    expect(validateDrtLambdaConfig('l_curve', 'bad')).toEqual({ ok: true, lambda: null });

    const sp = makeSpec('drt.txt');
    const t1 = buildDrtOptionTag(25, 'gcv', '', 1);
    const t2 = buildDrtOptionTag(25, 'gcv', '', 2);
    const t3 = buildDrtOptionTag(25, 'manual', '1e-3', 2);
    expect(t1).not.toBe(t2);
    expect(t2).not.toBe(t3);
    expect(buildDrtCacheSignature([sp], buildDrtOptionTag(25, 'gcv', '', 1))).not.toBe(
      buildDrtCacheSignature([sp], buildDrtOptionTag(35, 'gcv', '', 1)),
    );
  });

  it('reads live demo spectra AFTER await fitBatchSpectra so demo fits are never dropped against pre-await empty refs', async () => {
    const prepared = prepareOperandoDemoSession();
    let liveSpectra: SpectrumData[] = [];
    let liveSettings = {};
    const fakeBatch: BatchSummary = {
      model_key: 'zview_double_rq_qrwo',
      model_label: 'double',
      n_total: prepared.spectra.length,
      n_ok: prepared.spectra.length,
      n_warn: 0,
      n_failed: 0,
      items: prepared.spectra.map((sp) => ({
        file: sp.metadata.file_path,
        label: sp.metadata.file_path,
        quality: null,
        fit: makeCleanFit('zview_double_rq_qrwo', { Rs: 4, Rsei: 10, Q1: 1e-5, n1: 0.9, Rct: 25, Q2: 1e-4, n2: 0.85 }),
        error: null,
      })),
    };
    const spy = vi.spyOn(eisBridge, 'fitBatchSpectra').mockImplementation(async () => {
      liveSpectra = prepared.spectra;
      liveSettings = prepared.demoSettings;
      return fakeBatch;
    });

    const out = await runOperandoDemoTauriFit({
      prepared,
      getLiveState: () => ({
        liveSpectra,
        currentFits: {},
        currentDirty: {},
        currentSettingsByKey: liveSettings,
      }),
      isStillValid: () => true,
    });
    spy.mockRestore();

    expect(out).not.toBeNull();
    expect(out?.acceptedCount).toBe(prepared.spectra.length);
    expect(Object.keys(out?.nextFits ?? {})).toHaveLength(prepared.spectra.length);
    expect(out?.nextFits[spectrumKey(prepared.spectra[0])]).toBeDefined();
  });
});
