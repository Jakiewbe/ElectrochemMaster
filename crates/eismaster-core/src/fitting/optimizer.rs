use num_complex::Complex64;

use crate::circuits::{
    zview_blocking_model, zview_double_model, zview_inductive_double_model, zview_single_model,
};

// ---------------------------------------------------------------------------
// Levenberg-Marquardt optimizer (bounded)
// ---------------------------------------------------------------------------

/// Precompute inverse modulus weights `1.0 / max(|Z_exp|, floor)` once per spectrum.
pub(super) fn precompute_inv_weights(z_exp: &[Complex64]) -> Vec<f64> {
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
pub(super) fn compute_residuals_weighted(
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
pub(super) fn evaluate_model(freq: &[f64], params: &[f64], model_key: &str) -> Vec<Complex64> {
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
pub(super) fn compute_jacobian_weighted(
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
pub(super) fn solve_linear_system(a: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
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
pub(super) fn optimize_lm(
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

