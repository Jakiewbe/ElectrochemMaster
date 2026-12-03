use std::collections::HashMap;

use num_complex::Complex64;

use crate::circuit_expr::CompiledCircuit;
use crate::models::SpectrumData;
use crate::segmentation::detect_segments;

use super::optimizer::{
    compute_jacobian_weighted, compute_residuals_weighted, solve_linear_system, CircuitEval,
};

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

pub(super) fn single_bounds() -> (Vec<f64>, Vec<f64>) {
    (vec![1e-9, 1e-12, 0.2, 1e-9, 1e-9, 1e-9, 0.2], vec![1e6, 1e0, 1.0, 1e8, 1e8, 1e6, 1.0])
}

pub(super) fn double_bounds() -> (Vec<f64>, Vec<f64>) {
    (
        vec![1e-9, 1e-12, 0.2, 1e-9, 1e-12, 0.2, 1e-9, 1e-9, 1e-9, 0.2],
        vec![1e6, 1e0, 1.0, 1e8, 1e0, 1.0, 1e8, 1e8, 1e6, 1.0],
    )
}

pub(super) fn inductive_double_bounds() -> (Vec<f64>, Vec<f64>) {
    (
        vec![1e-12, 1e-9, 1e-12, 0.2, 1e-9, 1e-12, 0.2, 1e-9, 1e-9, 1e-9, 0.2],
        vec![1e-1, 1e6, 1e0, 1.0, 1e8, 1e0, 1.0, 1e8, 1e8, 1e6, 1.0],
    )
}

pub(super) fn blocking_bounds() -> (Vec<f64>, Vec<f64>) {
    (vec![1e-9, 1e-12, 0.2, 1e-9, 1e-12, 0.3], vec![1e6, 1e0, 1.0, 1e8, 1e2, 1.0])
}

// ---------------------------------------------------------------------------
// Initial guesses
// ---------------------------------------------------------------------------

/// Estimate CPE exponent n from slope of log10(-Z_imag) vs log10(freq) near peak.
pub(super) fn estimate_cpe_n(freq: &[f64], z_imag: &[f64], peak_idx: usize) -> f64 {
    let n = freq.len();
    if n < 5 || peak_idx == 0 {
        return 0.85;
    }
    let lo = peak_idx.saturating_sub(3).max(1);
    let hi = (peak_idx + 3).min(n - 1);
    if hi - lo < 2 {
        return 0.85;
    }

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
    slope.abs().clamp(0.4, 1.0)
}

/// Build initial guess for single-arc R(QRWo) from segmentation.
pub(super) fn guess_single(spectrum: &SpectrumData, manual_splits: Option<&[usize]>) -> Vec<f64> {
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

    vec![rs, cpe_t, cpe_p, rct, wo_r, wo_t, 0.5]
}

/// Build initial guess for double-arc R(QR)(Q(RWo)) from segmentation.
pub(super) fn guess_double(spectrum: &SpectrumData, manual_splits: Option<&[usize]>) -> Vec<f64> {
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

    vec![rs, q1, n1, r_sei, q2, n2, r_ct, wo_r, wo_t, 0.5]
}

