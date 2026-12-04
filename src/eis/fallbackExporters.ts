import type { XlsxCellValue, XlsxSheet } from '../platform/xlsx';
import type { CCCurve, FitOutcome, NativeDrtResult, SpectrumData } from './types';

function sheetToDelimitedText(sheet: XlsxSheet, sep: ',' | '\t'): string {
  const escapeCell = (val: XlsxCellValue | undefined): string => {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '';
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    const str = String(val);
    if (sep === ',' && (str.includes(',') || str.includes('"') || str.includes('\n'))) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [sheet.columns.map(escapeCell).join(sep)];
  for (const row of sheet.rows) {
    lines.push(sheet.columns.map((col) => escapeCell(row[col])).join(sep));
  }
  return `${lines.join('\n')}\n`;
}

export function serializeSheetsDelimited(sheets: readonly XlsxSheet[], fmt: 'csv' | 'txt'): string {
  const sep = fmt === 'csv' ? ',' : '\t';
  if (sheets.length === 0) return '';
  if (sheets.length === 1) return sheetToDelimitedText(sheets[0], sep);
  // Primary summary sheet (`rs_rct` or `cc_curve`) when exporting single-file browser download
  const primary =
    sheets.find((s) => s.name === 'rs_rct' || s.name === 'cc_curve') ?? sheets[0];
  return sheetToDelimitedText(primary, sep);
}

export function buildBrowserEisExportSheets(
  spectra: readonly SpectrumData[],
  fits: ReadonlyArray<FitOutcome | null>,
  drtList: readonly NativeDrtResult[],
): XlsxSheet[] {
  const stems = spectra.map((s, idx) => {
    const raw = s.metadata.file_path.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
    return raw || `S${idx + 1}`;
  });

  // 1. raw_plot
  const rawCols: string[] = [];
  spectra.forEach((_, idx) => {
    rawCols.push(`${stems[idx]}_z_real`, `${stems[idx]}_imag_pos`);
  });
  const maxRawLen = spectra.reduce(
    (m, s) => Math.max(m, Math.min(s.z_real_ohm.length, s.z_imag_ohm.length)),
    0,
  );
  const rawRows: Record<string, XlsxCellValue>[] = [];
  for (let r = 0; r < maxRawLen; r += 1) {
    const row: Record<string, XlsxCellValue> = {};
    spectra.forEach((s, idx) => {
      const n = Math.min(s.z_real_ohm.length, s.z_imag_ohm.length);
      row[`${stems[idx]}_z_real`] = r < n ? s.z_real_ohm[r] : null;
      row[`${stems[idx]}_imag_pos`] = r < n ? -s.z_imag_ohm[r] : null;
    });
    rawRows.push(row);
  }

  // 2. rs_rct (with Rct ?? R_ct fallback for Faradaic TLM)
  const columns = ['label', 'file', 'Rs', 'Rct', 'Rsei', 'R_ion', 'L', 'Wo_R', 'Wo_T', 'Wo_P'];
  const rctRows: Record<string, XlsxCellValue>[] = spectra.map((_, idx) => {
    const stem = stems[idx];
    const f = fits[idx];
    const params = f?.parameters;
    return {
      label: stem,
      file: stem,
      Rs: params?.Rs ?? null,
      Rct: params?.Rct ?? params?.R_ct ?? null,
      Rsei: params?.Rsei ?? null,
      R_ion: params?.R_ion ?? null,
      L: params?.L ?? null,
      Wo_R: params?.Wo_R ?? null,
      Wo_T: params?.Wo_T ?? null,
      Wo_P: params?.Wo_P ?? null,
    };
  });

  // 3. fit_overlay
  const overlayCols: string[] = [];
  spectra.forEach((_, idx) => {
    overlayCols.push(
      `${stems[idx]}_z_real_exp`,
      `${stems[idx]}_imag_exp_pos`,
      `${stems[idx]}_z_real_fit`,
      `${stems[idx]}_imag_fit_pos`,
    );
  });
  const maxOverlayLen = spectra.reduce((m, s, idx) => {
    const expLen = Math.min(s.z_real_ohm.length, s.z_imag_ohm.length);
    const pr = fits[idx]?.predicted_real_ohm;
    const pi = fits[idx]?.predicted_imag_ohm;
    const fitLen = pr && pi ? Math.min(pr.length, pi.length) : 0;
    return Math.max(m, expLen, fitLen);
  }, 0);
  const overlayRows: Record<string, XlsxCellValue>[] = [];
  for (let r = 0; r < maxOverlayLen; r += 1) {
    const row: Record<string, XlsxCellValue> = {};
    spectra.forEach((s, idx) => {
      const stem = stems[idx];
      const expLen = Math.min(s.z_real_ohm.length, s.z_imag_ohm.length);
      const pr = fits[idx]?.predicted_real_ohm;
      const pi = fits[idx]?.predicted_imag_ohm;
      const fitLen = pr && pi ? Math.min(pr.length, pi.length) : 0;
      row[`${stem}_z_real_exp`] = r < expLen ? s.z_real_ohm[r] : null;
      row[`${stem}_imag_exp_pos`] = r < expLen ? -s.z_imag_ohm[r] : null;
      row[`${stem}_z_real_fit`] = pr && r < fitLen ? pr[r] : null;
      row[`${stem}_imag_fit_pos`] = pi && r < fitLen ? -pi[r] : null;
    });
    overlayRows.push(row);
  }

  const sheets: XlsxSheet[] = [
    { name: 'raw_plot', columns: rawCols, rows: rawRows },
    { name: 'rs_rct', columns, rows: rctRows },
    { name: 'fit_overlay', columns: overlayCols, rows: overlayRows },
  ];

  if (drtList.length > 0) {
    const peakCols = [
      'label',
      'lambda_used',
      'lambda_source',
      'inductance_mode',
      'rs_ohm',
      'l_henry',
      'rms_rel_residual_pct',
      'selection_warning',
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
          lambda_source: d.lambda_source,
          inductance_mode: d.inductance_mode ?? 1,
          rs_ohm: d.rs_ohm,
          l_henry: d.l_henry ?? 0,
          rms_rel_residual_pct: d.rms_rel_residual_pct,
          selection_warning: d.selection_warning ?? null,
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
            lambda_source: d.lambda_source,
            inductance_mode: d.inductance_mode ?? 1,
            rs_ohm: d.rs_ohm,
            l_henry: d.l_henry ?? 0,
            rms_rel_residual_pct: d.rms_rel_residual_pct,
            selection_warning: d.selection_warning ?? null,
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
  return sheets;
}

export function buildBrowserCcExportSheets(curves: readonly CCCurve[]): XlsxSheet[] {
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
    const n = Math.min(c.voltage_v.length, c.total_time_s.length);
    for (let i = 0; i < n; i++) {
      curveRows.push({
        sample_id: c.sample_id,
        mode: c.mode,
        total_time_s: c.total_time_s[i],
        segment_time_s: c.segment_time_s[i] ?? null,
        voltage_v: c.voltage_v[i],
        segment_index: c.segment_index[i] ?? 1,
        source_file: c.source_file[i] ?? '',
      });
    }
  }
  return [{ name: 'cc_curve', columns, rows: curveRows }];
}
