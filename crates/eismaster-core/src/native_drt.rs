//! Built-in Fast Native DRT — Gaussian RBF Tikhonov Regularization (MATLAB DRTtools "simple" parity).
//!
//! Direct Rust port of Wan, Saccoccio, Chen, Ciucci (Electrochimica Acta 184, 2015, 483-499)
//! and `matlab-DRTtools-local`:
//! - Gaussian Radial Basis Function (RBF) collocation at `tau_m = 1 / f_m` (`coeff = 0.5`, FWHM mode)
//! - Exact convolution integrals `A_re`, `A_im` with Toeplitz fast path on log-uniform grids
//! - Closed-form analytical 1st-derivative penalty matrix `M_1`
//! - Non-negative Quadratic Programming (`min 0.5 x^T H x + c^T x, x >= 0`) via Lawson–Hanson active-set
//! - Smooth continuous RBF mapping `gamma(ln tau) = sum_k x_k exp(-(eps * (ln tau - ln tau_k))^2)`
//!   on the extended fine grid `[min(log10(1/f)) - 0.5, max(log10(1/f)) + 0.5]` (10 * N points)

use std::f64::consts::PI;
use std::path::Path;

use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};

use crate::models::SpectrumData;

/// Default Tikhonov regularization parameter matching `MatlabDrtConfig::default()` (`1e-3`).
pub const DEFAULT_DRT_LAMBDA: f64 = 1e-3;
/// Default Gaussian RBF FWHM coefficient matching `MatlabDrtConfig::default()` (`0.5`).
pub const DEFAULT_RBF_FWHM_COEFF: f64 = 0.5;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeDrtPeak {
    pub tau_s: f64,
    pub log10_tau: f64,
    pub characteristic_freq_hz: f64,
    pub gamma_peak_ohm: f64,
    pub area_r_ohm: f64,
    pub cpe_n_est: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeDrtResult {
    pub file_label: String,
    pub lambda_used: f64,
    pub lambda_source: String, // "drttools_default" | "manual" | "l_curve"
    pub rs_ohm: f64,
    #[serde(default)]
    pub l_henry: f64,
    pub tau_s: Vec<f64>,
    pub log10_tau: Vec<f64>,
    pub gamma_ohm: Vec<f64>,
    pub pred_real_ohm: Vec<f64>,
    pub pred_imag_ohm: Vec<f64>,
    pub rms_rel_residual_pct: f64,
    pub peaks: Vec<NativeDrtPeak>,
}

/// Compute Gaussian-RBF DRT matching MATLAB DRTtools "simple" (1st-order derivative,
/// Combined Re-Im Data, FWHM coeff = 0.5, inductance_mode = 1).
///
/// - When `lambda_reg` is `Some(lam)` (> 0), uses `lam` (`"manual"`).
/// - When `lambda_reg` is `None`, uses MATLAB DRTtools default `1e-3` (`"drttools_default"`).
pub fn compute_native_drt(
    spectrum: &SpectrumData,
    lambda_reg: Option<f64>,
    _tau_points_per_decade: usize,
    _high_precision: bool,
) -> Result<NativeDrtResult, String> {
    compute_native_drt_with_options(spectrum, lambda_reg, DEFAULT_RBF_FWHM_COEFF, 1)
}

/// Full configurable Gaussian-RBF DRT solver (inductance_mode: 1 = without L, 2 = with L, 3 = discard Z''>0).
pub fn compute_native_drt_with_options(
    spectrum: &SpectrumData,
    lambda_reg: Option<f64>,
    fwhm_coeff: f64,
    inductance_mode: u32,
) -> Result<NativeDrtResult, String> {
    // 1. Filter valid points and sort by descending frequency (matching eismaster_batch_drt.m normalize_input_data)
    let mut pts: Vec<(f64, f64, f64)> = Vec::with_capacity(spectrum.n_points());
    for i in 0..spectrum.n_points() {
        let f = spectrum.freq_hz[i];
        let r = spectrum.z_real_ohm[i];
        let im = spectrum.z_imag_ohm[i];
        if !f.is_finite() || !r.is_finite() || !im.is_finite() || f <= 0.0 {
            continue;
        }
        if inductance_mode == 3 && im > 0.0 {
            continue;
        }
        pts.push((f, r, im));
    }

    // Sort descending in frequency (ascending in tau = 1/f)
    pts.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    // Deduplicate strictly identical frequencies to prevent zero log-spacing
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

    // 2. Compute Gaussian RBF shape parameter epsilon (compute_epsilon.m)
    let coeff = if fwhm_coeff.is_finite() && fwhm_coeff > 0.0 {
        fwhm_coeff
    } else {
        DEFAULT_RBF_FWHM_COEFF
    };
    let ln_tau_coll: Vec<f64> = freq.iter().map(|&f| (1.0 / f).ln()).collect();
    let diffs: Vec<f64> = ln_tau_coll.windows(2).map(|w| w[1] - w[0]).collect();
    let mean_diff = diffs.iter().sum::<f64>() / (diffs.len() as f64);
    let var_diff = if diffs.len() > 1 {
        diffs
            .iter()
            .map(|&d| (d - mean_diff).powi(2))
            .sum::<f64>()
            / ((diffs.len() - 1) as f64)
    } else {
        0.0
    };
    let std_diff = var_diff.sqrt();
    let toeplitz_trick = mean_diff > 0.0 && (std_diff / mean_diff) < 0.01;

    // Gaussian FWHM_coeff = 2 * sqrt(ln(2))
    let gaussian_fwhm = 2.0 * (2.0_f64.ln()).sqrt();
    let epsilon = coeff * gaussian_fwhm / mean_diff.abs().max(1e-12);

    // 3. Assemble A_re, A_im (N x N RBF blocks) and analytical 1st-order M_1 (N x N)
    let (a_re_rbf, a_im_rbf, m1_rbf) = assemble_gaussian_rbf_matrices(&freq, epsilon, toeplitz_trick);

    // 4. Build combined QP: active variables are [R_inf, x_0..x_{N-1}] (mode 1/3) or [L, R_inf, x_0..x_{N-1}] (mode 2)
    let use_inductance = inductance_mode == 2;
    let extra_cols = if use_inductance { 2 } else { 1 };
    let cols = n + extra_cols;

    let (lambda_used, lambda_source) = match lambda_reg {
        Some(lam) if lam.is_finite() && lam > 0.0 => (lam, "manual".to_string()),
        _ => (DEFAULT_DRT_LAMBDA, "drttools_default".to_string()),
    };

    // H = 2 * (A_re^T A_re + A_im^T A_im + lambda * M)
    // c = 2 * (A_re^T b_re + A_im^T b_im)   (Lawson-Hanson minimizes 0.5 x^T H x - c^T x)
    let mut h = vec![0.0f64; cols * cols];
    let mut c = vec![0.0f64; cols];

    // Row-wise accumulation of A_re^T A_re + A_im^T A_im and A_re^T b_re + A_im^T b_im
    let mut row_re = vec![0.0f64; cols];
    let mut row_im = vec![0.0f64; cols];
    for r in 0..n {
        if use_inductance {
            row_re[0] = 0.0;
            row_re[1] = 1.0;
            row_im[0] = 2.0 * PI * freq[r];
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
            c[i] += 2.0 * (rri * br + rii * bi);
            let h_off = i * cols;
            for j in i..cols {
                h[h_off + j] += 2.0 * (rri * row_re[j] + rii * row_im[j]);
            }
        }
    }

    // Add 2 * lambda * M_1 to RBF block
    for i in 0..n {
        let hi_off = (extra_cols + i) * cols;
        let mi_off = i * n;
        for j in i..n {
            h[hi_off + (extra_cols + j)] += 2.0 * lambda_used * m1_rbf[mi_off + j];
        }
    }

    // Symmetrize H and add tiny diagonal jitter for numerical stability
    for i in 0..cols {
        h[i * cols + i] += 1e-13;
        for j in 0..i {
            h[i * cols + j] = h[j * cols + i];
        }
    }

    let sol = nnls_lawson_hanson(&h, &c, cols);
    let (l_henry, rs_ohm, x_rbf) = if use_inductance {
        (sol[0], sol[1], &sol[2..])
    } else {
        (0.0, sol[0], &sol[1..])
    };

    // 5. Evaluate smooth continuous gamma(ln tau) on extended fine grid (10 * N points, DRTtools.m lines 277-280)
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
    let n_fine = (10 * n).clamp(120, 1200);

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

    // 6. Predict impedance across all original spectrum frequencies using the fitted RBF weights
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

    // 7. Compute RMS relative residual (%) on the valid collocation points using A_re * x and A_im * x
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

    let peaks = find_drt_peaks(&tau_s, &log10_tau, &gamma_ohm, 0.05);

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
        tau_s,
        log10_tau,
        gamma_ohm,
        pred_real_ohm,
        pred_imag_ohm,
        rms_rel_residual_pct,
        peaks,
    })
}

