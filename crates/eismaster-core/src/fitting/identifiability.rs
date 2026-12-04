use std::collections::HashMap;

use num_complex::Complex64;

use super::optimizer::{
    compute_jacobian_weighted, compute_residuals_weighted, solve_linear_system, CircuitEval,
};

fn param_scale(param: f64, bound_low: Option<f64>) -> f64 {
    let lo = bound_low.filter(|v| v.is_finite()).map_or(0.0, f64::abs);
    param.abs().max(lo).max(1e-20)
}

/// Two-sided 95% Student-t critical value `t_{0.975, dof}` (exact table for small dof,
/// 4-term Cornish-Fisher expansion for `dof > 20`).
fn student_t_975(dof: usize) -> f64 {
    const TABLE: [f64; 20] = [
        12.706_204_736_4,
        4.302_652_729_9,
        3.182_446_305_3,
        2.776_445_105_2,
        2.570_581_835_6,
        2.446_911_851_1,
        2.364_624_251_6,
        2.306_004_135_2,
        2.262_157_162_8,
        2.228_138_852_0,
        2.200_985_160_1,
        2.178_812_829_7,
        2.160_368_656_5,
        2.144_786_687_9,
        2.131_449_545_6,
        2.119_905_299_2,
        2.109_815_577_8,
        2.100_922_040_2,
        2.093_024_054_4,
        2.085_963_447_3,
    ];
    let nu = dof.max(1);
    if nu <= 20 {
        return TABLE[nu - 1];
    }
    let z = 1.959_963_984_540_054_f64;
    let v = nu as f64;
    let z2 = z * z;
    let z3 = z2 * z;
    let z5 = z3 * z2;
    let z7 = z5 * z2;
    z + (z3 + z) / (4.0 * v)
        + (5.0 * z5 + 16.0 * z3 + 3.0 * z) / (96.0 * v * v)
        + (3.0 * z7 + 19.0 * z5 + 17.0 * z3 - 15.0 * z) / (384.0 * v * v * v)
}

fn compute_jacobian_central_weighted<M: CircuitEval + ?Sized>(
    freq: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    params: &[f64],
    bounds_low: &[f64],
    bounds_high: &[f64],
    model: &M,
    residuals_at_p: &[f64],
) -> Vec<Vec<f64>> {
    let n_res = residuals_at_p.len();
    let n_par = params.len();
    let mut jac = vec![vec![0.0; n_par]; n_res];
    let rel_eps = 1e-7;
    let mut p_work = params.to_vec();
    for j in 0..n_par {
        let orig = params[j];
        let lo = bounds_low.get(j).copied().unwrap_or(f64::NEG_INFINITY);
        let hi = bounds_high.get(j).copied().unwrap_or(f64::INFINITY);
        let step_mag = (param_scale(orig, Some(lo)) * rel_eps).max(1e-20);
        let p_hi = (orig + step_mag).min(hi);
        let p_lo = (orig - step_mag).max(lo);
        let denom = p_hi - p_lo;
        if denom <= 0.0 {
            let fallback = compute_jacobian_weighted(
                freq,
                z_exp,
                inv_weights,
                params,
                bounds_low,
                bounds_high,
                model,
                residuals_at_p,
            );
            for i in 0..n_res {
                jac[i][j] = fallback[i][j];
            }
            continue;
        }
        let r_hi = if (p_hi - orig).abs() == 0.0 {
            residuals_at_p.to_vec()
        } else {
            p_work[j] = p_hi;
            let r = compute_residuals_weighted(freq, z_exp, inv_weights, &p_work, model);
            p_work[j] = orig;
            r
        };
        let r_lo = if (p_lo - orig).abs() == 0.0 {
            residuals_at_p.to_vec()
        } else {
            p_work[j] = p_lo;
            let r = compute_residuals_weighted(freq, z_exp, inv_weights, &p_work, model);
            p_work[j] = orig;
            r
        };
        let inv_h = 1.0 / denom;
        for i in 0..n_res {
            jac[i][j] = (r_hi[i] - r_lo[i]) * inv_h;
        }
    }
    jac
}

