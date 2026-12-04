import {
  deriveCaDatasetId,
  normalizeCaFileKey,
} from '../../adapters/potentiostatic/parseCaTransient';
import {
  getSpectrumFitBadgeState,
  getSpectrumSettings,
  spectrumKey,
} from '../../eis/spectrumState';
import type { EisSpectrumSettings, FitOutcome, SpectrumData } from '../../eis/types';
import type { OriginStylePreset } from '../../platform/originBridge';
import type { XlsxCellValue, XlsxSheet } from '../../platform/xlsx';
import {
  IDEAL_RATIO_REFERENCE_LABEL,
  analyzeTransferenceTransient,
  createDefaultTransferenceConfig,
  type CaTransientDataset,
  type TransferenceAnalysisConfig,
  type TransferenceAnalysisResult,
  type TransferenceEisFitSnapshot,
  type TransferenceEisPairInput,
} from '../../science/transference';

export interface TransferenceDatasetSettings {
  datasetId: string;
  contentSignature: string;
  config: TransferenceAnalysisConfig;
}

export function createDefaultTransferenceDatasetSettings(
  dataset: CaTransientDataset,
  configOverrides?: Partial<TransferenceAnalysisConfig>,
): TransferenceDatasetSettings {
  return {
    datasetId: dataset.datasetId,
    contentSignature: dataset.contentSignature,
    config: {
      ...createDefaultTransferenceConfig(dataset),
      ...configOverrides,
      deltaVConfirmed:
        dataset.detectedDeltaVMv !== null
          ? true
          : Boolean(configOverrides?.deltaVConfirmed),
    },
  };
}

export function findMatchingTransferenceSettings(
  allDatasets: readonly CaTransientDataset[],
  settingsMap: Readonly<Record<string, TransferenceDatasetSettings>>,
  target: CaTransientDataset,
  batchPeers: readonly CaTransientDataset[] = [target],
): TransferenceDatasetSettings | undefined {
  const direct = settingsMap[target.datasetId];
  if (direct && direct.contentSignature === target.contentSignature) {
    return direct;
  }
  const baseLower = target.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase();
  const sameInBatch = batchPeers.filter(
    (p) =>
      p.contentSignature === target.contentSignature &&
      p.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase() === baseLower,
  );
  if (sameInBatch.length !== 1) return undefined;
  const distinctPathedKeys = new Set<string>();
  for (const item of [...allDatasets, ...batchPeers]) {
    if (item.contentSignature !== target.contentSignature) continue;
    if (item.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase() !== baseLower) continue;
    const sp = (item.sourcePath ?? '').trim().replace(/\\/g, '/');
    if (sp.includes('/')) distinctPathedKeys.add(sp.toLowerCase());
  }
  if (distinctPathedKeys.size > 1) return undefined;
  const ambiguousLegacy = allDatasets.some(
    (d) =>
      (d as CaTransientDataset & { ambiguousLegacy?: boolean }).ambiguousLegacy &&
      d.contentSignature === target.contentSignature &&
      d.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase() === baseLower,
  );
  if (ambiguousLegacy) return undefined;
  const activeIds = new Set(allDatasets.map((d) => d.datasetId));
  const bareId = deriveCaDatasetId(target.fileName);
  if (!activeIds.has(bareId)) {
    const legacy = settingsMap[bareId];
    if (legacy && legacy.contentSignature === target.contentSignature) {
      return { ...legacy, datasetId: target.datasetId };
    }
  }
  return undefined;
}

/**
 * Reconcile incoming imported CA datasets with existing queue & settings:
 * - Distinct `sourcePath` (`folder1/ca.csv` vs `folder2/ca.csv`) coexist independently;
 * - Re-importing the same normalized path replaces the old dataset:
 *   - Identical `contentSignature` preserves user config;
 *   - Modified `contentSignature` resets config to fresh defaults and never bleeds across filenames.
 */
