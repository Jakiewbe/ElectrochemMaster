import { describe, expect, it } from 'vitest';
import { buildOperandoDemoBundle } from './metadata';
import {
  buildBatchSpecs,
  computeActiveFitPointMask,
  computeHighFreqFocusBounds,
  countActiveFitPoints,
  defaultBatchConfig,
  defaultSpectrumSettings,
  deriveLiveBatchItems,
  formatSpectrumConditionTag,
  getSpectrumFitBadgeState,
  inferDefaultTrendXAxisMode,
  mergeUniqueSpectra,
  panNyquistBounds,
  resolveSpectrumPotential,
  shouldDefaultFocusHighFreqArc,
  snapSplitIndexFromZReal,
  sortSpectraList,
  spectrumKey,
  zoomNyquistBounds,
} from './spectrumState';
import type { EisSpectrumSettings, FitOutcome } from './types';

function makeFit(
  overrides: Partial<FitOutcome> = {},
  settings: EisSpectrumSettings = defaultSpectrumSettings(),
): FitOutcome {
  return {
    model_key: settings.modelKey === 'auto' ? 'zview_segmented_rq_rwo' : settings.modelKey,
    model_label: 'Single-arc R(QRWo)',
    status: 'ok',
    message: 'ok',
    parameters: { Rs: 2.5, Rct: 35.0 },
    statistics: { chi2_reduced: 1e-3 },
    predicted_real_ohm: [2.5, 37.5],
    predicted_imag_ohm: [0, -1],
    masked_points: 0,
    preprocess_actions: [],
    fallback_from: null,
    diagnosis_type: '',
    diagnosis_severity: '',
    diagnosis_explanation: '',
    diagnosis_suggestions: [],
    confidence_intervals: {},
    correlation_matrix_max: 0.2,
    applied_conditions: {
      requested_model_key: settings.modelKey,
      resolved_model_key:
        settings.modelKey === 'auto' ? 'zview_segmented_rq_rwo' : settings.modelKey,
      remove_inductive: settings.removeInductive,
      f_min_hz: settings.fMinHz,
      f_max_hz: settings.fMaxHz,
      excluded_indices: [...settings.excludedIndices],
      manual_splits: settings.manualSplits ? [...settings.manualSplits] : null,
      total_points: 46,
      used_points: 46 - settings.excludedIndices.length,
      effective_f_min_hz: 0.02,
      effective_f_max_hz: 100000,
    },
    ...overrides,
  };
}

