//! Built-in Fast Native DRT — Gaussian RBF Tikhonov Regularization (MATLAB DRTtools "simple" parity)
//! with joint series-inductance `L-DRT` (`inductance_mode = 2`) and `GCV` / `L-curve` automatic
//! regularization parameter selection.
//!
//! Direct Rust port and extension of Wan, Saccoccio, Chen, Ciucci (Electrochimica Acta 184, 2015, 483-499):
//! - Gaussian Radial Basis Function (RBF) collocation at `tau_m = 1 / f_m` (`coeff = 0.5`, FWHM mode)
//! - Exact convolution integrals `A_re`, `A_im` with Toeplitz fast path on log-uniform grids
//! - Closed-form analytical 1st-derivative penalty matrix `M_1`
//! - Non-negative Quadratic Programming (`min 0.5 x^T H x - c^T x, x >= 0`) via Lawson-Hanson active-set
//! - Joint dimensionless-scaled inductance `L >= 0` (`inductance_mode = 2`, `L-DRT`)
//! - Generalized Cross-Validation (`GCV`) via active-subspace hat-matrix trace `tr(H_active)`
//!   and 3-point Menger discrete curvature `L-curve` corner detection

use std::f64::consts::PI;
use std::path::Path;

use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};

use crate::models::SpectrumData;

/// Default Tikhonov regularization parameter matching `MatlabDrtConfig::default()` (`1e-3`).
pub const DEFAULT_DRT_LAMBDA: f64 = 1e-3;
/// Default Gaussian RBF FWHM coefficient matching `MatlabDrtConfig::default()` (`0.5`).
pub const DEFAULT_RBF_FWHM_COEFF: f64 = 0.5;
/// Number of log-uniform candidate `lambda` grid points (`10^-6 .. 10^0`) for `GCV` / `L-curve`.
const LAMBDA_GRID_LEN: usize = 25;

fn default_inductance_mode() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeDrtPeak {
    pub tau_s: f64,
    pub log10_tau: f64,
    pub characteristic_freq_hz: f64,
    pub gamma_peak_ohm: f64,
    pub area_r_ohm: f64,
    pub cpe_n_est: f64,
}

/// Diagnostic metrics for a single candidate `lambda` during `GCV` or `L-curve` auto-selection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrtLambdaCandidate {
    pub lambda: f64,
    pub residual_norm: f64,
    pub roughness_norm: f64,
    pub gcv_score: f64,
    pub effective_dof: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeDrtResult {
    pub file_label: String,
    pub lambda_used: f64,
    pub lambda_source: String, // "drttools_default" | "manual" | "gcv" | "l_curve"
    pub rs_ohm: f64,
    #[serde(default)]
    pub l_henry: f64,
    /// `1` = without inductance, `2` = joint series inductance `L-DRT`, `3` = discard `Z'' > 0`.
    #[serde(default = "default_inductance_mode")]
    pub inductance_mode: u32,
    #[serde(default)]
    pub lambda_scan: Vec<DrtLambdaCandidate>,
    #[serde(default)]
    pub selection_warning: Option<String>,
    pub tau_s: Vec<f64>,
    pub log10_tau: Vec<f64>,
    pub gamma_ohm: Vec<f64>,
    pub pred_real_ohm: Vec<f64>,
    pub pred_imag_ohm: Vec<f64>,
    pub rms_rel_residual_pct: f64,
    pub peaks: Vec<NativeDrtPeak>,
}

/// Configuration options for native DRT / L-DRT inversion and regularization selection.
#[derive(Debug, Clone)]
pub struct NativeDrtOptions {
    pub lambda_reg: Option<f64>,
    /// `"default"` | `"manual"` | `"gcv"` | `"l_curve"` (`None` follows legacy `lambda_reg` behavior).
    pub lambda_mode: Option<String>,
    pub points_per_decade: usize,
    pub high_precision: bool,
    pub fwhm_coeff: f64,
    /// `1` = without L, `2` = joint fit L (`L-DRT`), `3` = discard `Z'' > 0`.
    pub inductance_mode: u32,
}

impl Default for NativeDrtOptions {
    fn default() -> Self {
        Self {
            lambda_reg: None,
            lambda_mode: None,
            points_per_decade: 15,
            high_precision: false,
            fwhm_coeff: DEFAULT_RBF_FWHM_COEFF,
            inductance_mode: 1,
        }
    }
}

/// Compute Gaussian-RBF DRT matching legacy signature (`inductance_mode = 1`).
pub fn compute_native_drt(
    spectrum: &SpectrumData,
    lambda_reg: Option<f64>,
    tau_points_per_decade: usize,
    high_precision: bool,
) -> Result<NativeDrtResult, String> {
    compute_native_drt_configured(
        spectrum,
        &NativeDrtOptions {
            lambda_reg,
            lambda_mode: None,
            points_per_decade: tau_points_per_decade,
            high_precision,
            fwhm_coeff: DEFAULT_RBF_FWHM_COEFF,
            inductance_mode: 1,
        },
    )
}

/// Compute Gaussian-RBF DRT with explicit `fwhm_coeff` and `inductance_mode`.
pub fn compute_native_drt_with_options(
    spectrum: &SpectrumData,
    lambda_reg: Option<f64>,
    fwhm_coeff: f64,
    inductance_mode: u32,
) -> Result<NativeDrtResult, String> {
    compute_native_drt_configured(
        spectrum,
        &NativeDrtOptions {
            lambda_reg,
            lambda_mode: None,
            points_per_decade: 25,
            high_precision: false,
            fwhm_coeff,
            inductance_mode,
        },
    )
}

