import type { XlsxCellValue, XlsxSheet } from '../platform/xlsx';
import type { CCCurve, FitOutcome, NativeDrtResult, SpectrumData } from './types';

export function buildBrowserEisExportSheets(
  spectra: readonly SpectrumData[],
  fits: ReadonlyArray<FitOutcome | null>,
  drtList: readonly NativeDrtResult[],
): XlsxSheet[] {
  const columns = ['label', 'file', 'Rs', 'Rct', 'Rsei', 'R_ion', 'L', 'Wo_R', 'Wo_T', 'Wo_P'];
  const rctRows: Record<string, XlsxCellValue>[] = spectra.map((s, idx) => {
    const stem = s.metadata.file_path.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
    const f = fits[idx];
    return {
      label: stem,
      file: stem,
      Rs: f?.parameters.Rs ?? null,
      Rct: f?.parameters.Rct ?? null,
      Rsei: f?.parameters.Rsei ?? null,
      R_ion: f?.parameters.R_ion ?? null,
      L: f?.parameters.L ?? null,
      Wo_R: f?.parameters.Wo_R ?? null,
      Wo_T: f?.parameters.Wo_T ?? null,
      Wo_P: f?.parameters.Wo_P ?? null,
    };
  });
  const sheets: XlsxSheet[] = [{ name: 'rs_rct', columns, rows: rctRows }];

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
  return [{ name: 'cc_curve', columns, rows: curveRows }];
}
