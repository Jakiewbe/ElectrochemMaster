use std::collections::HashMap;

use num_complex::Complex64;
use serde::{Deserialize, Serialize};

use crate::models::SpectrumData;
use crate::segmentation::{detect_segments, SegmentDetection};

pub mod batch;
pub mod export;
mod models;
mod optimizer;

#[cfg(test)]
mod tests;

pub use batch::{
    fit_batch, fit_batch_paths, fit_batch_spectra, fit_batch_spectra_with_specs, BatchItemResult,
    BatchSpectrumSpec, BatchSummary,
};
pub use export::{
    export_eis_bundle, export_eis_bundle_with_drt, write_batch_workbook, write_single_fit_workbook,
};
pub use models::model_label;

use models::{
    blocking_bounds, compute_effective_capacitance_metrics, compute_parameter_uncertainty,
    compute_statistics, double_bounds, guess_blocking, guess_double, guess_double_from_drt,
    guess_inductive_double, guess_single, inductive_double_bounds, n_params, param_names,
    perturb_guess, single_bounds,
};
use optimizer::{evaluate_model, optimize_lm, precompute_inv_weights};

// ---------------------------------------------------------------------------
// FitOutcome
// ---------------------------------------------------------------------------

/// Snapshot of the exact conditions actually used when computing a `FitOutcome`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppliedFitConditions {
    pub requested_model_key: String,
    pub resolved_model_key: String,
    pub remove_inductive: bool,
    pub f_min_hz: Option<f64>,
    pub f_max_hz: Option<f64>,
    pub excluded_indices: Vec<usize>,
    pub manual_splits: Option<Vec<usize>>,
    pub total_points: usize,
    pub used_points: usize,
    pub effective_f_min_hz: Option<f64>,
    pub effective_f_max_hz: Option<f64>,
}

/// Result of fitting a circuit model to a spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FitOutcome {
    pub model_key: String,
    pub model_label: String,
    pub status: String,
    pub message: String,
    pub parameters: HashMap<String, f64>,
    pub statistics: HashMap<String, f64>,
    pub predicted_real_ohm: Option<Vec<f64>>,
    pub predicted_imag_ohm: Option<Vec<f64>>,
    pub masked_points: usize,
    pub preprocess_actions: Vec<String>,
    pub fallback_from: Option<String>,
    pub diagnosis_type: String,
    pub diagnosis_severity: String,
    pub diagnosis_explanation: String,
    pub diagnosis_suggestions: Vec<String>,
    /// Local-linearization 95% confidence intervals (param +/- 1.96 * SE).
    pub confidence_intervals: HashMap<String, (f64, f64)>,
    /// Max absolute off-diagonal parameter correlation |rho_ij|.
    pub correlation_matrix_max: f64,
    /// Exact preprocessing, frequency range, excluded points, and split conditions used.
    #[serde(default)]
    pub applied_conditions: Option<AppliedFitConditions>,
}

// ---------------------------------------------------------------------------
// Preprocessing
// ---------------------------------------------------------------------------

/// Build a boolean mask that keeps valid points for fitting.
///
/// Steps:
/// 1. Remove non-finite freq/z_real/z_imag
/// 2. Remove inductive points (z_imag > 0 at high frequency)
pub fn preprocess_mask(spectrum: &SpectrumData) -> (Vec<bool>, Vec<String>) {
    let n = spectrum.n_points();
    let mut mask = vec![true; n];
    let mut actions = Vec::new();

    // Non-finite
    let mut removed_finite = 0;
    for i in 0..n {
        if !spectrum.freq_hz[i].is_finite()
            || !spectrum.z_real_ohm[i].is_finite()
            || !spectrum.z_imag_ohm[i].is_finite()
        {
            mask[i] = false;
            removed_finite += 1;
        }
    }
    if removed_finite > 0 {
        actions.push(format!("移除了 {removed_finite} 个非有限数据点。"));
    }

    // Inductive points (leading high-freq points where z_imag > 0)
    let mut removed_inductive = 0;
    for i in 0..n {
        if mask[i] && spectrum.z_imag_ohm[i] > 0.0 {
            mask[i] = false;
            removed_inductive += 1;
        } else if mask[i] {
            break; // stop at first valid capacitive point
        }
    }
    if removed_inductive > 0 {
        actions.push(format!("移除了 {removed_inductive} 个高频感性数据点。"));
    }

    (mask, actions)
}

