use std::path::{Path, PathBuf};

use rust_xlsxwriter::{Format, Workbook, XlsxError};

use crate::models::SpectrumData;
use crate::quality::{assess_spectrum_quality, QualityReport};

use super::batch::{batch_label_from_stem, BatchItemResult, BatchSummary};
use super::FitOutcome;

// ---------------------------------------------------------------------------
// Export workbooks & text bundles (XLSX / CSV / TXT)
// ---------------------------------------------------------------------------

/// Write a single-spectrum fit workbook (`raw_plot` + `rs_rct` + `fit_overlay` + `fit_report`).
pub fn write_single_fit_workbook(
    path: &Path,
    spectrum: &SpectrumData,
    outcome: &FitOutcome,
) -> Result<(), XlsxError> {
    let quality = assess_spectrum_quality(spectrum);
    let stem = spectrum
        .metadata
        .file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let summary = BatchSummary {
        model_key: outcome.model_key.clone(),
        model_label: outcome.model_label.clone(),
        items: vec![BatchItemResult {
            file: stem.to_string(),
            label: batch_label_from_stem(stem),
            quality: Some(quality.clone()),
            fit: Some(outcome.clone()),
            error: None,
            potential_v: None,
            potential_source: String::new(),
            needs_refit: false,
            z_real_ohm: spectrum.z_real_ohm.clone(),
            z_imag_ohm: spectrum.z_imag_ohm.clone(),
        }],
        n_total: 1,
        n_ok: usize::from(outcome.status == "ok"),
        n_warn: usize::from(outcome.status == "warn"),
        n_failed: usize::from(outcome.status != "ok" && outcome.status != "warn"),
    };
    write_eis_workbook_internal(path, &summary, Some((spectrum, &quality, outcome)), &[])
}

/// Write a batch fit summary to an XLSX workbook with three sheets:
/// - `raw_plot`: experimental Z_real and -Z_imag (positive) per spectrum
/// - `rs_rct`: summary table with Rs, Rct, Rsei, Wo_R, Wo_T, Wo_P
/// - `fit_overlay`: experimental + fitted data per spectrum
pub fn write_batch_workbook(path: &Path, summary: &BatchSummary) -> Result<(), XlsxError> {
    write_eis_workbook_internal(path, summary, None, &[])
}

fn param_with_rct_fallback(fit: &FitOutcome, key: &str) -> Option<f64> {
    fit.parameters
        .get(key)
        .or_else(|| (key == "Rct").then(|| fit.parameters.get("R_ct")).flatten())
        .copied()
}

fn interp_drt_gamma(log_tau: &[f64], gamma: &[f64], target_lt: f64) -> f64 {
    let n = log_tau.len().min(gamma.len());
    if n == 0 || target_lt < log_tau[0] - 1e-9 || target_lt > log_tau[n - 1] + 1e-9 {
        return f64::NAN;
    }
    if n == 1 || target_lt <= log_tau[0] {
        return gamma[0];
    }
    if target_lt >= log_tau[n - 1] {
        return gamma[n - 1];
    }
    let pos = log_tau[..n].partition_point(|&v| v < target_lt);
    if pos == 0 {
        return gamma[0];
    }
    let x0 = log_tau[pos - 1];
    let x1 = log_tau[pos];
    let t = (target_lt - x0) / (x1 - x0).max(1e-12);
    gamma[pos - 1] + t * (gamma[pos] - gamma[pos - 1])
}

