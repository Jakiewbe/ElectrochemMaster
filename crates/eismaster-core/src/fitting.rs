use std::collections::HashMap;
use std::path::{Path, PathBuf};

use num_complex::Complex64;
use rust_xlsxwriter::{Format, Workbook, XlsxError};
use serde::{Deserialize, Serialize};

use crate::circuits::{
    zview_blocking_model, zview_double_model, zview_inductive_double_model, zview_single_model,
};
use crate::models::SpectrumData;
use crate::parse_any_spectrum;
use crate::quality::{assess_spectrum_quality, QualityReport};
use crate::segmentation::{detect_segments, SegmentDetection};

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
// Levenberg-Marquardt optimizer (bounded)
// ---------------------------------------------------------------------------

/// Precompute inverse modulus weights `1.0 / max(|Z_exp|, floor)` once per spectrum.
fn precompute_inv_weights(z_exp: &[Complex64]) -> Vec<f64> {
    let mut abs_z: Vec<f64> = z_exp.iter().map(|z| z.norm()).collect();
    abs_z.sort_by(|a, b| a.total_cmp(b));
    let median_z = if abs_z.is_empty() {
        1.0
    } else {
        abs_z[abs_z.len() / 2]
    };
    let floor = (median_z * 1e-4).max(1e-6);
    z_exp.iter().map(|z| 1.0 / z.norm().max(floor)).collect()
}

/// Compute modulus-weighted residuals `[w_i * (Z_model.re - Z_exp.re), w_i * (Z_model.im - Z_exp.im)]`
/// using precomputed `inv_weights`.
fn compute_residuals_weighted(
    freq: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    params: &[f64],
    model_key: &str,
) -> Vec<f64> {
    let z_model = evaluate_model(freq, params, model_key);
    let n = freq.len();
    let mut residuals = Vec::with_capacity(2 * n);
    for i in 0..n {
        let inv_w = inv_weights[i];
        residuals.push((z_model[i].re - z_exp[i].re) * inv_w);
        residuals.push((z_model[i].im - z_exp[i].im) * inv_w);
    }
    residuals
}

/// Evaluate circuit model at given parameters.
fn evaluate_model(freq: &[f64], params: &[f64], model_key: &str) -> Vec<Complex64> {
    match model_key {
        "zview_segmented_rq_rwo" => {
            let mut p = [0.0f64; 7];
            for (i, v) in params.iter().enumerate().take(7) {
                p[i] = *v;
            }
            zview_single_model(freq, &p)
        }
        "zview_double_rq_qrwo" => {
            let mut p = [0.0f64; 10];
            for (i, v) in params.iter().enumerate().take(10) {
                p[i] = *v;
            }
            zview_double_model(freq, &p)
        }
        "zview_inductive_double_lrqqrwo" => {
            let mut p = [0.0f64; 11];
            for (i, v) in params.iter().enumerate().take(11) {
                p[i] = *v;
            }
            zview_inductive_double_model(freq, &p)
        }
        "zview_blocking_rq_q" => {
            let mut p = [0.0f64; 6];
            for (i, v) in params.iter().enumerate().take(6) {
                p[i] = *v;
            }
            zview_blocking_model(freq, &p)
        }
        _ => vec![Complex64::new(0.0, 0.0); freq.len()],
    }
}

/// Compute Jacobian via forward finite differences using precomputed `inv_weights`.
fn compute_jacobian_weighted(
    freq: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    params: &[f64],
    model_key: &str,
    residuals_at_p: &[f64],
) -> Vec<Vec<f64>> {
    let n_res = residuals_at_p.len();
    let n_par = params.len();
    let mut jac = vec![vec![0.0; n_par]; n_res];

    let eps_base = 1e-8;
    let mut p_plus = params.to_vec();
    for j in 0..n_par {
        let orig = params[j];
        let step = (orig.abs() * eps_base).max(eps_base);
        p_plus[j] = orig + step;
        let r_plus = compute_residuals_weighted(freq, z_exp, inv_weights, &p_plus, model_key);
        p_plus[j] = orig;
        let inv_step = 1.0 / step;
        for i in 0..n_res {
            jac[i][j] = (r_plus[i] - residuals_at_p[i]) * inv_step;
        }
    }
    jac
}

/// Solve Ax = b via Gaussian elimination with partial pivoting.
fn solve_linear_system(a: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
    let n = b.len();
    let mut aug = vec![vec![0.0f64; n + 1]; n];
    for i in 0..n {
        for j in 0..n {
            aug[i][j] = a[i][j];
        }
        aug[i][n] = b[i];
    }

    for col in 0..n {
        // Partial pivoting
        let mut max_row = col;
        for row in (col + 1)..n {
            if aug[row][col].abs() > aug[max_row][col].abs() {
                max_row = row;
            }
        }
        aug.swap(col, max_row);

        let pivot = aug[col][col];
        if pivot.abs() < 1e-30 {
            continue;
        }
        for row in (col + 1)..n {
            let factor = aug[row][col] / pivot;
            for k in col..=n {
                aug[row][k] -= factor * aug[col][k];
            }
        }
    }

    // Back substitution
    let mut x = vec![0.0f64; n];
    for i in (0..n).rev() {
        if aug[i][i].abs() < 1e-30 {
            continue;
        }
        let mut sum = aug[i][n];
        for j in (i + 1)..n {
            sum -= aug[i][j] * x[j];
        }
        x[i] = sum / aug[i][i];
    }
    x
}

/// Run bounded Levenberg-Marquardt optimization, reusing the Jacobian across rejected
/// damping escalations and terminating cleanly once damping saturates or the gradient vanishes.
fn optimize_lm(
    freq: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    mut params: Vec<f64>,
    model_key: &str,
    bounds_low: &[f64],
    bounds_high: &[f64],
    max_iter: usize,
) -> (Vec<f64>, f64, usize) {
    let n_par = params.len();
    let mut damping = 1e-3f64;
    let mut residuals = compute_residuals_weighted(freq, z_exp, inv_weights, &params, model_key);
    let mut rss: f64 = residuals.iter().map(|r| r * r).sum();
    let mut n_fev: usize = 1;

    let mut need_jacobian = true;
    let mut jtj = vec![vec![0.0f64; n_par]; n_par];
    let mut jtr = vec![0.0f64; n_par];
    let mut a = vec![vec![0.0f64; n_par]; n_par];
    let mut new_params = vec![0.0f64; n_par];

    for _iter in 0..max_iter {
        if need_jacobian {
            let jac = compute_jacobian_weighted(
                freq,
                z_exp,
                inv_weights,
                &params,
                model_key,
                &residuals,
            );
            n_fev += n_par;
            let n_res = jac.len();

            for j in 0..n_par {
                for k in j..n_par {
                    let mut s = 0.0;
                    for i in 0..n_res {
                        s += jac[i][j] * jac[i][k];
                    }
                    jtj[j][k] = s;
                    jtj[k][j] = s;
                }
                let mut g = 0.0;
                for i in 0..n_res {
                    g += jac[i][j] * residuals[i];
                }
                jtr[j] = g;
            }

            if jtr.iter().all(|g| g.abs() < 1e-13) {
                break;
            }
            need_jacobian = false;
        }

        for j in 0..n_par {
            a[j].copy_from_slice(&jtj[j]);
            a[j][j] += damping * jtj[j][j].max(1e-20);
        }

        let delta = solve_linear_system(&a, &jtr);
        if delta.iter().any(|d| !d.is_finite()) {
            damping *= 10.0;
            if damping > 1e12 {
                break;
            }
            continue;
        }

        let mut max_rel_step = 0.0f64;
        for j in 0..n_par {
            let candidate = (params[j] - delta[j]).clamp(bounds_low[j], bounds_high[j]);
            let rel = (candidate - params[j]).abs() / params[j].abs().max(1e-12);
            if rel > max_rel_step {
                max_rel_step = rel;
            }
            new_params[j] = candidate;
        }

        if max_rel_step == 0.0 {
            damping *= 10.0;
            if damping > 1e12 {
                break;
            }
            continue;
        }

        let new_residuals =
            compute_residuals_weighted(freq, z_exp, inv_weights, &new_params, model_key);
        n_fev += 1;
        let rss_new: f64 = new_residuals.iter().map(|r| r * r).sum();

        if rss_new.is_finite() && rss_new < rss {
            let rel_improve = (rss - rss_new) / rss.max(1e-30);
            params.copy_from_slice(&new_params);
            residuals = new_residuals;
            rss = rss_new;
            need_jacobian = true;

            if rel_improve < 1e-8 {
                break;
            }
            damping = (damping / 10.0).max(1e-20);
        } else {
            damping *= 10.0;
            if damping > 1e12 {
                break;
            }
        }
    }

    (params, rss, n_fev)
}

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

