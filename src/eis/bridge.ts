import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { XlsxCellValue } from '../platform/xlsx';
import { saveExportBlob } from '../platform/fileExport';
import { isTauriRuntime } from '../platform/tauriRuntime';
import { parseCcBytesFallback, parseEisBytesFallback } from './fallbackParsers';
import type {
  BatchSpectrumSpec,
  BatchSummary,
  CCCurve,
  DevResourcePaths,
  FitOutcome,
  InspectDataResult,
  LinKkResult,
  MatlabDrtRequest,
  MatlabDrtResult,
  NativeDrtResult,
  SpectrumData,
} from './types';

export interface EisFilterOptions {
  fMinHz?: number | null;
  fMaxHz?: number | null;
  excludedIndices?: number[] | null;
}

export interface EisExportAuditMeta {
  potentials?: Array<number | null>;
  potentialSources?: string[];
  needsRefits?: boolean[];
  drtResults?: NativeDrtResult[];
}

export async function pickAndParseEisFiles(): Promise<SpectrumData[] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: true,
    filters: [{ name: 'EIS 谱图 (.bin, .txt, .csv)', extensions: ['bin', 'txt', 'csv'] }],
  });
  if (!selected) return null;
  const paths = Array.isArray(selected) ? selected : [selected];
  const out: SpectrumData[] = [];
  for (const p of paths) {
    const spec = await invoke<SpectrumData>('parse_file', { path: p });
    out.push(spec);
  }
  return out;
}

export async function pickAndParseEisFolder(): Promise<SpectrumData[] | null> {
  if (!isTauriRuntime()) return null;
  const dir = await open({ directory: true, multiple: false });
  if (!dir || typeof dir !== 'string') return null;
  return invoke<SpectrumData[]>('parse_folder', { dir });
}

export async function parseEisFilePath(path: string): Promise<SpectrumData> {
  return invoke<SpectrumData>('parse_file', { path });
}

export async function parseEisBytes(fileName: string, bytes: Uint8Array): Promise<SpectrumData> {
  if (isTauriRuntime()) {
    return invoke<SpectrumData>('parse_eis_bytes_cmd', {
      fileName,
      bytes: Array.from(bytes),
    });
  }
  return parseEisBytesFallback(fileName, bytes);
}

export async function inspectSpectrum(
  spectrum: SpectrumData,
  mode?: string,
  manualSplits?: number[],
): Promise<InspectDataResult> {
  if (isTauriRuntime()) {
    return invoke<InspectDataResult>('inspect_spectrum_data', {
      spectrum,
      mode: mode ?? 'auto',
      manualSplits: manualSplits ?? null,
    });
  }
  const n = spectrum.freq_hz.length;
  const issues = [];
  if (spectrum.z_imag_ohm[0] > 0) {
    issues.push({ severity: 'info', message: '高频端虚部起点高于零。' });
  }
  let peakIdx = 0;
  for (let i = 1; i < n; i++) {
    if (-spectrum.z_imag_ohm[i] > -spectrum.z_imag_ohm[peakIdx]) peakIdx = i;
  }
  const split1 = manualSplits?.[0] ?? Math.min(n - 3, Math.max(peakIdx + 2, Math.floor(n * 0.68)));
  return {
    n_points: n,
    quality: {
      status: issues.some((i) => i.severity === 'error') ? 'fail' : 'pass',
      issues,
      kk_status: 'not_run',
      kk_message: 'KK/Z-HIT 未执行。',
      suspected_outlier_indices: [],
    },
    segmentation: {
      requested_mode: mode ?? 'auto',
      resolved_mode: mode === 'double' ? 'double' : 'single',
      peak_indices: mode === 'double' ? [Math.floor(n * 0.25), Math.floor(n * 0.6)] : [peakIdx],
      split_indices:
        mode === 'double'
          ? [manualSplits?.[0] ?? Math.floor(n * 0.42), manualSplits?.[1] ?? Math.floor(n * 0.78)]
          : [split1],
    },
  };
}

export async function runLinKk(
  spectrum: SpectrumData,
  filter?: EisFilterOptions,
): Promise<LinKkResult> {
  if (isTauriRuntime()) {
    return invoke<LinKkResult>('run_lin_kk_cmd', {
      spectrum,
      fMinHz: filter?.fMinHz ?? null,
      fMaxHz: filter?.fMaxHz ?? null,
      excludedIndices: filter?.excludedIndices?.length ? filter.excludedIndices : null,
    });
  }
  throw new Error('线性 Kramers–Kronig 矩阵求解需在桌面客户端运行。');
}

export async function fitSpectrum(
  spectrum: SpectrumData,
  modelKey: string,
  manualSplits?: number[] | null,
  removeInductive = true,
  filter?: EisFilterOptions,
): Promise<FitOutcome> {
  if (isTauriRuntime()) {
    return invoke<FitOutcome>('fit_spectrum_data', {
      spectrum,
      modelKey,
      manualSplits: manualSplits ?? null,
      removeInductive,
      fMinHz: filter?.fMinHz ?? null,
      fMaxHz: filter?.fMaxHz ?? null,
      excludedIndices: filter?.excludedIndices?.length ? filter.excludedIndices : null,
    });
  }
  throw new Error('复数非线性最小二乘拟合引擎需在 Tauri 桌面端调用 Rust 内核执行。');
}