export function mergeImportedCaDatasets(
  prevDatasets: readonly CaTransientDataset[],
  prevSettings: Readonly<Record<string, TransferenceDatasetSettings>>,
  incoming: readonly CaTransientDataset[],
): {
  datasets: CaTransientDataset[];
  settingsByDatasetId: Record<string, TransferenceDatasetSettings>;
} {
  const incomingKeys = new Set(incoming.map((d) => normalizeCaFileKey(d)));
  const incomingIds = new Set(incoming.map((d) => d.datasetId));
  const pathedKeysBySigBase = new Map<string, Set<string>>();
  for (const d of [...prevDatasets, ...incoming]) {
    const sp = (d.sourcePath ?? '').trim().replace(/\\/g, '/');
    if (sp.includes('/')) {
      const k = `${d.contentSignature}\0${d.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase()}`;
      const s = pathedKeysBySigBase.get(k) ?? new Set<string>();
      s.add(sp.toLowerCase());
      pathedKeysBySigBase.set(k, s);
    }
  }
  const unpathedPrevCountBySigBase = new Map<string, number>();
  for (const d of prevDatasets) {
    const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
    if (!hasDir) {
      const k = `${d.contentSignature}\0${d.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase()}`;
      unpathedPrevCountBySigBase.set(k, (unpathedPrevCountBySigBase.get(k) ?? 0) + 1);
    }
  }
  const kept = prevDatasets
    .filter((d) => {
      if (incomingKeys.has(normalizeCaFileKey(d)) || incomingIds.has(d.datasetId)) return false;
      const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
      const isAmb = Boolean((d as CaTransientDataset & { ambiguousLegacy?: boolean }).ambiguousLegacy);
      const bKey = d.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase();
      const k = `${d.contentSignature}\0${bKey}`;
      return !(
        !hasDir &&
        !isAmb &&
        (pathedKeysBySigBase.get(k)?.size ?? 0) === 1 &&
        unpathedPrevCountBySigBase.get(k) === 1 &&
        incoming.some(
          (inc) =>
            `${inc.contentSignature}\0${inc.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase()}` === k,
        )
      );
    })
    .map((d) => {
      const hasDir = Boolean(d.sourcePath && d.sourcePath.replace(/\\/g, '/').includes('/'));
      const bKey = d.fileName.trim().replace(/^.*[\\/]/, '').toLowerCase();
      const k = `${d.contentSignature}\0${bKey}`;
      return !hasDir && (pathedKeysBySigBase.get(k)?.size ?? 0) > 1
        ? ({ ...d, ambiguousLegacy: true } as CaTransientDataset)
        : d;
    });
  const nextDatasets = [...kept];
  for (let i = 0; i < incoming.length; i += 1) {
    nextDatasets.push(incoming[i]);
  }

  const nextSettings: Record<string, TransferenceDatasetSettings> = {};
  for (let i = 0; i < kept.length; i += 1) {
    const d = kept[i];
    const existing = prevSettings[d.datasetId];
    if (existing && existing.contentSignature === d.contentSignature) {
      nextSettings[d.datasetId] = existing;
    } else {
      nextSettings[d.datasetId] = createDefaultTransferenceDatasetSettings(d);
    }
  }
  for (let i = 0; i < incoming.length; i += 1) {
    const d = incoming[i];
    const matched = findMatchingTransferenceSettings(kept, prevSettings, d, incoming);
    nextSettings[d.datasetId] = matched ?? createDefaultTransferenceDatasetSettings(d);
  }

  return { datasets: nextDatasets, settingsByDatasetId: nextSettings };
}

function toFitSnapshot(
  key: string | null,
  eisSpectra: readonly SpectrumData[],
  eisFitsByKey: Readonly<Record<string, FitOutcome>>,
  eisSettingsByKey: Readonly<Record<string, EisSpectrumSettings>>,
  eisDirtyByKey: Readonly<Record<string, boolean>>,
): { missingSpectrum: boolean; snapshot: TransferenceEisFitSnapshot | null } {
  if (!key) return { missingSpectrum: true, snapshot: null };
  const spec = eisSpectra.find((s) => spectrumKey(s) === key);
  if (!spec) return { missingSpectrum: true, snapshot: null };
  const fit = eisFitsByKey[key] ?? null;
  const settings = getSpectrumSettings(eisSettingsByKey as Record<string, EisSpectrumSettings>, key);
  const badge = getSpectrumFitBadgeState(fit, settings, eisDirtyByKey[key]);
  if (!fit) return { missingSpectrum: false, snapshot: null };
  return {
    missingSpectrum: false,
    snapshot: {
      spectrumKey: key,
      label: spec.metadata.file_path,
      model_key: fit.model_key,
      model_label: fit.model_label,
      status: fit.status,
      parameters: fit.parameters,
      needsRefit: badge.needsRefit,
      staleReason: badge.reason,
    },
  };
}