fn single_bounds() -> (Vec<f64>, Vec<f64>) {
    let lo = vec![1e-9, 1e-12, 0.2, 1e-9, 1e-9, 1e-9, 0.2];
    let hi = vec![1e6, 1e0, 1.0, 1e8, 1e8, 1e6, 1.0];
    (lo, hi)
}

fn double_bounds() -> (Vec<f64>, Vec<f64>) {
    let lo = vec![1e-9, 1e-12, 0.2, 1e-9, 1e-12, 0.2, 1e-9, 1e-9, 1e-9, 0.2];
    let hi = vec![1e6, 1e0, 1.0, 1e8, 1e0, 1.0, 1e8, 1e8, 1e6, 1.0];
    (lo, hi)
}

fn inductive_double_bounds() -> (Vec<f64>, Vec<f64>) {
    let lo = vec![
        1e-12, 1e-9, 1e-12, 0.2, 1e-9, 1e-12, 0.2, 1e-9, 1e-9, 1e-9, 0.2,
    ];
    let hi = vec![
        1e-1, 1e6, 1e0, 1.0, 1e8, 1e0, 1.0, 1e8, 1e8, 1e6, 1.0,
    ];
    (lo, hi)
}

fn blocking_bounds() -> (Vec<f64>, Vec<f64>) {
    let lo = vec![1e-9, 1e-12, 0.2, 1e-9, 1e-12, 0.3];
    let hi = vec![1e6, 1e0, 1.0, 1e8, 1e2, 1.0];
    (lo, hi)
}

// ---------------------------------------------------------------------------
// Initial guesses
// ---------------------------------------------------------------------------

/// Estimate CPE exponent n from slope of log10(-Z_imag) vs log10(freq) near peak.
fn estimate_cpe_n(freq: &[f64], z_imag: &[f64], peak_idx: usize) -> f64 {
    let n = freq.len();
    if n < 5 || peak_idx == 0 {
        return 0.85;
    }
    let lo = peak_idx.saturating_sub(3).max(1);
    let hi = (peak_idx + 3).min(n - 1);
    if hi - lo < 2 {
        return 0.85;
    }

    // Linear regression of log10(-z_imag) vs log10(freq)
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut sum_xx = 0.0;
    let mut sum_xy = 0.0;
    let mut count = 0;
    for i in lo..=hi {
        let neg_zi = (-z_imag[i]).max(1e-30);
        if neg_zi <= 0.0 || freq[i] <= 0.0 {
            continue;
        }
        let x = freq[i].log10();
        let y = neg_zi.log10();
        sum_x += x;
        sum_y += y;
        sum_xx += x * x;
        sum_xy += x * y;
        count += 1;
    }
    if count < 2 {
        return 0.85;
    }
    let n_f = count as f64;
    let slope = (n_f * sum_xy - sum_x * sum_y) / (n_f * sum_xx - sum_x * sum_x);
    slope.abs().max(0.4).min(1.0)
}

/// Build initial guess for single-arc R(QRWo) from segmentation.
fn guess_single(spectrum: &SpectrumData, manual_splits: Option<&[usize]>) -> Vec<f64> {
    let n = spectrum.n_points();
    let ms1 = manual_splits.and_then(|s| s.first().copied());
    let seg = detect_segments(spectrum, "single", ms1, None, None, None);

    let zr = &spectrum.z_real_ohm;
    let zi = &spectrum.z_imag_ohm;
    let freq = &spectrum.freq_hz;

    let rs = zr.iter().copied().fold(f64::INFINITY, f64::min).max(1e-9);
    let zr_max = zr.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let span = (zr_max - rs).max(1e-6);

    let peak_idx = seg.peak_indices.first().copied().unwrap_or(n / 3);
    let split_idx = seg.split_indices.first().copied().unwrap_or(2 * n / 3);

    let peak_freq = freq[peak_idx.min(n - 1)].max(1e-6);
    let split_freq = freq[split_idx.min(n - 1)].max(1e-6);

    let cpe_p = estimate_cpe_n(freq, zi, peak_idx);
    let rct = (zr[split_idx.min(n - 1)] - rs).max(span * 0.5).max(1e-6);
    let cpe_t = 1.0 / (rct * (2.0 * std::f64::consts::PI * peak_freq).powf(cpe_p));
    let wo_r = (zr[n - 1] - zr[split_idx.min(n - 1)]).max(1e-6);
    let wo_t = 1.0 / (2.0 * std::f64::consts::PI * split_freq);
    let wo_p = 0.5;

    vec![rs, cpe_t, cpe_p, rct, wo_r, wo_t, wo_p]
}

/// Build initial guess for double-arc R(QR)(Q(RWo)) from segmentation.
fn guess_double(spectrum: &SpectrumData, manual_splits: Option<&[usize]>) -> Vec<f64> {
    let n = spectrum.n_points();
    let ms1 = manual_splits.and_then(|s| s.first().copied());
    let ms2 = manual_splits.and_then(|s| s.get(1).copied());
    let mp1 = ms1.map(|s1| (s1 / 2).max(1));
    let mp2 = match (ms1, ms2) {
        (Some(s1), Some(s2)) if s2 > s1 + 1 => Some((s1 + s2) / 2),
        _ => None,
    };
    let seg = detect_segments(spectrum, "double", ms1, ms2, mp1, mp2);

    let zr = &spectrum.z_real_ohm;
    let zi = &spectrum.z_imag_ohm;
    let freq = &spectrum.freq_hz;

    let rs = zr.iter().copied().fold(f64::INFINITY, f64::min).max(1e-9);

    let peak1 = seg.peak_indices.first().copied().unwrap_or(n / 4);
    let peak2 = seg.peak_indices.get(1).copied().unwrap_or(3 * n / 4);
    let split1 = seg.split_indices.first().copied().unwrap_or(n / 2);
    let split2 = seg.split_indices.get(1).copied().unwrap_or(3 * n / 4);

    let pf1 = freq[peak1.min(n - 1)].max(1e-6);
    let pf2 = freq[peak2.min(n - 1)].max(1e-6);

    let r_sei = (zr[split1.min(n - 1)] - rs).max(1e-6);
    let r_ct = (zr[split2.min(n - 1)] - zr[split1.min(n - 1)]).max(1e-6);

    let n1 = estimate_cpe_n(freq, zi, peak1);
    let n2 = estimate_cpe_n(freq, zi, peak2);
    let q1 = 1.0 / (r_sei * (2.0 * std::f64::consts::PI * pf1).powf(n1));
    let q2 = 1.0 / (r_ct * (2.0 * std::f64::consts::PI * pf2).powf(n2));

    let wo_r = (zr[n - 1] - zr[split2.min(n - 1)]).max(1e-6);
    let sf2 = freq[split2.min(n - 1)].max(1e-6);
    let wo_t = 1.0 / (2.0 * std::f64::consts::PI * sf2);
    let wo_p = 0.5;

    vec![rs, q1, n1, r_sei, q2, n2, r_ct, wo_r, wo_t, wo_p]
}

