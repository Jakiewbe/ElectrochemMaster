import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as eisBridge from '../../eis/bridge';
import {
  computeActiveFitPointMask,
  defaultSpectrumSettings,
  getSpectrumFitBadgeState,
  modelHasInductorElement,
  spectrumContentSignature,
  spectrumKey,
} from '../../eis/spectrumState';
import type { BatchSummary, FitOutcome, NativeDrtResult, SpectrumData } from '../../eis/types';
import { prepareOperandoDemoSession, runOperandoDemoTauriFit } from '../../shell/sessionDemoHelper';
import {
  DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
  evaluateConductivityArrheniusFromCrossModal,
} from '../crossModal/ConductivityArrheniusSection';
import { resolveBatchDrtDisplayState } from './EisBatchViews';
import {
  createDefaultEisDerivedState,
  evaluateEisDerivedBundle,
  resolveSpectrumDerivedState,
} from './EisDerivedViews';
import { buildDrtCacheSignature, buildDrtOptionTag, spectrumDrtIdentity } from './eisShared';
import { validateDrtLambdaConfig } from './useEisExportAndDrtActions';

function makeSpec(filePath: string, tempC?: number, scale = 1): SpectrumData {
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
    z_real_ohm: [5.0, 5.2, 8.0, 20.0, 35.0, 45.0].map((v) => v * scale),
    z_imag_ohm: [1.2, -0.5, -4.0, -10.0, -6.0, -2.0].map((v) => v * scale),
    z_mod_ohm: [5.14, 5.22, 8.94, 22.36, 35.51, 45.04].map((v) => v * scale),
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
  it('excludes ONLY the edited single-fit spectrum while keeping 3 clean spectra in CrossModal Arrhenius', () => {
    const cleanSettings = { ...defaultSpectrumSettings(), modelKey: 'zview_segmented_rq_rwo' };
    const s25 = makeSpec('cell_25C.txt', 25);
    const s40 = makeSpec('cell_40C.txt', 40);
    const s60 = makeSpec('cell_60C.txt', 60);
    const s80 = makeSpec('cell_80C.txt', 80);
    const f25 = makeCleanFit('zview_segmented_rq_rwo', { Rs: 120 }, null);
    const f40 = makeCleanFit('zview_segmented_rq_rwo', { Rs: 5 }, null); // outlier edited without refit
    const f60 = makeCleanFit('zview_segmented_rq_rwo', { Rs: 35 }, null);
    const f80 = makeCleanFit('zview_segmented_rq_rwo', { Rs: 18 }, null);

    expect(getSpectrumFitBadgeState(f25, cleanSettings, undefined).needsRefit).toBe(false);
    expect(getSpectrumFitBadgeState(f60, cleanSettings, undefined).needsRefit).toBe(false);
    expect(getSpectrumFitBadgeState(f80, cleanSettings, undefined).needsRefit).toBe(false);

    // User edited fMaxHz on s40 after single-fit (dirtyByKey[k40] is undefined, NOT true!)
    const editedSettings40 = { ...cleanSettings, fMaxHz: 10000 };
    const badge40 = getSpectrumFitBadgeState(f40, editedSettings40, undefined);
    expect(badge40.needsRefit).toBe(true);

    const mkPoint = (idx: number, sp: SpectrumData, tempC: number, fit: FitOutcome, isDirty: boolean) => ({
      idx,
      key: sp.metadata.file_path,
      fileName: sp.metadata.file_path,
      sampleId: 'cell',
      hasExplicitSampleId: true,
      shortLabel: `${tempC}C`,
      voltageV: null,
      temperatureC: tempC,
      timeMin: null,
      fit,
      isDirty,
      metricVal: fit.parameters.Rs,
    });

    const bundle = evaluateConductivityArrheniusFromCrossModal({
      eisPoints: [
        mkPoint(0, s25, 25, f25, false),
        mkPoint(1, s40, 40, f40, badge40.needsRefit),
        mkPoint(2, s60, 60, f60, false),
        mkPoint(3, s80, 80, f80, false),
      ],
      eisSpectra: [s25, s40, s60, s80],
      state: DEFAULT_CONDUCTIVITY_ARRHENIUS_STATE,
    });

    // ONLY s40 is excluded; the 3 unedited spectra remain in the Arrhenius regression!
    expect(bundle.excludedSamples).toHaveLength(1);
    expect(bundle.excludedSamples[0].key).toBe(s40.metadata.file_path);
    expect(bundle.excludedSamples[0].reasonCode).toBe('fit_dirty');
    expect(bundle.fitResult).not.toBeNull();
    expect(bundle.fitResult?.points.map((p) => p.key).sort()).toEqual([
      s25.metadata.file_path,
      s60.metadata.file_path,
      s80.metadata.file_path,
    ]);
  });

  it('produces identical Rs, L, and effective capacitance across associative custom circuit parenthesizations', () => {
    const sp = makeSpec('cap_test.txt');
    const params = { R0: 6.5, L1: 3e-6, R1: 100, R2: 100, Q1_T: 1e-4, Q1_P: 0.85 };
    const state = {
      ...createDefaultEisDerivedState(sp, null),
      capMode: 'interfacial_sub_rs_l' as const,
      rbSource: 'fit_Rs' as const,
    };

    const evFlat = evaluateEisDerivedBundle({
      spectrum: sp,
      fit: makeCleanFit('custom:R0+L1+parallel(R1,R2,Q1)', params),
      state,
    });
    const evGrpS = evaluateEisDerivedBundle({
      spectrum: sp,
      fit: makeCleanFit('custom:(R0+L1)+parallel(R1,R2,Q1)', params),
      state,
    });
    const evGrpP = evaluateEisDerivedBundle({
      spectrum: sp,
      fit: makeCleanFit('custom:R0+L1+((R1||R2)||Q1)', params),
      state,
    });

    expect(evGrpS.resolvedRbOhm).toBe(6.5);
    expect(evGrpS.complexCap.appliedSubtractedRsOhm).toBe(6.5);
    expect(evGrpS.complexCap.appliedSubtractedInductanceH).toBe(3e-6);
    expect(evGrpS.branches).toEqual(evFlat.branches);
    expect(evGrpP.branches).toEqual(evFlat.branches);
    expect(evGrpP.complexCap.appliedSubtractedRsOhm).toBe(6.5);
    expect(evGrpP.complexCap.appliedSubtractedInductanceH).toBe(3e-6);
  });

  it('tracks live refitted Rs/L dynamically and invalidates same-path derived settings when spectrum content changes', () => {
    const sp1 = makeSpec('cell.csv', undefined, 1);
    const fit1 = makeCleanFit('zview_inductive_double_lrqqrwo', { Rs: 5, L: 1e-6, Rsei: 10, Q1: 1e-5, n1: 0.9, Rct: 30, Q2: 1e-4, n2: 0.85 });
    const state = {
      ...createDefaultEisDerivedState(sp1, fit1),
      capMode: 'interfacial_sub_rs_l' as const,
    };
    const ev1 = evaluateEisDerivedBundle({ spectrum: sp1, fit: fit1, isFitDirty: false, state });
    expect(ev1.complexCap.appliedSubtractedRsOhm).toBe(5);
    expect(ev1.complexCap.appliedSubtractedInductanceH).toBe(1e-6);

    const fit2 = makeCleanFit('zview_inductive_double_lrqqrwo', { Rs: 8, L: 2e-6, Rsei: 10, Q1: 1e-5, n1: 0.9, Rct: 30, Q2: 1e-4, n2: 0.85 });
    const ev2 = evaluateEisDerivedBundle({ spectrum: sp1, fit: fit2, isFitDirty: false, state });
    expect(ev2.complexCap.appliedSubtractedRsOhm).toBe(8);
    expect(ev2.complexCap.appliedSubtractedInductanceH).toBe(2e-6);

    // Same file path `cell.csv` overwritten with new sample content must NOT inherit old area / manualRbOhm!
    const customizedForSp1 = {
      ...state,
      contentSig: spectrumContentSignature(sp1),
      areaValue: '4.50',
      rbSource: 'manual' as const,
      manualRbOhm: '999',
    };
    const mapByKey = { [spectrumKey(sp1)]: customizedForSp1 };
    expect(resolveSpectrumDerivedState(mapByKey, sp1, fit1).manualRbOhm).toBe('999');

    const sp2SamePathNewSample = makeSpec('cell.csv', undefined, 2.5);
    const resolvedForSp2 = resolveSpectrumDerivedState(mapByKey, sp2SamePathNewSample, null);
    expect(resolvedForSp2.areaValue).toBe('1.13');
    expect(resolvedForSp2.manualRbOhm).toBe('');
    expect(resolvedForSp2.rbSource).toBe('fit_Rs');
  });

  it('retains Z_imag > 0 points in computeActiveFitPointMask when custom circuit contains L element', () => {
    const sp = makeSpec('ind_mask.txt');
    expect(modelHasInductorElement('custom:L1-R0-(R1||Q1)')).toBe(true);
    expect(modelHasInductorElement('custom:(R0+L_lead)+parallel(R1,Q1)')).toBe(true);
    expect(modelHasInductorElement('custom:R0+parallel(R1, Q1)')).toBe(false);
    expect(modelHasInductorElement('custom:R0-Tlm1-Tlms2')).toBe(false);

    expect(
      computeActiveFitPointMask(sp, { ...defaultSpectrumSettings(), modelKey: 'custom:L1-R0-(R1||Q1)', removeInductive: true })[0],
    ).toBe(true);
    expect(
      computeActiveFitPointMask(sp, { ...defaultSpectrumSettings(), modelKey: 'custom:R0-(R1||Q1)', removeInductive: true })[0],
    ).toBe(false);
  });

  it('rejects invalid manual DRT lambda, hides stale batch DRT peaks on option change, and guards standalone XLSX unmount', () => {
    for (const bad of ['', '   ', 'abc', '0', '-2', 'NaN']) {
      expect(validateDrtLambdaConfig('manual', bad).ok).toBe(false);
    }
    expect(validateDrtLambdaConfig('manual', '2.5e-4')).toEqual({ ok: true, lambda: 2.5e-4 });

    const sp = makeSpec('drt.txt');
    const id = spectrumDrtIdentity(sp);
    const t1 = buildDrtOptionTag(25, 'gcv', '', 1);
    const t2 = buildDrtOptionTag(25, 'gcv', '', 2);
    const fakeDrt: NativeDrtResult = {
      file_label: 'drt.txt',
      lambda_used: 1e-3,
      lambda_source: 'gcv',
      rs_ohm: 5,
      tau_s: [1e-3],
      log10_tau: [-3],
      gamma_ohm: [10],
      pred_real_ohm: [],
      pred_imag_ohm: [],
      rms_rel_residual_pct: 0.5,
      peaks: [{ tau_s: 1e-3, log10_tau: -3, characteristic_freq_hz: 159, gamma_peak_ohm: 10, area_r_ohm: 12, cpe_n_est: 0.95 }],
    };
    const freshDisp = resolveBatchDrtDisplayState({ [id]: fakeDrt }, { [id]: t1 }, id, t1);
    expect(freshDisp.isStale).toBe(false);
    expect(freshDisp.row).toBe(fakeDrt);

    const staleDisp = resolveBatchDrtDisplayState({ [id]: fakeDrt }, { [id]: t1 }, id, t2);
    expect(staleDisp.isStale).toBe(true);
    expect(staleDisp.row).toBeNull();
    expect(buildDrtCacheSignature([sp], t1)).not.toBe(buildDrtCacheSignature([sp], t2));

    // Verify both standalone XLSX exporters cancel on component unmount (when switching to empty project)
    const derivedSrc = readFileSync(new URL('./EisDerivedViews.tsx', import.meta.url), 'utf8');
    const arrSrc = readFileSync(new URL('../crossModal/ConductivityArrheniusSection.tsx', import.meta.url), 'utf8');
    for (const src of [derivedSrc, arrSrc]) {
      expect(src).toContain('mountedRef.current = false');
      expect(src).toContain('const canContinue = () => mountedRef.current && projectEpochRef.current === startedEpoch');
    }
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