export function buildTransferenceEisPairInput(params: {
  config: TransferenceAnalysisConfig;
  eisSpectra?: readonly SpectrumData[];
  eisFitsByKey?: Readonly<Record<string, FitOutcome>>;
  eisSettingsByKey?: Readonly<Record<string, EisSpectrumSettings>>;
  eisDirtyByKey?: Readonly<Record<string, boolean>>;
}): TransferenceEisPairInput {
  const spectra = params.eisSpectra ?? [];
  const fits = params.eisFitsByKey ?? {};
  const settings = params.eisSettingsByKey ?? {};
  const dirty = params.eisDirtyByKey ?? {};

  const before = toFitSnapshot(params.config.beforeEisKey, spectra, fits, settings, dirty);
  const after = toFitSnapshot(params.config.afterEisKey, spectra, fits, settings, dirty);

  return {
    beforeFit: before.snapshot,
    afterFit: after.snapshot,
    beforeMissingSpectrum: before.missingSpectrum,
    afterMissingSpectrum: after.missingSpectrum,
    interfacialMode: params.config.interfacialResistanceMode,
  };
}

export function evaluateTransferenceDataset(params: {
  dataset: CaTransientDataset;
  config?: Partial<TransferenceAnalysisConfig>;
  eisSpectra?: readonly SpectrumData[];
  eisFitsByKey?: Readonly<Record<string, FitOutcome>>;
  eisSettingsByKey?: Readonly<Record<string, EisSpectrumSettings>>;
  eisDirtyByKey?: Readonly<Record<string, boolean>>;
}): TransferenceAnalysisResult {
  const fullConfig: TransferenceAnalysisConfig = {
    ...createDefaultTransferenceConfig(params.dataset),
    ...params.config,
  };
  const eisPair =
    fullConfig.resistanceSource === 'eis_pair'
      ? buildTransferenceEisPairInput({
          config: fullConfig,
          eisSpectra: params.eisSpectra,
          eisFitsByKey: params.eisFitsByKey,
          eisSettingsByKey: params.eisSettingsByKey,
          eisDirtyByKey: params.eisDirtyByKey,
        })
      : null;
  return analyzeTransferenceTransient(params.dataset, fullConfig, eisPair);
}

export interface TransferenceOriginNyquistTrace {
  z_real_ohm: number[];
  z_imag_ohm: number[];
  fit_z_real_ohm?: number[];
  fit_z_imag_ohm?: number[];
}

export interface TransferenceOriginPayloadV1 {
  schema_version: 'transference_origin_v1';
  style_preset: OriginStylePreset;
  sample_label: string;
  file_name: string;
  delta_v_mv: number;
  polarity_sign: 1 | -1;
  t_plus_bv: number | null;
  raw_unclamped_t_plus: number | null;
  t_plus_ideal: number | null;
  ideal_reference_label: typeof IDEAL_RATIO_REFERENCE_LABEL;
  qc_status: TransferenceAnalysisResult['qcStatus'];
  qc_codes: TransferenceAnalysisResult['qcCodes'];
  diagnostics: string[];
  i0_ua: number;
  iss_ua: number;
  i_ss_ua: number;
  r0_ohm: number | null;
  rss_ohm: number | null;
  rb0_ohm: number | null;
  rb_ss_ohm: number | null;
  ss_window_s: [number, number] | null;
  steady_window_s: [number, number] | null;
  time_s: number[];
  current_ua: number[];
  before_eis?: TransferenceOriginNyquistTrace;
  after_eis?: TransferenceOriginNyquistTrace;
  transient: {
    time_s: number[];
    current_ua: number[];
    potential_v: number[] | null;
  };
  log_decay: {
    time_s: number[];
    ln_abs_delta_i: number[];
    used_in_fit: boolean[];
    fit_slope_per_s: number | null;
    fit_intercept_ln_a: number | null;
    fit_r2: number | null;
    fit_tau_s: number | null;
  };
}

function extractOriginNyquist(
  targetKey: string | null | undefined,
  spectra: readonly SpectrumData[],
  fits: Readonly<Record<string, FitOutcome>>,
  settings: Readonly<Record<string, EisSpectrumSettings>>,
  dirty: Readonly<Record<string, boolean>>,
): TransferenceOriginNyquistTrace | undefined {
  if (!targetKey) return undefined;
  const sp = spectra.find((s) => spectrumKey(s) === targetKey);
  if (!sp) return undefined;
  const fit = fits[targetKey] ?? null;
  const badge = getSpectrumFitBadgeState(fit, getSpectrumSettings(settings, targetKey), dirty[targetKey]);
  const validFit = fit && fit.status !== 'failed' && !badge.needsRefit ? fit : null;
  return {
    z_real_ohm: [...sp.z_real_ohm],
    z_imag_ohm: [...sp.z_imag_ohm],
    fit_z_real_ohm: validFit?.predicted_real_ohm ? [...validFit.predicted_real_ohm] : undefined,
    fit_z_imag_ohm: validFit?.predicted_imag_ohm ? [...validFit.predicted_imag_ohm] : undefined,
  };
}