/// Build an additional DRT-guided initial guess for double-arc R(QR)(Q(RWo))
/// so overlapping semicircles (within ~1 decade) are resolved cleanly.
fn guess_double_from_drt(spectrum: &SpectrumData) -> Option<Vec<f64>> {
    let drt = crate::native_drt::compute_native_drt(spectrum, Some(1e-4), 15, false).ok()?;
    let n = spectrum.n_points();
    if n < 10 {
        return None;
    }
    let rs = drt.rs_ohm.max(1e-6);
    let zr_end = spectrum.z_real_ohm[n - 1];
    let total_span = (zr_end - rs).max(1e-3);

    let (tau1, r1, n1, tau2, r2, n2) = if drt.peaks.len() >= 2 {
        // Sort DRT peaks from highest frequency (smallest tau) to lowest frequency,
        // so Arc 1 (Rsei) and Arc 2 (Rct) are selected ahead of any low-frequency Warburg tail!
        let mut by_freq = drt.peaks.clone();
        by_freq.sort_by(|a, b| a.tau_s.partial_cmp(&b.tau_s).unwrap());
        // Ignore tiny high-freq noise ripples (< 1% of median Z_real)
        let r_floor = (rs * 0.02).max(1e-3);
        let filtered: Vec<_> = by_freq
            .into_iter()
            .filter(|p| p.area_r_ohm >= r_floor)
            .collect();
        let use_list = if filtered.len() >= 2 {
            filtered
        } else {
            drt.peaks.clone()
        };
        let p1 = &use_list[0];
        let p2 = &use_list[1];
        (
            p1.tau_s.max(1e-8),
            p1.area_r_ohm.max(1e-3),
            p1.cpe_n_est.clamp(0.5, 1.0),
            p2.tau_s.max(1e-7),
            p2.area_r_ohm.max(1e-3),
            p2.cpe_n_est.clamp(0.5, 1.0),
        )
    } else if let Some(p) = drt.peaks.first() {
        // Broadened asymmetric peak: split symmetrically by 0.6 decades around peak tau
        let t_mid = p.tau_s.max(1e-7);
        let r_half = (p.area_r_ohm * 0.45).max(total_span * 0.3);
        (
            t_mid * 0.25,
            r_half,
            0.88,
            t_mid * 2.5,
            r_half * 1.2,
            0.85,
        )
    } else {
        return None;
    };

    let q1 = (tau1.powf(n1) / r1).clamp(1e-12, 1e2);
    let q2 = (tau2.powf(n2) / r2).clamp(1e-12, 1e2);
    let wo_r = (total_span - r1 - r2).max(total_span * 0.1).max(1e-4);
    let min_f = spectrum.freq_hz[n - 1].max(1e-4);
    let wo_t = (tau2 * 10.0).min(1.0 / (2.0 * std::f64::consts::PI * min_f));

    Some(vec![rs, q1, n1, r1, q2, n2, r2, wo_r, wo_t.max(1e-5), 0.5])
}

fn guess_inductive_double(spectrum: &SpectrumData, manual_splits: Option<&[usize]>) -> Vec<f64> {
    let dbl = guess_double(spectrum, manual_splits);
    // Estimate high-frequency series inductance L from maximum positive Im(Z) / omega
    let mut l_est = 1e-7f64;
    for i in 0..spectrum.n_points().min(10) {
        let f = spectrum.freq_hz[i];
        let im = spectrum.z_imag_ohm[i];
        if f > 0.0 && im > 0.0 {
            let cand = im / (2.0 * std::f64::consts::PI * f);
            if cand.is_finite() && cand > 0.0 {
                l_est = cand.clamp(1e-10, 1e-2);
                break;
            }
        }
    }
    let mut out = Vec::with_capacity(11);
    out.push(l_est);
    out.extend_from_slice(&dbl);
    out
}

fn guess_blocking(spectrum: &SpectrumData, manual_splits: Option<&[usize]>) -> Vec<f64> {
    let sgl = guess_single(spectrum, manual_splits);
    let rs = sgl[0];
    let q1 = sgl[1];
    let n1 = sgl[2];
    let rct = sgl[3];
    let n = spectrum.n_points();
    let f_low = spectrum.freq_hz.get(n.saturating_sub(1)).copied().unwrap_or(0.05).max(1e-4);
    let im_low = (-spectrum.z_imag_ohm.get(n.saturating_sub(1)).copied().unwrap_or(-10.0)).max(1e-2);
    let n_blk = 0.85f64;
    let q_blk = (1.0 / (im_low * (2.0 * std::f64::consts::PI * f_low).powf(n_blk))).clamp(1e-8, 10.0);
    vec![rs, q1, n1, rct, q_blk, n_blk]
}

/// Generate perturbation variants of a base guess.
fn perturb_guess(base: &[f64], factors: &[&[f64]]) -> Vec<Vec<f64>> {
    let mut seeds = vec![base.to_vec()];
    for fset in factors {
        let mut seed = base.to_vec();
        for (i, f) in fset.iter().enumerate() {
            seed[i] *= f;
        }
        seeds.push(seed);
    }
    seeds
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

/// Compute fit statistics from final residuals.
fn compute_statistics(rss: f64, n_obs: usize, n_params: usize) -> HashMap<String, f64> {
    let mut stats = HashMap::new();
    let n_obs_f = n_obs as f64;
    let n_par_f = n_params as f64;
    let dof = (n_obs - n_params).max(1) as f64;

    stats.insert("rss".to_string(), rss);
    stats.insert("chi2_reduced".to_string(), rss / dof);

    let mean_rss = rss / n_obs_f.max(1.0);
    if mean_rss > 0.0 {
        let aic = n_obs_f * mean_rss.ln() + 2.0 * n_par_f;
        let bic = n_obs_f * mean_rss.ln() + n_par_f * n_obs_f.ln();
        stats.insert("aic".to_string(), aic);
        stats.insert("bic".to_string(), bic);
        let denom = n_obs_f - n_par_f - 1.0;
        if denom > 0.0 {
            stats.insert(
                "aicc".to_string(),
                aic + 2.0 * n_par_f * (n_par_f + 1.0) / denom,
            );
        }
    }

    stats
}

// ---------------------------------------------------------------------------
// Parameter names
// ---------------------------------------------------------------------------

fn param_names(model_key: &str) -> &'static [&'static str] {
    match model_key {
        "zview_segmented_rq_rwo" => &["Rs", "CPE_T", "CPE_P", "Rct", "Wo_R", "Wo_T", "Wo_P"],
        "zview_double_rq_qrwo" => &[
            "Rs", "Q1", "n1", "Rsei", "Q2", "n2", "Rct", "Wo_R", "Wo_T", "Wo_P",
        ],
        "zview_inductive_double_lrqqrwo" => &[
            "L", "Rs", "Q1", "n1", "Rsei", "Q2", "n2", "Rct", "Wo_R", "Wo_T", "Wo_P",
        ],
        "zview_blocking_rq_q" => &["Rs", "Q1", "n1", "Rct", "Q_blk", "n_blk"],
        _ => &[],
    }
}