/// Count true values in mask.
fn mask_count(mask: &[bool]) -> usize {
    mask.iter().filter(|&&v| v).count()
}


// ---------------------------------------------------------------------------
// Top-level fit functions
// ---------------------------------------------------------------------------

/// Optional point-level and frequency-window filter applied before CNLS fitting.
#[derive(Debug, Clone, Copy, Default)]
pub struct SpectrumFilter<'a> {
    pub f_min_hz: Option<f64>,
    pub f_max_hz: Option<f64>,
    pub excluded_indices: Option<&'a [usize]>,
}

/// Fit a circuit model (`zview_segmented_rq_rwo`, `zview_double_rq_qrwo`, or `auto`) to a spectrum.
pub fn fit_spectrum(spectrum: &SpectrumData, model_key: &str) -> FitOutcome {
    fit_spectrum_with_options(spectrum, model_key, None, true)
}

/// Fit a circuit model with optional user-defined semicircle/tail split indices and inductive filtering.
pub fn fit_spectrum_with_options(
    spectrum: &SpectrumData,
    model_key: &str,
    manual_splits: Option<&[usize]>,
    remove_inductive: bool,
) -> FitOutcome {
    fit_spectrum_with_filter(
        spectrum,
        model_key,
        manual_splits,
        remove_inductive,
        SpectrumFilter::default(),
    )
}

fn normalize_pos_hz(v: Option<f64>) -> Option<f64> {
    v.filter(|x| x.is_finite() && *x > 0.0)
}

fn normalize_excluded_indices(excluded: Option<&[usize]>, n_pts: usize) -> Vec<usize> {
    let Some(list) = excluded else {
        return Vec::new();
    };
    let mut out: Vec<usize> = list.iter().copied().filter(|&i| i < n_pts).collect();
    out.sort_unstable();
    out.dedup();
    out
}

fn build_effective_mask(
    spectrum: &SpectrumData,
    resolved_model_key: &str,
    remove_inductive: bool,
    filter: SpectrumFilter<'_>,
) -> (Vec<bool>, Vec<String>) {
    let n_pts = spectrum.n_points();
    let effective_remove_inductive =
        remove_inductive && resolved_model_key != "zview_inductive_double_lrqqrwo";

    let (mut mask, mut actions) = if effective_remove_inductive {
        preprocess_mask(spectrum)
    } else {
        let mut m = vec![true; n_pts];
        let mut act = Vec::new();
        let mut removed = 0;
        for i in 0..n_pts {
            if !spectrum.freq_hz[i].is_finite()
                || !spectrum.z_real_ohm[i].is_finite()
                || !spectrum.z_imag_ohm[i].is_finite()
            {
                m[i] = false;
                removed += 1;
            }
        }
        if removed > 0 {
            act.push(format!("移除了 {removed} 个非有限数据点。"));
        }
        (m, act)
    };

    let f_min = normalize_pos_hz(filter.f_min_hz);
    let f_max = normalize_pos_hz(filter.f_max_hz);
    if f_min.is_some() || f_max.is_some() {
        let mut freq_window_masked = 0usize;
        for i in 0..n_pts {
            if !mask[i] {
                continue;
            }
            let f = spectrum.freq_hz[i];
            let below = f_min.map_or(false, |lo| f < lo);
            let above = f_max.map_or(false, |hi| f > hi);
            if below || above {
                mask[i] = false;
                freq_window_masked += 1;
            }
        }
        if freq_window_masked > 0 {
            actions.push(format!("按自定义频率窗口截断了 {freq_window_masked} 个频点。"));
        }
    }

    if let Some(ex_list) = filter.excluded_indices {
        let mut manual_excluded = 0usize;
        for &idx in ex_list {
            if idx < n_pts && mask[idx] {
                mask[idx] = false;
                manual_excluded += 1;
            }
        }
        if manual_excluded > 0 {
            actions.push(format!("手动剔除了 {manual_excluded} 个异常频点。"));
        }
    }

    (mask, actions)
}