/// Parallel batch helper for `NativeDrtOptions` across one or more spectra.
pub fn compute_native_drt_batch(
    spectra: &[SpectrumData],
    opts: &NativeDrtOptions,
) -> Result<Vec<NativeDrtResult>, String> {
    if spectra.is_empty() {
        return Err("请先导入并选择至少一张阻抗谱图。".to_string());
    }
    if spectra.len() == 1 {
        return Ok(vec![compute_native_drt_configured(&spectra[0], opts)?]);
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(spectra.len());
    let chunk_size = spectra.len().div_ceil(workers);
    std::thread::scope(|scope| {
        let handles: Vec<_> = spectra
            .chunks(chunk_size)
            .map(|chunk| {
                scope.spawn(move || -> Result<Vec<NativeDrtResult>, String> {
                    let mut part = Vec::with_capacity(chunk.len());
                    for sp in chunk {
                        part.push(compute_native_drt_configured(sp, opts)?);
                    }
                    Ok(part)
                })
            })
            .collect();
        let mut out = Vec::with_capacity(spectra.len());
        for handle in handles {
            let part = handle
                .join()
                .map_err(|_| "原生 DRT 并行线程执行异常".to_string())??;
            out.extend(part);
        }
        Ok(out)
    })
}

/// Full configurable Gaussian-RBF DRT / L-DRT solver with optional `GCV` and `L-curve` selection.
pub fn compute_native_drt_configured(
    spectrum: &SpectrumData,
    opts: &NativeDrtOptions,
) -> Result<NativeDrtResult, String> {
    let ind_mode = match opts.inductance_mode {
        0 | 1 => 1,
        2 => 2,
        3 => 3,
        other => {
            return Err(format!(
                "不支持的电感处理模式: {other}（支持：1=无电感, 2=L-DRT联合拟合电感, 3=剔除Z''>0）"
            ));
        }
    };

    // 1. Filter valid points and sort by descending frequency
    let mut pts: Vec<(f64, f64, f64)> = Vec::with_capacity(spectrum.n_points());
    for i in 0..spectrum.n_points() {
        let f = spectrum.freq_hz[i];
        let r = spectrum.z_real_ohm[i];
        let im = spectrum.z_imag_ohm[i];
        if !f.is_finite() || !r.is_finite() || !im.is_finite() || f <= 0.0 {
            continue;
        }
        if ind_mode == 3 && im > 0.0 {
            continue;
        }
        pts.push((f, r, im));
    }

    pts.sort_by(|a, b| b.0.total_cmp(&a.0));

    let mut freq: Vec<f64> = Vec::with_capacity(pts.len());
    let mut zr: Vec<f64> = Vec::with_capacity(pts.len());
    let mut zi: Vec<f64> = Vec::with_capacity(pts.len());
    for (f, r, im) in pts {
        if let Some(&last_f) = freq.last() {
            if ((f - last_f) / last_f).abs() < 1e-12 {
                continue;
            }
        }
        freq.push(f);
        zr.push(r);
        zi.push(im);
    }

    let n = freq.len();
    if n < 6 {
        return Err("有效阻抗频点不足（少于 6 个），无法计算原生 DRT。".to_string());
    }

    // 2. Compute Gaussian RBF shape parameter epsilon
    let coeff = if opts.fwhm_coeff.is_finite() && opts.fwhm_coeff > 0.0 {
        opts.fwhm_coeff
    } else {
        DEFAULT_RBF_FWHM_COEFF
    };
    let ln_tau_coll: Vec<f64> = freq.iter().map(|&f| (1.0 / f).ln()).collect();
    let diffs: Vec<f64> = ln_tau_coll.windows(2).map(|w| w[1] - w[0]).collect();
    let mean_diff = diffs.iter().sum::<f64>() / (diffs.len() as f64);
    let max_rel_step_dev = if mean_diff.abs() > 1e-15 {
        diffs
            .iter()
            .map(|&d| ((d - mean_diff) / mean_diff).abs())
            .fold(0.0f64, f64::max)
    } else {
        f64::INFINITY
    };
    let toeplitz_trick = mean_diff > 0.0 && max_rel_step_dev < 1e-5;
    let gaussian_fwhm = 2.0 * (2.0_f64.ln()).sqrt();
    let epsilon = coeff * gaussian_fwhm / mean_diff.abs().max(1e-12);

    // 3. Assemble A_re, A_im (N x N RBF blocks) and analytical 1st-order M_1 (N x N)
    let (a_re_rbf, a_im_rbf, m1_rbf) = assemble_gaussian_rbf_matrices(&freq, epsilon, toeplitz_trick);

    // 4. Build unpenalized normal matrix G = A^T A and g_rhs = A^T b once.
    // In L-DRT (ind_mode == 2), column 0 is scaled by `omega_scale = 2*pi*f_max` so `x_0 = omega_scale * L`
    // has O(1) Ohm units matching `R_inf` and `x_rbf`, eliminating O(omega^2) ~ 1e12 ill-conditioning.
    let use_inductance = ind_mode == 2;
    let extra_cols = if use_inductance { 2 } else { 1 };
    let cols = n + extra_cols;
    let omega_scale = (2.0 * PI * freq[0]).max(1.0);

    let mut g_mat = vec![0.0f64; cols * cols];
    let mut c_qp = vec![0.0f64; cols];
    let mut row_re = vec![0.0f64; cols];
    let mut row_im = vec![0.0f64; cols];

    for r in 0..n {
        if use_inductance {
            row_re[0] = 0.0;
            row_re[1] = 1.0;
            row_im[0] = (2.0 * PI * freq[r]) / omega_scale;
            row_im[1] = 0.0;
        } else {
            row_re[0] = 1.0;
            row_im[0] = 0.0;
        }
        let base = r * n;
        for j in 0..n {
            row_re[extra_cols + j] = a_re_rbf[base + j];
            row_im[extra_cols + j] = a_im_rbf[base + j];
        }
        let br = zr[r];
        let bi = zi[r];
        for i in 0..cols {
            let rri = row_re[i];
            let rii = row_im[i];
            c_qp[i] += 2.0 * (rri * br + rii * bi);
            let g_off = i * cols;
            for j in i..cols {
                g_mat[g_off + j] += rri * row_re[j] + rii * row_im[j];
            }
        }
    }
    for i in 0..cols {
        for j in 0..i {
            g_mat[i * cols + j] = g_mat[j * cols + i];
        }
    }

    let solve_for_lambda = |lam: f64| -> Vec<f64> {
        let mut h = vec![0.0f64; cols * cols];
        for idx in 0..cols * cols {
            h[idx] = 2.0 * g_mat[idx];
        }
        for i in 0..n {
            let hi_off = (extra_cols + i) * cols;
            let mi_off = i * n;
            for j in 0..n {
                h[hi_off + extra_cols + j] += 2.0 * lam * m1_rbf[mi_off + j];
            }
        }
        for i in 0..cols {
            h[i * cols + i] += 1e-13;
        }
        nnls_lawson_hanson(&h, &c_qp, cols)
    };

    let mode_norm = opts
        .lambda_mode
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let (lambda_used, lambda_source, sol, lambda_scan, selection_warning) = match mode_norm.as_deref() {
        None => match opts.lambda_reg {
            Some(v) if v.is_finite() && v > 0.0 => {
                (v, "manual".to_string(), solve_for_lambda(v), Vec::new(), None)
            }
            Some(v) => {
                return Err(format!(
                    "正则化系数 λ ({v}) 无效，必须为大于 0 的有限正数"
                ));
            }
            None => (
                DEFAULT_DRT_LAMBDA,
                "drttools_default".to_string(),
                solve_for_lambda(DEFAULT_DRT_LAMBDA),
                Vec::new(),
                None,
            ),
        },
        Some("default") | Some("drttools_default") => (
            DEFAULT_DRT_LAMBDA,
            "drttools_default".to_string(),
            solve_for_lambda(DEFAULT_DRT_LAMBDA),
            Vec::new(),
            None,
        ),
        Some("manual") => match opts.lambda_reg {
            Some(v) if v.is_finite() && v > 0.0 => {
                (v, "manual".to_string(), solve_for_lambda(v), Vec::new(), None)
            }
            Some(v) => {
                return Err(format!(
                    "手动正则化系数 λ ({v}) 无效，必须为大于 0 的有限正数"
                ));
            }
            None => return Err("手动正则化模式必须提供大于 0 的 λ 参数".to_string()),
        },
        Some(auto_key @ ("gcv" | "l_curve" | "l-curve" | "lcurve")) => {
            let is_gcv = auto_key == "gcv";
            let m_obs = (2 * n) as f64;
            let mut scan = Vec::with_capacity(LAMBDA_GRID_LEN);
            let mut sols = Vec::with_capacity(LAMBDA_GRID_LEN);

            for k in 0..LAMBDA_GRID_LEN {
                let log10_lam = -6.0 + 6.0 * (k as f64) / ((LAMBDA_GRID_LEN - 1) as f64);
                let lam = 10f64.powf(log10_lam);
                let cand_sol = solve_for_lambda(lam);

                // Collocation residual norm ||r(lam)||_2
                let (l_sc, rs_c, x_c) = if use_inductance {
                    (cand_sol[0], cand_sol[1], &cand_sol[2..])
                } else {
                    (0.0, cand_sol[0], &cand_sol[1..])
                };
                let mut rss = 0.0f64;
                for r in 0..n {
                    let mut re = rs_c;
                    let mut im = if use_inductance {
                        ((2.0 * PI * freq[r]) / omega_scale) * l_sc
                    } else {
                        0.0
                    };
                    let base = r * n;
                    for m in 0..n {
                        re += a_re_rbf[base + m] * x_c[m];
                        im += a_im_rbf[base + m] * x_c[m];
                    }
                    let dr = re - zr[r];
                    let di = im - zi[r];
                    rss += dr * dr + di * di;
                }

                // Exact continuous 1st-derivative roughness norm ||L_reg * gamma||_2 = sqrt(x^T M_1 x)
                let mut q_reg = 0.0f64;
                for i in 0..n {
                    let xi = x_c[i];
                    if xi != 0.0 {
                        let mi_off = i * n;
                        for j in 0..n {
                            q_reg += xi * m1_rbf[mi_off + j] * x_c[j];
                        }
                    }
                }
                let roughness_norm = q_reg.max(0.0).sqrt();

                // Active-subspace hat-matrix trace tr(H_active) = tr((G_act + lam * M_act)^(-1) G_act)
                let eff_dof = compute_active_effective_dof(
                    &cand_sol,
                    &g_mat,
                    &m1_rbf,
                    cols,
                    extra_cols,
                    lam,
                    m_obs,
                );
                let denom = (m_obs - eff_dof).max(1e-6);
                let gcv_score = (m_obs * rss) / (denom * denom);

                scan.push(DrtLambdaCandidate {
                    lambda: lam,
                    residual_norm: rss.sqrt(),
                    roughness_norm,
                    gcv_score,
                    effective_dof: eff_dof,
                });
                sols.push(cand_sol);
            }

            let (chosen_idx, src, warning) = if is_gcv {
                let (idx, warn) = select_gcv_candidate(&scan, m_obs);
                (idx, "gcv".to_string(), warn)
            } else {
                let (idx, lc_src, warn) = select_l_curve_candidate(&scan, m_obs);
                (idx, lc_src.to_string(), warn)
            };
            let chosen_lam = scan[chosen_idx].lambda;
            let chosen_sol = sols.swap_remove(chosen_idx);
            (chosen_lam, src, chosen_sol, scan, warning)
        }
        Some(other) => {
            return Err(format!(
                "不支持的正则化选参模式: '{other}'（支持：default, manual, gcv, l_curve）"
            ));
        }
    };

    let (l_henry, rs_ohm, x_rbf) = if use_inductance {
        (sol[0] / omega_scale, sol[1], &sol[2..])
    } else {
        (0.0, sol[0], &sol[1..])
    };

    // 5. Evaluate smooth continuous gamma(ln tau) on extended fine grid driven by points_per_decade
    let log10_tau_min = freq
        .iter()
        .map(|&f| (1.0 / f).log10())
        .fold(f64::INFINITY, f64::min)
        - 0.5;
    let log10_tau_max = freq
        .iter()
        .map(|&f| (1.0 / f).log10())
        .fold(f64::NEG_INFINITY, f64::max)
        + 0.5;
    let decades = (log10_tau_max - log10_tau_min).max(1.0);
    let base_ppd = opts.points_per_decade.clamp(10, 80);
    let eff_ppd = if opts.high_precision {
        (base_ppd * 2).min(160)
    } else {
        base_ppd
    };
    let n_fine = ((decades * (eff_ppd as f64)).round() as usize + 1).clamp(80, 2400);

    let mut log10_tau = Vec::with_capacity(n_fine);
    let mut tau_s = Vec::with_capacity(n_fine);
    let mut gamma_ohm = Vec::with_capacity(n_fine);
    for k in 0..n_fine {
        let lt = log10_tau_min
            + (log10_tau_max - log10_tau_min) * (k as f64) / ((n_fine - 1).max(1) as f64);
        let t = 10f64.powf(lt);
        let y = t.ln();
        let mut g_val = 0.0;
        for (m, &y0) in ln_tau_coll.iter().enumerate() {
            let xm = x_rbf[m];
            if xm > 0.0 {
                let d = epsilon * (y - y0);
                if d.abs() < 8.0 {
                    g_val += xm * (-(d * d)).exp();
                }
            }
        }
        log10_tau.push(lt);
        tau_s.push(t);
        gamma_ohm.push(g_val.max(0.0));
    }

    // 6. Predict impedance across all original spectrum frequencies
    let mut pred_real_ohm = Vec::with_capacity(spectrum.n_points());
    let mut pred_imag_ohm = Vec::with_capacity(spectrum.n_points());
    for &f in &spectrum.freq_hz {
        if !f.is_finite() || f <= 0.0 {
            pred_real_ohm.push(f64::NAN);
            pred_imag_ohm.push(f64::NAN);
            continue;
        }
        let mut re = rs_ohm;
        let mut im = if use_inductance {
            2.0 * PI * f * l_henry
        } else {
            0.0
        };
        for m in 0..n {
            let xm = x_rbf[m];
            if xm != 0.0 {
                let alpha = 2.0 * PI * f / freq[m];
                let (gi, gii) = gaussian_rbf_integrals(alpha, epsilon);
                re += xm * gi;
                im -= xm * gii;
            }
        }
        pred_real_ohm.push(re);
        pred_imag_ohm.push(im);
    }

    // 7. Compute RMS relative residual (%) on valid collocation points
    let mut sq_sum = 0.0;
    for r in 0..n {
        let mut re = rs_ohm;
        let mut im = if use_inductance {
            2.0 * PI * freq[r] * l_henry
        } else {
            0.0
        };
        let base = r * n;
        for m in 0..n {
            re += a_re_rbf[base + m] * x_rbf[m];
            im += a_im_rbf[base + m] * x_rbf[m];
        }
        let mag = zr[r].hypot(zi[r]).max(1e-6);
        let err_re = (re - zr[r]) / mag;
        let err_im = (im - zi[r]) / mag;
        sq_sum += 0.5 * (err_re * err_re + err_im * err_im);
    }
    let rms_rel_residual_pct = (sq_sum / (n as f64)).sqrt() * 100.0;

    let peaks = find_drt_peaks(&tau_s, &log10_tau, &gamma_ohm, 0.05, epsilon);

    let stem = spectrum
        .metadata
        .file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("spectrum");
    let file_label = crate::drt::label_from_stem(stem);

    Ok(NativeDrtResult {
        file_label,
        lambda_used,
        lambda_source,
        rs_ohm,
        l_henry,
        inductance_mode: ind_mode,
        lambda_scan,
        selection_warning,
        tau_s,
        log10_tau,
        gamma_ohm,
        pred_real_ohm,
        pred_imag_ohm,
        rms_rel_residual_pct,
        peaks,
    })
}

/// Compute `tr(H_active) = tr((G_act + lambda * M_act)^(-1) G_act)` over active NNLS coordinates.
fn compute_active_effective_dof(
    sol: &[f64],
    g_mat: &[f64],
    m1_rbf: &[f64],
    cols: usize,
    extra_cols: usize,
    lambda: f64,
    m_obs: f64,
) -> f64 {
    let n_rbf = cols - extra_cols;
    let act: Vec<usize> = (0..cols).filter(|&j| sol[j] > 1e-12).collect();
    let k = act.len();
    if k == 0 {
        return 0.0;
    }

    let mut p_act = vec![0.0f64; k * k];
    for (ri, &orig_r) in act.iter().enumerate() {
        for (ci, &orig_c) in act.iter().enumerate() {
            let mut val = g_mat[orig_r * cols + orig_c];
            if orig_r >= extra_cols && orig_c >= extra_cols {
                val += lambda * m1_rbf[(orig_r - extra_cols) * n_rbf + (orig_c - extra_cols)];
            }
            if ri == ci {
                // Matches `h[i * cols + i] += 1e-13` on `H = 2*G + 2*lambda*M_1`.
                val += 0.5e-13;
            }
            p_act[ri * k + ci] = val;
        }
    }

    let mut chol = p_act.clone();
    let has_chol = cholesky_factor_in_place(&mut chol, k);
    let mut trace = 0.0f64;
    let mut rhs = vec![0.0f64; k];
    let mut work = vec![0.0f64; k * k];

    for ci in 0..k {
        let orig_c = act[ci];
        for ri in 0..k {
            rhs[ri] = g_mat[act[ri] * cols + orig_c];
        }
        if has_chol {
            cholesky_solve_with_factor(&chol, &mut rhs, k);
        } else {
            work.copy_from_slice(&p_act);
            solve_flat_ge_in_place(&mut work, &mut rhs, k);
        }
        if rhs[ci].is_finite() {
            trace += rhs[ci];
        }
    }

    trace.clamp(0.0, m_obs)
}

fn select_gcv_candidate(scan: &[DrtLambdaCandidate], m_obs: f64) -> (usize, Option<String>) {
    let k_len = scan.len();
    let mut global_min = 0usize;
    for i in 1..k_len {
        if scan[i].gcv_score < scan[global_min].gcv_score {
            global_min = i;
        }
    }

    // Collect interior local minima (1 .. k_len - 1)
    let mut interior_min: Option<usize> = None;
    for i in 1..(k_len - 1) {
        let left = scan[i - 1].gcv_score;
        let cur = scan[i].gcv_score;
        let right = scan[i + 1].gcv_score;
        if cur <= left && cur <= right && (cur < left || cur < right) {
            if interior_min.map_or(true, |best| cur < scan[best].gcv_score) {
                interior_min = Some(i);
            }
        }
    }

    // Strictly select the global GCV minimizer per Golub-Heath-Wahba (never substitute a worse score).
    let chosen = global_min;
    let mut warnings = Vec::new();
    if chosen == 0 || chosen == k_len - 1 {
        if let Some(idx) = interior_min {
            warnings.push(format!(
                "全局最小 GCV 落在搜索边界端点 (λ={:.2e})，虽存在内点局部极小值 (λ={:.2e}) 但评分更高，已按 GCV 最小化准则保留全局最优并建议人工校核。",
                scan[chosen].lambda, scan[idx].lambda
            ));
        } else {
            warnings.push(format!(
                "GCV 曲线在搜索区间内最优值落在边界端点 (λ={:.2e})，建议检查噪声水平或手动核验 λ。",
                scan[chosen].lambda
            ));
        }
    }
    if scan[chosen].effective_dof >= 0.75 * m_obs {
        warnings.push(format!(
            "有效自由度接近饱和 (dof={:.1}/{:.0})，可能存在欠正则化振荡风险。",
            scan[chosen].effective_dof, m_obs
        ));
    }
    let min_g = scan[global_min].gcv_score;
    let max_g = scan.iter().fold(0.0f64, |m, c| m.max(c.gcv_score));
    if max_g > 0.0 && (max_g - min_g) / max_g < 0.05 {
        warnings.push("GCV 评分曲线较为平坦，不同 λ 下泛化误差差异极小。".to_string());
    }

    let warn_opt = if warnings.is_empty() {
        None
    } else {
        Some(warnings.join(" "))
    };
    (chosen, warn_opt)
}

fn select_l_curve_candidate(
    scan: &[DrtLambdaCandidate],
    m_obs: f64,
) -> (usize, &'static str, Option<String>) {
    let k_len = scan.len();
    let xs: Vec<f64> = scan.iter().map(|c| c.residual_norm.max(1e-30).ln()).collect();
    let ys: Vec<f64> = scan.iter().map(|c| c.roughness_norm.max(1e-30).ln()).collect();

    let mut best_idx = k_len / 2;
    let mut best_kappa = f64::NEG_INFINITY;

    for k in 1..(k_len - 1) {
        if scan[k - 1].roughness_norm <= 1e-12
            || scan[k].roughness_norm <= 1e-12
            || scan[k + 1].roughness_norm <= 1e-12
        {
            continue;
        }
        let dx1 = xs[k] - xs[k - 1];
        let dy1 = ys[k] - ys[k - 1];
        let dx2 = xs[k + 1] - xs[k];
        let dy2 = ys[k + 1] - ys[k];
        if dx1 < -1e-6 || dx2 < -1e-6 || dy1 > 1e-6 || dy2 > 1e-6 {
            continue;
        }
        let dx3 = xs[k + 1] - xs[k - 1];
        let dy3 = ys[k + 1] - ys[k - 1];
        let d1 = dx1.hypot(dy1);
        let d2 = dx2.hypot(dy2);
        let d3 = dx3.hypot(dy3);
        if d1 < 1e-6 || d2 < 1e-6 || d3 < 1e-6 {
            continue;
        }
        // Signed 3-point Menger discrete curvature on (ln||r||, ln||L*gamma||)
        let kappa = 2.0 * (dx1 * dy2 - dy1 * dx2) / (d1 * d2 * d3);
        if kappa > best_kappa {
            best_kappa = kappa;
            best_idx = k;
        }
    }

    let mut warnings = Vec::new();
    let mut source_tag = "l_curve";
    if !best_kappa.is_finite() || best_kappa <= 0.05 {
        best_idx = k_len / 2;
        source_tag = "l_curve_no_corner";
        warnings.push(format!(
            "未检测到拐点：L-curve 曲率平坦 (max κ={:.3})，已回退中间候选 λ={:.2e}，建议改用 GCV 或手动核验。",
            best_kappa.max(0.0),
            scan[best_idx].lambda
        ));
    } else if best_idx == 1 || best_idx == k_len - 2 {
        warnings.push(format!(
            "L-curve 最大曲率拐点紧邻搜索区间边界 (λ={:.2e})，建议核验边界外候选值。",
            scan[best_idx].lambda
        ));
    }
    if scan[best_idx].effective_dof >= 0.75 * m_obs {
        warnings.push(format!(
            "L-curve 选定参数的有效自由度接近饱和 (dof={:.1}/{:.0})，建议警惕过拟合。",
            scan[best_idx].effective_dof, m_obs
        ));
    }

    let warn_opt = if warnings.is_empty() {
        None
    } else {
        Some(warnings.join(" "))
    };
    (best_idx, source_tag, warn_opt)
}

#[inline]
fn gaussian_rbf_integrals(alpha: f64, epsilon: f64) -> (f64, f64) {
    const N_HALF: i32 = 65;
    const H: f64 = 0.1;
    let ln_alpha = alpha.ln();
    let inv_eps = 1.0 / epsilon;
    let mut sum_re = 0.0;
    let mut sum_im = 0.0;

    for k in -N_HALF..=N_HALF {
        let u = (k as f64) * H;
        let w = (-(u * u)).exp();
        let t = ln_alpha + u * inv_eps;
        let k_re = if t >= 0.0 {
            let e = (-2.0 * t).exp();
            e / (1.0 + e)
        } else {
            1.0 / (1.0 + (2.0 * t).exp())
        };
        let k_im = if t.abs() > 35.0 { 0.0 } else { 0.5 / t.cosh() };
        sum_re += k_re * w;
        sum_im += k_im * w;
    }

    let scale = H * inv_eps;
    (sum_re * scale, sum_im * scale)
}

#[inline]
fn gaussian_inner_prod_1(freq_n: f64, freq_m: f64, epsilon: f64) -> f64 {
    let a = epsilon * (freq_n / freq_m).ln();
    let a2 = a * a;
    if a2 > 120.0 {
        return 0.0;
    }
    -epsilon * (-1.0 + a2) * (-0.5 * a2).exp() * (PI * 0.5).sqrt()
}

fn assemble_gaussian_rbf_matrices(
    freq: &[f64],
    epsilon: f64,
    toeplitz_trick: bool,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = freq.len();
    let mut a_re = vec![0.0f64; n * n];
    let mut a_im = vec![0.0f64; n * n];
    let mut m1 = vec![0.0f64; n * n];

    if toeplitz_trick {
        let mut col_re = vec![0.0f64; n];
        let mut row_re = vec![0.0f64; n];
        let mut col_im = vec![0.0f64; n];
        let mut row_im = vec![0.0f64; n];
        let mut col_m1 = vec![0.0f64; n];
        let mut row_m1 = vec![0.0f64; n];

        for i in 0..n {
            let (gi, gii) = gaussian_rbf_integrals(2.0 * PI * freq[i] / freq[0], epsilon);
            col_re[i] = gi;
            col_im[i] = -gii;
            col_m1[i] = gaussian_inner_prod_1(freq[i], freq[0], epsilon);
        }
        for j in 0..n {
            let (gi, gii) = gaussian_rbf_integrals(2.0 * PI * freq[0] / freq[j], epsilon);
            row_re[j] = gi;
            row_im[j] = -gii;
            row_m1[j] = gaussian_inner_prod_1(freq[0], freq[j], epsilon);
        }

        for i in 0..n {
            let off = i * n;
            for j in 0..n {
                if i >= j {
                    let d = i - j;
                    a_re[off + j] = col_re[d];
                    a_im[off + j] = col_im[d];
                    m1[off + j] = col_m1[d];
                } else {
                    let d = j - i;
                    a_re[off + j] = row_re[d];
                    a_im[off + j] = row_im[d];
                    m1[off + j] = row_m1[d];
                }
            }
        }
    } else {
        for i in 0..n {
            let off = i * n;
            for j in 0..n {
                let (gi, gii) = gaussian_rbf_integrals(2.0 * PI * freq[i] / freq[j], epsilon);
                a_re[off + j] = gi;
                a_im[off + j] = -gii;
                m1[off + j] = gaussian_inner_prod_1(freq[i], freq[j], epsilon);
            }
        }
    }

    (a_re, a_im, m1)
}

/// Exact Lawson-Hanson (1974) Active-Set Non-Negative QP solver (`min 0.5 x^T H x - c^T x, x >= 0`).
fn nnls_lawson_hanson(h: &[f64], c: &[f64], cols: usize) -> Vec<f64> {
    let mut x = vec![0.0f64; cols];
    let mut passive = vec![false; cols];
    let mut skipped = vec![false; cols];
    let max_iter = cols * 4 + 80;
    let c_inf = c.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    let tol = 1e-11 * c_inf.max(1.0);

    let mut p_indices = Vec::with_capacity(cols);
    let mut sub_h = Vec::with_capacity(cols * cols);
    let mut sub_z = Vec::with_capacity(cols);
    let mut s = vec![0.0f64; cols];

    for _outer in 0..max_iter {
        let mut best_idx = None;
        let mut best_w = tol;
        for i in 0..cols {
            if !passive[i] && !skipped[i] {
                let row_off = i * cols;
                let mut hx = 0.0;
                for j in 0..cols {
                    let xj = x[j];
                    if xj != 0.0 {
                        hx += h[row_off + j] * xj;
                    }
                }
                let wi = c[i] - hx;
                if wi > best_w {
                    best_w = wi;
                    best_idx = Some(i);
                }
            }
        }

        let Some(enter) = best_idx else {
            break;
        };
        passive[enter] = true;

        for _inner in 0..max_iter {
            p_indices.clear();
            for i in 0..cols {
                if passive[i] {
                    p_indices.push(i);
                }
            }
            let kp = p_indices.len();
            if kp == 0 {
                break;
            }

            sub_h.clear();
            sub_h.resize(kp * kp, 0.0);
            sub_z.clear();
            for (ri, &orig_r) in p_indices.iter().enumerate() {
                sub_z.push(c[orig_r]);
                let h_row = orig_r * cols;
                let sub_row = ri * kp;
                for (ci, &orig_c) in p_indices.iter().enumerate() {
                    sub_h[sub_row + ci] = h[h_row + orig_c];
                }
            }

            if !solve_spd_cholesky_in_place(&mut sub_h, &mut sub_z, kp) {
                for (ri, &orig_r) in p_indices.iter().enumerate() {
                    sub_z[ri] = c[orig_r];
                    let h_row = orig_r * cols;
                    let sub_row = ri * kp;
                    for (ci, &orig_c) in p_indices.iter().enumerate() {
                        sub_h[sub_row + ci] = h[h_row + orig_c];
                    }
                }
                solve_flat_ge_in_place(&mut sub_h, &mut sub_z, kp);
            }

            s.fill(0.0);
            let mut min_passive_s = f64::INFINITY;
            for (ri, &orig_r) in p_indices.iter().enumerate() {
                let val = if sub_z[ri].is_finite() { sub_z[ri] } else { 0.0 };
                s[orig_r] = val;
                if val < min_passive_s {
                    min_passive_s = val;
                }
            }

            if min_passive_s > 0.0 {
                x.copy_from_slice(&s);
                skipped.fill(false);
                break;
            }

            if s[enter] <= 0.0 && x[enter] == 0.0 {
                passive[enter] = false;
                skipped[enter] = true;
                break;
            }

            let mut alpha = 1.0f64;
            for &idx in &p_indices {
                if s[idx] <= 0.0 {
                    let denom = (x[idx] - s[idx]).max(1e-30);
                    let ratio = x[idx] / denom;
                    if ratio < alpha {
                        alpha = ratio;
                    }
                }
            }

            if alpha <= 0.0 {
                passive[enter] = false;
                skipped[enter] = true;
                break;
            }

            skipped.fill(false);
            for i in 0..cols {
                if passive[i] {
                    x[i] += alpha * (s[i] - x[i]);
                    if x[i] <= 1e-14 {
                        x[i] = 0.0;
                        passive[i] = false;
                    }
                } else {
                    x[i] = 0.0;
                }
            }
        }
    }

    x
}

fn cholesky_factor_in_place(a: &mut [f64], n: usize) -> bool {
    for i in 0..n {
        let i_off = i * n;
        for j in 0..=i {
            let j_off = j * n;
            let mut sum = a[i_off + j];
            for k in 0..j {
                sum -= a[i_off + k] * a[j_off + k];
            }
            if i == j {
                if !sum.is_finite() || sum <= 1e-26 {
                    return false;
                }
                a[i_off + i] = sum.sqrt();
            } else {
                a[i_off + j] = sum / a[j_off + j];
            }
        }
    }
    true
}

fn cholesky_solve_with_factor(l_mat: &[f64], b: &mut [f64], n: usize) {
    for i in 0..n {
        let i_off = i * n;
        let mut sum = b[i];
        for k in 0..i {
            sum -= l_mat[i_off + k] * b[k];
        }
        b[i] = sum / l_mat[i_off + i];
    }
    for i in (0..n).rev() {
        let mut sum = b[i];
        for k in (i + 1)..n {
            sum -= l_mat[k * n + i] * b[k];
        }
        b[i] = sum / l_mat[i * n + i];
    }
}

fn solve_spd_cholesky_in_place(a: &mut [f64], b: &mut [f64], n: usize) -> bool {
    if !cholesky_factor_in_place(a, n) {
        return false;
    }
    cholesky_solve_with_factor(a, b, n);
    true
}

fn solve_flat_ge_in_place(a: &mut [f64], b: &mut [f64], n: usize) {
    for col in 0..n {
        let mut max_row = col;
        let mut max_val = a[col * n + col].abs();
        for row in (col + 1)..n {
            let v = a[row * n + col].abs();
            if v > max_val {
                max_val = v;
                max_row = row;
            }
        }
        if max_row != col {
            for k in col..n {
                a.swap(col * n + k, max_row * n + k);
            }
            b.swap(col, max_row);
        }
        let pivot = a[col * n + col];
        if pivot.abs() < 1e-30 {
            continue;
        }
        for row in (col + 1)..n {
            let factor = a[row * n + col] / pivot;
            if factor == 0.0 {
                continue;
            }
            for k in col..n {
                a[row * n + k] -= factor * a[col * n + k];
            }
            b[row] -= factor * b[col];
        }
    }
    for i in (0..n).rev() {
        let diag = a[i * n + i];
        if diag.abs() < 1e-30 {
            b[i] = 0.0;
            continue;
        }
        let mut sum = b[i];
        for j in (i + 1)..n {
            sum -= a[i * n + j] * b[j];
        }
        b[i] = sum / diag;
    }
}

fn find_drt_peaks(
    tau: &[f64],
    log10_tau: &[f64],
    gamma: &[f64],
    min_prominence_pct: f64,
    epsilon: f64,
) -> Vec<NativeDrtPeak> {
    if gamma.len() < 5 {
        return Vec::new();
    }
    let interior_end = ((gamma.len() as f64 * 0.85) as usize).max(3).min(gamma.len());
    let ref_max = gamma[..interior_end]
        .iter()
        .copied()
        .fold(0.0f64, f64::max)
        .max(gamma.iter().copied().fold(0.0f64, f64::max) * 1e-4);
    if ref_max <= 0.0 {
        return Vec::new();
    }
    let min_prom = ref_max * min_prominence_pct;

    let mut peak_indices = Vec::new();
    for i in 1..gamma.len() - 1 {
        if gamma[i] > gamma[i - 1] && gamma[i] >= gamma[i + 1] {
            let mut left_min = gamma[i];
            for j in (0..i).rev() {
                if gamma[j] > gamma[i] {
                    break;
                }
                left_min = left_min.min(gamma[j]);
            }
            let mut right_min = gamma[i];
            for j in (i + 1)..gamma.len() {
                if gamma[j] > gamma[i] {
                    break;
                }
                right_min = right_min.min(gamma[j]);
            }
            if gamma[i] - left_min.max(right_min) >= min_prom {
                peak_indices.push(i);
            }
        }
    }

    if peak_indices.is_empty() {
        return Vec::new();
    }

    let mut valleys = vec![0usize];
    for i in 1..gamma.len() - 1 {
        if gamma[i] <= gamma[i - 1] && gamma[i] <= gamma[i + 1] {
            valleys.push(i);
        }
    }
    valleys.push(gamma.len() - 1);
    valleys.sort_unstable();
    valleys.dedup();

    let mut peaks = Vec::new();
    for p_idx in peak_indices {
        let left_idx = valleys.iter().copied().filter(|&v| v < p_idx).last().unwrap_or(0);
        let right_idx = valleys
            .iter()
            .copied()
            .find(|&v| v > p_idx)
            .unwrap_or(gamma.len() - 1);

        let mut area = 0.0;
        for k in left_idx..right_idx {
            let d_ln = tau[k + 1].ln() - tau[k].ln();
            area += 0.5 * (gamma[k] + gamma[k + 1]) * d_ln;
        }

        let half_h = 0.5 * gamma[p_idx];
        let mut left_x = log10_tau[left_idx];
        let mut left_crossed = false;
        for k in (left_idx..p_idx).rev() {
            if gamma[k] <= half_h && gamma[k + 1] >= half_h {
                let frac = (half_h - gamma[k]) / (gamma[k + 1] - gamma[k]).max(1e-15);
                left_x = log10_tau[k] + frac * (log10_tau[k + 1] - log10_tau[k]);
                left_crossed = true;
                break;
            }
        }
        let mut right_x = log10_tau[right_idx];
        let mut right_crossed = false;
        for k in p_idx..right_idx {
            if gamma[k] >= half_h && gamma[k + 1] <= half_h {
                let frac = (gamma[k] - half_h) / (gamma[k] - gamma[k + 1]).max(1e-15);
                right_x = log10_tau[k] + frac * (log10_tau[k + 1] - log10_tau[k]);
                right_crossed = true;
                break;
            }
        }
        let peak_lt = log10_tau[p_idx];
        let raw_fwhm_decades = match (left_crossed, right_crossed) {
            (true, true) => (right_x - left_x).max(0.0),
            (true, false) => (2.0 * (peak_lt - left_x)).max(right_x - left_x).max(0.0),
            (false, true) => (2.0 * (right_x - peak_lt)).max(right_x - left_x).max(0.0),
            (false, false) => (2.0 * (right_x - left_x)).max(0.0),
        };
        let w_rbf_decades = if epsilon.is_finite() && epsilon > 0.0 {
            2.0 * (2.0_f64.ln()).sqrt() / (epsilon * std::f64::consts::LN_10)
        } else {
            0.0
        };
        let eff_fwhm_decades =
            (raw_fwhm_decades * raw_fwhm_decades - w_rbf_decades * w_rbf_decades)
                .max(0.0)
                .sqrt();
        let mut cpe_n_est = solve_cpe_n_from_fwhm(eff_fwhm_decades);
        if !left_crossed && !right_crossed {
            cpe_n_est = cpe_n_est.min(0.95);
        }

        // Sub-grid quadratic vertex refinement on log10_tau
        let mut refined_lt = log10_tau[p_idx];
        let mut refined_g = gamma[p_idx];
        if p_idx > 0 && p_idx + 1 < gamma.len() {
            let g_l = gamma[p_idx - 1];
            let g_c = gamma[p_idx];
            let g_r = gamma[p_idx + 1];
            let denom = g_l - 2.0 * g_c + g_r;
            if denom < -1e-15 {
                let delta = (0.5 * (g_l - g_r) / denom).clamp(-0.5, 0.5);
                let step = log10_tau[p_idx + 1] - log10_tau[p_idx];
                refined_lt = log10_tau[p_idx] + delta * step;
                refined_g = (g_c - 0.25 * (g_l - g_r) * delta).max(g_c);
            }
        }
        let tau_val = 10f64.powf(refined_lt);

        peaks.push(NativeDrtPeak {
            tau_s: tau_val,
            log10_tau: refined_lt,
            characteristic_freq_hz: 1.0 / (2.0 * PI * tau_val),
            gamma_peak_ohm: refined_g,
            area_r_ohm: area.max(0.0),
            cpe_n_est,
        });
    }

    peaks.sort_by(|a, b| a.tau_s.total_cmp(&b.tau_s));
    peaks
}

/// Exact Cole-Cole / ZARC DRT full-width at half-maximum in `log10(tau)` decades:
/// `W_10(n) = 2 * acosh(2 + cos(pi * n)) / (n * ln(10))`, with `W_10(1) = 0`.
pub(crate) fn cole_cole_fwhm_decades(n_value: f64) -> f64 {
    let n = n_value.clamp(1e-4, 1.0);
    if n >= 1.0 - 1e-12 {
        return 0.0;
    }
    let arg = (2.0 + (PI * n).cos()).max(1.0);
    2.0 * arg.acosh() / (n * std::f64::consts::LN_10)
}

pub(crate) fn solve_cpe_n_from_fwhm(fwhm_decades: f64) -> f64 {
    if !fwhm_decades.is_finite() {
        return 0.85;
    }
    if fwhm_decades <= 0.0 {
        return 1.0;
    }
    let max_w = cole_cole_fwhm_decades(0.4);
    if fwhm_decades >= max_w {
        return 0.4;
    }
    let mut lo = 0.4f64;
    let mut hi = 1.0f64;
    for _ in 0..48 {
        let mid = 0.5 * (lo + hi);
        if cole_cole_fwhm_decades(mid) > fwhm_decades {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

pub fn export_native_drt_workbook(
    output_path: &Path,
    results: &[NativeDrtResult],
) -> Result<(), String> {
    if results.is_empty() {
        return Err("没有可导出的原生 DRT 结果。".to_string());
    }
    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let mut wb = Workbook::new();
    let header_fmt = Format::new().set_bold();

    // Sheet 1: drt_curves
    let ws_curves = wb
        .add_worksheet()
        .set_name("drt_curves")
        .map_err(|e| e.to_string())?;
    let mut col: u16 = 0;
    for res in results {
        ws_curves
            .write_string_with_format(0, col, &format!("{}_log10_tau", res.file_label), &header_fmt)
            .map_err(|e| e.to_string())?;
        ws_curves
            .write_string_with_format(0, col + 1, &format!("{}_tau_s", res.file_label), &header_fmt)
            .map_err(|e| e.to_string())?;
        ws_curves
            .write_string_with_format(
                0,
                col + 2,
                &format!("{}_gamma_ohm", res.file_label),
                &header_fmt,
            )
            .map_err(|e| e.to_string())?;

        for i in 0..res.tau_s.len() {
            let row = (i + 1) as u32;
            ws_curves
                .write_number(row, col, res.log10_tau[i])
                .map_err(|e| e.to_string())?;
            ws_curves
                .write_number(row, col + 1, res.tau_s[i])
                .map_err(|e| e.to_string())?;
            ws_curves
                .write_number(row, col + 2, res.gamma_ohm[i])
                .map_err(|e| e.to_string())?;
        }
        col += 3;
    }

    // Sheet 2: drt_peaks (includes lambda_source, inductance_mode, l_henry, selection_warning)
    let ws_peaks = wb
        .add_worksheet()
        .set_name("drt_peaks")
        .map_err(|e| e.to_string())?;
    let peak_headers = [
        "file_label",
        "lambda_used",
        "lambda_source",
        "inductance_mode",
        "l_henry",
        "rs_ohm",
        "rms_rel_residual_pct",
        "selection_warning",
        "peak_index",
        "tau_s",
        "log10_tau",
        "characteristic_freq_hz",
        "gamma_peak_ohm",
        "area_r_ohm",
        "cpe_n_est",
    ];
    for (c, h) in peak_headers.iter().enumerate() {
        ws_peaks
            .write_string_with_format(0, c as u16, *h, &header_fmt)
            .map_err(|e| e.to_string())?;
    }
    let write_common =
        |ws: &mut rust_xlsxwriter::Worksheet, row: u32, res: &NativeDrtResult| -> Result<(), String> {
            ws.write_string(row, 0, &res.file_label).map_err(|e| e.to_string())?;
            ws.write_number(row, 1, res.lambda_used).map_err(|e| e.to_string())?;
            ws.write_string(row, 2, &res.lambda_source).map_err(|e| e.to_string())?;
            ws.write_number(row, 3, res.inductance_mode as f64)
                .map_err(|e| e.to_string())?;
            ws.write_number(row, 4, res.l_henry).map_err(|e| e.to_string())?;
            ws.write_number(row, 5, res.rs_ohm).map_err(|e| e.to_string())?;
            ws.write_number(row, 6, res.rms_rel_residual_pct)
                .map_err(|e| e.to_string())?;
            ws.write_string(row, 7, res.selection_warning.as_deref().unwrap_or(""))
                .map_err(|e| e.to_string())?;
            Ok(())
        };

    let mut prow: u32 = 1;
    for res in results {
        if res.peaks.is_empty() {
            write_common(ws_peaks, prow, res)?;
            prow += 1;
        } else {
            for (idx, p) in res.peaks.iter().enumerate() {
                write_common(ws_peaks, prow, res)?;
                ws_peaks
                    .write_number(prow, 8, (idx + 1) as f64)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 9, p.tau_s)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 10, p.log10_tau)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 11, p.characteristic_freq_hz)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 12, p.gamma_peak_ohm)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 13, p.area_r_ohm)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 14, p.cpe_n_est)
                    .map_err(|e| e.to_string())?;
                prow += 1;
            }
        }
    }

    if results.iter().any(|r| !r.lambda_scan.is_empty()) {
        let ws_scan = wb
            .add_worksheet()
            .set_name("drt_lambda_scan")
            .map_err(|e| e.to_string())?;
        let scan_headers = [
            "file_label",
            "lambda",
            "residual_norm",
            "roughness_norm",
            "gcv_score",
            "effective_dof",
        ];
        for (c, h) in scan_headers.iter().enumerate() {
            ws_scan
                .write_string_with_format(0, c as u16, *h, &header_fmt)
                .map_err(|e| e.to_string())?;
        }
        let mut srow: u32 = 1;
        for res in results {
            for cand in &res.lambda_scan {
                ws_scan
                    .write_string(srow, 0, &res.file_label)
                    .map_err(|e| e.to_string())?;
                ws_scan
                    .write_number(srow, 1, cand.lambda)
                    .map_err(|e| e.to_string())?;
                ws_scan
                    .write_number(srow, 2, cand.residual_norm)
                    .map_err(|e| e.to_string())?;
                ws_scan
                    .write_number(srow, 3, cand.roughness_norm)
                    .map_err(|e| e.to_string())?;
                ws_scan
                    .write_number(srow, 4, cand.gcv_score)
                    .map_err(|e| e.to_string())?;
                ws_scan
                    .write_number(srow, 5, cand.effective_dof)
                    .map_err(|e| e.to_string())?;
                srow += 1;
            }
        }
    }

    wb.save(output_path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SpectrumMetadata;
    use std::collections::HashMap;
    use std::path::PathBuf;

    fn make_rc_spectrum(name: &str, rs: f64, arcs: &[(f64, f64)]) -> SpectrumData {
        let n = 60;
        let freq: Vec<f64> = (0..n)
            .map(|i| 10f64.powf(5.0 - i as f64 * (7.0 / (n - 1) as f64)))
            .collect();
        let mut zr = Vec::with_capacity(n);
        let mut zi = Vec::with_capacity(n);
        for &f in &freq {
            let mut re = rs;
            let mut im = 0.0;
            for &(r, tau) in arcs {
                let wt = 2.0 * PI * f * tau;
                let denom = 1.0 + wt * wt;
                re += r / denom;
                im -= r * wt / denom;
            }
            zr.push(re);
            zi.push(im);
        }
        SpectrumData {
            metadata: SpectrumMetadata {
                file_path: PathBuf::from(name),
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

    #[test]
    fn native_drt_recovers_single_rc_relaxation_time() {
        let spec = make_rc_spectrum("rc_OCV.txt", 10.0, &[(50.0, 0.01)]);
        let drt = compute_native_drt(&spec, None, 15, false).unwrap();
        assert!((drt.rs_ohm - 10.0).abs() < 0.5, "rs={}", drt.rs_ohm);
        assert!(!drt.peaks.is_empty(), "expected at least one DRT peak");
        let main_peak = drt
            .peaks
            .iter()
            .max_by(|a, b| a.area_r_ohm.total_cmp(&b.area_r_ohm))
            .unwrap();
        assert!(
            (main_peak.log10_tau - (-2.0)).abs() < 0.05,
            "peak log10_tau={}, expected ~-2.0",
            main_peak.log10_tau
        );
        assert!(
            (main_peak.area_r_ohm - 50.0).abs() < 2.5,
            "peak area R={}, expected ~50",
            main_peak.area_r_ohm
        );
    }

    #[test]
    fn native_drt_resolves_double_rc_peaks_smoothly() {
        let spec = make_rc_spectrum("double_rc.txt", 5.0, &[(20.0, 1e-4), (45.0, 2e-2)]);
        let drt = compute_native_drt(&spec, None, 15, false).unwrap();
        assert!((drt.rs_ohm - 5.0).abs() < 0.5, "rs={}", drt.rs_ohm);
        assert!(drt.peaks.len() >= 2, "expected >=2 peaks, got {:?}", drt.peaks);
        let p1 = &drt.peaks[0];
        let p2 = &drt.peaks[1];
        assert!((p1.log10_tau - (-4.0)).abs() < 0.06, "p1={:?}", p1);
        assert!((p2.log10_tau - (2e-2_f64).log10()).abs() < 0.06, "p2={:?}", p2);
        assert!((p1.area_r_ohm - 20.0).abs() < 2.0, "p1 area={}", p1.area_r_ohm);
        assert!((p2.area_r_ohm - 45.0).abs() < 3.0, "p2 area={}", p2.area_r_ohm);
    }

    #[test]
    fn native_drt_matches_matlab_drttools_on_external_spectrum() {
        let Some(eis_path_os) = std::env::var_os("ECM_TEST_EIS_BIN") else {
            return;
        };
        let eis_file = Path::new(&eis_path_os);
        if !eis_file.is_file() {
            return;
        }
        let spec = crate::parse_any_spectrum(eis_file).expect("parse external EIS bin");
        let native = compute_native_drt(&spec, Some(1e-3), 15, true).expect("native drt");

        let n_zero = native.gamma_ohm.iter().filter(|&&g| g == 0.0).count();
        let zero_frac = n_zero as f64 / native.gamma_ohm.len() as f64;
        assert!(
            zero_frac < 0.05,
            "unexpectedly high zero fraction in native DRT: {:.1}% ({}/{})",
            zero_frac * 100.0,
            n_zero,
            native.gamma_ohm.len()
        );

        let Some(matlab_exe) = crate::matlab_drt::discover_matlab_executable() else {
            return;
        };
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
        let drttools_dir = repo_root.join("matlab-DRTtools-local");
        let bridge_dir = repo_root.join("matlab_bridge");
        if !drttools_dir.is_dir() || !bridge_dir.is_dir() {
            return;
        }
        let tmp_dir = std::env::temp_dir().join("ecm_native_vs_matlab_drt_parity");
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let cfg = crate::matlab_drt::MatlabDrtConfig {
            matlab_exe: matlab_exe.to_string_lossy().to_string(),
            drttools_dir: drttools_dir.to_string_lossy().to_string(),
            matlab_bridge_dir: bridge_dir.to_string_lossy().to_string(),
            drt_type: 1,
            ..Default::default()
        };
        let mres = crate::matlab_drt::execute_matlab_drt_pipeline_with_progress(
            &cfg,
            &[spec],
            &tmp_dir,
            "logtau",
            &[-3.0, -1.0],
            |_| {},
        )
        .expect("run matlab drt");
        assert_eq!(mres.curves.len(), 1);
        let mc = &mres.curves[0];

        let mut xs = Vec::new();
        let mut ys = Vec::new();
        for (&lt, &ng) in native.log10_tau.iter().zip(native.gamma_ohm.iter()) {
            if lt < mc.log10_tau[0] || lt > *mc.log10_tau.last().unwrap() {
                continue;
            }
            let pos = mc.log10_tau.partition_point(|&v| v < lt);
            let mg = if pos == 0 {
                mc.gamma_ohm[0]
            } else if pos >= mc.log10_tau.len() {
                *mc.gamma_ohm.last().unwrap()
            } else {
                let t = (lt - mc.log10_tau[pos - 1])
                    / (mc.log10_tau[pos] - mc.log10_tau[pos - 1]).max(1e-12);
                mc.gamma_ohm[pos - 1] + t * (mc.gamma_ohm[pos] - mc.gamma_ohm[pos - 1])
            };
            xs.push(ng);
            ys.push(mg);
        }
        let mx = xs.iter().sum::<f64>() / xs.len() as f64;
        let my = ys.iter().sum::<f64>() / ys.len() as f64;
        let cov: f64 = xs.iter().zip(&ys).map(|(a, b)| (a - mx) * (b - my)).sum();
        let sx = xs.iter().map(|a| (a - mx).powi(2)).sum::<f64>().sqrt();
        let sy = ys.iter().map(|b| (b - my).powi(2)).sum::<f64>().sqrt();
        let pearson_r = cov / (sx * sy).max(1e-30);
        let _ = std::fs::remove_dir_all(&tmp_dir);
        assert!(
            pearson_r > 0.99,
            "Native Gaussian-RBF DRT vs MATLAB DRTtools Pearson r = {pearson_r:.5} (expected > 0.99)"
        );
    }

    #[test]
    fn gcv_retains_global_boundary_minimizer_and_flat_l_curve_reports_no_corner() {
        // Synthetic GCV scan [1.0, 4.0, 2.0, 3.0]: boundary index 0 is global minimum (1.0),
        // while interior index 2 is a worse local minimum (2.0). Must select index 0 + warning.
        let scan = vec![
            DrtLambdaCandidate { lambda: 1e-6, residual_norm: 0.10, roughness_norm: 10.0, gcv_score: 1.0, effective_dof: 6.0 },
            DrtLambdaCandidate { lambda: 1e-4, residual_norm: 0.20, roughness_norm: 5.0, gcv_score: 4.0, effective_dof: 4.0 },
            DrtLambdaCandidate { lambda: 1e-2, residual_norm: 0.30, roughness_norm: 2.0, gcv_score: 2.0, effective_dof: 2.0 },
            DrtLambdaCandidate { lambda: 1.0, residual_norm: 0.50, roughness_norm: 1.0, gcv_score: 3.0, effective_dof: 1.0 },
        ];
        let (chosen_idx, warn) = select_gcv_candidate(&scan, 40.0);
        assert_eq!(chosen_idx, 0, "GCV must retain global minimizer at boundary index 0");
        assert!(warn.as_deref().unwrap_or("").contains("全局最小 GCV 落在搜索边界端点"));

        // Flat collinear L-curve (kappa = 0 everywhere) must emit source "l_curve_no_corner" + "未检测到拐点"
        let flat_scan: Vec<DrtLambdaCandidate> = (0..7)
            .map(|k| DrtLambdaCandidate {
                lambda: 10f64.powi(k - 6),
                residual_norm: (k as f64 + 1.0).exp(),
                roughness_norm: (-(k as f64 + 1.0)).exp(),
                gcv_score: 1.0,
                effective_dof: 2.0,
            })
            .collect();
        let (_lc_idx, lc_src, lc_warn) = select_l_curve_candidate(&flat_scan, 40.0);
        assert_eq!(lc_src, "l_curve_no_corner");
        assert!(lc_warn.as_deref().unwrap_or("").contains("未检测到拐点"));
    }
}