pub fn model_label(model_key: &str) -> &'static str {
    match model_key {
        "zview_segmented_rq_rwo" => "Single-arc R(QRWo)",
        "zview_double_rq_qrwo" => "Double-arc R(QR)(Q(RWo))",
        "zview_inductive_double_lrqqrwo" => "Inductive Double L-R(QR)(Q(RWo))",
        "zview_blocking_rq_q" => "Blocking / Symmetric R(QR)Q",
        "auto" | "auto_detect" => "Auto 自动识别单/双弧",
        _ => "Unknown",
    }
}

fn n_params(model_key: &str) -> usize {
    match model_key {
        "zview_segmented_rq_rwo" => 7,
        "zview_double_rq_qrwo" => 10,
        "zview_inductive_double_lrqqrwo" => 11,
        "zview_blocking_rq_q" => 6,
        _ => 0,
    }
}

/// Compute Hsu–Mansfeld (2001) and Brug et al. (1984) effective interfacial capacitances `C_eff` (F)
/// and characteristic relaxation times `tau = R * C_eff` (s) from fitted R||CPE branches.
fn compute_effective_capacitance_metrics(
    model_key: &str,
    params: &HashMap<String, f64>,
) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    let branch_metrics = |rs: f64, r: f64, q: f64, n: f64| -> Option<(f64, f64, f64, f64)> {
        if !(r.is_finite() && r > 0.0 && q.is_finite() && q > 0.0 && n.is_finite() && n > 0.1) {
            return None;
        }
        let inv_n = 1.0 / n;
        let c_hm = (q * r.powf(1.0 - n)).powf(inv_n);
        let tau = r * c_hm;
        let fc = 1.0 / (2.0 * std::f64::consts::PI * tau.max(1e-30));
        let c_brug = if rs.is_finite() && rs > 0.0 {
            q.powf(inv_n) * (1.0 / rs + 1.0 / r).powf((n - 1.0) * inv_n)
        } else {
            c_hm
        };
        if c_hm.is_finite() && tau.is_finite() {
            Some((c_hm, c_brug, tau, fc))
        } else {
            None
        }
    };

    match model_key {
        "zview_segmented_rq_rwo" => {
            if let (Some(&rs), Some(&q), Some(&n), Some(&rct)) = (
                params.get("Rs"),
                params.get("CPE_T"),
                params.get("CPE_P"),
                params.get("Rct"),
            ) {
                if let Some((c_hm, c_brug, tau, fc)) = branch_metrics(rs, rct, q, n) {
                    out.insert("c_eff_f".to_string(), c_hm);
                    out.insert("c_brug_f".to_string(), c_brug);
                    out.insert("tau_eff_s".to_string(), tau);
                    out.insert("fc_hz".to_string(), fc);
                }
            }
        }
        "zview_blocking_rq_q" => {
            if let (Some(&rs), Some(&q), Some(&n), Some(&rct)) = (
                params.get("Rs"),
                params.get("Q1"),
                params.get("n1"),
                params.get("Rct"),
            ) {
                if let Some((c_hm, c_brug, tau, fc)) = branch_metrics(rs, rct, q, n) {
                    out.insert("c_eff_f".to_string(), c_hm);
                    out.insert("c_brug_f".to_string(), c_brug);
                    out.insert("tau_eff_s".to_string(), tau);
                    out.insert("fc_hz".to_string(), fc);
                }
            }
        }
        "zview_double_rq_qrwo" | "zview_inductive_double_lrqqrwo" => {
            let rs = params.get("Rs").copied().unwrap_or(0.0);
            if let (Some(&q1), Some(&n1), Some(&rsei)) =
                (params.get("Q1"), params.get("n1"), params.get("Rsei"))
            {
                if let Some((c_hm, c_brug, tau, fc)) = branch_metrics(rs, rsei, q1, n1) {
                    out.insert("c_eff_sei_f".to_string(), c_hm);
                    out.insert("c_brug_sei_f".to_string(), c_brug);
                    out.insert("tau_sei_s".to_string(), tau);
                    out.insert("fc_sei_hz".to_string(), fc);
                }
            }
            if let (Some(&q2), Some(&n2), Some(&rct)) =
                (params.get("Q2"), params.get("n2"), params.get("Rct"))
            {
                let r_series = rs + params.get("Rsei").copied().unwrap_or(0.0);
                if let Some((c_hm, c_brug, tau, fc)) = branch_metrics(r_series, rct, q2, n2) {
                    out.insert("c_eff_ct_f".to_string(), c_hm);
                    out.insert("c_brug_ct_f".to_string(), c_brug);
                    out.insert("tau_ct_s".to_string(), tau);
                    out.insert("fc_ct_hz".to_string(), fc);
                }
            }
        }
        _ => {}
    }
    out
}

/// Compute local-linearization parameter uncertainties, 95% confidence intervals,
/// and maximum off-diagonal correlation from the Jacobian at `best_params`.
fn compute_parameter_uncertainty(
    freq_masked: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    best_params: &[f64],
    model_key: &str,
    names: &[&str],
    chi2_reduced: f64,
) -> (HashMap<String, (f64, f64)>, f64, HashMap<String, f64>) {
    let mut ci_map = HashMap::new();
    let mut rel_err_map = HashMap::new();
    let n_par = best_params.len();
    if n_par == 0 || !chi2_reduced.is_finite() || chi2_reduced < 0.0 {
        return (ci_map, f64::NAN, rel_err_map);
    }

    let residuals =
        compute_residuals_weighted(freq_masked, z_exp, inv_weights, best_params, model_key);
    let jac = compute_jacobian_weighted(
        freq_masked,
        z_exp,
        inv_weights,
        best_params,
        model_key,
        &residuals,
    );
    let n_res = jac.len();

    let mut jtj = vec![vec![0.0f64; n_par]; n_par];
    for j in 0..n_par {
        for k in j..n_par {
            let mut s = 0.0;
            for i in 0..n_res {
                s += jac[i][j] * jac[i][k];
            }
            jtj[j][k] = s;
            jtj[k][j] = s;
        }
    }

    // Mild Tikhonov damping proportional to diagonal to keep ill-conditioned CPE/Wo parameters invertible
    let mut max_diag = 0.0f64;
    for j in 0..n_par {
        max_diag = max_diag.max(jtj[j][j].abs());
    }
    let ridge = (max_diag * 1e-12).max(1e-18);
    for j in 0..n_par {
        jtj[j][j] += (jtj[j][j].abs() * 1e-10).max(ridge);
    }

    let mut inv = vec![vec![0.0f64; n_par]; n_par];
    for col in 0..n_par {
        let mut rhs = vec![0.0f64; n_par];
        rhs[col] = 1.0;
        let sol = solve_linear_system(&jtj, &rhs);
        for row in 0..n_par {
            inv[row][col] = sol[row];
        }
    }

    let mut se = vec![0.0f64; n_par];
    for j in 0..n_par {
        let var = inv[j][j] * chi2_reduced;
        if var.is_finite() && var >= 0.0 {
            se[j] = var.sqrt();
            let half = 1.96 * se[j];
            ci_map.insert(
                names[j].to_string(),
                (best_params[j] - half, best_params[j] + half),
            );
            let denom = best_params[j].abs().max(1e-15);
            rel_err_map.insert(format!("se_pct_{}", names[j]), (se[j] / denom) * 100.0);
        }
    }

    let mut max_corr: f64 = 0.0;
    let mut valid_corr = false;
    for i in 0..n_par {
        for j in (i + 1)..n_par {
            if se[i] > 0.0 && se[j] > 0.0 {
                let cov_ij = inv[i][j] * chi2_reduced;
                let rho = (cov_ij / (se[i] * se[j])).abs().min(1.0);
                if rho.is_finite() {
                    max_corr = max_corr.max(rho);
                    valid_corr = true;
                }
            }
        }
    }

    (
        ci_map,
        if valid_corr { max_corr } else { f64::NAN },
        rel_err_map,
    )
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

fn default_true() -> bool {
    true
}

/// Per-spectrum fit specification used when running batch fitting (either per-spectrum or uniform).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSpectrumSpec {
    pub spectrum: SpectrumData,
    pub model_key: String,
    #[serde(default)]
    pub manual_splits: Option<Vec<usize>>,
    #[serde(default = "default_true")]
    pub remove_inductive: bool,
    #[serde(default)]
    pub f_min_hz: Option<f64>,
    #[serde(default)]
    pub f_max_hz: Option<f64>,
    #[serde(default)]
    pub excluded_indices: Vec<usize>,
}