/// Fit a circuit model with optional split indices, inductive filtering, frequency bounds, and point exclusions.
pub fn fit_spectrum_with_filter(
    spectrum: &SpectrumData,
    model_key: &str,
    manual_splits: Option<&[usize]>,
    remove_inductive: bool,
    filter: SpectrumFilter<'_>,
) -> FitOutcome {
    let is_auto = model_key == "auto" || model_key == "auto_detect";
    let effective_splits = if is_auto { None } else { manual_splits };
    let mut outcome = fit_spectrum_inner(
        spectrum,
        model_key,
        effective_splits,
        remove_inductive,
        filter,
        None,
    );

    let n_pts = spectrum.n_points();
    let (mask, _) = build_effective_mask(spectrum, &outcome.model_key, remove_inductive, filter);
    let mut eff_min = f64::INFINITY;
    let mut eff_max = f64::NEG_INFINITY;
    let mut used_points = 0usize;
    for i in 0..n_pts {
        if mask[i] {
            used_points += 1;
            let f = spectrum.freq_hz[i];
            if f.is_finite() {
                eff_min = eff_min.min(f);
                eff_max = eff_max.max(f);
            }
        }
    }

    outcome.applied_conditions = Some(AppliedFitConditions {
        requested_model_key: model_key.to_string(),
        resolved_model_key: outcome.model_key.clone(),
        remove_inductive,
        f_min_hz: normalize_pos_hz(filter.f_min_hz),
        f_max_hz: normalize_pos_hz(filter.f_max_hz),
        excluded_indices: normalize_excluded_indices(filter.excluded_indices, n_pts),
        manual_splits: effective_splits
            .filter(|s| !s.is_empty())
            .map(|s| s.to_vec()),
        total_points: n_pts,
        used_points,
        effective_f_min_hz: if eff_min.is_finite() {
            Some(eff_min)
        } else {
            None
        },
        effective_f_max_hz: if eff_max.is_finite() {
            Some(eff_max)
        } else {
            None
        },
    });
    outcome
}