/// Build an additional DRT-guided initial guess for double-arc R(QR)(Q(RWo)).
pub(super) fn guess_double_from_drt(spectrum: &SpectrumData) -> Option<Vec<f64>> {
    let drt = crate::native_drt::compute_native_drt(spectrum, Some(1e-4), 15, false).ok()?;
    let n = spectrum.n_points();
    if n < 10 {
        return None;
    }
    let rs = drt.rs_ohm.max(1e-6);
    let total_span = (spectrum.z_real_ohm[n - 1] - rs).max(1e-3);

    let (tau1, r1, n1, tau2, r2, n2) = if drt.peaks.len() >= 2 {
        let mut by_freq = drt.peaks.clone();
        by_freq.sort_by(|a, b| a.tau_s.partial_cmp(&b.tau_s).unwrap());
        let r_floor = (rs * 0.02).max(1e-3);
        let filtered: Vec<_> = by_freq.into_iter().filter(|p| p.area_r_ohm >= r_floor).collect();
        let use_list = if filtered.len() >= 2 { filtered } else { drt.peaks.clone() };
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
        let t_mid = p.tau_s.max(1e-7);
        let r_half = (p.area_r_ohm * 0.45).max(total_span * 0.3);
        (t_mid * 0.25, r_half, 0.88, t_mid * 2.5, r_half * 1.2, 0.85)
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

pub(super) fn guess_inductive_double(
    spectrum: &SpectrumData,
    manual_splits: Option<&[usize]>,
) -> Vec<f64> {
    let dbl = guess_double(spectrum, manual_splits);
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

pub(super) fn guess_blocking(spectrum: &SpectrumData, manual_splits: Option<&[usize]>) -> Vec<f64> {
    let sgl = guess_single(spectrum, manual_splits);
    let n = spectrum.n_points();
    let f_low = spectrum.freq_hz.get(n.saturating_sub(1)).copied().unwrap_or(0.05).max(1e-4);
    let im_low = (-spectrum.z_imag_ohm.get(n.saturating_sub(1)).copied().unwrap_or(-10.0)).max(1e-2);
    let n_blk = 0.85f64;
    let q_blk = (1.0 / (im_low * (2.0 * std::f64::consts::PI * f_low).powf(n_blk))).clamp(1e-8, 10.0);
    vec![sgl[0], sgl[1], sgl[2], sgl[3], q_blk, n_blk]
}

/// Generate perturbation variants of a base guess.
pub(super) fn perturb_guess(base: &[f64], factors: &[&[f64]]) -> Vec<Vec<f64>> {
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
// Statistics & metadata
// ---------------------------------------------------------------------------

pub(super) fn compute_statistics(rss: f64, n_obs: usize, n_params: usize) -> HashMap<String, f64> {
    let mut stats = HashMap::new();
    let n_obs_f = n_obs as f64;
    let n_par_f = n_params as f64;
    let dof = n_obs.saturating_sub(n_params).max(1) as f64;

    stats.insert("rss".to_string(), rss);
    stats.insert("chi2_reduced".to_string(), rss / dof);

    let mean_rss = (rss.max(0.0) / n_obs_f.max(1.0)).max(1e-300);
    let aic = n_obs_f * mean_rss.ln() + 2.0 * n_par_f;
    let bic = n_obs_f * mean_rss.ln() + n_par_f * n_obs_f.ln();
    stats.insert("aic".to_string(), aic);
    stats.insert("bic".to_string(), bic);
    let denom = n_obs_f - n_par_f - 1.0;
    if denom > 0.0 {
        stats.insert("aicc".to_string(), aic + 2.0 * n_par_f * (n_par_f + 1.0) / denom);
    }
    stats
}

pub(super) fn param_names(model_key: &str) -> &'static [&'static str] {
    match model_key {
        "zview_segmented_rq_rwo" => &["Rs", "CPE_T", "CPE_P", "Rct", "Wo_R", "Wo_T", "Wo_P"],
        "zview_double_rq_qrwo" => &[
            "Rs", "Q1", "n1", "Rsei", "Q2", "n2", "Rct", "Wo_R", "Wo_T", "Wo_P",
        ],
        "zview_inductive_double_lrqqrwo" => &[
            "L", "Rs", "Q1", "n1", "Rsei", "Q2", "n2", "Rct", "Wo_R", "Wo_T", "Wo_P",
        ],
        "zview_blocking_rq_q" => &["Rs", "Q1", "n1", "Rct", "Q_blk", "n_blk"],
        "zview_tlm_blocking" => &["Rs", "R_ion", "Q_dl", "n_dl"],
        "zview_tlm_faradaic" => &["Rs", "R_ion", "R_ct", "Q_dl", "n_dl"],
        _ => &[],
    }
}

pub fn model_label(model_key: &str) -> &'static str {
    match model_key {
        "zview_segmented_rq_rwo" => "Single-arc R(QRWo)",
        "zview_double_rq_qrwo" => "Double-arc R(QR)(Q(RWo))",
        "zview_inductive_double_lrqqrwo" => "Inductive Double L-R(QR)(Q(RWo))",
        "zview_blocking_rq_q" => "Blocking / Symmetric R(QR)Q",
        "zview_tlm_blocking" => "Porous TLM Blocking (de Levie)",
        "zview_tlm_faradaic" => "Porous TLM Faradaic (Bisquert)",
        "auto" | "auto_detect" => "Auto 自动识别单/双弧",
        k if CompiledCircuit::is_custom_key(k) => "Custom Equivalent Circuit",
        _ => "Unknown",
    }
}

pub(super) fn n_params(model_key: &str) -> usize {
    match model_key {
        "zview_segmented_rq_rwo" => 7,
        "zview_double_rq_qrwo" => 10,
        "zview_inductive_double_lrqqrwo" => 11,
        "zview_blocking_rq_q" => 6,
        "zview_tlm_blocking" => 4,
        "zview_tlm_faradaic" => 5,
        _ => 0,
    }
}

/// Compute Hsu-Mansfeld (2001) and Brug et al. (1984) effective interfacial capacitances `C_eff` (F)
/// and relaxation times `tau = R * C_eff` (s). Never fabricates `c_brug_*` when `rs <= 0` or missing.
pub fn compute_effective_capacitance_metrics(
    model_key: &str,
    params: &HashMap<String, f64>,
) -> HashMap<String, f64> {
    if CompiledCircuit::is_custom_key(model_key) {
        if let Ok(compiled) = CompiledCircuit::parse(model_key) {
            return compiled.effective_capacitance_metrics(params);
        }
        return HashMap::new();
    }

    let mut out = HashMap::new();
    let branch_metrics = |rs: f64, r: f64, q: f64, n: f64| -> Option<(f64, Option<f64>, f64, f64)> {
        if !(r.is_finite() && r > 0.0 && q.is_finite() && q > 0.0 && n.is_finite() && n > 0.1) {
            return None;
        }
        let inv_n = 1.0 / n;
        let c_hm = (q * r.powf(1.0 - n)).powf(inv_n);
        let tau = r * c_hm;
        let fc = 1.0 / (2.0 * std::f64::consts::PI * tau.max(1e-30));
        let c_brug = if rs.is_finite() && rs > 0.0 {
            let cb = q.powf(inv_n) * (1.0 / rs + 1.0 / r).powf((n - 1.0) * inv_n);
            cb.is_finite().then_some(cb)
        } else {
            None
        };
        (c_hm.is_finite() && tau.is_finite()).then_some((c_hm, c_brug, tau, fc))
    };

    let rs = params.get("Rs").copied().unwrap_or(f64::NAN);
    let mut insert_single = |r: f64, q: f64, n: f64| {
        if let Some((c_hm, c_brug, tau, fc)) = branch_metrics(rs, r, q, n) {
            out.insert("c_eff_f".to_string(), c_hm);
            if let Some(cb) = c_brug {
                out.insert("c_brug_f".to_string(), cb);
            }
            out.insert("tau_eff_s".to_string(), tau);
            out.insert("fc_hz".to_string(), fc);
        }
    };

    match model_key {
        "zview_segmented_rq_rwo" => {
            if let (Some(&q), Some(&n), Some(&rct)) =
                (params.get("CPE_T"), params.get("CPE_P"), params.get("Rct"))
            {
                insert_single(rct, q, n);
            }
        }
        "zview_blocking_rq_q" => {
            if let (Some(&q), Some(&n), Some(&rct)) =
                (params.get("Q1"), params.get("n1"), params.get("Rct"))
            {
                insert_single(rct, q, n);
            }
        }
        "zview_tlm_faradaic" => {
            if let (Some(&q), Some(&n), Some(&rct)) =
                (params.get("Q_dl"), params.get("n_dl"), params.get("R_ct"))
            {
                insert_single(rct, q, n);
            }
        }
        "zview_double_rq_qrwo" | "zview_inductive_double_lrqqrwo" => {
            if let (Some(&q1), Some(&n1), Some(&rsei)) =
                (params.get("Q1"), params.get("n1"), params.get("Rsei"))
            {
                if let Some((c_hm, c_brug, tau, fc)) = branch_metrics(rs, rsei, q1, n1) {
                    out.insert("c_eff_sei_f".to_string(), c_hm);
                    if let Some(cb) = c_brug {
                        out.insert("c_brug_sei_f".to_string(), cb);
                    }
                    out.insert("tau_sei_s".to_string(), tau);
                    out.insert("fc_sei_hz".to_string(), fc);
                }
            }
            if let (Some(&q2), Some(&n2), Some(&rct)) =
                (params.get("Q2"), params.get("n2"), params.get("Rct"))
            {
                let r_series = if rs.is_finite() && rs > 0.0 {
                    rs + params.get("Rsei").copied().unwrap_or(0.0)
                } else {
                    f64::NAN
                };
                if let Some((c_hm, c_brug, tau, fc)) = branch_metrics(r_series, rct, q2, n2) {
                    out.insert("c_eff_ct_f".to_string(), c_hm);
                    if let Some(cb) = c_brug {
                        out.insert("c_brug_ct_f".to_string(), cb);
                    }
                    out.insert("tau_ct_s".to_string(), tau);
                    out.insert("fc_ct_hz".to_string(), fc);
                }
            }
        }
        _ => {}
    }
    out
}

fn check_scaled_gram_rank_deficient(jtj: &[Vec<f64>], params: &[f64]) -> bool {
    let n = jtj.len();
    if n == 0 {
        return false;
    }
    let scaled_diag: Vec<f64> = (0..n)
        .map(|i| {
            let s = params[i].abs().max(1e-12);
            jtj[i][i] * s * s
        })
        .collect();
    let max_sd = scaled_diag.iter().copied().fold(0.0f64, f64::max);
    if max_sd <= 1e-24 || scaled_diag.iter().any(|&d| !d.is_finite() || d <= max_sd * 1e-13) {
        return true;
    }
    let mut g = vec![vec![0.0f64; n]; n];
    for i in 0..n {
        for j in 0..n {
            g[i][j] = jtj[i][j] / (jtj[i][i] * jtj[j][j]).sqrt().max(1e-30);
        }
    }
    for col in 0..n {
        let mut max_row = col;
        for row in (col + 1)..n {
            if g[row][col].abs() > g[max_row][col].abs() {
                max_row = row;
            }
        }
        g.swap(col, max_row);
        let pivot = g[col][col].abs();
        if !pivot.is_finite() || pivot < 1e-8 {
            return true;
        }
        for row in (col + 1)..n {
            let factor = g[row][col] / g[col][col];
            for k in col..n {
                g[row][k] -= factor * g[col][k];
            }
        }
    }
    false
}

/// Compute local-linearization parameter uncertainties, 95% CIs, max correlation, and rank-deficiency flag.
pub(super) fn compute_parameter_uncertainty<M: CircuitEval + ?Sized>(
    freq_masked: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    best_params: &[f64],
    model: &M,
    names: &[&str],
    chi2_reduced: f64,
) -> (HashMap<String, (f64, f64)>, f64, HashMap<String, f64>) {
    let mut ci_map = HashMap::new();
    let mut rel_err_map = HashMap::new();
    let n_par = best_params.len();
    if n_par == 0 || !chi2_reduced.is_finite() || chi2_reduced < 0.0 {
        return (ci_map, f64::NAN, rel_err_map);
    }

    let residuals = compute_residuals_weighted(freq_masked, z_exp, inv_weights, best_params, model);
    let jac = compute_jacobian_weighted(freq_masked, z_exp, inv_weights, best_params, model, &residuals);
    let n_res = jac.len();

    let mut jtj = vec![vec![0.0f64; n_par]; n_par];
    for j in 0..n_par {
        for k in j..n_par {
            let s: f64 = (0..n_res).map(|i| jac[i][j] * jac[i][k]).sum();
            jtj[j][k] = s;
            jtj[k][j] = s;
        }
    }

    if check_scaled_gram_rank_deficient(&jtj, best_params) {
        rel_err_map.insert("jacobian_rank_deficient".to_string(), 1.0);
    }

    let max_diag = (0..n_par).fold(0.0f64, |m, j| m.max(jtj[j][j].abs()));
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
            ci_map.insert(names[j].to_string(), (best_params[j] - half, best_params[j] + half));
            let denom = best_params[j].abs().max(1e-15);
            rel_err_map.insert(format!("se_pct_{}", names[j]), (se[j] / denom) * 100.0);
        }
    }

    let mut max_corr = 0.0f64;
    let mut valid_corr = false;
    for i in 0..n_par {
        for j in (i + 1)..n_par {
            if inv[i][i] > 0.0 && inv[j][j] > 0.0 {
                let rho = (inv[i][j] / (inv[i][i] * inv[j][j]).sqrt()).abs().min(1.0);
                if rho.is_finite() {
                    max_corr = max_corr.max(rho);
                    valid_corr = true;
                }
            }
        }
    }

    (ci_map, if valid_corr { max_corr } else { f64::NAN }, rel_err_map)
}