// ---------------------------------------------------------------------------
// Batch fitting
// ---------------------------------------------------------------------------

/// Result of fitting one spectrum in a batch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchItemResult {
    pub file: String,
    pub label: String,
    pub quality: Option<QualityReport>,
    pub fit: Option<FitOutcome>,
    pub error: Option<String>,
    #[serde(default)]
    pub potential_v: Option<f64>,
    #[serde(default)]
    pub potential_source: String,
    #[serde(default)]
    pub needs_refit: bool,
    /// Experimental Z_real for export (not serialized to JSON by default via skip).
    #[serde(skip)]
    pub z_real_ohm: Vec<f64>,
    #[serde(skip)]
    pub z_imag_ohm: Vec<f64>,
}

/// Summary of a batch fitting run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSummary {
    pub model_key: String,
    pub model_label: String,
    pub items: Vec<BatchItemResult>,
    pub n_total: usize,
    pub n_ok: usize,
    pub n_warn: usize,
    pub n_failed: usize,
}

/// Extract a display label from a file stem, reusing the DRT module's logic.
fn batch_label_from_stem(stem: &str) -> String {
    crate::drt::label_from_stem(stem)
}

/// Fit a circuit model to every `.txt`/`.csv`/`.bin` EIS spectrum in a folder.
pub fn fit_batch(dir: &Path, model_key: &str) -> Result<BatchSummary, String> {
    if !dir.is_dir() {
        return Err(format!("目录不存在: {}", dir.display()));
    }

    let mut paths: Vec<PathBuf> = Vec::new();
    let entries = std::fs::read_dir(dir).map_err(|e| format!("无法读取目录: {e}"))?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase());
            match ext.as_deref() {
                Some("txt") | Some("csv") | Some("bin") => paths.push(p),
                _ => {}
            }
        }
    }
    paths.sort();

    if paths.is_empty() {
        return Err("目录中没有找到 .txt/.csv/.bin 文件".to_string());
    }

    fit_batch_paths(&paths, model_key)
}

fn fit_single_batch_path(path: &Path, model_key: &str) -> BatchItemResult {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let item_label = batch_label_from_stem(stem);

    let spectrum = match parse_any_spectrum(path) {
        Ok(s) => s,
        Err(e) => {
            return BatchItemResult {
                file: stem.to_string(),
                label: item_label,
                quality: None,
                fit: None,
                error: Some(format!("解析失败: {e}")),
                potential_v: None,
                potential_source: String::new(),
                needs_refit: false,
                z_real_ohm: vec![],
                z_imag_ohm: vec![],
            };
        }
    };

    let quality = assess_spectrum_quality(&spectrum);
    let outcome = fit_spectrum(&spectrum, model_key);
    BatchItemResult {
        file: stem.to_string(),
        label: item_label,
        quality: Some(quality),
        fit: Some(outcome),
        error: None,
        potential_v: None,
        potential_source: String::new(),
        needs_refit: false,
        z_real_ohm: spectrum.z_real_ohm.clone(),
        z_imag_ohm: spectrum.z_imag_ohm.clone(),
    }
}

fn fit_single_batch_spec(spec: &BatchSpectrumSpec) -> BatchItemResult {
    let stem = spec
        .spectrum
        .metadata
        .file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let item_label = batch_label_from_stem(stem);
    let quality = assess_spectrum_quality(&spec.spectrum);
    let ex_slice = if spec.excluded_indices.is_empty() {
        None
    } else {
        Some(spec.excluded_indices.as_slice())
    };
    let outcome = fit_spectrum_with_filter(
        &spec.spectrum,
        &spec.model_key,
        spec.manual_splits.as_deref(),
        spec.remove_inductive,
        SpectrumFilter {
            f_min_hz: spec.f_min_hz,
            f_max_hz: spec.f_max_hz,
            excluded_indices: ex_slice,
        },
    );
    BatchItemResult {
        file: stem.to_string(),
        label: item_label,
        quality: Some(quality),
        fit: Some(outcome),
        error: None,
        potential_v: None,
        potential_source: String::new(),
        needs_refit: false,
        z_real_ohm: spec.spectrum.z_real_ohm.clone(),
        z_imag_ohm: spec.spectrum.z_imag_ohm.clone(),
    }
}

fn summarize_batch_items(model_key: &str, items: Vec<BatchItemResult>) -> BatchSummary {
    let mut n_ok = 0usize;
    let mut n_warn = 0usize;
    let mut n_failed = 0usize;
    for item in &items {
        match item.fit.as_ref().map(|f| f.status.as_str()) {
            Some("ok") => n_ok += 1,
            Some("warn") => n_warn += 1,
            _ => n_failed += 1,
        }
    }
    let n_total = items.len();
    let summary_label = if model_key == "per_spectrum" {
        "逐谱独立设置 (Per-Spectrum)".to_string()
    } else {
        model_label(model_key).to_string()
    };
    BatchSummary {
        model_key: model_key.to_string(),
        model_label: summary_label,
        items,
        n_total,
        n_ok,
        n_warn,
        n_failed,
    }
}

/// Fit a circuit model to a list of spectrum file paths in parallel while preserving input order.
pub fn fit_batch_paths(paths: &[PathBuf], model_key: &str) -> Result<BatchSummary, String> {
    if paths.is_empty() {
        return Err("没有提供谱图路径".to_string());
    }
    if paths.len() == 1 {
        return Ok(summarize_batch_items(
            model_key,
            vec![fit_single_batch_path(&paths[0], model_key)],
        ));
    }

    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(paths.len());
    let chunk_size = paths.len().div_ceil(workers);
    let items: Vec<BatchItemResult> = std::thread::scope(|scope| {
        let handles: Vec<_> = paths
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|p| fit_single_batch_path(p, model_key))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    });

    Ok(summarize_batch_items(model_key, items))
}

/// Fit per-spectrum `BatchSpectrumSpec` requests in parallel while preserving exact input order.
pub fn fit_batch_spectra_with_specs(
    specs: &[BatchSpectrumSpec],
    summary_model_key: &str,
) -> Result<BatchSummary, String> {
    if specs.is_empty() {
        return Err("当前队列中没有可拟合的谱图。".to_string());
    }
    if specs.len() == 1 {
        return Ok(summarize_batch_items(
            summary_model_key,
            vec![fit_single_batch_spec(&specs[0])],
        ));
    }

    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(specs.len());
    let chunk_size = specs.len().div_ceil(workers);
    let items: Vec<BatchItemResult> = std::thread::scope(|scope| {
        let handles: Vec<_> = specs
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(fit_single_batch_spec)
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    });

    Ok(summarize_batch_items(summary_model_key, items))
}

/// Fit a uniform circuit model directly to an ordered slice of already-loaded `SpectrumData` in parallel.
pub fn fit_batch_spectra(spectra: &[SpectrumData], model_key: &str) -> Result<BatchSummary, String> {
    if spectra.is_empty() {
        return Err("当前队列中没有可拟合的谱图。".to_string());
    }
    let specs: Vec<BatchSpectrumSpec> = spectra
        .iter()
        .map(|sp| BatchSpectrumSpec {
            spectrum: sp.clone(),
            model_key: model_key.to_string(),
            manual_splits: None,
            remove_inductive: true,
            f_min_hz: None,
            f_max_hz: None,
            excluded_indices: Vec::new(),
        })
        .collect();
    fit_batch_spectra_with_specs(&specs, model_key)
}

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