fn fit_spectrum_inner(
    spectrum: &SpectrumData,
    model_key: &str,
    manual_splits: Option<&[usize]>,
    remove_inductive: bool,
    filter: SpectrumFilter<'_>,
    warm_single: Option<&FitOutcome>,
) -> FitOutcome {
    if model_key == "auto" || model_key == "auto_detect" {
        return fit_spectrum_auto(spectrum, remove_inductive, filter);
    }

    let n_pts = spectrum.n_points();
    let names = param_names(model_key);
    let n_par = n_params(model_key);

    if names.is_empty() || n_par == 0 {
        return FitOutcome {
            model_key: model_key.to_string(),
            model_label: model_label(model_key).to_string(),
            status: "failed".to_string(),
            message: format!("未知模型: {model_key}"),
            ..empty_outcome()
        };
    }

    let (mask, actions) = build_effective_mask(spectrum, model_key, remove_inductive, filter);
    let kept = mask_count(&mask);
    let masked_points = n_pts - kept;

    if kept < n_par + 2 {
        return FitOutcome {
            model_key: model_key.to_string(),
            model_label: model_label(model_key).to_string(),
            status: "failed".to_string(),
            message: format!("有效数据点不足: {kept} < {}", n_par + 2),
            masked_points,
            preprocess_actions: actions,
            ..empty_outcome()
        };
    }

    let freq_masked: Vec<f64> = spectrum
        .freq_hz
        .iter()
        .zip(mask.iter())
        .filter(|(_, &m)| m)
        .map(|(&f, _)| f)
        .collect();
    let z_exp: Vec<Complex64> = spectrum
        .z_real_ohm
        .iter()
        .zip(spectrum.z_imag_ohm.iter())
        .zip(mask.iter())
        .filter(|(_, &m)| m)
        .map(|((&re, &im), _)| Complex64::new(re, im))
        .collect();
    let inv_weights = precompute_inv_weights(&z_exp);

    let (bounds_lo, bounds_hi) = match model_key {
        "zview_segmented_rq_rwo" => single_bounds(),
        "zview_double_rq_qrwo" => double_bounds(),
        "zview_inductive_double_lrqqrwo" => inductive_double_bounds(),
        "zview_blocking_rq_q" => blocking_bounds(),
        _ => unreachable!(),
    };

    let z_real_masked: Vec<f64> = z_exp.iter().map(|z| z.re).collect();
    let z_imag_masked: Vec<f64> = z_exp.iter().map(|z| z.im).collect();
    let z_mod_masked: Vec<f64> = z_exp.iter().map(|z| z.re.hypot(z.im)).collect();
    let phase_masked: Vec<f64> = z_exp
        .iter()
        .map(|z| z.im.atan2(z.re).to_degrees())
        .collect();
    let masked_spec = SpectrumData {
        freq_hz: freq_masked.clone(),
        z_real_ohm: z_real_masked,
        z_imag_ohm: z_imag_masked,
        z_mod_ohm: z_mod_masked,
        phase_deg: phase_masked,
        metadata: spectrum.metadata.clone(),
    };
    let remapped_splits: Option<Vec<usize>> = manual_splits.map(|splits| {
        splits
            .iter()
            .map(|&orig_idx| {
                let clamped_orig = orig_idx.min(mask.len());
                mask[..clamped_orig]
                    .iter()
                    .filter(|&&m| m)
                    .count()
                    .min(freq_masked.len().saturating_sub(1))
            })
            .collect()
    });
    let remapped_slice = remapped_splits.as_deref();

    let base_guess = match model_key {
        "zview_segmented_rq_rwo" => guess_single(&masked_spec, remapped_slice),
        "zview_double_rq_qrwo" => guess_double(&masked_spec, remapped_slice),
        "zview_inductive_double_lrqqrwo" => guess_inductive_double(&masked_spec, remapped_slice),
        "zview_blocking_rq_q" => guess_blocking(&masked_spec, remapped_slice),
        _ => unreachable!(),
    };

    let single_perturb: &[&[f64]] = &[
        &[1.0, 1.3, 1.0, 0.8, 1.1, 1.0, 1.0],
        &[1.0, 0.7, 1.0, 1.2, 0.9, 1.2, 1.0],
        &[1.0, 1.0, 1.0, 1.5, 1.0, 1.0, 1.0],
        &[1.0, 1.0, 1.0, 0.5, 1.0, 1.0, 1.0],
    ];
    let double_perturb: &[&[f64]] = &[
        &[1.0, 1.3, 1.0, 0.8, 1.3, 1.0, 0.8, 1.1, 1.0, 1.0],
        &[1.0, 0.7, 1.0, 1.2, 0.7, 1.0, 1.2, 0.9, 1.2, 1.0],
        &[1.0, 1.0, 1.0, 1.5, 1.0, 1.0, 1.5, 1.0, 1.0, 1.0],
    ];
    let ind_double_perturb: &[&[f64]] = &[
        &[1.0, 1.0, 1.3, 1.0, 0.8, 1.3, 1.0, 0.8, 1.1, 1.0, 1.0],
        &[0.5, 1.0, 0.7, 1.0, 1.2, 0.7, 1.0, 1.2, 0.9, 1.2, 1.0],
        &[2.0, 1.0, 1.0, 1.0, 1.4, 1.0, 1.0, 1.4, 1.0, 1.0, 1.0],
    ];
    let blocking_perturb: &[&[f64]] = &[
        &[1.0, 1.3, 1.0, 0.8, 1.2, 1.0],
        &[1.0, 0.7, 1.0, 1.2, 0.8, 1.0],
        &[1.0, 1.0, 1.0, 1.5, 1.0, 1.0],
    ];

    let mut seeds = match model_key {
        "zview_segmented_rq_rwo" => perturb_guess(&base_guess, single_perturb),
        "zview_double_rq_qrwo" => perturb_guess(&base_guess, double_perturb),
        "zview_inductive_double_lrqqrwo" => perturb_guess(&base_guess, ind_double_perturb),
        "zview_blocking_rq_q" => perturb_guess(&base_guess, blocking_perturb),
        _ => vec![base_guess],
    };
    if model_key == "zview_double_rq_qrwo" && manual_splits.is_none() {
        // Warm-start seed derived from single-arc fit: preserves converged Warburg tail
        // while splitting the main polarization arc into high-freq (Rsei) + mid-freq (Rct).
        let owned_single;
        let single_warm = match warm_single {
            Some(existing) => existing,
            None => {
                owned_single = fit_spectrum_inner(
                    spectrum,
                    "zview_segmented_rq_rwo",
                    None,
                    remove_inductive,
                    filter,
                    None,
                );
                &owned_single
            }
        };
        if let (Some(&rs), Some(&q_s), Some(&n_s), Some(&r_tot), Some(&wo_r), Some(&wo_t), Some(&wo_p)) = (
            single_warm.parameters.get("Rs"),
            single_warm.parameters.get("CPE_T"),
            single_warm.parameters.get("CPE_P"),
            single_warm.parameters.get("Rct"),
            single_warm.parameters.get("Wo_R"),
            single_warm.parameters.get("Wo_T"),
            single_warm.parameters.get("Wo_P"),
        ) {
            let tau_mid = (r_tot.max(1e-6) * q_s.max(1e-12)).powf(1.0 / n_s.clamp(0.4, 1.0));
            let r1 = (r_tot * 0.4).max(1e-4);
            let r2 = (r_tot * 0.6).max(1e-4);
            let n1 = 0.90f64;
            let n2 = 0.85f64;
            let q1 = ((tau_mid * 0.2).max(1e-8).powf(n1) / r1).clamp(1e-12, 1.0);
            let q2 = ((tau_mid * 2.5).max(1e-7).powf(n2) / r2).clamp(1e-12, 1.0);
            seeds.insert(0, vec![rs, q1, n1, r1, q2, n2, r2, wo_r, wo_t, wo_p]);
        }
        if let Some(drt_seed) = guess_double_from_drt(&masked_spec) {
            seeds.push(drt_seed);
        }
    }

    let max_nfev = 8000;
    let mut best_params = seeds[0].clone();
    let mut best_rss = f64::INFINITY;

    for seed in &seeds {
        let mut clamped = seed.clone();
        for j in 0..n_par {
            clamped[j] = clamped[j].max(bounds_lo[j]).min(bounds_hi[j]);
        }

        let (result_params, result_rss, _n_fev) = optimize_lm(
            &freq_masked,
            &z_exp,
            &inv_weights,
            clamped,
            model_key,
            &bounds_lo,
            &bounds_hi,
            max_nfev / seeds.len().max(1),
        );

        if result_rss < best_rss {
            best_rss = result_rss;
            best_params = result_params;
        }
    }

    let z_pred = evaluate_model(&spectrum.freq_hz, &best_params, model_key);
    let pred_real: Vec<f64> = z_pred.iter().map(|z| z.re).collect();
    let pred_imag: Vec<f64> = z_pred.iter().map(|z| z.im).collect();

    let n_obs = 2 * freq_masked.len();
    let mut stats = compute_statistics(best_rss, n_obs, n_par);

    let mut parameters = HashMap::new();
    for (i, name) in names.iter().enumerate() {
        parameters.insert(name.to_string(), best_params[i]);
    }

    let chi2r = stats.get("chi2_reduced").copied().unwrap_or(f64::INFINITY);
    let (confidence_intervals, correlation_matrix_max, rel_err_stats) =
        compute_parameter_uncertainty(
            &freq_masked,
            &z_exp,
            &inv_weights,
            &best_params,
            model_key,
            names,
            chi2r,
        );
    for (k, v) in rel_err_stats {
        stats.insert(k, v);
    }
    for (k, v) in compute_effective_capacitance_metrics(model_key, &parameters) {
        stats.insert(k, v);
    }

    let high_corr = correlation_matrix_max.is_finite() && correlation_matrix_max > 0.985;
    let (status, message) = if chi2r < 0.1 && !high_corr {
        (
            "ok".to_string(),
            format!("拟合完成，chi2_reduced={chi2r:.4e}"),
        )
    } else if chi2r < 0.1 && high_corr {
        (
            "warn".to_string(),
            format!(
                "曲线贴合良好但支路参数相关性较高 (max|ρ|={:.3})，chi2_reduced={chi2r:.4e}",
                correlation_matrix_max
            ),
        )
    } else if chi2r < 1.0 {
        (
            "warn".to_string(),
            format!("拟合完成但残差偏大，chi2_reduced={chi2r:.4e}"),
        )
    } else {
        (
            "failed".to_string(),
            format!("拟合未收敛，chi2_reduced={chi2r:.4e}"),
        )
    };

    let (diag_type, diag_severity, diag_explanation, diag_suggestions) = if status == "failed" {
        (
            "convergence".to_string(),
            "error".to_string(),
            "非线性优化器未收敛到稳定解。".to_string(),
            vec![
                "尝试切换单弧/双弧模型或拖动分界滑块重设初值区间。".to_string(),
                "检查高频电感点与低频漂移情况。".to_string(),
            ],
        )
    } else if status == "warn" {
        let mut suggestions = vec!["检查残差分布是否呈系统性波形。".to_string()];
        if high_corr {
            suggestions.push("存在强相关参数（可能过度参数化），可对比单弧模型 AICc。".to_string());
        }
        (
            if high_corr {
                "identifiability".to_string()
            } else {
                "convergence".to_string()
            },
            "warning".to_string(),
            message.clone(),
            suggestions,
        )
    } else {
        (
            "none".to_string(),
            "info".to_string(),
            "拟合收敛，残差与参数可辨识性正常。".to_string(),
            vec![],
        )
    };

    FitOutcome {
        model_key: model_key.to_string(),
        model_label: model_label(model_key).to_string(),
        status,
        message,
        parameters,
        statistics: stats,
        predicted_real_ohm: Some(pred_real),
        predicted_imag_ohm: Some(pred_imag),
        masked_points,
        preprocess_actions: actions,
        fallback_from: None,
        diagnosis_type: diag_type,
        diagnosis_severity: diag_severity,
        diagnosis_explanation: diag_explanation,
        diagnosis_suggestions: diag_suggestions,
        confidence_intervals,
        correlation_matrix_max,
        applied_conditions: None,
    }
}

