use num_complex::Complex64;

use crate::circuit_expr::CompiledCircuit;
use crate::circuits::{
    zview_blocking_model, zview_double_model, zview_inductive_double_model, zview_single_model,
    zview_tlm_blocking_model, zview_tlm_faradaic_model,
};

pub(super) trait CircuitEval {
    fn eval_spectrum(&self, freq: &[f64], params: &[f64]) -> Vec<Complex64>;
}

fn copy_fixed<const N: usize>(params: &[f64]) -> [f64; N] {
    let mut out = [0.0f64; N];
    for (i, &v) in params.iter().enumerate().take(N) {
        out[i] = v;
    }
    out
}

impl CircuitEval for str {
    fn eval_spectrum(&self, freq: &[f64], params: &[f64]) -> Vec<Complex64> {
        match self {
            "zview_segmented_rq_rwo" => zview_single_model(freq, &copy_fixed::<7>(params)),
            "zview_double_rq_qrwo" => zview_double_model(freq, &copy_fixed::<10>(params)),
            "zview_inductive_double_lrqqrwo" => {
                zview_inductive_double_model(freq, &copy_fixed::<11>(params))
            }
            "zview_blocking_rq_q" => zview_blocking_model(freq, &copy_fixed::<6>(params)),
            "zview_tlm_blocking" => zview_tlm_blocking_model(freq, &copy_fixed::<4>(params)),
            "zview_tlm_faradaic" => zview_tlm_faradaic_model(freq, &copy_fixed::<5>(params)),
            _ => vec![Complex64::new(0.0, 0.0); freq.len()],
        }
    }
}

impl CircuitEval for CompiledCircuit {
    fn eval_spectrum(&self, freq: &[f64], params: &[f64]) -> Vec<Complex64> {
        self.evaluate(freq, params)
    }
}

pub(super) enum EvalTarget<'a> {
    Builtin(&'a str),
    Custom(&'a CompiledCircuit),
}

impl CircuitEval for EvalTarget<'_> {
    fn eval_spectrum(&self, freq: &[f64], params: &[f64]) -> Vec<Complex64> {
        match self {
            Self::Builtin(key) => key.eval_spectrum(freq, params),
            Self::Custom(compiled) => compiled.evaluate(freq, params),
        }
    }
}

/// Precompute inverse modulus weights `1.0 / max(|Z_exp|, floor)` once per spectrum.
pub(super) fn precompute_inv_weights(z_exp: &[Complex64]) -> Vec<f64> {
    let mut abs_z: Vec<f64> = z_exp.iter().map(|z| z.norm()).collect();
    abs_z.sort_by(|a, b| a.total_cmp(b));
    let median_z = if abs_z.is_empty() { 1.0 } else { abs_z[abs_z.len() / 2] };
    let floor = (median_z * 1e-4).max(1e-6);
    z_exp.iter().map(|z| 1.0 / z.norm().max(floor)).collect()
}

pub(super) fn compute_residuals_weighted<M: CircuitEval + ?Sized>(
    freq: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    params: &[f64],
    model: &M,
) -> Vec<f64> {
    let z_model = evaluate_model(freq, params, model);
    let n = freq.len();
    let mut residuals = Vec::with_capacity(2 * n);
    for i in 0..n {
        let inv_w = inv_weights[i];
        residuals.push((z_model[i].re - z_exp[i].re) * inv_w);
        residuals.push((z_model[i].im - z_exp[i].im) * inv_w);
    }
    residuals
}

pub(super) fn evaluate_model<M: CircuitEval + ?Sized>(
    freq: &[f64],
    params: &[f64],
    model: &M,
) -> Vec<Complex64> {
    model.eval_spectrum(freq, params)
}

pub(super) fn compute_jacobian_weighted<M: CircuitEval + ?Sized>(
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
    let mut p_pert = params.to_vec();
    for j in 0..n_par {
        let orig = params[j];
        let lo = bounds_low.get(j).copied().unwrap_or(f64::NEG_INFINITY);
        let hi = bounds_high.get(j).copied().unwrap_or(f64::INFINITY);
        let lo_scale = if lo.is_finite() { lo.abs() } else { 0.0 };
        let scale = orig.abs().max(lo_scale).max(1e-20);
        let step_mag = (scale * rel_eps).max(1e-20);
        let step = if orig + step_mag <= hi {
            step_mag
        } else if orig - step_mag >= lo {
            -step_mag
        } else {
            let span = (hi - lo).max(0.0);
            if span > 0.0 {
                if orig + 0.25 * span <= hi {
                    0.25 * span
                } else {
                    -0.25 * span
                }
            } else {
                step_mag
            }
        };
        p_pert[j] = orig + step;
        let r_pert = compute_residuals_weighted(freq, z_exp, inv_weights, &p_pert, model);
        p_pert[j] = orig;
        let inv_step = 1.0 / step;
        for i in 0..n_res {
            jac[i][j] = (r_pert[i] - residuals_at_p[i]) * inv_step;
        }
    }
    jac
}

pub(super) fn solve_linear_system(a: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
    let n = b.len();
    let mut aug = vec![vec![0.0f64; n + 1]; n];
    for i in 0..n {
        aug[i][..n].copy_from_slice(&a[i][..n]);
        aug[i][n] = b[i];
    }

    for col in 0..n {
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

pub(super) fn optimize_lm<M: CircuitEval + ?Sized>(
    freq: &[f64],
    z_exp: &[Complex64],
    inv_weights: &[f64],
    mut params: Vec<f64>,
    model: &M,
    bounds_low: &[f64],
    bounds_high: &[f64],
    max_iter: usize,
) -> (Vec<f64>, f64, usize) {
    let n_par = params.len();
    let mut damping = 1e-3f64;
    let mut residuals = compute_residuals_weighted(freq, z_exp, inv_weights, &params, model);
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
                bounds_low,
                bounds_high,
                model,
                &residuals,
            );
            n_fev += n_par;
            let n_res = jac.len();
            for j in 0..n_par {
                for k in j..n_par {
                    let s: f64 = (0..n_res).map(|i| jac[i][j] * jac[i][k]).sum();
                    jtj[j][k] = s;
                    jtj[k][j] = s;
                }
                jtr[j] = (0..n_res).map(|i| jac[i][j] * residuals[i]).sum();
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
            if damping > 1e12 { break; }
            continue;
        }

        let mut max_rel_step = 0.0f64;
        for j in 0..n_par {
            let candidate = (params[j] - delta[j]).clamp(bounds_low[j], bounds_high[j]);
            let scale_j = params[j].abs().max(bounds_low[j].abs()).max(1e-20);
            max_rel_step = max_rel_step.max((candidate - params[j]).abs() / scale_j);
            new_params[j] = candidate;
        }
        if max_rel_step == 0.0 {
            damping *= 10.0;
            if damping > 1e12 { break; }
            continue;
        }

        let new_residuals = compute_residuals_weighted(freq, z_exp, inv_weights, &new_params, model);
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
            if damping > 1e12 { break; }
        }
    }

    (params, rss, n_fev)
}