fn write_eis_workbook_internal(
    path: &Path,
    summary: &BatchSummary,
    single_report: Option<(&SpectrumData, &QualityReport, &FitOutcome)>,
    drt: &[crate::native_drt::NativeDrtResult],
) -> Result<(), XlsxError> {
    let mut wb = Workbook::new();

    let header_fmt = Format::new().set_bold();
    let label_fmt = Format::new().set_bold().set_italic();

    // --- Sheet 1: raw_plot ---
    let ws_raw = wb.add_worksheet().set_name("raw_plot")?;
    let mut col: u16 = 0;
    for item in &summary.items {
        if item.z_real_ohm.is_empty() {
            continue;
        }
        ws_raw.write_string_with_format(0, col, &item.label, &label_fmt)?;
        ws_raw.write_string_with_format(0, col + 1, "", &label_fmt)?;
        ws_raw.write_string_with_format(1, col, "z_real", &header_fmt)?;
        ws_raw.write_string_with_format(1, col + 1, "imag_pos", &header_fmt)?;
        for (i, (re, im)) in item
            .z_real_ohm
            .iter()
            .zip(item.z_imag_ohm.iter())
            .enumerate()
        {
            let row = (i + 2) as u32;
            ws_raw.write_number(row, col, *re)?;
            ws_raw.write_number(row, col + 1, -*im)?;
        }
        col += 2;
    }

    // --- Sheet 2: rs_rct (concise legacy EISMaster structure: label, file, Rs, Rct, Rsei, Wo_R, Wo_T, Wo_P) ---
    let ws_rct = wb.add_worksheet().set_name("rs_rct")?;
    let rct_headers = ["label", "file", "Rs", "Rct", "Rsei", "Wo_R", "Wo_T", "Wo_P"];
    for (c, h) in rct_headers.iter().enumerate() {
        ws_rct.write_string_with_format(0, c as u16, *h, &header_fmt)?;
    }

    for (row_idx, item) in summary.items.iter().enumerate() {
        let row = (row_idx + 1) as u32;
        ws_rct.write_string(row, 0, &item.label)?;
        ws_rct.write_string(row, 1, &item.file)?;
        if let Some(ref fit) = item.fit {
            for (c_offset, key) in ["Rs", "Rct", "Rsei", "Wo_R", "Wo_T", "Wo_P"].iter().enumerate() {
                if let Some(val) = param_with_rct_fallback(fit, key).filter(|v| v.is_finite()) {
                    ws_rct.write_number(row, (2 + c_offset) as u16, val)?;
                }
            }
        }
    }

    // --- Sheet 3: fit_overlay ---
    let ws_overlay = wb.add_worksheet().set_name("fit_overlay")?;
    let mut col: u16 = 0;
    for item in &summary.items {
        let fit_opt = item
            .fit
            .as_ref()
            .filter(|f| f.predicted_real_ohm.is_some() && f.predicted_imag_ohm.is_some());
        let has_exp = !item.z_real_ohm.is_empty();
        if !has_exp && fit_opt.is_none() {
            continue;
        }

        ws_overlay.write_string_with_format(0, col, &item.label, &label_fmt)?;
        ws_overlay.write_string_with_format(0, col + 1, "", &label_fmt)?;
        ws_overlay.write_string_with_format(0, col + 2, "", &label_fmt)?;
        ws_overlay.write_string_with_format(0, col + 3, "", &label_fmt)?;

        ws_overlay.write_string_with_format(1, col, "z_real_exp", &header_fmt)?;
        ws_overlay.write_string_with_format(1, col + 1, "imag_exp_pos", &header_fmt)?;
        ws_overlay.write_string_with_format(1, col + 2, "z_real_fit", &header_fmt)?;
        ws_overlay.write_string_with_format(1, col + 3, "imag_fit_pos", &header_fmt)?;

        let n_rows = item
            .z_real_ohm
            .len()
            .max(fit_opt.map(|f| f.predicted_real_ohm.as_ref().unwrap().len()).unwrap_or(0));
        for i in 0..n_rows {
            let row = (i + 2) as u32;
            if has_exp && i < item.z_real_ohm.len() {
                ws_overlay.write_number(row, col, item.z_real_ohm[i])?;
                ws_overlay.write_number(row, col + 1, -item.z_imag_ohm[i])?;
            }
            if let Some(f) = fit_opt {
                let pr = f.predicted_real_ohm.as_ref().unwrap();
                let pi = f.predicted_imag_ohm.as_ref().unwrap();
                if i < pr.len() {
                    ws_overlay.write_number(row, col + 2, pr[i])?;
                    ws_overlay.write_number(row, col + 3, -pi[i])?;
                }
            }
        }

        col += 4;
    }

    // --- Sheet 4 (Single Spectrum): fit_report ---
    if let Some((spec, qual, fit)) = single_report {
        let ws_rep = wb.add_worksheet().set_name("fit_report")?;
        ws_rep.write_string_with_format(0, 0, "section", &header_fmt)?;
        ws_rep.write_string_with_format(0, 1, "key", &header_fmt)?;
        ws_rep.write_string_with_format(0, 2, "value", &header_fmt)?;

        enum RepVal {
            Text(String),
            Num(f64),
        }
        let mut rep_rows: Vec<(String, String, RepVal)> = Vec::new();

        rep_rows.push((
            "meta".into(),
            "generated".into(),
            RepVal::Text(chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()),
        ));
        rep_rows.push((
            "meta".into(),
            "file".into(),
            RepVal::Text(spec.metadata.file_path.to_string_lossy().to_string()),
        ));
        rep_rows.push((
            "meta".into(),
            "technique".into(),
            RepVal::Text(spec.metadata.technique.clone()),
        ));
        rep_rows.push((
            "meta".into(),
            "instrument".into(),
            RepVal::Text(spec.metadata.instrument_model.clone()),
        ));
        rep_rows.push((
            "fit".into(),
            "model".into(),
            RepVal::Text(fit.model_label.clone()),
        ));
        rep_rows.push((
            "fit".into(),
            "status".into(),
            RepVal::Text(fit.status.clone()),
        ));
        rep_rows.push((
            "fit".into(),
            "message".into(),
            RepVal::Text(fit.message.clone()),
        ));
        if let Some(first_item) = summary.items.first() {
            if let Some(pv) = first_item.potential_v.filter(|v| v.is_finite()) {
                rep_rows.push(("condition".into(), "potential_V".into(), RepVal::Num(pv)));
            }
            if !first_item.potential_source.is_empty() {
                rep_rows.push((
                    "condition".into(),
                    "potential_source".into(),
                    RepVal::Text(first_item.potential_source.clone()),
                ));
            }
            rep_rows.push((
                "condition".into(),
                "needs_refit".into(),
                RepVal::Text(if first_item.needs_refit { "yes" } else { "no" }.into()),
            ));
        }
        if let Some(ref ac) = fit.applied_conditions {
            rep_rows.push((
                "condition".into(),
                "requested_model".into(),
                RepVal::Text(ac.requested_model_key.clone()),
            ));
            rep_rows.push((
                "condition".into(),
                "resolved_model".into(),
                RepVal::Text(ac.resolved_model_key.clone()),
            ));
            rep_rows.push((
                "condition".into(),
                "used_points".into(),
                RepVal::Num(ac.used_points as f64),
            ));
            rep_rows.push((
                "condition".into(),
                "total_points".into(),
                RepVal::Num(ac.total_points as f64),
            ));
            if let Some(lo) = ac.f_min_hz.filter(|v| v.is_finite()) {
                rep_rows.push(("condition".into(), "f_min_limit_hz".into(), RepVal::Num(lo)));
            }
            if let Some(hi) = ac.f_max_hz.filter(|v| v.is_finite()) {
                rep_rows.push(("condition".into(), "f_max_limit_hz".into(), RepVal::Num(hi)));
            }
            if let Some(elo) = ac.effective_f_min_hz.filter(|v| v.is_finite()) {
                rep_rows.push(("condition".into(), "used_f_min_hz".into(), RepVal::Num(elo)));
            }
            if let Some(ehi) = ac.effective_f_max_hz.filter(|v| v.is_finite()) {
                rep_rows.push(("condition".into(), "used_f_max_hz".into(), RepVal::Num(ehi)));
            }
            rep_rows.push((
                "condition".into(),
                "excluded_points_1based".into(),
                RepVal::Text(
                    ac.excluded_indices
                        .iter()
                        .map(|i| (i + 1).to_string())
                        .collect::<Vec<_>>()
                        .join(","),
                ),
            ));
            rep_rows.push((
                "condition".into(),
                "split_points_1based".into(),
                RepVal::Text(
                    ac.manual_splits
                        .as_ref()
                        .map(|s| {
                            s.iter()
                                .map(|i| (i + 1).to_string())
                                .collect::<Vec<_>>()
                                .join(",")
                        })
                        .unwrap_or_else(|| "auto".to_string()),
                ),
            ));
            rep_rows.push((
                "condition".into(),
                "remove_inductive".into(),
                RepVal::Text(if ac.remove_inductive { "true" } else { "false" }.into()),
            ));
        }
        if !fit.diagnosis_type.is_empty() {
            rep_rows.push((
                "fit".into(),
                "diagnosis_type".into(),
                RepVal::Text(fit.diagnosis_type.clone()),
            ));
            rep_rows.push((
                "fit".into(),
                "diagnosis_severity".into(),
                RepVal::Text(fit.diagnosis_severity.clone()),
            ));
            rep_rows.push((
                "fit".into(),
                "diagnosis_explanation".into(),
                RepVal::Text(fit.diagnosis_explanation.clone()),
            ));
        }
        rep_rows.push((
            "quality".into(),
            "status".into(),
            RepVal::Text(qual.status.clone()),
        ));
        rep_rows.push((
            "quality".into(),
            "kk_status".into(),
            RepVal::Text(qual.kk_status.clone()),
        ));
        for (idx, issue) in qual.issues.iter().enumerate() {
            rep_rows.push((
                "quality".into(),
                format!("issue_{}", idx + 1),
                RepVal::Text(format!("[{}] {}", issue.severity, issue.message)),
            ));
        }

        let mut param_keys: Vec<&String> = fit.parameters.keys().collect();
        param_keys.sort();
        for k in param_keys {
            if let Some(&val) = fit.parameters.get(k) {
                if val.is_finite() {
                    rep_rows.push(("parameter".into(), k.clone(), RepVal::Num(val)));
                }
            }
            if let Some(&(lo, hi)) = fit.confidence_intervals.get(k) {
                rep_rows.push((
                    "confidence_95".into(),
                    k.clone(),
                    RepVal::Text(format!("[{lo:.6e}, {hi:.6e}]")),
                ));
            }
        }

        let mut stat_keys: Vec<&String> = fit.statistics.keys().collect();
        stat_keys.sort();
        for k in stat_keys {
            if let Some(&val) = fit.statistics.get(k) {
                if val.is_finite() {
                    rep_rows.push(("stat".into(), k.clone(), RepVal::Num(val)));
                }
            }
        }

        for (idx, (sec, key, val)) in rep_rows.iter().enumerate() {
            let r = (idx + 1) as u32;
            ws_rep.write_string(r, 0, sec)?;
            ws_rep.write_string(r, 1, key)?;
            match val {
                RepVal::Text(s) => {
                    ws_rep.write_string(r, 2, s)?;
                }
                RepVal::Num(n) => {
                    ws_rep.write_number(r, 2, *n)?;
                }
            }
        }
    }

    // --- Sheet 5 & 6 (when DRT available): drt_peaks & drt_curves ---
    if !drt.is_empty() {
        let ws_peaks = wb.add_worksheet().set_name("drt_peaks")?;
        let peak_headers = [
            "label",
            "file",
            "lambda_used",
            "rs_ohm",
            "rms_rel_residual_pct",
            "peak_index",
            "tau_s",
            "log10_tau",
            "characteristic_freq_hz",
            "gamma_peak_ohm",
            "area_r_ohm",
            "cpe_n_est",
        ];
        for (c, h) in peak_headers.iter().enumerate() {
            ws_peaks.write_string_with_format(0, c as u16, *h, &header_fmt)?;
        }
        let mut prow: u32 = 1;
        for (idx, res) in drt.iter().enumerate() {
            let matched_item = if drt.len() == summary.items.len() {
                summary.items.get(idx)
            } else {
                summary.items.iter().find(|it| it.label == res.file_label)
            };
            let lbl = matched_item.map(|it| it.label.as_str()).unwrap_or(&res.file_label);
            let fname = matched_item.map(|it| it.file.as_str()).unwrap_or(&res.file_label);
            if res.peaks.is_empty() {
                ws_peaks.write_string(prow, 0, lbl)?;
                ws_peaks.write_string(prow, 1, fname)?;
                ws_peaks.write_number(prow, 2, res.lambda_used)?;
                ws_peaks.write_number(prow, 3, res.rs_ohm)?;
                ws_peaks.write_number(prow, 4, res.rms_rel_residual_pct)?;
                prow += 1;
            } else {
                for (p_idx, p) in res.peaks.iter().enumerate() {
                    ws_peaks.write_string(prow, 0, lbl)?;
                    ws_peaks.write_string(prow, 1, fname)?;
                    ws_peaks.write_number(prow, 2, res.lambda_used)?;
                    ws_peaks.write_number(prow, 3, res.rs_ohm)?;
                    ws_peaks.write_number(prow, 4, res.rms_rel_residual_pct)?;
                    ws_peaks.write_number(prow, 5, (p_idx + 1) as f64)?;
                    ws_peaks.write_number(prow, 6, p.tau_s)?;
                    ws_peaks.write_number(prow, 7, p.log10_tau)?;
                    ws_peaks.write_number(prow, 8, p.characteristic_freq_hz)?;
                    ws_peaks.write_number(prow, 9, p.gamma_peak_ohm)?;
                    ws_peaks.write_number(prow, 10, p.area_r_ohm)?;
                    ws_peaks.write_number(prow, 11, p.cpe_n_est)?;
                    prow += 1;
                }
            }
        }

        let ws_curves = wb.add_worksheet().set_name("drt_curves")?;
        let base_lt = &drt[0].log10_tau;
        let base_tau = &drt[0].tau_s;
        ws_curves.write_string_with_format(0, 0, "log10_tau", &header_fmt)?;
        ws_curves.write_string_with_format(0, 1, "tau_s", &header_fmt)?;
        for (c_idx, res) in drt.iter().enumerate() {
            let matched_item = if drt.len() == summary.items.len() {
                summary.items.get(c_idx)
            } else {
                summary.items.iter().find(|it| it.label == res.file_label)
            };
            let lbl = matched_item.map(|it| it.label.as_str()).unwrap_or(&res.file_label);
            ws_curves.write_string_with_format(0, (2 + c_idx) as u16, lbl, &header_fmt)?;
        }
        for (r_idx, &lt) in base_lt.iter().enumerate() {
            let row = (r_idx + 1) as u32;
            ws_curves.write_number(row, 0, lt)?;
            if let Some(&t) = base_tau.get(r_idx) {
                ws_curves.write_number(row, 1, t)?;
            }
            for (c_idx, res) in drt.iter().enumerate() {
                let g = if res.log10_tau.len() == base_lt.len()
                    && res
                        .log10_tau
                        .get(r_idx)
                        .map(|v| (v - lt).abs() < 1e-6)
                        .unwrap_or(false)
                {
                    res.gamma_ohm.get(r_idx).copied().unwrap_or(0.0)
                } else {
                    interp_drt_gamma(&res.log10_tau, &res.gamma_ohm, lt)
                };
                if g.is_finite() {
                    ws_curves.write_number(row, (2 + c_idx) as u16, g)?;
                }
            }
        }
    }

    wb.save(path)?;
    Ok(())
}