/// Evaluate both `g_i(alpha, eps)` (real kernel) and `g_ii(alpha, eps)` (positive imaginary kernel)
/// in a single pass over the super-exponentially decaying Gaussian quadrature grid.
///
/// With `u = eps * x`, `x = u / eps`, `dx = du / eps`, and `t = ln(alpha) + x`:
/// - `1 / (1 + alpha^2 exp(2x)) = 1 / (1 + exp(2t))`
/// - `alpha / (exp(-x) + alpha^2 exp(x)) = 0.5 / cosh(t)`
/// Uniform trapezoidal rule on `u in [-6.5, 6.5]` with `h = 0.1` (`131` nodes) achieves `< 1e-12`
/// accuracy for all `alpha > 0` by Euler-Maclaurin convergence on smooth Gaussian-windowed integrands.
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
        let k_im = if t.abs() > 35.0 {
            0.0
        } else {
            0.5 / t.cosh()
        };
        sum_re += k_re * w;
        sum_im += k_im * w;
    }

    let scale = H * inv_eps;
    (sum_re * scale, sum_im * scale)
}

/// Closed-form 1st-derivative inner product of Gaussian RBFs (`inner_prod_rbf_1.m`):
/// `out_IP = -eps * (-1 + a^2) * exp(-a^2 / 2) * sqrt(pi / 2)`, where `a = eps * ln(f_n / f_m)`.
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
        // Compute first column (n varies, m=0) and first row (n=0, m varies)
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