describe('EIS per-spectrum state, batch consistency, staleness, and binding', () => {
  it('merges spectra without duplicating canonical paths', () => {
    const bundle = buildOperandoDemoBundle();
    const s0 = bundle.spectra[0];
    const s1 = bundle.spectra[1];
    const dup = {
      ...s0,
      metadata: { ...s0.metadata, file_path: s0.metadata.file_path.toUpperCase() },
    };

    const first = mergeUniqueSpectra([], [s0, s1]);
    expect(first.addedCount).toBe(2);
    expect(first.skippedCount).toBe(0);

    const second = mergeUniqueSpectra(first.next, [dup, bundle.spectra[2]]);
    expect(second.addedCount).toBe(1);
    expect(second.skippedCount).toBe(1);
    expect(second.next).toHaveLength(3);
  });

  it('builds batch specs honoring per-spectrum settings by default and allowing uniform override', () => {
    const { spectra } = buildOperandoDemoBundle();
    const sp0 = spectra[0];
    const sp1 = spectra[1];

    const settingsByKey: Record<string, EisSpectrumSettings> = {
      [spectrumKey(sp0)]: {
        modelKey: 'zview_segmented_rq_rwo',
        fMinHz: 1.0,
        fMaxHz: 50000,
        excludedIndices: [2, 5],
        manualSplits: [18],
        removeInductive: true,
      },
      [spectrumKey(sp1)]: {
        modelKey: 'zview_double_rq_qrwo',
        fMinHz: null,
        fMaxHz: null,
        excludedIndices: [1],
        manualSplits: [12, 28],
        removeInductive: false,
      },
    };

    // Default: per_spectrum preserves every spectrum's exact model/filter/splits
    const perSpecs = buildBatchSpecs([sp0, sp1], settingsByKey, defaultBatchConfig());
    expect(perSpecs).toHaveLength(2);
    expect(perSpecs[0]).toMatchObject({
      model_key: 'zview_segmented_rq_rwo',
      f_min_hz: 1.0,
      f_max_hz: 50000,
      excluded_indices: [2, 5],
      manual_splits: [18],
      remove_inductive: true,
    });
    expect(perSpecs[1]).toMatchObject({
      model_key: 'zview_double_rq_qrwo',
      excluded_indices: [1],
      manual_splits: [12, 28],
      remove_inductive: false,
    });

    // Optional explicit uniform override (keeping cleaned outlier/freq masks)
    const uniSpecs = buildBatchSpecs([sp0, sp1], settingsByKey, {
      mode: 'uniform',
      uniformModelKey: 'zview_double_rq_qrwo',
      keepPerSpectrumMasks: true,
      uniformFMinHz: null,
      uniformFMaxHz: null,
      uniformRemoveInductive: true,
    });
    expect(uniSpecs[0].model_key).toBe('zview_double_rq_qrwo');
    expect(uniSpecs[0].manual_splits).toBeNull();
    expect(uniSpecs[0].excluded_indices).toEqual([2, 5]);
    expect(uniSpecs[1].manual_splits).toEqual([12, 28]);
  });

  it('marks fitted results stale immediately on condition edits and keeps results bound after reorder/delete', () => {
    const { spectra } = buildOperandoDemoBundle();
    const [sp0, sp1, sp2] = spectra;

    const settings0: EisSpectrumSettings = {
      modelKey: 'zview_double_rq_qrwo',
      fMinHz: 0.5,
      fMaxHz: 80000,
      excludedIndices: [3],
      manualSplits: [15, 29],
      removeInductive: true,
    };
    const fit0 = makeFit({ parameters: { Rs: 4.2, Rct: 62.0 } }, settings0);
    const fit2 = makeFit({ parameters: { Rs: 4.6, Rct: 31.5 } }, defaultSpectrumSettings());

    // Matching conditions -> fresh
    expect(getSpectrumFitBadgeState(fit0, settings0)).toEqual({
      state: 'ok',
      needsRefit: false,
      reason: null,
    });

    // Modify excluded point -> stale ("待重算")
    const editedSettings = { ...settings0, excludedIndices: [3, 4] };
    expect(getSpectrumFitBadgeState(fit0, editedSettings).needsRefit).toBe(true);
    expect(getSpectrumFitBadgeState(fit0, editedSettings).state).toBe('stale');

    // Revert back -> fresh again
    expect(getSpectrumFitBadgeState(fit0, settings0).needsRefit).toBe(false);

    // Reorder [sp2, sp0] and delete sp1 -> derived batch rows remain bound to original spectrumKey
    const rows = deriveLiveBatchItems(
      [sp2, sp0],
      {
        [spectrumKey(sp0)]: fit0,
        [spectrumKey(sp2)]: fit2,
      },
      {
        [spectrumKey(sp0)]: editedSettings,
      },
      {},
      {},
    );
    expect(rows[0].key).toBe(spectrumKey(sp2));
    expect(rows[0].fit?.parameters.Rct).toBe(31.5);
    expect(rows[0].needsRefit).toBe(false);

    expect(rows[1].key).toBe(spectrumKey(sp0));
    expect(rows[1].fit?.parameters.Rct).toBe(62.0);
    expect(rows[1].needsRefit).toBe(true);
  });

  it('distinguishes filename, manual override, and missing potential without fabricating coordinates', () => {
    expect(resolveSpectrumPotential('L_S03_EIS_3p00V.bin', {})).toEqual({
      voltageV: 3.0,
      source: 'filename',
      overrideRaw: '',
    });
    expect(resolveSpectrumPotential('L_EIS_OCV.bin', {})).toEqual({
      voltageV: null,
      source: 'missing',
      overrideRaw: '',
    });
    expect(
      resolveSpectrumPotential('L_EIS_OCV.bin', { 'L_EIS_OCV.bin': '3.42' }),
    ).toEqual({
      voltageV: 3.42,
      source: 'manual',
      overrideRaw: '3.42',
    });
  });

  it('focuses high-frequency semicircle on long-tail spectra and snaps dragged splits safely', () => {
    const { spectra } = buildOperandoDemoBundle();
    const sp = {
      ...spectra[0],
      // Append an extreme 15x Warburg tail to simulate L_S03_EIS_2p00V / Ag_T10M
      freq_hz: [...spectra[0].freq_hz, 0.005, 0.002, 0.001],
      z_real_ohm: [...spectra[0].z_real_ohm, 180, 320, 480],
      z_imag_ohm: [...spectra[0].z_imag_ohm, -240, -520, -820],
      z_mod_ohm: [...spectra[0].z_mod_ohm, 300, 610, 950],
      phase_deg: [...spectra[0].phase_deg, -53, -58, -60],
    };

    const focused = computeHighFreqFocusBounds(sp, [15, 32], true, 560 / 310);
    expect(focused).not.toBeNull();
    // Focused X and Y ranges must stay near the double semicircle, NOT blown out to 480 / 820!
    expect(focused!.maxX).toBeLessThan(150);
    expect(focused!.maxY).toBeLessThan(100);

    const snapped0 = snapSplitIndexFromZReal(sp, sp.z_real_ohm[20], 0, [15, 32]);
    expect(snapped0).toBe(20);
    // Split 0 must stay at least 2 indices below Split 1 (32 -> max 30)
    const clamped0 = snapSplitIndexFromZReal(sp, 9999, 0, [15, 32]);
    expect(clamped0).toBeLessThanOrEqual(30);

    // Long-tail spectrum triggers automatic high-frequency arc focus by default
    const autoFocus = shouldDefaultFocusHighFreqArc(sp, [15, 32], true, 560 / 310);
    expect(autoFocus.shouldFocus).toBe(true);
    expect(autoFocus.focusBounds).not.toBeNull();
    expect(autoFocus.focusBounds!.maxX).toBeLessThan(150);

    // Monotonic blocking line with no semicircle falls back cleanly to full spectrum
    const blockingLine = {
      ...spectra[0],
      freq_hz: [1000, 300, 100, 30, 10, 3, 1, 0.3, 0.1, 0.03, 0.01],
      z_real_ohm: [3, 3.2, 3.5, 4, 5, 7, 10, 14, 20, 30, 45],
      z_imag_ohm: [-1, -2, -4, -8, -15, -28, -50, -90, -160, -280, -490],
      z_mod_ohm: [3.1, 3.8, 5.3, 8.9, 15.8, 28.8, 51, 91, 161, 281, 492],
      phase_deg: [-18, -32, -49, -63, -71, -76, -78, -81, -83, -84, -85],
    };
    const monotonicFocus = shouldDefaultFocusHighFreqArc(blockingLine, undefined, true, 560 / 310);
    expect(monotonicFocus.shouldFocus).toBe(false);

    // Active fit point mask changes strictly on exclude/restore and frequency bounds (never view zoom)
    const settings = defaultSpectrumSettings();
    expect(countActiveFitPoints(sp, settings)).toEqual({
      used: sp.freq_hz.length,
      total: sp.freq_hz.length,
    });
    const afterExclude = { ...settings, excludedIndices: [10] };
    expect(countActiveFitPoints(sp, afterExclude).used).toBe(sp.freq_hz.length - 1);
    const mask = computeActiveFitPointMask(sp, afterExclude);
    expect(mask[10]).toBe(false);
    expect(mask[11]).toBe(true);
  });

  it('sorts queues naturally / by time / by voltage, infers default trend axis, and zooms/pans cleanly', () => {
    const { spectra } = buildOperandoDemoBundle();
    const mk = (name: string) => ({
      ...spectra[0],
      metadata: { ...spectra[0].metadata, file_path: `C:\\exp\\${name}` },
    });

    const unsorted = [mk('CFx_T100M.bin'), mk('CFx_T5M.bin'), mk('CFx_T10M.bin')];
    const byNatural = sortSpectraList(unsorted, 'natural').map((s) =>
      s.metadata.file_path.replace(/^.*[\\/]/, ''),
    );
    expect(byNatural).toEqual(['CFx_T5M.bin', 'CFx_T10M.bin', 'CFx_T100M.bin']);

    const byTime = sortSpectraList(unsorted, 'time').map((s) =>
      s.metadata.file_path.replace(/^.*[\\/]/, ''),
    );
    expect(byTime).toEqual(['CFx_T5M.bin', 'CFx_T10M.bin', 'CFx_T100M.bin']);

    const liveTime = deriveLiveBatchItems(unsorted, {}, {}, {}, {});
    expect(inferDefaultTrendXAxisMode(liveTime)).toBe('time');
    expect(formatSpectrumConditionTag(liveTime[1].coords, liveTime[1].potential)).toBe('5 min');

    const full = { minX: 0, maxX: 100, minY: 0, maxY: 60 };
    const zoomed = zoomNyquistBounds(full, full, 20, 10, 0.5, true, 100 / 60);
    expect(zoomed).not.toBeNull();
    expect(zoomed!.maxX - zoomed!.minX).toBeCloseTo(50, 4);
    expect(zoomed!.maxY - zoomed!.minY).toBeCloseTo(30, 4);
    expect(zoomNyquistBounds(zoomed!, full, 20, 10, 2.5, true, 100 / 60)).toBeNull();

    const panned = panNyquistBounds(zoomed!, 5, -2);
    expect(panned.minX).toBeCloseTo(zoomed!.minX + 5, 6);
    expect(panned.minY).toBeCloseTo(zoomed!.minY - 2, 6);
  });
});