fn has_primary_high_error(fit: &FitOutcome, threshold: f64) -> bool {
    let keys: &[&str] = if fit.model_key == "zview_double_rq_qrwo" {
        &["se_pct_Rs", "se_pct_Rsei", "se_pct_Rct"]
    } else {
        &["se_pct_Rs", "se_pct_Rct"]
    };
    let mut found = false;
    for k in keys {
        if let Some(&v) = fit.statistics.get(*k) {
            found = true;
            if !v.is_finite() || v > threshold {
                return true;
            }
        }
    }
    if found {
        false
    } else {
        fit.status == "failed"
    }
}

fn should_run_double_fit(single_fit: &FitOutcome, seg: &SegmentDetection) -> bool {
    if seg.resolved_mode == "double" {
        return true;
    }
    if single_fit.status == "failed" || single_fit.status == "unavailable" {
        return true;
    }
    if has_primary_high_error(single_fit, 20.0) {
        return true;
    }
    if single_fit.status == "warn"
        && matches!(
            single_fit.diagnosis_type.as_str(),
            "segment_error" | "model_mismatch" | "convergence" | "ill_conditioned" | "identifiability"
        )
    {
        return true;
    }
    let single_chi2 = single_fit
        .statistics
        .get("chi2_reduced")
        .copied()
        .unwrap_or(f64::INFINITY);
    single_chi2 > 1e-4
}