/// Exact Lawson–Hanson (1974) Active-Set Non-Negative Least Squares / QP solver
/// minimizing `0.5 x^T H x - c^T x` subject to `x >= 0`, using Cholesky SPD solves
/// with Gaussian elimination fallback and anti-cycling guards.
fn nnls_lawson_hanson(h: &[f64], c: &[f64], cols: usize) -> Vec<f64> {
    let mut x = vec![0.0f64; cols];
    let mut passive = vec![false; cols];
    let mut skipped = vec![false; cols];
    let max_iter = cols * 4 + 80;
    let tol = 1e-11;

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

/// Solve SPD system `A x = b` in-place via Cholesky `A = L L^T` (`a` is `n * n` row-major).
fn solve_spd_cholesky_in_place(a: &mut [f64], b: &mut [f64], n: usize) -> bool {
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
    for i in 0..n {
        let i_off = i * n;
        let mut sum = b[i];
        for k in 0..i {
            sum -= a[i_off + k] * b[k];
        }
        b[i] = sum / a[i_off + i];
    }
    for i in (0..n).rev() {
        let mut sum = b[i];
        for k in (i + 1)..n {
            sum -= a[k * n + i] * b[k];
        }
        b[i] = sum / a[i * n + i];
    }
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
) -> Vec<NativeDrtPeak> {
    if gamma.len() < 5 {
        return Vec::new();
    }
    // Exclude the last 15% low-frequency boundary from reference scale so a capacitive/Warburg
    // blocking tail does not swamp genuine high/mid-frequency SEI & Rct relaxation peaks.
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
            let prom = gamma[i] - left_min.max(right_min);
            if prom >= min_prom {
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
        let left_idx = valleys
            .iter()
            .copied()
            .filter(|&v| v < p_idx)
            .last()
            .unwrap_or(0);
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
        for k in (left_idx..p_idx).rev() {
            if gamma[k] <= half_h && gamma[k + 1] >= half_h {
                let frac = (half_h - gamma[k]) / (gamma[k + 1] - gamma[k]).max(1e-15);
                left_x = log10_tau[k] + frac * (log10_tau[k + 1] - log10_tau[k]);
                break;
            }
        }
        let mut right_x = log10_tau[right_idx];
        for k in p_idx..right_idx {
            if gamma[k] >= half_h && gamma[k + 1] <= half_h {
                let frac = (gamma[k] - half_h) / (gamma[k] - gamma[k + 1]).max(1e-15);
                right_x = log10_tau[k] + frac * (log10_tau[k + 1] - log10_tau[k]);
                break;
            }
        }
        let fwhm_decades = (right_x - left_x).max(1e-3);
        let cpe_n_est = solve_cpe_n_from_fwhm(fwhm_decades);

        let tau_val = tau[p_idx];
        peaks.push(NativeDrtPeak {
            tau_s: tau_val,
            log10_tau: log10_tau[p_idx],
            characteristic_freq_hz: 1.0 / (2.0 * PI * tau_val),
            gamma_peak_ohm: gamma[p_idx],
            area_r_ohm: area.max(0.0),
            cpe_n_est,
        });
    }

    peaks.sort_by(|a, b| a.tau_s.partial_cmp(&b.tau_s).unwrap());
    peaks
}

fn cole_cole_fwhm_decades(n_value: f64) -> f64 {
    let angle = PI * n_value / 2.0;
    let num = 1.0 + angle.sin();
    let den = angle.cos().max(1e-12);
    2.0 * (num / den).ln() / 10f64.ln()
}

fn solve_cpe_n_from_fwhm(fwhm_decades: f64) -> f64 {
    let mut best_n = 0.85;
    let mut best_err = f64::INFINITY;
    for i in 0..=300 {
        let n = 0.4 + 0.6 * (i as f64) / 300.0;
        let err = (cole_cole_fwhm_decades(n) - fwhm_decades).abs();
        if err < best_err {
            best_err = err;
            best_n = n;
        }
    }
    best_n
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
            .write_string_with_format(
                0,
                col + 1,
                &format!("{}_tau_s", res.file_label),
                &header_fmt,
            )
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

    // Sheet 2: drt_peaks
    let ws_peaks = wb
        .add_worksheet()
        .set_name("drt_peaks")
        .map_err(|e| e.to_string())?;
    let peak_headers = [
        "file_label",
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
        ws_peaks
            .write_string_with_format(0, c as u16, *h, &header_fmt)
            .map_err(|e| e.to_string())?;
    }
    let mut prow: u32 = 1;
    for res in results {
        if res.peaks.is_empty() {
            ws_peaks
                .write_string(prow, 0, &res.file_label)
                .map_err(|e| e.to_string())?;
            ws_peaks
                .write_number(prow, 1, res.lambda_used)
                .map_err(|e| e.to_string())?;
            ws_peaks
                .write_number(prow, 2, res.rs_ohm)
                .map_err(|e| e.to_string())?;
            ws_peaks
                .write_number(prow, 3, res.rms_rel_residual_pct)
                .map_err(|e| e.to_string())?;
            prow += 1;
        } else {
            for (idx, p) in res.peaks.iter().enumerate() {
                ws_peaks
                    .write_string(prow, 0, &res.file_label)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 1, res.lambda_used)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 2, res.rs_ohm)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 3, res.rms_rel_residual_pct)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 4, (idx + 1) as f64)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 5, p.tau_s)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 6, p.log10_tau)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 7, p.characteristic_freq_hz)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 8, p.gamma_peak_ohm)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 9, p.area_r_ohm)
                    .map_err(|e| e.to_string())?;
                ws_peaks
                    .write_number(prow, 10, p.cpe_n_est)
                    .map_err(|e| e.to_string())?;
                prow += 1;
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
        let freq: Vec<f64> = (0..n).map(|i| 10f64.powf(5.0 - i as f64 * (7.0 / (n - 1) as f64))).collect();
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
            .max_by(|a, b| a.area_r_ohm.partial_cmp(&b.area_r_ohm).unwrap())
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

        // Verify smooth non-sparse curve: exact-zero fraction inside the measured frequency window
        // must be negligible (old discrete NNLS produced 60-85% zeros).
        let n_zero = native.gamma_ohm.iter().filter(|&&g| g == 0.0).count();
        let zero_frac = n_zero as f64 / native.gamma_ohm.len() as f64;
        assert!(
            zero_frac < 0.05,
            "unexpectedly high zero fraction in native DRT: {:.1}% ({}/{})",
            zero_frac * 100.0,
            n_zero,
            native.gamma_ohm.len()
        );

        // If MATLAB + local DRTtools exist, verify direct numerical parity against MATLAB DRTtools!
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
            drt_type: 1, // output tau (= 1/freq_fine) and gamma(tau) directly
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

        // Interpolate MATLAB gamma onto native.log10_tau grid and compute Pearson r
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
}