export function buildTransferenceOriginPayload(
  dataset: CaTransientDataset,
  result: TransferenceAnalysisResult,
  stylePreset: OriginStylePreset = 'acs_modern',
  eisContext?: {
    config?: Partial<TransferenceAnalysisConfig>;
    eisSpectra?: readonly SpectrumData[];
    eisFitsByKey?: Readonly<Record<string, FitOutcome>>;
    eisSettingsByKey?: Readonly<Record<string, EisSpectrumSettings>>;
    eisDirtyByKey?: Readonly<Record<string, boolean>>;
  },
): TransferenceOriginPayloadV1 {
  const currentUa = new Array<number>(result.normalizedCurrentA.length);
  for (let i = 0; i < result.normalizedCurrentA.length; i += 1) {
    currentUa[i] = result.normalizedCurrentA[i] * 1e6;
  }
  const timeS = [...dataset.timeS];
  const spectra = eisContext?.eisSpectra ?? [];
  const fits = eisContext?.eisFitsByKey ?? {};
  const settings = eisContext?.eisSettingsByKey ?? {};
  const dirty = eisContext?.eisDirtyByKey ?? {};
  const beforeEis = extractOriginNyquist(
    eisContext?.config?.beforeEisKey,
    spectra,
    fits,
    settings,
    dirty,
  );
  const afterEis = extractOriginNyquist(
    eisContext?.config?.afterEisKey,
    spectra,
    fits,
    settings,
    dirty,
  );
  const stem = dataset.fileName.replace(/\.[^.]+$/, '') || 'Transference_Sample';
  const issUa = result.issEffA * 1e6;
  return {
    schema_version: 'transference_origin_v1',
    style_preset: stylePreset,
    sample_label: stem,
    file_name: dataset.fileName,
    delta_v_mv: result.deltaVEffV * 1000 * result.polaritySign,
    polarity_sign: result.polaritySign,
    t_plus_bv: result.tPlusBv,
    raw_unclamped_t_plus: result.rawUnclampedTPlus,
    t_plus_ideal: result.tPlusIdeal,
    ideal_reference_label: IDEAL_RATIO_REFERENCE_LABEL,
    qc_status: result.qcStatus,
    qc_codes: [...result.qcCodes],
    diagnostics: [...result.diagnostics],
    i0_ua: result.i0EffA * 1e6,
    iss_ua: issUa,
    i_ss_ua: issUa,
    r0_ohm: result.r0Ohm,
    rss_ohm: result.rssOhm,
    rb0_ohm: result.rb0Ohm,
    rb_ss_ohm: result.rbSsOhm,
    ss_window_s: result.steadyStateAudit
      ? [result.steadyStateAudit.windowStartS, result.steadyStateAudit.windowEndS]
      : null,
    steady_window_s: result.steadyStateAudit
      ? [result.steadyStateAudit.windowStartS, result.steadyStateAudit.windowEndS]
      : null,
    time_s: timeS,
    current_ua: currentUa,
    before_eis: beforeEis,
    after_eis: afterEis,
    transient: {
      time_s: timeS,
      current_ua: currentUa,
      potential_v: dataset.potentialV ? [...dataset.potentialV] : null,
    },
    log_decay: {
      time_s: [...result.logDecayTrace.timeS],
      ln_abs_delta_i: [...result.logDecayTrace.lnDeltaCurrent],
      used_in_fit: [...result.logDecayTrace.usedInRegression],
      fit_slope_per_s: result.logDecayTrace.fitSlopePerS,
      fit_intercept_ln_a: result.logDecayTrace.fitInterceptLnA,
      fit_r2: result.logDecayTrace.fitRSquared,
      fit_tau_s: result.logDecayTrace.fitTauS,
    },
  };
}