fn double_is_reliable(fit: &FitOutcome) -> bool {
    if fit.status == "failed" || fit.status == "unavailable" {
        return false;
    }
    if has_primary_high_error(fit, 20.0) {
        return false;
    }
    let rsei = fit.parameters.get("Rsei").copied().unwrap_or(0.0);
    let rct = fit.parameters.get("Rct").copied().unwrap_or(0.0);
    if !rsei.is_finite() || !rct.is_finite() || rsei <= 0.0 || rct <= 0.0 {
        return false;
    }
    if rsei < 1e-3f64.max(rct * 0.05) {
        return false;
    }
    for k in ["se_pct_Rsei", "se_pct_Rct"] {
        if let Some(&err) = fit.statistics.get(k) {
            if !err.is_finite() || err > 35.0 {
                return false;
            }
        }
    }
    let q1 = fit.parameters.get("Q1").copied().unwrap_or(1e-5);
    let n1 = fit.parameters.get("n1").copied().unwrap_or(0.85);
    let q2 = fit.parameters.get("Q2").copied().unwrap_or(1e-4);
    let n2 = fit.parameters.get("n2").copied().unwrap_or(0.85);
    let tau1 = (rsei.max(1e-12) * q1.max(1e-15)).powf(1.0 / n1.max(0.4));
    let tau2 = (rct.max(1e-12) * q2.max(1e-15)).powf(1.0 / n2.max(0.4));
    let tau_sep_decades = (tau1 / tau2.max(1e-30)).abs().max(1e-30).log10().abs();
    tau_sep_decades > 0.30
}