export async function fitBatchSpectra(
  spectra: SpectrumData[],
  modelKey: string,
): Promise<BatchSummary> {
  if (isTauriRuntime()) {
    return invoke<BatchSummary>('fit_batch_spectra_cmd', { spectra, modelKey });
  }
  throw new Error('批量 CNLS 拟合需在 Tauri 桌面端调用 Rust 内核执行。');
}

export async function fitBatchWithSpecs(
  specs: BatchSpectrumSpec[],
  summaryModelKey: string,
): Promise<BatchSummary> {
  if (isTauriRuntime()) {
    return invoke<BatchSummary>('fit_batch_with_specs_cmd', {
      specs,
      summaryModelKey,
    });
  }
  throw new Error('批量 CNLS 拟合需在 Tauri 桌面端调用 Rust 内核执行。');
}

export async function exportEisData(
  spectra: SpectrumData[],
  fits: Array<FitOutcome | null>,
  fmt: 'xlsx' | 'csv' | 'txt',
  singleMode: boolean,
  suggestedStem: string,
  auditMeta?: EisExportAuditMeta,
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (isTauriRuntime()) {
    const ext = fmt;
    const outPath = await save({
      defaultPath: `${suggestedStem}.${ext}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [ext] }],
    });
    if (!outPath) return null;
    if (shouldContinue && !shouldContinue()) return null;
    const written = await invoke<string[]>('export_eis_data_cmd', {
      outputPath: outPath,
      spectra,
      fits,
      fmt,
      singleMode,
      potentials: auditMeta?.potentials ?? null,
      potentialSources: auditMeta?.potentialSources ?? null,
      needsRefits: auditMeta?.needsRefits ?? null,
      drtResults:
        auditMeta?.drtResults && auditMeta.drtResults.length > 0 ? auditMeta.drtResults : null,
    });
    return written.join(', ');
  }

  const columns = ['label', 'file', 'Rs', 'Rct', 'Rsei', 'Wo_R', 'Wo_T', 'Wo_P'];
  const rctRows: Record<string, XlsxCellValue>[] = spectra.map((s, idx) => {
    const stem = s.metadata.file_path.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
    const f = fits[idx];
    return {
      label: stem,
      file: stem,
      Rs: f?.parameters.Rs ?? null,
      Rct: f?.parameters.Rct ?? null,
      Rsei: f?.parameters.Rsei ?? null,
      Wo_R: f?.parameters.Wo_R ?? null,
      Wo_T: f?.parameters.Wo_T ?? null,
      Wo_P: f?.parameters.Wo_P ?? null,
    };
  });
  const sheets: Array<{ name: string; columns: string[]; rows: Record<string, XlsxCellValue>[] }> = [
    { name: 'rs_rct', columns, rows: rctRows },
  ];
  const drtList = auditMeta?.drtResults ?? [];
  if (drtList.length > 0) {
    const peakCols = [
      'label',
      'lambda_used',
      'rs_ohm',
      'rms_rel_residual_pct',
      'peak_index',
      'tau_s',
      'log10_tau',
      'characteristic_freq_hz',
      'gamma_peak_ohm',
      'area_r_ohm',
      'cpe_n_est',
    ];
    const peakRows: Record<string, XlsxCellValue>[] = [];
    for (const d of drtList) {
      if (d.peaks.length === 0) {
        peakRows.push({
          label: d.file_label,
          lambda_used: d.lambda_used,
          rs_ohm: d.rs_ohm,
          rms_rel_residual_pct: d.rms_rel_residual_pct,
          peak_index: null,
          tau_s: null,
          log10_tau: null,
          characteristic_freq_hz: null,
          gamma_peak_ohm: null,
          area_r_ohm: null,
          cpe_n_est: null,
        });
      } else {
        d.peaks.forEach((p, pi) => {
          peakRows.push({
            label: d.file_label,
            lambda_used: d.lambda_used,
            rs_ohm: d.rs_ohm,
            rms_rel_residual_pct: d.rms_rel_residual_pct,
            peak_index: pi + 1,
            tau_s: p.tau_s,
            log10_tau: p.log10_tau,
            characteristic_freq_hz: p.characteristic_freq_hz,
            gamma_peak_ohm: p.gamma_peak_ohm,
            area_r_ohm: p.area_r_ohm,
            cpe_n_est: p.cpe_n_est,
          });
        });
      }
    }
    sheets.push({ name: 'drt_peaks', columns: peakCols, rows: peakRows });
  }
  const { createXlsxWorkbook } = await import('../platform/xlsx');
  if (shouldContinue && !shouldContinue()) return null;
  const blob = await createXlsxWorkbook(sheets);
  if (shouldContinue && !shouldContinue()) return null;
  await saveExportBlob(`${suggestedStem}.xlsx`, blob);
  return `${suggestedStem}.xlsx`;
}

export async function computeNativeDrt(
  spectra: SpectrumData[],
  lambdaReg: number | null,
  pointsPerDecade = 15,
  highPrecision = false,
): Promise<NativeDrtResult[]> {
  if (isTauriRuntime()) {
    return invoke<NativeDrtResult[]>('compute_native_drt_cmd', {
      spectra,
      lambdaReg,
      pointsPerDecade,
      highPrecision,
    });
  }
  throw new Error('原生 Debye–Tikhonov NNLS DRT 求解需在桌面端运行。');
}

export async function exportNativeDrt(
  results: NativeDrtResult[],
  suggestedStem: string,
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) return null;
  const outPath = await save({
    defaultPath: `${suggestedStem}_native_drt.xlsx`,
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_native_drt_cmd', { outputPath: outPath, results });
}

export async function getMatlabResourcePaths(): Promise<DevResourcePaths> {
  if (!isTauriRuntime()) {
    return {
      matlab_exe: null,
      matlab_bridge_dir: null,
      drttools_dir: null,
      default_output_dir: null,
    };
  }
  return invoke<DevResourcePaths>('get_dev_resource_paths');
}

export async function runMatlabDrtBridge(req: MatlabDrtRequest): Promise<MatlabDrtResult> {
  return invoke<MatlabDrtResult>('run_matlab_drt', { req });
}

export async function exportDrtDirectoryWorkbook(
  drtDir: string,
  lineX: 'logtau' | 'tau',
  logtauBreaks: number[],
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (!isTauriRuntime()) return null;
  const outPath = await save({
    defaultPath: 'drt_matrix.xlsx',
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });
  if (!outPath) return null;
  if (shouldContinue && !shouldContinue()) return null;
  return invoke<string>('export_workbook_from_drt_dir', {
    req: {
      drt_dir: drtDir,
      output_path: outPath,
      line_x: lineX,
      logtau_breaks: logtauBreaks,
    },
  });
}

export async function pickAndLoadCcFolder(): Promise<CCCurve[] | null> {
  if (!isTauriRuntime()) return null;
  const dir = await open({ directory: true, multiple: false });
  if (!dir || typeof dir !== 'string') return null;
  return invoke<CCCurve[]>('load_cc_folder_cmd', { dir });
}

export async function pickAndLoadCcFiles(): Promise<CCCurve[] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: true,
    filters: [{ name: '辰华 CC 充放电分段 (.bin)', extensions: ['bin'] }],
  });
  if (!selected) return null;
  const paths = Array.isArray(selected) ? selected : [selected];
  if (paths.length === 0) return null;
  return invoke<CCCurve[]>('load_cc_paths_cmd', { paths });
}

export async function loadCcFromPaths(paths: string[]): Promise<CCCurve[]> {
  return invoke<CCCurve[]>('load_cc_paths_cmd', { paths });
}

export async function loadCcFromFiles(
  files: Array<{ name: string; bytes: Uint8Array }>,
): Promise<CCCurve[]> {
  if (isTauriRuntime()) {
    return invoke<CCCurve[]>('load_cc_payloads_cmd', {
      files: files.map((f) => ({ name: f.name, bytes: Array.from(f.bytes) })),
    });
  }
  return parseCcBytesFallback(files);
}

export async function exportCcCurves(
  curves: CCCurve[],
  fmt: 'xlsx' | 'csv' | 'txt',
  suggestedStem = 'cc_merged',
  shouldContinue?: () => boolean,
): Promise<string | null> {
  if (shouldContinue && !shouldContinue()) return null;
  if (isTauriRuntime()) {
    const outPath = await save({
      defaultPath: `${suggestedStem}.${fmt}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
    });
    if (!outPath) return null;
    if (shouldContinue && !shouldContinue()) return null;
    const written = await invoke<string[]>('export_cc_curves_cmd', {
      outputPath: outPath,
      curves,
      fmt,
    });
    return written.join(', ');
  }

  const columns = [
    'sample_id',
    'mode',
    'total_time_s',
    'segment_time_s',
    'voltage_v',
    'segment_index',
    'source_file',
  ];
  const curveRows: Record<string, XlsxCellValue>[] = [];
  for (const c of curves) {
    for (let i = 0; i < c.voltage_v.length; i++) {
      curveRows.push({
        sample_id: c.sample_id,
        mode: c.mode,
        total_time_s: c.total_time_s[i],
        segment_time_s: c.segment_time_s[i],
        voltage_v: c.voltage_v[i],
        segment_index: c.segment_index[i],
        source_file: c.source_file[i],
      });
    }
  }
  const { createXlsxWorkbook } = await import('../platform/xlsx');
  if (shouldContinue && !shouldContinue()) return null;
  const blob = await createXlsxWorkbook([{ name: 'cc_curve', columns, rows: curveRows }]);
  if (shouldContinue && !shouldContinue()) return null;
  await saveExportBlob(`${suggestedStem}.xlsx`, blob);
  return `${suggestedStem}.xlsx`;
}