export function buildTransferenceWorkbookSheets(
  dataset: CaTransientDataset,
  result: TransferenceAnalysisResult,
): XlsxSheet[] {
  const ss = result.steadyStateAudit;
  const summaryRow: Record<string, XlsxCellValue> = {
    Dataset_ID: dataset.datasetId,
    File_Name: dataset.fileName,
    Source_Path: dataset.sourcePath ?? dataset.fileName,
    Delta_V_mV: result.deltaVEffV * 1000 * result.polaritySign,
    I0_uA: result.i0EffA * 1e6,
    I0_A: result.i0EffA,
    I0_Mode: result.i0Mode,
    I0_Source: result.i0Source,
    First_Sample_Delay_s: result.firstSampleDelayS,
    I0_Ohmic_Ceiling_uA:
      result.i0OhmicCeilingA !== null ? result.i0OhmicCeilingA * 1e6 : null,
    Iss_uA: result.issEffA * 1e6,
    Iss_A: result.issEffA,
    SS_Window_Start_s: ss?.windowStartS ?? null,
    SS_Window_End_s: ss?.windowEndS ?? null,
    SS_Point_Count: ss?.pointCount ?? null,
    SS_Slope_A_per_s: ss?.slopeAmpPerS ?? null,
    SS_Relative_Drift_Pct: ss ? ss.relativeDrift * 100 : null,
    SS_RSD_Pct: ss ? ss.rsd * 100 : null,
    Resistance_Source: result.resistanceSource,
    Interfacial_Mode: result.interfacialResistanceMode,
    R0_Ohm: result.r0Ohm,
    Rss_Ohm: result.rssOhm,
    Rb0_Ohm: result.rb0Ohm,
    Rb_ss_Ohm: result.rbSsOhm,
    Effective_Init_Drive_mV:
      result.effectiveInitialDriveV !== null ? result.effectiveInitialDriveV * 1000 : null,
    Effective_Steady_Drive_mV:
      result.effectiveSteadyDriveV !== null ? result.effectiveSteadyDriveV * 1000 : null,
    Denom_Condition_Ratio_Pct:
      result.denominatorConditionRatio !== null ? result.denominatorConditionRatio * 100 : null,
    t_plus_BV_Accepted: result.tPlusBv,
    t_plus_BV_Raw_Unclamped: result.rawUnclampedTPlus,
    t_plus_Ideal_Iss_over_I0: result.tPlusIdeal,
    Ideal_Approximation_Note: IDEAL_RATIO_REFERENCE_LABEL,
    QC_Status: result.qcStatus,
    QC_Codes: result.qcCodes,
    Diagnostics: result.diagnostics,
  };

  const traceColumns = [
    'Time_s',
    'Raw_Current_A',
    'Normalized_Current_A',
    'Normalized_Current_uA',
    'Potential_V',
    'In_Steady_State_Window',
  ];
  const traceRows = new Array<Record<string, XlsxCellValue>>(dataset.timeS.length);
  for (let i = 0; i < dataset.timeS.length; i += 1) {
    const t = dataset.timeS[i];
    const inWin = ss !== null && t >= ss.windowStartS - 1e-9 && t <= ss.windowEndS + 1e-9;
    traceRows[i] = {
      Time_s: t,
      Raw_Current_A: dataset.currentA[i],
      Normalized_Current_A: result.normalizedCurrentA[i],
      Normalized_Current_uA: result.normalizedCurrentA[i] * 1e6,
      Potential_V: dataset.potentialV ? dataset.potentialV[i] : null,
      In_Steady_State_Window: inWin,
    };
  }

  const sheets: XlsxSheet[] = [
    { name: 'BV_Summary', columns: Object.keys(summaryRow), rows: [summaryRow] },
    { name: 'BV_Transient_Trace', columns: traceColumns, rows: traceRows },
  ];

  const logT = result.logDecayTrace;
  if (logT.timeS.length > 0) {
    const diagColumns = [
      'Elapsed_Time_s',
      'ln_Abs_I_minus_Iss',
      'Used_In_Short_Time_Fit',
      'Fitted_ln_Delta_I',
    ];
    const diagRows = new Array<Record<string, XlsxCellValue>>(logT.timeS.length);
    for (let i = 0; i < logT.timeS.length; i += 1) {
      const t = logT.timeS[i];
      const fitted =
        logT.fitInterceptLnA !== null && logT.fitSlopePerS !== null
          ? logT.fitInterceptLnA + logT.fitSlopePerS * t
          : null;
      diagRows[i] = {
        Elapsed_Time_s: t,
        ln_Abs_I_minus_Iss: logT.lnDeltaCurrent[i],
        Used_In_Short_Time_Fit: logT.usedInRegression[i],
        Fitted_ln_Delta_I: fitted,
      };
    }
    sheets.push({ name: 'BV_Log_Decay_Diag', columns: diagColumns, rows: diagRows });
  }

  return sheets;
}