fn fit_scientific_score(fit: &FitOutcome, mode: &str, seg: &SegmentDetection) -> f64 {
    if fit.status == "failed" || fit.status == "unavailable" {
        return f64::INFINITY;
    }
    let mut score = fit
        .statistics
        .get("aicc")
        .or_else(|| fit.statistics.get("aic"))
        .or_else(|| fit.statistics.get("bic"))
        .copied()
        .filter(|v| v.is_finite())
        .unwrap_or(1e9);

    if fit.status == "warn" {
        score += 10.0;
    }
    let chi2 = fit
        .statistics
        .get("chi2_reduced")
        .copied()
        .filter(|v| v.is_finite())
        .unwrap_or(10.0);
    score += (chi2 * 4.0).min(40.0);

    let corr = fit.correlation_matrix_max;
    if !corr.is_finite() {
        score += 20.0;
    } else if corr > 0.995 {
        score += 16.0;
    } else if corr > 0.98 {
        score += 8.0;
    } else if corr > 0.90 {
        score += 3.0;
    }

    for k in ["se_pct_Rs", "se_pct_Rsei", "se_pct_Rct"] {
        if let Some(&err) = fit.statistics.get(k) {
            if !err.is_finite() {
                score += 15.0;
            } else if err > 50.0 {
                score += 16.0;
            } else if err > 20.0 {
                score += 12.0;
            } else if err > 10.0 {
                score += 4.0;
            }
        }
    }

    match fit.diagnosis_severity.as_str() {
        "error" => score += 12.0,
        "warning" => score += 4.0,
        _ => {}
    }
    match fit.diagnosis_type.as_str() {
        "boundary" | "identifiability" => score += 8.0,
        "ill_conditioned" => score += 10.0,
        "model_mismatch" => score += 12.0,
        "segment_error" => score += 18.0,
        "convergence" => score += 6.0,
        _ => {}
    }

    if mode == "single" {
        if seg.resolved_mode == "double" {
            score += 4.0;
        }
        let rct = fit.parameters.get("Rct").copied().unwrap_or(0.0);
        if !rct.is_finite() || rct <= 0.0 {
            score += 80.0;
        }
    } else {
        if seg.resolved_mode == "single" {
            score += 8.0;
        }
        let rsei = fit.parameters.get("Rsei").copied().unwrap_or(0.0);
        let rct = fit.parameters.get("Rct").copied().unwrap_or(0.0);
        if !rsei.is_finite() || !rct.is_finite() || rsei <= 0.0 || rct <= 0.0 {
            score += 100.0;
        } else if rsei < 1e-3f64.max(rct * 0.05) {
            score += 12.0;
        }
        if seg.resolved_mode != "double" && seg.peak_indices.len() < 2 {
            score += 10.0;
        }
    }

    score
}