/// Export EIS summary or single spectrum to `.xlsx`, `.csv`, or `.txt` (multi-file bundle).
pub fn export_eis_bundle(
    target: &Path,
    summary: &BatchSummary,
    single_report: Option<(&SpectrumData, &QualityReport, &FitOutcome)>,
    fmt: &str,
) -> Result<Vec<PathBuf>, String> {
    export_eis_bundle_with_drt(target, summary, single_report, &[], fmt)
}

/// Export EIS summary (optionally with DRT peaks & curves) to `.xlsx`, `.csv`, or `.txt`.
pub fn export_eis_bundle_with_drt(
    target: &Path,
    summary: &BatchSummary,
    single_report: Option<(&SpectrumData, &QualityReport, &FitOutcome)>,
    drt: &[crate::native_drt::NativeDrtResult],
    fmt: &str,
) -> Result<Vec<PathBuf>, String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let fmt_lower = fmt.to_ascii_lowercase();
    if fmt_lower == "xlsx" {
        let out = if target
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("xlsx"))
            .unwrap_or(false)
        {
            target.to_path_buf()
        } else {
            target.with_extension("xlsx")
        };
        write_eis_workbook_internal(&out, summary, single_report, drt).map_err(|e| e.to_string())?;
        return Ok(vec![out]);
    }

    let sep = if fmt_lower == "csv" { "," } else { "\t" };
    let ext = if fmt_lower == "csv" { "csv" } else { "txt" };
    let stem = target
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("eis_export");
    let parent = target.parent().unwrap_or_else(|| Path::new("."));

    // 1. rs_rct (concise legacy EISMaster columns)
    let rct_path = parent.join(format!("{stem}_rs_rct.{ext}"));
    let rct_headers = ["label", "file", "Rs", "Rct", "Rsei", "Wo_R", "Wo_T", "Wo_P"];
    let mut rct_buf = format!("{}\n", rct_headers.join(sep));
    let fmt_num = |opt: Option<f64>| -> String {
        opt.filter(|v| v.is_finite())
            .map(|v| format!("{v:.8e}"))
            .unwrap_or_default()
    };
    let csv_safe = |s: &str| -> String {
        if sep == "," && (s.contains(',') || s.contains('"')) {
            format!("\"{}\"", s.replace('"', "\"\""))
        } else {
            s.to_string()
        }
    };
    for item in &summary.items {
        let mut cols = vec![csv_safe(&item.label), csv_safe(&item.file)];
        for k in ["Rs", "Rct", "Rsei", "Wo_R", "Wo_T", "Wo_P"] {
            cols.push(fmt_num(item.fit.as_ref().and_then(|f| param_with_rct_fallback(f, k))));
        }

        rct_buf.push_str(&cols.join(sep));
        rct_buf.push('\n');
    }
    std::fs::write(&rct_path, rct_buf).map_err(|e| e.to_string())?;

    // 2. raw_plot
    let raw_path = parent.join(format!("{stem}_raw_plot.{ext}"));
    let max_raw = summary
        .items
        .iter()
        .map(|it| it.z_real_ohm.len())
        .max()
        .unwrap_or(0);
    let mut raw_buf = String::new();
    let row1: Vec<String> = summary
        .items
        .iter()
        .flat_map(|it| vec![it.label.clone(), String::new()])
        .collect();
    let row2: Vec<&str> = summary
        .items
        .iter()
        .flat_map(|_| vec!["z_real", "imag_pos"])
        .collect();
    raw_buf.push_str(&row1.join(sep));
    raw_buf.push('\n');
    raw_buf.push_str(&row2.join(sep));
    raw_buf.push('\n');
    for i in 0..max_raw {
        let mut r = Vec::new();
        for it in &summary.items {
            if i < it.z_real_ohm.len() {
                r.push(format!("{:.8e}", it.z_real_ohm[i]));
                r.push(format!("{:.8e}", -it.z_imag_ohm[i]));
            } else {
                r.push(String::new());
                r.push(String::new());
            }
        }
        raw_buf.push_str(&r.join(sep));
        raw_buf.push('\n');
    }
    std::fs::write(&raw_path, raw_buf).map_err(|e| e.to_string())?;

    // 3. fit_overlay
    let fit_path = parent.join(format!("{stem}_fit_overlay.{ext}"));
    let mut fit_buf = String::new();
    let frow1: Vec<String> = summary
        .items
        .iter()
        .flat_map(|it| vec![it.label.clone(), String::new(), String::new(), String::new()])
        .collect();
    let frow2: Vec<&str> = summary
        .items
        .iter()
        .flat_map(|_| vec!["z_real_exp", "imag_exp_pos", "z_real_fit", "imag_fit_pos"])
        .collect();
    fit_buf.push_str(&frow1.join(sep));
    fit_buf.push('\n');
    fit_buf.push_str(&frow2.join(sep));
    fit_buf.push('\n');
    for i in 0..max_raw {
        let mut r = Vec::new();
        for it in &summary.items {
            if i < it.z_real_ohm.len() {
                r.push(format!("{:.8e}", it.z_real_ohm[i]));
                r.push(format!("{:.8e}", -it.z_imag_ohm[i]));
            } else {
                r.push(String::new());
                r.push(String::new());
            }
            if let Some(f) = it.fit.as_ref() {
                if let (Some(pr), Some(pi)) = (&f.predicted_real_ohm, &f.predicted_imag_ohm) {
                    if i < pr.len() {
                        r.push(format!("{:.8e}", pr[i]));
                        r.push(format!("{:.8e}", -pi[i]));
                        continue;
                    }
                }
            }
            r.push(String::new());
            r.push(String::new());
        }
        fit_buf.push_str(&r.join(sep));
        fit_buf.push('\n');
    }
    std::fs::write(&fit_path, fit_buf).map_err(|e| e.to_string())?;
    let mut written = vec![raw_path, rct_path, fit_path];

    // 4 & 5. drt_peaks + drt_curves when DRT results are provided
    if !drt.is_empty() {
        let peaks_path = parent.join(format!("{stem}_drt_peaks.{ext}"));
        let peak_headers = [
            "label",
            "file",
            "lambda_used",
            "rs_ohm",
            "rms_rel_residual_pct",
            "peak_index",
            "tau_s",
            "log10_tau",
            "characteristic_freq_hz",
            "gamma_peak_ohm",
            "area_r_ohm",
            "cpe_n_est",
        ];
        let mut peaks_buf = format!("{}\n", peak_headers.join(sep));
        for (idx, res) in drt.iter().enumerate() {
            let matched_item = if drt.len() == summary.items.len() {
                summary.items.get(idx)
            } else {
                summary.items.iter().find(|it| it.label == res.file_label)
            };
            let lbl = matched_item.map(|it| it.label.as_str()).unwrap_or(&res.file_label);
            let fname = matched_item.map(|it| it.file.as_str()).unwrap_or(&res.file_label);
            if res.peaks.is_empty() {
                let row = vec![
                    csv_safe(lbl),
                    csv_safe(fname),
                    fmt_num(Some(res.lambda_used)),
                    fmt_num(Some(res.rs_ohm)),
                    fmt_num(Some(res.rms_rel_residual_pct)),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                ];
                peaks_buf.push_str(&row.join(sep));
                peaks_buf.push('\n');
            } else {
                for (p_idx, p) in res.peaks.iter().enumerate() {
                    let row = vec![
                        csv_safe(lbl),
                        csv_safe(fname),
                        fmt_num(Some(res.lambda_used)),
                        fmt_num(Some(res.rs_ohm)),
                        fmt_num(Some(res.rms_rel_residual_pct)),
                        (p_idx + 1).to_string(),
                        fmt_num(Some(p.tau_s)),
                        fmt_num(Some(p.log10_tau)),
                        fmt_num(Some(p.characteristic_freq_hz)),
                        fmt_num(Some(p.gamma_peak_ohm)),
                        fmt_num(Some(p.area_r_ohm)),
                        fmt_num(Some(p.cpe_n_est)),
                    ];
                    peaks_buf.push_str(&row.join(sep));
                    peaks_buf.push('\n');
                }
            }
        }
        std::fs::write(&peaks_path, peaks_buf).map_err(|e| e.to_string())?;
        written.push(peaks_path);

        let curves_path = parent.join(format!("{stem}_drt_curves.{ext}"));
        let base_lt = &drt[0].log10_tau;
        let base_tau = &drt[0].tau_s;
        let mut header_cols = vec!["log10_tau".to_string(), "tau_s".to_string()];
        for (c_idx, res) in drt.iter().enumerate() {
            let matched_item = if drt.len() == summary.items.len() {
                summary.items.get(c_idx)
            } else {
                summary.items.iter().find(|it| it.label == res.file_label)
            };
            let lbl = matched_item.map(|it| it.label.as_str()).unwrap_or(&res.file_label);
            header_cols.push(csv_safe(lbl));
        }
        let mut curves_buf = format!("{}\n", header_cols.join(sep));
        for (r_idx, &lt) in base_lt.iter().enumerate() {
            let mut row = vec![
                fmt_num(Some(lt)),
                fmt_num(base_tau.get(r_idx).copied()),
            ];
            for res in drt {
                let g = if res.log10_tau.len() == base_lt.len()
                    && res
                        .log10_tau
                        .get(r_idx)
                        .map(|v| (v - lt).abs() < 1e-6)
                        .unwrap_or(false)
                {
                    res.gamma_ohm.get(r_idx).copied().unwrap_or(0.0)
                } else {
                    interp_drt_gamma(&res.log10_tau, &res.gamma_ohm, lt)
                };
                row.push(fmt_num(Some(g)));
            }
            curves_buf.push_str(&row.join(sep));
            curves_buf.push('\n');
        }
        std::fs::write(&curves_path, curves_buf).map_err(|e| e.to_string())?;
        written.push(curves_path);
    }

    Ok(written)
}