fn check_scaled_gram_rank_deficient(jtj: &[Vec<f64>], params: &[f64], bounds_low: &[f64]) -> bool {
    let n = jtj.len();
    if n == 0 {
        return false;
    }
    let scaled_diag: Vec<f64> = (0..n)
        .map(|i| {
            let s = param_scale(params[i], bounds_low.get(i).copied());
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

/// Identify parameters that are locally insensitive or collinear (`1 - R_j^2 < 1e-6`, VIF > 1e6).
fn find_unidentifiable_params(jtj: &[Vec<f64>], params: &[f64], bounds_low: &[f64]) -> Vec<bool> {
    let n = params.len();
    let mut unident = vec![false; n];
    let scales: Vec<f64> = (0..n)
        .map(|j| {
            jtj[j][j].max(0.0).sqrt() * param_scale(params[j], bounds_low.get(j).copied())
        })
        .collect();
    let max_scale = scales.iter().copied().fold(0.0f64, f64::max);
    let mut active = Vec::new();
    for j in 0..n {
        if !scales[j].is_finite()
            || max_scale <= 0.0
            || scales[j] <= 1e-8 * max_scale
            || jtj[j][j] <= 1e-28
        {
            unident[j] = true;
        } else {
            active.push(j);
        }
    }
    let m = active.len();
    if m < 2 {
        return unident;
    }
    let mut corr = vec![vec![0.0f64; m]; m];
    for a in 0..m {
        corr[a][a] = 1.0;
        for b in (a + 1)..m {
            let ja = active[a];
            let jb = active[b];
            let r = (jtj[ja][jb] / (jtj[ja][ja] * jtj[jb][jb]).sqrt().max(1e-30)).clamp(-1.0, 1.0);
            corr[a][b] = r;
            corr[b][a] = r;
        }
    }
    for a in 0..m {
        let mut sub = vec![vec![0.0f64; m - 1]; m - 1];
        let mut rhs = vec![0.0f64; m - 1];
        let mut r_idx = 0;
        for b in 0..m {
            if b == a {
                continue;
            }
            rhs[r_idx] = corr[a][b];
            let mut c_idx = 0;
            for c in 0..m {
                if c == a {
                    continue;
                }
                sub[r_idx][c_idx] = corr[b][c] + if b == c { 1e-12 } else { 0.0 };
                c_idx += 1;
            }
            r_idx += 1;
        }
        let beta = solve_linear_system(&sub, &rhs);
        let dot_cb: f64 = rhs.iter().zip(&beta).map(|(x, y)| x * y).sum();
        let mut quad = 0.0f64;
        let mut bi = 0;
        for b in 0..m {
            if b == a {
                continue;
            }
            let mut cj = 0;
            for c in 0..m {
                if c == a {
                    continue;
                }
                quad += beta[bi] * corr[b][c] * beta[cj];
                cj += 1;
            }
            bi += 1;
        }
        let orth_res_sq = (1.0 - 2.0 * dot_cb + quad).max(0.0);
        if !orth_res_sq.is_finite() || orth_res_sq < 1e-6 {
            unident[active[a]] = true;
        }
    }
    unident
}

/// Compute local-linearization parameter uncertainties, 95% CIs (only for identifiable parameters),
/// max correlation, and per-parameter unidentifiability flags.
pub(super) fn compute_parameter_uncertainty<M: CircuitEval + ?Sized>(
    freq_masked: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    best_params: &[f64],
    bounds_low: &[f64],
    bounds_high: &[f64],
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
    let jac = compute_jacobian_central_weighted(
        freq_masked,
        z_exp,
        inv_weights,
        best_params,
        bounds_low,
        bounds_high,
        model,
        &residuals,
    );
    let n_res = jac.len();

    let mut jtj = vec![vec![0.0f64; n_par]; n_par];
    for j in 0..n_par {
        for k in j..n_par {
            let s: f64 = (0..n_res).map(|i| jac[i][j] * jac[i][k]).sum();
            jtj[j][k] = s;
            jtj[k][j] = s;
        }
    }

    let unident = find_unidentifiable_params(&jtj, best_params, bounds_low);
    let any_rank_def = unident.iter().any(|&u| u)
        || check_scaled_gram_rank_deficient(&jtj, best_params, bounds_low);
    if any_rank_def {
        rel_err_map.insert("jacobian_rank_deficient".to_string(), 1.0);
    }
    for (j, &is_u) in unident.iter().enumerate() {
        if is_u {
            rel_err_map.insert(format!("unidentifiable_{}", names[j]), 1.0);
        }
    }

    let ident_idx: Vec<usize> = (0..n_par).filter(|&j| !unident[j]).collect();
    let m_id = ident_idx.len();
    let mut max_corr: f64 = if unident.iter().any(|&u| u) && n_par >= 2 {
        1.0
    } else {
        0.0
    };
    let mut valid_corr = unident.iter().any(|&u| u) && n_par >= 2;

    if m_id > 0 {
        // Scale-invariant covariance inversion: normalize identifiable Gram submatrix by its
        // diagonal square-roots (`g_hat[a][b] = g[a][b] / (scale[a] * scale[b])`, `g_hat[a][a] == 1`)
        // so parameters spanning 15+ orders of magnitude (e.g. `R ~ 1e3 Ohm` alongside `C ~ 1e-6 F`
        // where `J_C^T J_C ~ 1e19`) never cross-contaminate one another's ridge regularization.
        let scales: Vec<f64> = (0..m_id)
            .map(|a| jtj[ident_idx[a]][ident_idx[a]].abs().max(1e-30).sqrt())
            .collect();
        let mut corr_gram = vec![vec![0.0f64; m_id]; m_id];
        for a in 0..m_id {
            for b in 0..m_id {
                corr_gram[a][b] = jtj[ident_idx[a]][ident_idx[b]] / (scales[a] * scales[b]);
            }
            corr_gram[a][a] += 1e-12;
        }

        let mut inv = vec![vec![0.0f64; m_id]; m_id];
        for col in 0..m_id {
            let mut rhs = vec![0.0f64; m_id];
            rhs[col] = 1.0;
            let sol = solve_linear_system(&corr_gram, &rhs);
            for row in 0..m_id {
                inv[row][col] = sol[row] / (scales[row] * scales[col]);
            }
        }

        let dof = n_res.saturating_sub(n_par).max(1);
        let t_crit = student_t_975(dof);
        for a in 0..m_id {
            let j = ident_idx[a];
            let var = inv[a][a] * chi2_reduced;
            if var.is_finite() && var >= 0.0 {
                let se_j = var.sqrt();
                let half = t_crit * se_j;
                ci_map.insert(
                    names[j].to_string(),
                    (best_params[j] - half, best_params[j] + half),
                );
                let denom = param_scale(best_params[j], bounds_low.get(j).copied());
                rel_err_map.insert(format!("se_pct_{}", names[j]), (se_j / denom) * 100.0);
            }
        }

        for a in 0..m_id {
            for b in (a + 1)..m_id {
                if inv[a][a] > 0.0 && inv[b][b] > 0.0 {
                    let rho = (inv[a][b] / (inv[a][a] * inv[b][b]).sqrt()).abs().min(1.0);
                    if rho.is_finite() {
                        max_corr = max_corr.max(rho);
                        valid_corr = true;
                    }
                }
            }
        }
    }

    (ci_map, if valid_corr { max_corr } else { f64::NAN }, rel_err_map)
}