/// Automatic model selection between Single-arc `R(QRWo)` and Double-arc `R(QR)(Q(RWo))`
/// matching legacy Python `batch.py` (`_should_run_double_fit`, `_double_is_reliable`,
/// `_fit_scientific_score`, and `_preferred_mode`).
fn fit_spectrum_auto(
    spectrum: &SpectrumData,
    remove_inductive: bool,
    filter: SpectrumFilter<'_>,
) -> FitOutcome {
    let seg = detect_segments(spectrum, "auto", None, None, None, None);
    let single = fit_spectrum_inner(
        spectrum,
        "zview_segmented_rq_rwo",
        None,
        remove_inductive,
        filter,
        None,
    );

    if !should_run_double_fit(&single, &seg) {
        let mut chosen = single;
        chosen.message = format!("Auto 选用单弧 · {}", chosen.message);
        return chosen;
    }

    let double = fit_spectrum_inner(
        spectrum,
        "zview_double_rq_qrwo",
        None,
        remove_inductive,
        filter,
        Some(&single),
    );
    if double.status == "failed" {
        let mut chosen = single;
        chosen.message = format!("Auto 选用单弧 · {}", chosen.message);
        return chosen;
    }
    if single.status == "failed" {
        let mut chosen = double;
        chosen.message = format!("Auto 选用双弧 · {}", chosen.message);
        return chosen;
    }

    let single_high_err = has_primary_high_error(&single, 20.0);
    let double_high_err = has_primary_high_error(&double, 20.0);
    if single.status != "failed" && !single_high_err && (double.status == "failed" || double_high_err)
    {
        let mut chosen = single;
        chosen.message = format!("Auto 选用单弧 · {}", chosen.message);
        return chosen;
    }

    let single_score = fit_scientific_score(&single, "single", &seg);
    let double_score = fit_scientific_score(&double, "double", &seg);
    let margin = if seg.resolved_mode == "single" { 7.5 } else { 3.5 };
    let pick_double = double_is_reliable(&double)
        && (double_score + margin < single_score
            || (seg.resolved_mode == "double" && double_score + 1.5 < single_score));

    if pick_double {
        let mut chosen = double;
        chosen.message = format!("Auto 选用双弧 · {}", chosen.message);
        chosen
    } else {
        let mut chosen = single;
        chosen.message = format!("Auto 选用单弧 · {}", chosen.message);
        chosen
    }
}

fn empty_outcome() -> FitOutcome {
    FitOutcome {
        model_key: String::new(),
        model_label: String::new(),
        status: String::new(),
        message: String::new(),
        parameters: HashMap::new(),
        statistics: HashMap::new(),
        predicted_real_ohm: None,
        predicted_imag_ohm: None,
        masked_points: 0,
        preprocess_actions: Vec::new(),
        fallback_from: None,
        diagnosis_type: String::new(),
        diagnosis_severity: String::new(),
        diagnosis_explanation: String::new(),
        diagnosis_suggestions: Vec::new(),
        confidence_intervals: HashMap::new(),
        correlation_matrix_max: f64::NAN,
        applied_conditions: None,
    }
}

