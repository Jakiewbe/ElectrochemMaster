import { extractSpectrumCoords, type ExtractedSpectrumCoords } from './metadata';
import type {
  AppliedFitConditions,
  BatchSpectrumSpec,
  EisBatchConfig,
  EisSpectrumSettings,
  FitOutcome,
  SpectrumData,
} from './types';

export function spectrumKey(s: SpectrumData): string {
  return s.metadata.file_path;
}

export function canonicalSpectrumPathKey(filePath: string): string {
  return filePath.trim().replace(/\//g, '\\').toLowerCase();
}

export function defaultSpectrumSettings(): EisSpectrumSettings {
  return {
    modelKey: 'auto',
    fMinHz: null,
    fMaxHz: null,
    excludedIndices: [],
    manualSplits: null,
    removeInductive: true,
  };
}

export function defaultBatchConfig(): EisBatchConfig {
  return {
    mode: 'per_spectrum',
    uniformModelKey: 'auto',
    keepPerSpectrumMasks: true,
    uniformFMinHz: null,
    uniformFMaxHz: null,
    uniformRemoveInductive: true,
  };
}

export function normalizePositiveHz(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

export function normalizeIndices(indices: readonly number[] | null | undefined): number[] {
  if (!indices || indices.length === 0) return [];
  return [...new Set(indices.filter((i) => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
}

export function normalizeManualSplits(
  splits: readonly number[] | null | undefined,
  modelKey: string,
): number[] | null {
  if (modelKey === 'auto' || modelKey === 'auto_detect') return null;
  if (!splits || splits.length === 0) return null;
  const clean = [...new Set(splits.filter((i) => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
  return clean.length > 0 ? clean : null;
}

export function expectedSplitCountForModel(modelKey: string): 0 | 1 | 2 {
  if (
    modelKey === 'zview_double_rq_qrwo' ||
    modelKey === 'zview_inductive_double_lrqqrwo'
  ) {
    return 2;
  }
  if (modelKey === 'zview_segmented_rq_rwo' || modelKey === 'zview_blocking_rq_q') {
    return 1;
  }
  return 0;
}

export function getSpectrumSettings(
  settingsByKey: Record<string, EisSpectrumSettings>,
  key: string,
  legacyExcludedByKey?: Record<string, number[]>,
): EisSpectrumSettings {
  const existing = settingsByKey[key];
  const base = existing ? { ...defaultSpectrumSettings(), ...existing } : defaultSpectrumSettings();
  const excluded =
    existing?.excludedIndices !== undefined
      ? normalizeIndices(existing.excludedIndices)
      : normalizeIndices(legacyExcludedByKey?.[key]);
  return {
    modelKey: base.modelKey || 'auto',
    fMinHz: normalizePositiveHz(base.fMinHz),
    fMaxHz: normalizePositiveHz(base.fMaxHz),
    excludedIndices: excluded,
    manualSplits: normalizeManualSplits(base.manualSplits, base.modelKey || 'auto'),
    removeInductive: base.removeInductive !== false,
  };
}

export function hasCanonicalSpectrumConflict(
  spectra: readonly SpectrumData[],
  targetPath: string,
): boolean {
  const canonicalTarget = canonicalSpectrumPathKey(targetPath);
  return spectra.some((s) => canonicalSpectrumPathKey(s.metadata.file_path) === canonicalTarget);
}

export function mergeUniqueSpectra(
  prev: SpectrumData[],
  incoming: SpectrumData[],
): { next: SpectrumData[]; addedCount: number; skippedCount: number } {
  const seen = new Set(prev.map((s) => canonicalSpectrumPathKey(s.metadata.file_path)));
  const added: SpectrumData[] = [];
  let skippedCount = 0;

  for (const sp of incoming) {
    const ck = canonicalSpectrumPathKey(sp.metadata.file_path);
    if (seen.has(ck)) {
      skippedCount += 1;
      continue;
    }
    seen.add(ck);
    added.push(sp);
  }

  return {
    next: added.length > 0 ? [...prev, ...added] : prev,
    addedCount: added.length,
    skippedCount,
  };
}

function approxHzEqual(a: number | null | undefined, b: number | null | undefined): boolean {
  const na = normalizePositiveHz(a);
  const nb = normalizePositiveHz(b);
  if (na === null && nb === null) return true;
  if (na === null || nb === null) return false;
  return Math.abs(na - nb) <= Math.max(Math.abs(na), Math.abs(nb)) * 1e-9 + 1e-12;
}

function arraysEqual(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i += 1) {
    if (aa[i] !== bb[i]) return false;
  }
  return true;
}

export function conditionsMatchSettings(
  applied: AppliedFitConditions | null | undefined,
  settings: EisSpectrumSettings,
): boolean {
  if (!applied) return false;
  if (applied.requested_model_key !== settings.modelKey) return false;
  if (applied.remove_inductive !== settings.removeInductive) return false;
  if (!approxHzEqual(applied.f_min_hz, settings.fMinHz)) return false;
  if (!approxHzEqual(applied.f_max_hz, settings.fMaxHz)) return false;
  if (!arraysEqual(applied.excluded_indices, normalizeIndices(settings.excludedIndices))) return false;
  const expectedSplits = normalizeManualSplits(settings.manualSplits, settings.modelKey);
  if (!arraysEqual(applied.manual_splits, expectedSplits)) return false;
  return true;
}

export type SpectrumFitBadgeState = 'unfitted' | 'stale' | 'ok' | 'warn' | 'failed';

export function getSpectrumFitBadgeState(
  fit: FitOutcome | null | undefined,
  settings: EisSpectrumSettings,
  dirtyFlag?: boolean,
): { state: SpectrumFitBadgeState; needsRefit: boolean; reason: string | null } {
  if (!fit) {
    return { state: 'unfitted', needsRefit: false, reason: null };
  }

  if (dirtyFlag === true) {
    return { state: 'stale', needsRefit: true, reason: '分析条件已修改，等待重算' };
  }

  if (fit.applied_conditions) {
    // `dirtyFlag === false` means this fit was produced by an explicit Uniform Batch run;
    // any subsequent per-spectrum edit sets `dirtyFlag = true`.
    // When `dirtyFlag === undefined` (single fit / per-spectrum batch), staleness is
    // determined strictly by comparing `settings` against `fit.applied_conditions`.
    if (dirtyFlag !== false && !conditionsMatchSettings(fit.applied_conditions, settings)) {
      return {
        state: 'stale',
        needsRefit: true,
        reason: '当前模型、频段、剔除点或分段已偏离上次拟合条件',
      };
    }
  } else {
    // Legacy fit without applied_conditions: mark stale if custom filters or different model selected
    const hasCustomFilter =
      settings.fMinHz !== null ||
      settings.fMaxHz !== null ||
      settings.excludedIndices.length > 0 ||
      (settings.manualSplits !== null && settings.manualSplits.length > 0);
    const modelMismatch = settings.modelKey !== 'auto' && settings.modelKey !== fit.model_key;
    if (hasCustomFilter || modelMismatch) {
      return { state: 'stale', needsRefit: true, reason: '旧版结果缺少条件快照，建议重算' };
    }
  }

  const state: SpectrumFitBadgeState =
    fit.status === 'ok' ? 'ok' : fit.status === 'warn' ? 'warn' : 'failed';
  return { state, needsRefit: false, reason: null };
}

export function buildBatchSpecs(
  spectra: SpectrumData[],
  settingsByKey: Record<string, EisSpectrumSettings>,
  batchConfig: EisBatchConfig,
  legacyExcludedByKey?: Record<string, number[]>,
): BatchSpectrumSpec[] {
  return spectra.map((sp) => {
    const key = spectrumKey(sp);
    const s = getSpectrumSettings(settingsByKey, key, legacyExcludedByKey);

    if (batchConfig.mode === 'per_spectrum') {
      return {
        spectrum: sp,
        model_key: s.modelKey,
        manual_splits: normalizeManualSplits(s.manualSplits, s.modelKey),
        remove_inductive: s.removeInductive,
        f_min_hz: s.fMinHz,
        f_max_hz: s.fMaxHz,
        excluded_indices: s.excludedIndices,
      };
    }

    const uniformModel = batchConfig.uniformModelKey || 'auto';
    const preserveSplits =
      batchConfig.keepPerSpectrumMasks && uniformModel === s.modelKey
        ? normalizeManualSplits(s.manualSplits, uniformModel)
        : null;

    return {
      spectrum: sp,
      model_key: uniformModel,
      manual_splits: preserveSplits,
      remove_inductive: batchConfig.keepPerSpectrumMasks
        ? s.removeInductive
        : batchConfig.uniformRemoveInductive,
      f_min_hz: batchConfig.keepPerSpectrumMasks ? s.fMinHz : normalizePositiveHz(batchConfig.uniformFMinHz),
      f_max_hz: batchConfig.keepPerSpectrumMasks ? s.fMaxHz : normalizePositiveHz(batchConfig.uniformFMaxHz),
      excluded_indices: batchConfig.keepPerSpectrumMasks ? s.excludedIndices : [],
    };
  });
}

export type PotentialSource = 'filename' | 'manual' | 'missing';

export interface ResolvedPotential {
  voltageV: number | null;
  source: PotentialSource;
  overrideRaw: string;
}

export function resolveSpectrumPotential(
  filePath: string,
  voltageOverrides: Record<string, string>,
): ResolvedPotential {
  const auto = extractSpectrumCoords(filePath);
  const raw = voltageOverrides[filePath] ?? '';
  const trimmed = raw.trim();
  if (trimmed !== '') {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return { voltageV: num, source: 'manual', overrideRaw: raw };
    }
  }
  if (auto.voltageV !== null && Number.isFinite(auto.voltageV)) {
    return { voltageV: auto.voltageV, source: 'filename', overrideRaw: raw };
  }
  return { voltageV: null, source: 'missing', overrideRaw: raw };
}

export interface LiveBatchRowItem {
  index: number;
  key: string;
  fileName: string;
  label: string;
  spectrum: SpectrumData;
  settings: EisSpectrumSettings;
  fit: FitOutcome | null;
  badgeState: SpectrumFitBadgeState;
  needsRefit: boolean;
  coords: ExtractedSpectrumCoords;
  potential: ResolvedPotential;
  error: string | null;
}

export function deriveLiveBatchItems(
  spectra: SpectrumData[],
  fitsByKey: Record<string, FitOutcome>,
  settingsByKey: Record<string, EisSpectrumSettings>,
  dirtyByKey: Record<string, boolean>,
  voltageOverrides: Record<string, string>,
  batchErrorsByKey: Record<string, string> = {},
  legacyExcludedByKey?: Record<string, number[]>,
): LiveBatchRowItem[] {
  return spectra.map((sp, index) => {
    const key = spectrumKey(sp);
    const settings = getSpectrumSettings(settingsByKey, key, legacyExcludedByKey);
    const fit = fitsByKey[key] ?? null;
    const badge = getSpectrumFitBadgeState(fit, settings, dirtyByKey[key]);
    const coords = extractSpectrumCoords(key);
    const potential = resolveSpectrumPotential(key, voltageOverrides);
    const fileName = key.replace(/^.*[\\/]/, '');
    return {
      index,
      key,
      fileName,
      label: coords.shortLabel,
      spectrum: sp,
      settings,
      fit,
      badgeState: badge.state,
      needsRefit: badge.needsRefit,
      coords,
      potential,
      error: batchErrorsByKey[key] ?? null,
    };
  });
}

export function describeAppliedConditions(
  fit: FitOutcome | null | undefined,
  settings: EisSpectrumSettings,
): string {
  const ac = fit?.applied_conditions;
  if (!ac) {
    const parts = [`模板 ${settings.modelKey}`];
    if (settings.fMinHz !== null || settings.fMaxHz !== null) {
      parts.push(`f=[${settings.fMinHz ?? '0'}, ${settings.fMaxHz ?? '∞'}] Hz`);
    }
    if (settings.excludedIndices.length > 0) {
      parts.push(`屏蔽 ${settings.excludedIndices.length} 点`);
    }
    return parts.join(' · ');
  }
  const parts = [`${ac.used_points}/${ac.total_points} 点`];
  if (ac.effective_f_min_hz !== null && ac.effective_f_max_hz !== null) {
    parts.push(
      `${Number(ac.effective_f_min_hz.toPrecision(3))}~${Number(ac.effective_f_max_hz.toPrecision(3))} Hz`,
    );
  }
  if (ac.excluded_indices.length > 0) {
    parts.push(`剔除 ${ac.excluded_indices.length} 点`);
  }
  if (ac.manual_splits && ac.manual_splits.length > 0) {
    parts.push(`分段 #${ac.manual_splits.map((i) => i + 1).join('/#')}`);
  }
  return parts.join(' · ');
}

/**
 * Compute per-point boolean mask matching Rust `build_effective_mask` rules:
 * finite values -> optional leading inductive Z'' > 0 -> [fMinHz, fMaxHz] -> manual exclusions.
 */
export function modelHasInductorElement(modelKey: string): boolean {
  if (modelKey === 'zview_inductive_double_lrqqrwo') return true;
  if (!modelKey.startsWith('custom:')) return false;
  const expr = modelKey.slice('custom:'.length);
  const idents = expr.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];
  for (const ident of idents) {
    const lower = ident.toLowerCase();
    if (lower === 'parallel' || lower.startsWith('tlm')) continue;
    if (!lower.startsWith('l')) continue;
    const suffix = ident.slice(1);
    const sufLower = suffix.toLowerCase();
    if (
      suffix === '' ||
      /^[0-9]/.test(suffix) ||
      (suffix.startsWith('_') && suffix.length > 1) ||
      sufLower === 's' ||
      sufLower === 'lead' ||
      sufLower === 'cab'
    ) {
      return true;
    }
  }
  return false;
}

export function computeActiveFitPointMask(
  spectrum: SpectrumData,
  settings: Pick<
    EisSpectrumSettings,
    'modelKey' | 'fMinHz' | 'fMaxHz' | 'excludedIndices' | 'removeInductive'
  >,
): boolean[] {
  const n = Math.min(
    spectrum.freq_hz.length,
    spectrum.z_real_ohm.length,
    spectrum.z_imag_ohm.length,
  );
  const mask = new Array<boolean>(n).fill(true);

  for (let i = 0; i < n; i += 1) {
    const f = spectrum.freq_hz[i];
    const re = spectrum.z_real_ohm[i];
    const im = spectrum.z_imag_ohm[i];
    if (!Number.isFinite(f) || !Number.isFinite(re) || !Number.isFinite(im) || f <= 0) {
      mask[i] = false;
    }
  }

  const effectiveRemoveInductive =
    settings.removeInductive && !modelHasInductorElement(settings.modelKey);
  if (effectiveRemoveInductive) {
    for (let i = 0; i < n; i += 1) {
      if (!mask[i]) break;
      if (spectrum.z_imag_ohm[i] > 0) {
        mask[i] = false;
      } else {
        break;
      }
    }
  }

  const fMin = normalizePositiveHz(settings.fMinHz);
  const fMax = normalizePositiveHz(settings.fMaxHz);
  if (fMin !== null || fMax !== null) {
    for (let i = 0; i < n; i += 1) {
      if (!mask[i]) continue;
      const f = spectrum.freq_hz[i];
      if ((fMin !== null && f < fMin) || (fMax !== null && f > fMax)) {
        mask[i] = false;
      }
    }
  }

  for (const idx of settings.excludedIndices) {
    if (idx >= 0 && idx < n) {
      mask[idx] = false;
    }
  }

  return mask;
}

export function countActiveFitPoints(
  spectrum: SpectrumData,
  settings: Pick<
    EisSpectrumSettings,
    'modelKey' | 'fMinHz' | 'fMaxHz' | 'excludedIndices' | 'removeInductive'
  >,
): { used: number; total: number } {
  const mask = computeActiveFitPointMask(spectrum, settings);
  let used = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i]) used += 1;
  }
  return { used, total: mask.length };
}

export interface ZoomBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function enforceNyquistEqualAspectBounds(
  raw: ZoomBox,
  equalAspect: boolean,
  aspectRatio: number,
): ZoomBox {
  if (!equalAspect || !Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    return raw;
  }
  let { minX, maxX, minY, maxY } = raw;
  const sx = Math.max(maxX - minX, 1e-6);
  const sy = Math.max(maxY - minY, 1e-6);
  if (sx / sy < aspectRatio) {
    maxX = minX + sy * aspectRatio;
  } else {
    maxY = minY + sx / aspectRatio;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Reliably detect the capacitive semicircle end index before a rising low-frequency diffusion tail.
 * Returns null if the spectrum lacks a clear semicircle peak+valley (e.g. monotonic blocking line).
 */
export function detectReliableArcEnd(
  spectrum: SpectrumData,
  splitIndices?: readonly number[] | null,
): number | null {
  const n = Math.min(spectrum.freq_hz.length, spectrum.z_real_ohm.length, spectrum.z_imag_ohm.length);
  if (n < 10) return null;

  if (splitIndices && splitIndices.length > 0) {
    const candidate = Math.max(...splitIndices);
    if (candidate >= 4 && candidate <= n - 3) {
      // Verify there is actually a capacitive hump up to candidate
      let capPeak = -Infinity;
      for (let i = 0; i <= candidate; i += 1) {
        const y = -spectrum.z_imag_ohm[i];
        if (Number.isFinite(y) && y > capPeak) capPeak = y;
      }
      if (capPeak > 0) return candidate;
    }
  }

  // Smooth slightly to tolerate 1-point noise while locating hump + post-hump valley
  let capStart = 0;
  while (capStart < n - 4 && -spectrum.z_imag_ohm[capStart] <= 0) capStart += 1;
  if (n - capStart < 8) return null;

  const endSearch = Math.min(n - 3, Math.floor(n * 0.85));
  let peakIdx = -1;
  let peakY = -Infinity;
  for (let i = capStart + 2; i < endSearch; i += 1) {
    const y = -spectrum.z_imag_ohm[i];
    const prev = -spectrum.z_imag_ohm[Math.max(capStart, i - 2)];
    const next = -spectrum.z_imag_ohm[Math.min(n - 1, i + 2)];
    if (Number.isFinite(y) && y > 0 && y >= prev && y >= next && y > peakY * 0.5) {
      peakIdx = i;
      peakY = Math.max(peakY, y);
      // Scan past first hump to valley before deciding if there's an actual drop
    }
  }

  // Prefer the tallest hump inside high/mid frequencies before the continuous tail surge
  let bestPeak = -1;
  let bestPeakY = -Infinity;
  for (let i = capStart + 2; i < endSearch - 2; i += 1) {
    const y = -spectrum.z_imag_ohm[i];
    if (!Number.isFinite(y) || y <= 0) continue;
    const afterMin = Math.min(
      ...spectrum.z_imag_ohm.slice(i + 1, Math.min(n - 1, i + 18)).map((v) => -v),
    );
    if (Number.isFinite(afterMin) && y - afterMin > Math.max(y * 0.04, 0.25)) {
      if (y > bestPeakY) {
        bestPeakY = y;
        bestPeak = i;
      }
    }
  }
  const activePeak = bestPeak >= 0 ? bestPeak : peakIdx;
  if (activePeak < capStart + 2) return null;

  let valleyIdx = -1;
  let valleyY = Infinity;
  for (let i = activePeak + 1; i <= endSearch; i += 1) {
    const y = -spectrum.z_imag_ohm[i];
    if (!Number.isFinite(y)) continue;
    if (y < valleyY) {
      valleyY = y;
      valleyIdx = i;
    }
  }
  if (valleyIdx <= activePeak + 1 || bestPeakY - valleyY < Math.max(bestPeakY * 0.03, 0.2)) {
    return null;
  }
  return valleyIdx;
}

/**
 * Compute tight Nyquist viewport bounds focusing on the high/mid-frequency semicircle(s)
 * without being stretched by a huge low-frequency Warburg diffusion tail.
 */
export function computeHighFreqFocusBounds(
  spectrum: SpectrumData,
  splitIndices: readonly number[] | undefined,
  equalAspect: boolean,
  aspectRatio: number,
): ZoomBox | null {
  const n = Math.min(spectrum.freq_hz.length, spectrum.z_real_ohm.length, spectrum.z_imag_ohm.length);
  if (n < 4) return null;

  // Prefer intrinsic geometric valley first so dragging manual splits never causes a runaway zoom loop
  const intrinsic = detectReliableArcEnd(spectrum, null);
  const fallback = detectReliableArcEnd(spectrum, splitIndices);
  const cutoffIdx =
    intrinsic ??
    fallback ??
    (splitIndices && splitIndices.length > 0 ? Math.max(...splitIndices) : Math.floor(n * 0.65));

  const endIdx = Math.min(n - 1, Math.max(4, cutoffIdx + 2));
  const xs: number[] = [];
  const capYs: number[] = [];
  let minRawY = 0;
  for (let i = 0; i <= endIdx; i += 1) {
    const rx = spectrum.z_real_ohm[i];
    const ry = -spectrum.z_imag_ohm[i];
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) continue;
    xs.push(rx);
    if (ry >= 0) capYs.push(ry);
    if (ry < minRawY) minRawY = ry;
  }
  if (xs.length < 3) return null;

  const reLo = Math.min(...xs);
  const reHi = Math.max(...xs);
  const reSpan = Math.max(reHi - reLo, Math.abs(reHi) * 0.08, 1e-3);
  const imHi = capYs.length > 0 ? Math.max(...capYs) : Math.max(reSpan * 0.5, 1e-3);

  const minX = reLo >= 0 ? Math.max(0, reLo - reSpan * 0.08) : reLo - reSpan * 0.08;
  const maxX = reHi + reSpan * 0.16;
  const minY = minRawY < 0 ? Math.max(minRawY * 1.05, -imHi * 0.2) : 0;
  const maxY = Math.max(imHi * 1.2, minY + 1e-3);

  return enforceNyquistEqualAspectBounds({ minX, maxX, minY, maxY }, equalAspect, aspectRatio);
}

/**
 * Determine whether a spectrum has a massive diffusion tail that dwarfs its high-frequency arc,
 * justifying automatic default focus on the high-frequency semicircle on load.
 */
export function shouldDefaultFocusHighFreqArc(
  spectrum: SpectrumData,
  splitIndices: readonly number[] | undefined,
  equalAspect: boolean,
  aspectRatio: number,
): { shouldFocus: boolean; arcEndIndex: number | null; focusBounds: ZoomBox | null } {
  const arcEndIndex = detectReliableArcEnd(spectrum, null) ?? detectReliableArcEnd(spectrum, splitIndices);
  if (arcEndIndex === null) {
    return { shouldFocus: false, arcEndIndex: null, focusBounds: null };
  }

  let totalReLo = Infinity;
  let totalReHi = -Infinity;
  let totalImHi = -Infinity;
  let arcReLo = Infinity;
  let arcReHi = -Infinity;
  let arcImHi = -Infinity;

  for (let i = 0; i < spectrum.z_real_ohm.length; i += 1) {
    const rx = spectrum.z_real_ohm[i];
    const ry = -spectrum.z_imag_ohm[i];
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) continue;
    totalReLo = Math.min(totalReLo, rx);
    totalReHi = Math.max(totalReHi, rx);
    totalImHi = Math.max(totalImHi, ry);
    if (i <= arcEndIndex) {
      arcReLo = Math.min(arcReLo, rx);
      arcReHi = Math.max(arcReHi, rx);
      arcImHi = Math.max(arcImHi, ry);
    }
  }

  const totalReSpan = Math.max(totalReHi - totalReLo, 1e-6);
  const arcReSpan = Math.max(arcReHi - arcReLo, 1e-6);
  const isLongTail = totalReSpan >= arcReSpan * 2.2 || (arcImHi > 0 && totalImHi >= arcImHi * 2.5);
  if (!isLongTail) {
    return { shouldFocus: false, arcEndIndex, focusBounds: null };
  }

  const focusBounds = computeHighFreqFocusBounds(spectrum, [arcEndIndex], equalAspect, aspectRatio);
  return {
    shouldFocus: focusBounds !== null,
    arcEndIndex,
    focusBounds,
  };
}

/**
 * Compute a sensible upper index for the semicircle split range slider so that
 * long Warburg diffusion tails do not compress the entire semicircle into the first 30% of the slider.
 */
export function computeSplitSliderMaxIndex(
  spectrum: SpectrumData,
  currentSplits: readonly number[],
): number {
  const n = spectrum.freq_hz.length;
  if (n < 8) return Math.max(2, n - 3);
  const intrinsicEnd = detectReliableArcEnd(spectrum, null);
  const maxSplit = currentSplits.length > 0 ? Math.max(...currentSplits) : 0;
  if (intrinsicEnd !== null) {
    return Math.min(n - 3, Math.max(intrinsicEnd + 10, maxSplit + 4, 10));
  }
  return Math.max(4, n - 3);
}

/**
 * Snap a dragged Nyquist vertical split guide line to the closest legal frequency index.
 * Supports optional viewport clamping, 2D curve projection, and per-step damping so dragging
 * never overshoots into a distant diffusion tail.
 */
export function snapSplitIndexFromZReal(
  spectrum: SpectrumData,
  targetZReal: number,
  splitPos: number,
  currentSplits: readonly number[],
  options?: {
    targetNegZImag?: number;
    viewportBounds?: ZoomBox;
    maxStep?: number;
  },
): number | null {
  const n = spectrum.z_real_ohm.length;
  if (n < 6 || splitPos < 0 || splitPos >= currentSplits.length) return null;
  const minIdx = splitPos === 0 ? 2 : Math.min(n - 4, (currentSplits[0] ?? 2) + 2);
  const maxIdx =
    splitPos === 0 && currentSplits.length > 1
      ? Math.max(minIdx, (currentSplits[1] ?? n - 4) - 2)
      : splitPos === 0
        ? Math.max(2, n - 4)
        : Math.max(minIdx, n - 3);

  const currentIdx = Math.min(maxIdx, Math.max(minIdx, currentSplits[splitPos] ?? minIdx));
  const vp = options?.viewportBounds;
  const spanX = vp ? Math.max(vp.maxX - vp.minX, 1e-6) : 1;
  const spanY = vp ? Math.max(vp.maxY - vp.minY, 1e-6) : 1;
  const targetY = options?.targetNegZImag;

  let bestIdx = currentIdx;
  let bestDist = Infinity;
  for (let i = minIdx; i <= maxIdx; i += 1) {
    const re = spectrum.z_real_ohm[i];
    const im = -spectrum.z_imag_ohm[i];
    if (!Number.isFinite(re) || !Number.isFinite(im)) continue;
    // If viewportBounds is provided, do not snap to off-screen tail points beyond the visible right edge
    if (vp && Math.abs(i - currentIdx) > 2) {
      if (re > vp.maxX + spanX * 0.04 || re < vp.minX - spanX * 0.04) {
        continue;
      }
    }
    const dx = (re - targetZReal) / spanX;
    const dy =
      targetY !== undefined && Number.isFinite(targetY) ? ((im - targetY) / spanY) * 0.35 : 0;
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }

  const maxStep = options?.maxStep ?? 0;
  if (maxStep > 0 && Math.abs(bestIdx - currentIdx) > maxStep) {
    return currentIdx + Math.sign(bestIdx - currentIdx) * maxStep;
  }
  return bestIdx;
}

export type QueueSortMode = 'natural' | 'time' | 'voltage';

/**
 * Sort spectrum queue naturally (e.g. T5M < T10M < T100M, S1 < S2 < S10),
 * or by extracted time (min) / bias potential (V), pushing missing-coordinate entries to the end.
 */
export function sortSpectraList(
  spectra: readonly SpectrumData[],
  mode: QueueSortMode,
  voltageOverrides: Record<string, string> = {},
): SpectrumData[] {
  const naturalCmp = (a: SpectrumData, b: SpectrumData) => {
    const na = spectrumKey(a).replace(/^.*[\\/]/, '');
    const nb = spectrumKey(b).replace(/^.*[\\/]/, '');
    return na.localeCompare(nb, 'zh-CN', { numeric: true, sensitivity: 'base' });
  };

  return [...spectra].sort((a, b) => {
    if (mode === 'time') {
      const ta = extractSpectrumCoords(spectrumKey(a)).timeMin;
      const tb = extractSpectrumCoords(spectrumKey(b)).timeMin;
      if (ta !== null && tb !== null && ta !== tb) return ta - tb;
      if (ta !== null && tb === null) return -1;
      if (ta === null && tb !== null) return 1;
      return naturalCmp(a, b);
    }
    if (mode === 'voltage') {
      const va = resolveSpectrumPotential(spectrumKey(a), voltageOverrides).voltageV;
      const vb = resolveSpectrumPotential(spectrumKey(b), voltageOverrides).voltageV;
      if (va !== null && vb !== null && va !== vb) return va - vb;
      if (va !== null && vb === null) return -1;
      if (va === null && vb !== null) return 1;
      return naturalCmp(a, b);
    }
    return naturalCmp(a, b);
  });
}

/**
 * Pick the most informative default batch trend X-axis based on filename metadata.
 */
export function inferDefaultTrendXAxisMode(
  items: readonly Pick<LiveBatchRowItem, 'coords' | 'potential'>[],
): 'index' | 'voltage' | 'time' {
  let timeCount = 0;
  let voltCount = 0;
  for (const it of items) {
    if (it.coords.timeMin !== null && Number.isFinite(it.coords.timeMin)) timeCount += 1;
    if (it.potential.voltageV !== null && Number.isFinite(it.potential.voltageV)) voltCount += 1;
  }
  if (timeCount >= 2 && voltCount < 2) return 'time';
  if (voltCount >= 2) return 'voltage';
  return 'index';
}

/**
 * Format a concise condition tag for a spectrum (potential, elapsed time, or OCV),
 * returning null when no explicit condition is embedded so time/sample queues stay clean.
 */
export function formatSpectrumConditionTag(
  coords: Pick<ExtractedSpectrumCoords, 'timeMin' | 'shortLabel'>,
  potential: Pick<ResolvedPotential, 'voltageV' | 'source'>,
): string | null {
  if (potential.voltageV !== null && Number.isFinite(potential.voltageV)) {
    return `${potential.voltageV.toFixed(2)} V${potential.source === 'manual' ? '*' : ''}`;
  }
  if (coords.timeMin !== null && Number.isFinite(coords.timeMin)) {
    const mins = coords.timeMin;
    return mins >= 60 && mins % 60 === 0 ? `${mins / 60} h` : `${Number(mins.toPrecision(4))} min`;
  }
  if (/ocv/i.test(coords.shortLabel)) {
    return 'OCV';
  }
  return null;
}

/**
 * Zoom a Nyquist viewport around an anchor data point (anchorX, anchorY).
 * Returns null when zoomed out back to (or beyond) fullBounds so callers reset cleanly to full view.
 */
export function zoomNyquistBounds(
  current: ZoomBox,
  fullBounds: ZoomBox,
  anchorX: number,
  anchorY: number,
  scaleFactor: number,
  equalAspect: boolean,
  aspectRatio: number,
): ZoomBox | null {
  const fullSpanX = Math.max(fullBounds.maxX - fullBounds.minX, 1e-6);
  const fullSpanY = Math.max(fullBounds.maxY - fullBounds.minY, 1e-6);
  const curSpanX = Math.max(current.maxX - current.minX, 1e-6);
  const curSpanY = Math.max(current.maxY - current.minY, 1e-6);

  const nextSpanX = curSpanX * scaleFactor;
  const nextSpanY = curSpanY * scaleFactor;

  if (nextSpanX >= fullSpanX * 0.99 && nextSpanY >= fullSpanY * 0.99) {
    return null;
  }

  const minSpanX = Math.max(fullSpanX * 0.02, 0.1);
  const minSpanY = Math.max(fullSpanY * 0.02, 0.1);
  const clampedSpanX = Math.max(minSpanX, Math.min(fullSpanX, nextSpanX));
  const clampedSpanY = Math.max(minSpanY, Math.min(fullSpanY, nextSpanY));

  const fracX = (anchorX - current.minX) / curSpanX;
  const fracY = (anchorY - current.minY) / curSpanY;
  const minX = anchorX - fracX * clampedSpanX;
  const minY = anchorY - fracY * clampedSpanY;

  return enforceNyquistEqualAspectBounds(
    {
      minX,
      maxX: minX + clampedSpanX,
      minY,
      maxY: minY + clampedSpanY,
    },
    equalAspect,
    aspectRatio,
  );
}

/**
 * Pan a Nyquist viewport by (dxData, dyData) in data coordinates without altering zoom scale.
 */
export function panNyquistBounds(current: ZoomBox, dxData: number, dyData: number): ZoomBox {
  return {
    minX: current.minX + dxData,
    maxX: current.maxX + dxData,
    minY: current.minY + dyData,
    maxY: current.maxY + dyData,
  };
}

export function spectrumContentSignature(s: SpectrumData | null | undefined): string {
  if (!s) return 'empty';
  return `${s.freq_hz.length}|${s.freq_hz.join(',')}|${s.z_real_ohm.join(',')}|${s.z_imag_ohm.join(',')}`;
}

export function serializeSpectrumSettings(settings: EisSpectrumSettings): string {
  const clean = {
    modelKey: settings.modelKey || 'auto',
    fMinHz: normalizePositiveHz(settings.fMinHz),
    fMaxHz: normalizePositiveHz(settings.fMaxHz),
    excludedIndices: normalizeIndices(settings.excludedIndices),
    manualSplits: normalizeManualSplits(settings.manualSplits, settings.modelKey || 'auto'),
    removeInductive: settings.removeInductive !== false,
  };
  return JSON.stringify(clean);
}

export interface IncomingFitMergeItem {
  key: string;
  fit?: FitOutcome | null;
  error?: string | null;
  clearDirtyToFalse?: boolean;
}

/**
 * Safely merges async EIS fit outcomes into live workbench state without
 * resurrecting removed spectra, overwriting re-imported same-path spectra,
 * or clearing the stale flag if settings changed while the fit was in flight.
 */
export function mergeSafeFitResults(params: {
  activeKeys: ReadonlySet<string>;
  currentFits: Record<string, FitOutcome>;
  currentDirty: Record<string, boolean>;
  currentErrors: Record<string, string>;
  currentSettingsByKey: Record<string, EisSpectrumSettings>;
  submittedSignatures: Readonly<Record<string, string>>;
  submittedContentSignatures?: Readonly<Record<string, string>>;
  currentSpectraByKey?: Readonly<Record<string, SpectrumData>>;
  preserveExistingFits?: boolean;
  incoming: ReadonlyArray<IncomingFitMergeItem>;
}): {
  nextFits: Record<string, FitOutcome>;
  nextDirty: Record<string, boolean>;
  nextErrors: Record<string, string>;
  acceptedCount: number;
  droppedCount: number;
} {
  const nextFits = { ...params.currentFits };
  const nextDirty = { ...params.currentDirty };
  const nextErrors = { ...params.currentErrors };
  let acceptedCount = 0;
  let droppedCount = 0;

  for (const item of params.incoming) {
    if (!params.activeKeys.has(item.key)) {
      droppedCount += 1;
      continue;
    }
    const submittedContent = params.submittedContentSignatures?.[item.key];
    const liveSpectrum = params.currentSpectraByKey?.[item.key];
    if (
      submittedContent !== undefined &&
      liveSpectrum !== undefined &&
      spectrumContentSignature(liveSpectrum) !== submittedContent
    ) {
      droppedCount += 1;
      continue;
    }
    if (params.preserveExistingFits && params.currentFits[item.key] !== undefined) {
      droppedCount += 1;
      continue;
    }
    const curSettings = getSpectrumSettings(params.currentSettingsByKey, item.key);
    const curSig = serializeSpectrumSettings(curSettings);
    const submittedSig = params.submittedSignatures[item.key];
    const changedInFlight = submittedSig !== undefined && submittedSig !== curSig;
    if (
      changedInFlight &&
      params.currentFits[item.key] !== undefined &&
      !params.currentDirty[item.key]
    ) {
      droppedCount += 1;
      continue;
    }
    acceptedCount += 1;
    if (item.fit) {
      nextFits[item.key] = item.fit;
      if (changedInFlight) {
        nextDirty[item.key] = true;
      } else if (item.clearDirtyToFalse) {
        nextDirty[item.key] = false;
      } else {
        delete nextDirty[item.key];
      }
    }
    if (item.error) {
      nextErrors[item.key] = item.error;
    } else {
      delete nextErrors[item.key];
    }
  }

  return { nextFits, nextDirty, nextErrors, acceptedCount, droppedCount };
}