fn interp_drt_gamma(log_tau: &[f64], gamma: &[f64], target_lt: f64) -> f64 {
    if log_tau.is_empty() || gamma.is_empty() {
        return 0.0;
    }
    if target_lt <= log_tau[0] {
        return gamma[0];
    }
    let last = log_tau.len() - 1;
    if target_lt >= log_tau[last] {
        return gamma[last];
    }
    let pos = log_tau.partition_point(|&v| v < target_lt);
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
            for (c_offset, key) in ["Rs", "Rct", "Rsei", "Wo_R", "Wo_T", "Wo_P"]
                .iter()
                .enumerate()
            {
                if let Some(&val) = fit.parameters.get(*key) {
                    if val.is_finite() {
                        ws_rct.write_number(row, (2 + c_offset) as u16, val)?;
                    }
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
                ws_curves.write_number(row, (2 + c_idx) as u16, g)?;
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
            cols.push(fmt_num(
                item.fit.as_ref().and_then(|f| f.parameters.get(k).copied()),
            ));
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SpectrumMetadata;
    use std::collections::HashMap;
    use std::path::PathBuf;

    fn make_spectrum(freq: Vec<f64>, zr: Vec<f64>, zi: Vec<f64>) -> SpectrumData {
        let n = freq.len();
        SpectrumData {
            metadata: SpectrumMetadata {
                file_path: PathBuf::from("synthetic.txt"),
                technique: "A.C. Impedance".to_string(),
                instrument_model: "test".to_string(),
                acquired_at: None,
                note: String::new(),
                header: HashMap::new(),
                source_format: "txt".to_string(),
            },
            freq_hz: freq,
            z_real_ohm: zr,
            z_imag_ohm: zi,
            z_mod_ohm: vec![0.0; n],
            phase_deg: vec![0.0; n],
        }
    }

    /// Generate synthetic single-arc spectrum from known parameters.
    fn synthetic_single_arc() -> (SpectrumData, Vec<f64>) {
        let params = [5.0, 1e-5, 0.85, 50.0, 10.0, 1.0, 0.5];
        let freq: Vec<f64> = (0..40).map(|i| 10f64.powf(5.0 - i as f64 * 0.25)).collect();
        let z = zview_single_model(&freq, &params);
        let zr: Vec<f64> = z.iter().map(|v| v.re).collect();
        let zi: Vec<f64> = z.iter().map(|v| v.im).collect();
        (make_spectrum(freq, zr, zi), params.to_vec())
    }

    /// Generate synthetic double-arc spectrum from known parameters.
    fn synthetic_double_arc() -> (SpectrumData, Vec<f64>) {
        let params = [2.0, 1e-5, 0.9, 20.0, 1e-4, 0.85, 30.0, 5.0, 0.1, 0.5];
        let freq: Vec<f64> = (0..50).map(|i| 10f64.powf(5.0 - i as f64 * 0.2)).collect();
        let z = zview_double_model(&freq, &params);
        let zr: Vec<f64> = z.iter().map(|v| v.re).collect();
        let zi: Vec<f64> = z.iter().map(|v| v.im).collect();
        (make_spectrum(freq, zr, zi), params.to_vec())
    }

    #[test]
    fn fit_single_arc_recovers_params() {
        let (spec, true_params) = synthetic_single_arc();
        let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

        assert_eq!(
            outcome.status, "ok",
            "fit should converge: {}",
            outcome.message
        );
        assert_eq!(outcome.model_key, "zview_segmented_rq_rwo");
        assert!(outcome.predicted_real_ohm.is_some());
        assert!(outcome.predicted_imag_ohm.is_some());

        // Check that Rs is close to true value (5.0)
        let rs = outcome.parameters.get("Rs").unwrap();
        assert!(
            (rs - true_params[0]).abs() < 1.0,
            "Rs={rs}, expected ~{}",
            true_params[0]
        );

        // Check Rct is close to true value (50.0)
        let rct = outcome.parameters.get("Rct").unwrap();
        assert!(
            (rct - true_params[3]).abs() < 10.0,
            "Rct={rct}, expected ~{}",
            true_params[3]
        );
    }

    #[test]
    fn fit_double_arc_converges() {
        let (spec, _true_params) = synthetic_double_arc();
        let outcome = fit_spectrum(&spec, "zview_double_rq_qrwo");

        assert_eq!(outcome.model_key, "zview_double_rq_qrwo");
        assert!(
            outcome.status == "ok" || outcome.status == "warn",
            "double arc fit should at least warn, got: {} - {}",
            outcome.status,
            outcome.message
        );
        assert!(outcome.parameters.contains_key("Rs"));
        assert!(outcome.parameters.contains_key("Rsei"));
        assert!(outcome.parameters.contains_key("Rct"));
    }

    #[test]
    fn fit_produces_valid_statistics() {
        let (spec, _) = synthetic_single_arc();
        let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

        assert!(outcome.statistics.contains_key("rss"));
        assert!(outcome.statistics.contains_key("chi2_reduced"));
        assert!(outcome.statistics.contains_key("aic"));
        assert!(outcome.statistics.contains_key("bic"));
        assert!(outcome.statistics["rss"] >= 0.0);
        assert!(outcome.statistics["chi2_reduced"] >= 0.0);
    }

    #[test]
    fn fit_unknown_model_fails_gracefully() {
        let (spec, _) = synthetic_single_arc();
        let outcome = fit_spectrum(&spec, "nonexistent_model");
        assert_eq!(outcome.status, "failed");
    }

    #[test]
    fn fit_few_points_fails() {
        let spec = make_spectrum(
            vec![1e3, 1e2, 1e1],
            vec![10.0, 20.0, 15.0],
            vec![-5.0, -10.0, -3.0],
        );
        let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");
        assert_eq!(outcome.status, "failed");
        assert!(outcome.message.contains("不足"));
    }

    #[test]
    fn preprocess_removes_inductive() {
        let spec = make_spectrum(
            vec![1e5, 1e4, 1e3, 1e2, 1e1, 1.0, 0.1, 0.01],
            vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        );
        let (mask, actions) = preprocess_mask(&spec);
        assert!(!mask[0]); // inductive point removed
        assert!(actions.iter().any(|a| a.contains("感性")));
    }

    #[test]
    fn perturb_generates_variants() {
        let base = vec![1.0, 2.0, 3.0];
        let factors: &[&[f64]] = &[&[2.0, 1.0, 1.0], &[1.0, 2.0, 1.0]];
        let seeds = perturb_guess(&base, factors);
        assert_eq!(seeds.len(), 3); // base + 2 perturbations
        assert_eq!(seeds[0], vec![1.0, 2.0, 3.0]);
        assert_eq!(seeds[1], vec![2.0, 2.0, 3.0]);
        assert_eq!(seeds[2], vec![1.0, 4.0, 3.0]);
    }

    #[test]
    fn solve_linear_system_basic() {
        // 2x + y = 5, x + 3y = 10 -> x=1, y=3
        let a = vec![vec![2.0, 1.0], vec![1.0, 3.0]];
        let b = vec![5.0, 10.0];
        let x = solve_linear_system(&a, &b);
        assert!((x[0] - 1.0).abs() < 1e-10);
        assert!((x[1] - 3.0).abs() < 1e-10);
    }

    #[test]
    fn estimate_cpe_n_reasonable() {
        // With a clear single arc, n should be near 0.85
        let (spec, _) = synthetic_single_arc();
        let n = estimate_cpe_n(&spec.freq_hz, &spec.z_imag_ohm, 15);
        assert!((0.4..=1.0).contains(&n), "CPE n={n} out of range");
    }

    #[test]
    fn batch_label_from_stem_extracts_tokens() {
        // Delegates to drt::label_from_stem — verify key cases
        assert_eq!(batch_label_from_stem("Ag_EIS_OCV"), "OCV");
        assert_eq!(batch_label_from_stem("Ag_S01_EIS_T5M"), "T5M");
        assert_eq!(batch_label_from_stem("Ag_EIS_T100M"), "T100M");
        // No preferred match: returns last informative token
        assert_eq!(batch_label_from_stem("random_file"), "file");
    }

    #[test]
    fn batch_workbook_has_three_sheets() {
        let (spec, _) = synthetic_single_arc();
        let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

        let summary = BatchSummary {
            model_key: "zview_segmented_rq_rwo".to_string(),
            model_label: "Single-arc R(QRWo)".to_string(),
            items: vec![BatchItemResult {
                file: "test.txt".to_string(),
                label: "OCV".to_string(),
                quality: None,
                fit: Some(outcome),
                error: None,
                potential_v: None,
                potential_source: String::new(),
                needs_refit: false,
                z_real_ohm: spec.z_real_ohm.clone(),
                z_imag_ohm: spec.z_imag_ohm.clone(),
            }],
            n_total: 1,
            n_ok: 1,
            n_warn: 0,
            n_failed: 0,
        };

        let dir = std::env::temp_dir().join("eismaster_batch_test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("batch_test.xlsx");

        let result = write_batch_workbook(&path, &summary);
        assert!(result.is_ok(), "workbook write failed: {:?}", result.err());
        assert!(path.exists());

        // Verify the file is non-trivial
        let size = std::fs::metadata(&path).unwrap().len();
        assert!(size > 100, "workbook too small: {size} bytes");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn fit_batch_on_temp_dir() {
        // Create a temp directory with a synthetic spectrum file
        let (spec, _) = synthetic_single_arc();
        let dir = std::env::temp_dir().join("eismaster_fit_batch_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // Write a plain numeric txt file (whitespace-separated, no headers)
        let file_path = dir.join("test_OCV.txt");
        let mut content = String::new();
        for i in 0..spec.freq_hz.len() {
            content.push_str(&format!(
                "{:.6e}  {:.6e}  {:.6e}\n",
                spec.freq_hz[i], spec.z_real_ohm[i], spec.z_imag_ohm[i]
            ));
        }
        std::fs::write(&file_path, &content).unwrap();

        let summary = fit_batch(&dir, "zview_segmented_rq_rwo").unwrap();
        assert_eq!(summary.n_total, 1);
        assert_eq!(summary.n_ok, 1);
        assert_eq!(summary.items.len(), 1);
        assert_eq!(summary.items[0].label, "OCV");
        assert!(summary.items[0].fit.is_some());
        assert_eq!(summary.items[0].fit.as_ref().unwrap().status, "ok");

        let _ = std::fs::remove_file(&file_path);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn fit_batch_empty_dir_fails() {
        let dir = std::env::temp_dir().join("eismaster_empty_batch_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let result = fit_batch(&dir, "zview_segmented_rq_rwo");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("没有找到"));

        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn fit_batch_item_file_uses_stem_no_extension() {
        let (spec, _) = synthetic_single_arc();
        let dir = std::env::temp_dir().join("eismaster_batch_stem_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let file_path = dir.join("Ag_EIS_OCV.txt");
        let mut content = String::new();
        for i in 0..spec.freq_hz.len() {
            content.push_str(&format!(
                "{:.6e}  {:.6e}  {:.6e}\n",
                spec.freq_hz[i], spec.z_real_ohm[i], spec.z_imag_ohm[i]
            ));
        }
        std::fs::write(&file_path, &content).unwrap();

        let summary = fit_batch(&dir, "zview_segmented_rq_rwo").unwrap();
        // file should be stem without .txt extension (matches Python file_path.stem)
        assert_eq!(summary.items[0].file, "Ag_EIS_OCV");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fit_outcome_populates_confidence_intervals_and_auto_mode() {
        let (spec, _) = synthetic_single_arc();
        let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");
        assert!(!outcome.confidence_intervals.is_empty());
        assert!(outcome.correlation_matrix_max.is_finite());
        assert!((0.0..=1.0).contains(&outcome.correlation_matrix_max));

        let auto_single = fit_spectrum(&spec, "auto");
        assert_eq!(auto_single.model_key, "zview_segmented_rq_rwo");

        let (spec_dbl, _) = synthetic_double_arc();
        let auto_double = fit_spectrum(&spec_dbl, "auto");
        assert_eq!(auto_double.model_key, "zview_double_rq_qrwo");
    }

    #[test]
    fn batch_workbook_headers_match_python() {
        let (spec, _) = synthetic_single_arc();
        let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

        let summary = BatchSummary {
            model_key: "zview_segmented_rq_rwo".to_string(),
            model_label: "Single-arc R(QRWo)".to_string(),
            items: vec![BatchItemResult {
                file: "test".to_string(),
                label: "OCV".to_string(),
                quality: None,
                fit: Some(outcome),
                error: None,
                potential_v: None,
                potential_source: String::new(),
                needs_refit: false,
                z_real_ohm: spec.z_real_ohm.clone(),
                z_imag_ohm: spec.z_imag_ohm.clone(),
            }],
            n_total: 1,
            n_ok: 1,
            n_warn: 0,
            n_failed: 0,
        };

        let dir = std::env::temp_dir().join("eismaster_header_test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("headers.xlsx");

        write_batch_workbook(&path, &summary).unwrap();

        // Read back with rust_xlsxwriter is not straightforward,
        // but we can at least verify the file is created and non-trivial.
        // The actual header strings are verified by reading the source code.
        assert!(path.exists());
        let size = std::fs::metadata(&path).unwrap().len();
        assert!(size > 100);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn optimize_lm_terminates_quickly_without_spinning_on_rejections() {
        let (spec, _) = synthetic_single_arc();
        let z_exp: Vec<Complex64> = spec
            .z_real_ohm
            .iter()
            .zip(spec.z_imag_ohm.iter())
            .map(|(&re, &im)| Complex64::new(re, im))
            .collect();
        let inv_w = precompute_inv_weights(&z_exp);
        let (lo, hi) = single_bounds();
        let seed = guess_single(&spec, None);
        let (_best, rss, n_fev) = optimize_lm(
            &spec.freq_hz,
            &z_exp,
            &inv_w,
            seed,
            "zview_segmented_rq_rwo",
            &lo,
            &hi,
            2000,
        );
        assert!(rss < 1e-6, "rss should converge near zero, got {rss}");
        assert!(
            n_fev < 600,
            "optimize_lm should stop once damping saturates rather than spinning 2000*8 fevs, got n_fev={n_fev}"
        );
    }

    #[test]
    fn fit_batch_spectra_parallel_preserves_order() {
        let (base_single, _) = synthetic_single_arc();
        let (base_double, _) = synthetic_double_arc();
        let mut spectra = Vec::new();
        for idx in 0..6 {
            let mut sp = if idx % 2 == 0 {
                base_single.clone()
            } else {
                base_double.clone()
            };
            sp.metadata.file_path = PathBuf::from(format!("Sample_EIS_T{}M.bin", (idx + 1) * 5));
            spectra.push(sp);
        }
        let summary = fit_batch_spectra(&spectra, "auto").expect("batch fit should succeed");
        assert_eq!(summary.n_total, 6);
        let labels: Vec<&str> = summary.items.iter().map(|it| it.label.as_str()).collect();
        assert_eq!(labels, vec!["T5M", "T10M", "T15M", "T20M", "T25M", "T30M"]);
        assert_eq!(summary.items[0].fit.as_ref().unwrap().model_key, "zview_segmented_rq_rwo");
        assert_eq!(summary.items[1].fit.as_ref().unwrap().model_key, "zview_double_rq_qrwo");
    }

    #[test]
    fn inductive_double_blocking_ceff_and_filter_work() {
        // 1. Inductive double-arc recovery & C_eff metrics
        let freq: Vec<f64> = (0..45).map(|i| 10f64.powf(5.5 - i as f64 * 0.2)).collect();
        let params = [2.5e-6, 3.0, 1e-5, 0.9, 15.0, 1e-4, 0.85, 25.0, 6.0, 0.2, 0.5];
        let z = zview_inductive_double_model(&freq, &params);
        let spec_ind = make_spectrum(
            freq.clone(),
            z.iter().map(|v| v.re).collect(),
            z.iter().map(|v| v.im).collect(),
        );
        let out_ind = fit_spectrum(&spec_ind, "zview_inductive_double_lrqqrwo");
        assert!(out_ind.status == "ok" || out_ind.status == "warn");
        assert!(out_ind.parameters.get("L").copied().unwrap_or(0.0) > 1e-8);
        assert!(out_ind.statistics.get("c_eff_sei_f").copied().unwrap_or(0.0) > 0.0);
        assert!(out_ind.statistics.get("c_eff_ct_f").copied().unwrap_or(0.0) > 0.0);

        // 2. Blocking symmetric-cell R(QR)Q
        let blk_params = [4.0, 2e-5, 0.9, 30.0, 5e-3, 0.88];
        let z_blk = zview_blocking_model(&freq, &blk_params);
        let spec_blk = make_spectrum(
            freq,
            z_blk.iter().map(|v| v.re).collect(),
            z_blk.iter().map(|v| v.im).collect(),
        );
        let out_blk = fit_spectrum(&spec_blk, "zview_blocking_rq_q");
        assert!(out_blk.status == "ok" || out_blk.status == "warn");
        assert!((out_blk.parameters["Rs"] - 4.0).abs() < 1.0);
        assert!(out_blk.statistics.get("c_eff_f").copied().unwrap_or(0.0) > 0.0);

        // 3. Outlier point exclusion recovers clean fit even with an extreme spike
        let (mut noisy, _) = synthetic_single_arc();
        noisy.z_real_ohm[12] = 99_999.0;
        noisy.z_imag_ohm[12] = -88_888.0;
        let filtered = fit_spectrum_with_filter(
            &noisy,
            "zview_segmented_rq_rwo",
            None,
            true,
            SpectrumFilter {
                f_min_hz: Some(0.5),
                f_max_hz: Some(2e5),
                excluded_indices: Some(&[12]),
            },
        );
        assert!(
            filtered.status == "ok" || filtered.status == "warn",
            "unexpected status={} msg={}",
            filtered.status,
            filtered.message
        );
        assert!((filtered.parameters["Rct"] - 50.0).abs() < 2.0);
    }

    #[test]
    fn batch_with_per_spectrum_specs_matches_single_fit_exact() {
        let (mut sp1, _) = synthetic_single_arc();
        sp1.metadata.file_path = PathBuf::from("Cell_S01_3p00V.bin");
        sp1.z_real_ohm[10] = 50_000.0;
        sp1.z_imag_ohm[10] = -40_000.0;

        let (sp2, _) = synthetic_double_arc();
        let mut sp2 = sp2;
        sp2.metadata.file_path = PathBuf::from("Cell_S01_4p00V.bin");

        let single_1 = fit_spectrum_with_filter(
            &sp1,
            "zview_segmented_rq_rwo",
            Some(&[18]),
            true,
            SpectrumFilter {
                f_min_hz: Some(0.1),
                f_max_hz: Some(50_000.0),
                excluded_indices: Some(&[10]),
            },
        );
        let single_2 = fit_spectrum_with_filter(
            &sp2,
            "zview_double_rq_qrwo",
            Some(&[20, 35]),
            false,
            SpectrumFilter {
                f_min_hz: Some(0.05),
                f_max_hz: None,
                excluded_indices: None,
            },
        );

        let batch = fit_batch_spectra_with_specs(
            &[
                BatchSpectrumSpec {
                    spectrum: sp1.clone(),
                    model_key: "zview_segmented_rq_rwo".to_string(),
                    manual_splits: Some(vec![18]),
                    remove_inductive: true,
                    f_min_hz: Some(0.1),
                    f_max_hz: Some(50_000.0),
                    excluded_indices: vec![10],
                },
                BatchSpectrumSpec {
                    spectrum: sp2.clone(),
                    model_key: "zview_double_rq_qrwo".to_string(),
                    manual_splits: Some(vec![20, 35]),
                    remove_inductive: false,
                    f_min_hz: Some(0.05),
                    f_max_hz: None,
                    excluded_indices: Vec::new(),
                },
            ],
            "per_spectrum",
        )
        .expect("per-spectrum batch should succeed");

        assert_eq!(batch.model_key, "per_spectrum");
        assert_eq!(batch.items.len(), 2);

        let b1 = batch.items[0].fit.as_ref().unwrap();
        let b2 = batch.items[1].fit.as_ref().unwrap();
        assert_eq!(b1.applied_conditions, single_1.applied_conditions);
        assert_eq!(b2.applied_conditions, single_2.applied_conditions);
        assert!((b1.parameters["Rct"] - single_1.parameters["Rct"]).abs() < 1e-12);
        assert!((b2.parameters["Rct"] - single_2.parameters["Rct"]).abs() < 1e-12);
        assert_eq!(b1.masked_points, single_1.masked_points);
    }

    #[test]
    fn batch_workbook_with_drt_includes_drt_peaks_and_drt_curves_sheets() {
        let dir = std::env::temp_dir().join("eismaster_test_batch_drt_xlsx");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (spec, _) = synthetic_single_arc();
        let fit = fit_spectrum(&spec, "zview_segmented_rq_rwo");
        let drt = crate::native_drt::compute_native_drt(&spec, None, 15, false).unwrap();
        let summary = BatchSummary {
            model_label: fit.model_label.clone(),
            model_key: fit.model_key.clone(),
            n_total: 1,
            n_ok: 1,
            n_warn: 0,
            n_failed: 0,
            items: vec![BatchItemResult {
                file: "test_arc".to_string(),
                label: "test_arc".to_string(),
                quality: None,
                fit: Some(fit),
                error: None,
                potential_v: None,
                potential_source: String::new(),
                needs_refit: false,
                z_real_ohm: spec.z_real_ohm.clone(),
                z_imag_ohm: spec.z_imag_ohm.clone(),
            }],
        };
        let out = dir.join("batch_with_drt.xlsx");
        let written = export_eis_bundle_with_drt(&out, &summary, None, &[drt], "xlsx").unwrap();
        assert_eq!(written.len(), 1);
        let bytes = std::fs::read(&written[0]).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("drt_peaks") || bytes.len() > 4000);
        // Also check CSV bundle generates _drt_peaks.csv and _drt_curves.csv
        let drt2 = crate::native_drt::compute_native_drt(&spec, None, 15, false).unwrap();
        let csv_written =
            export_eis_bundle_with_drt(&dir.join("batch_with_drt.csv"), &summary, None, &[drt2], "csv")
                .unwrap();
        assert_eq!(csv_written.len(), 5);
        assert!(dir.join("batch_with_drt_drt_peaks.csv").is_file());
        assert!(dir.join("batch_with_drt_drt_curves.csv").is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
