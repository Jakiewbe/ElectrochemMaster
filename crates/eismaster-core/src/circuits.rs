use num_complex::Complex64;

use crate::models::SpectrumData;

// ---------------------------------------------------------------------------
// Impedance primitives
// ---------------------------------------------------------------------------

/// Exact `(j * omega)^p` avoiding `cos(pi/2) != 0` rounding error when `p == 1.0`.
#[inline]
pub(crate) fn jw_pow(omega: f64, p: f64) -> Complex64 {
    let mag = omega.max(1e-30).powf(p);
    let comp_angle = (1.0 - p) * std::f64::consts::FRAC_PI_2;
    Complex64::new(mag * comp_angle.sin(), mag * comp_angle.cos())
}

/// CPE (Constant Phase Element) impedance: `Z_CPE = 1 / (T * (j*omega)^P)`.
pub fn z_cpe(omega: f64, t: f64, p: f64) -> Complex64 {
    Complex64::new(1.0, 0.0) / (t.max(1e-30) * jw_pow(omega, p))
}

/// Warburg open (finite-length reflective/blocking Warburg) impedance.
///
/// `Z_Wo = Wo_R / (x * tanh(x))` where `x = (j*omega*Wo_T)^Wo_P`.
///
/// Handles numerical edge cases:
/// - `|x| < 1e-2` (including `< 1e-8`): Bernoulli Laurent expansion avoids catastrophic cancellation
/// - `|Re(x)| > 50`: asymptotic `tanh(x) ≈ sign(Re(x))` prevents `cosh`/`sinh` overflow
pub fn z_warburg_open(omega: f64, wo_r: f64, wo_t: f64, wo_p: f64) -> Complex64 {
    let x = jw_pow(omega.max(1e-30) * wo_t.max(1e-30), wo_p);
    let abs_x = x.norm();
    let r_c = Complex64::new(wo_r, 0.0);

    if abs_x < 1e-2 {
        let x2 = x * x;
        if x2.norm() < 1e-30 {
            return Complex64::new(wo_r / 3.0, -1e30);
        }
        let x4 = x2 * x2;
        return r_c / x2 + r_c / 3.0 - r_c * x2 / 45.0 + r_c * x4 * (2.0 / 945.0);
    }

    let tanh_x = if x.re.abs() > 50.0 {
        Complex64::new(x.re.signum(), 0.0)
    } else {
        x.tanh()
    };
    let denom = x * tanh_x;
    if denom.norm() < 1e-30 {
        Complex64::new(wo_r / 3.0, -1e30)
    } else {
        r_c / denom
    }
}

/// Warburg short (finite-length transmissive/shorted Warburg) impedance.
///
/// `Z_Ws = Ws_R * tanh(x) / x` where `x = (j*omega*Ws_T)^Ws_P`.
pub fn z_warburg_short(omega: f64, ws_r: f64, ws_t: f64, ws_p: f64) -> Complex64 {
    let x = jw_pow(omega.max(1e-30) * ws_t.max(1e-30), ws_p);
    let abs_x = x.norm();
    let ratio = if abs_x < 1e-2 {
        let x2 = x * x;
        let x4 = x2 * x2;
        Complex64::new(1.0, 0.0) - x2 / 3.0 + x4 * (2.0 / 15.0)
    } else if x.re.abs() > 50.0 {
        Complex64::new(x.re.signum(), 0.0) / x
    } else {
        x.tanh() / x
    };
    Complex64::new(ws_r, 0.0) * ratio
}

/// Closed-end (blocking pore base) single-rail uniform porous Transmission Line Model (de Levie / Bisquert).
///
/// `gamma_l = sqrt(R_ion * Y_wall)`, `Z_tlm = R_ion / (gamma_l * tanh(gamma_l))`.
/// - For small `|gamma_l|` (including `< 1e-8`), uses exact Laurent expansion
///   `1 / Y_wall + R_ion / 3 - R_ion * gamma_l^2 / 45 + 2 * R_ion * gamma_l^4 / 945`
///   to avoid floating-point cancellation of `Re(Z) -> R_ion / 3` as `omega -> 0`.
/// - For `|gamma_l.re| > 50`, uses `tanh(gamma_l) ≈ sign(gamma_l.re)` to prevent overflow.
pub fn z_tlm_open(_omega: f64, r_ion: f64, y_wall: Complex64) -> Complex64 {
    let r_c = Complex64::new(r_ion, 0.0);
    let g2 = r_c * y_wall;
    let gamma_l = g2.sqrt();
    let abs_g = gamma_l.norm();

    if abs_g < 1e-2 {
        if y_wall.norm() < 1e-30 {
            return Complex64::new(r_ion / 3.0, -1e30);
        }
        let g4 = g2 * g2;
        return Complex64::new(1.0, 0.0) / y_wall + r_c / 3.0 - r_c * g2 / 45.0
            + r_c * g4 * (2.0 / 945.0);
    }

    let tanh_g = if gamma_l.re.abs() > 50.0 {
        Complex64::new(gamma_l.re.signum(), 0.0)
    } else {
        gamma_l.tanh()
    };
    let denom = gamma_l * tanh_g;
    if denom.norm() < 1e-30 {
        Complex64::new(r_ion / 3.0, -1e30)
    } else {
        r_c / denom
    }
}

/// Axially shorted-end single-rail uniform porous Transmission Line Model.
///
/// `gamma_l = sqrt(R_ion * Y_wall)`, `Z_tlm_short = R_ion * tanh(gamma_l) / gamma_l`.
pub fn z_tlm_short(_omega: f64, r_ion: f64, y_wall: Complex64) -> Complex64 {
    let r_c = Complex64::new(r_ion, 0.0);
    let g2 = r_c * y_wall;
    let gamma_l = g2.sqrt();
    let abs_g = gamma_l.norm();

    let ratio = if abs_g < 1e-2 {
        let g4 = g2 * g2;
        Complex64::new(1.0, 0.0) - g2 / 3.0 + g4 * (2.0 / 15.0)
    } else if gamma_l.re.abs() > 50.0 {
        Complex64::new(gamma_l.re.signum(), 0.0) / gamma_l
    } else {
        gamma_l.tanh() / gamma_l
    };
    r_c * ratio
}

// ---------------------------------------------------------------------------
// Circuit models
// ---------------------------------------------------------------------------

/// Single-arc R(QRWo) model.
///
/// Params: [R1, CPE_T, CPE_P, R2, Wo_R, Wo_T, Wo_P]
pub fn zview_single_model(freq_hz: &[f64], params: &[f64; 7]) -> Vec<Complex64> {
    let [r1, cpe_t, cpe_p, r2, wo_r, wo_t, wo_p] = *params;
    freq_hz
        .iter()
        .map(|&f| {
            let omega = 2.0 * std::f64::consts::PI * f;
            let zcpe = z_cpe(omega, cpe_t, cpe_p);
            let zwo = z_warburg_open(omega, wo_r, wo_t, wo_p);
            let z_branch = Complex64::new(r2, 0.0) + zwo;
            Complex64::new(r1, 0.0)
                + Complex64::new(1.0, 0.0)
                    / (Complex64::new(1.0, 0.0) / zcpe + Complex64::new(1.0, 0.0) / z_branch)
        })
        .collect()
}

/// Double-arc R(QR)(Q(RWo)) model.
///
/// Params: [Rs, Q1, n1, R2, Q2, n2, R3, Wo_R, Wo_T, Wo_P]
pub fn zview_double_model(freq_hz: &[f64], params: &[f64; 10]) -> Vec<Complex64> {
    let [rs, q1, n1, r2, q2, n2, r3, wo_r, wo_t, wo_p] = *params;
    freq_hz
        .iter()
        .map(|&f| {
            let omega = 2.0 * std::f64::consts::PI * f;
            let zcpe1 = z_cpe(omega, q1, n1);
            let zcpe2 = z_cpe(omega, q2, n2);
            let zwo = z_warburg_open(omega, wo_r, wo_t, wo_p);
            let one = Complex64::new(1.0, 0.0);
            let z_arc1 = one / (one / Complex64::new(r2, 0.0) + one / zcpe1);
            let z_arc2 = one / (one / zcpe2 + one / (Complex64::new(r3, 0.0) + zwo));
            Complex64::new(rs, 0.0) + z_arc1 + z_arc2
        })
        .collect()
}

/// Inductive Double-arc L-R(QR)(Q(RWo)) model for cells with high-frequency lead inductance.
///
/// Params: [L, Rs, Q1, n1, Rsei, Q2, n2, Rct, Wo_R, Wo_T, Wo_P]
pub fn zview_inductive_double_model(freq_hz: &[f64], params: &[f64; 11]) -> Vec<Complex64> {
    let [l_h, rs, q1, n1, r2, q2, n2, r3, wo_r, wo_t, wo_p] = *params;
    freq_hz
        .iter()
        .map(|&f| {
            let omega = 2.0 * std::f64::consts::PI * f;
            let z_ind = Complex64::new(0.0, omega * l_h);
            let zcpe1 = z_cpe(omega, q1, n1);
            let zcpe2 = z_cpe(omega, q2, n2);
            let zwo = z_warburg_open(omega, wo_r, wo_t, wo_p);
            let one = Complex64::new(1.0, 0.0);
            let z_arc1 = one / (one / Complex64::new(r2, 0.0) + one / zcpe1);
            let z_arc2 = one / (one / zcpe2 + one / (Complex64::new(r3, 0.0) + zwo));
            z_ind + Complex64::new(rs, 0.0) + z_arc1 + z_arc2
        })
        .collect()
}

/// Blocking-electrode / symmetric-cell R(QR)Q model.
///
/// Params: [Rs, Q1, n1, Rct, Q_blk, n_blk]
pub fn zview_blocking_model(freq_hz: &[f64], params: &[f64; 6]) -> Vec<Complex64> {
    let [rs, q1, n1, rct, q_blk, n_blk] = *params;
    freq_hz
        .iter()
        .map(|&f| {
            let omega = 2.0 * std::f64::consts::PI * f;
            let zcpe1 = z_cpe(omega, q1, n1);
            let z_blk = z_cpe(omega, q_blk, n_blk);
            let one = Complex64::new(1.0, 0.0);
            let z_arc = one / (one / Complex64::new(rct, 0.0) + one / zcpe1);
            Complex64::new(rs, 0.0) + z_arc + z_blk
        })
        .collect()
}

/// Symmetric-cell / non-faradaic blocking porous electrode closed-end TLM (de Levie).
///
/// `Y_dl = Q_dl * (j * omega)^n_dl`, `Z = Rs + Z_tlm_open(R_ion, Y_dl)`
/// Params: [Rs, R_ion, Q_dl, n_dl]
pub fn zview_tlm_blocking_model(freq_hz: &[f64], params: &[f64; 4]) -> Vec<Complex64> {
    let [rs, r_ion, q_dl, n_dl] = *params;
    freq_hz
        .iter()
        .map(|&f| {
            let omega = 2.0 * std::f64::consts::PI * f.max(1e-30);
            let y_dl = q_dl * jw_pow(omega, n_dl);
            Complex64::new(rs, 0.0) + z_tlm_open(omega, r_ion, y_dl)
        })
        .collect()
}

/// Faradaic porous electrode closed-end TLM with pore-wall charge transfer (Bisquert).
///
/// `Y_wall = 1/R_ct + Q_dl * (j * omega)^n_dl`, `Z = Rs + Z_tlm_open(R_ion, Y_wall)`
/// Params: [Rs, R_ion, R_ct, Q_dl, n_dl]
pub fn zview_tlm_faradaic_model(freq_hz: &[f64], params: &[f64; 5]) -> Vec<Complex64> {
    let [rs, r_ion, r_ct, q_dl, n_dl] = *params;
    let g_ct = 1.0 / r_ct.max(1e-30);
    freq_hz
        .iter()
        .map(|&f| {
            let omega = 2.0 * std::f64::consts::PI * f.max(1e-30);
            let y_wall = Complex64::new(g_ct, 0.0) + q_dl * jw_pow(omega, n_dl);
            Complex64::new(rs, 0.0) + z_tlm_open(omega, r_ion, y_wall)
        })
        .collect()
}

// ---------------------------------------------------------------------------
// TLM parameter bounds & physics-guided initial seeds
// ---------------------------------------------------------------------------

pub(crate) fn tlm_blocking_bounds() -> (Vec<f64>, Vec<f64>) {
    (
        vec![1e-9, 1e-9, 1e-12, 0.201],
        vec![1e6, 1e8, 1e3, 1.0],
    )
}

pub(crate) fn tlm_faradaic_bounds() -> (Vec<f64>, Vec<f64>) {
    (
        vec![1e-9, 1e-9, 1e-9, 1e-12, 0.201],
        vec![1e6, 1e8, 1e8, 1e3, 1.0],
    )
}

pub(crate) fn guess_tlm_blocking_seeds(spectrum: &SpectrumData) -> Vec<Vec<f64>> {
    let n = spectrum.n_points();
    if n == 0 {
        return vec![vec![1.0, 10.0, 1e-3, 0.9]];
    }
    let zr = &spectrum.z_real_ohm;
    let zi = &spectrum.z_imag_ohm;
    let freq = &spectrum.freq_hz;

    let rs = zr.iter().copied().fold(f64::INFINITY, f64::min).max(1e-6);
    let zr_max = zr.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let span = (zr_max - rs).max(1e-4);

    // Low-frequency point (minimum frequency)
    let mut idx_lo = 0usize;
    for i in 1..n {
        if freq[i] < freq[idx_lo] {
            idx_lo = i;
        }
    }
    let f_lo = freq[idx_lo].max(1e-5);
    let w_lo = 2.0 * std::f64::consts::PI * f_lo;
    let im_lo = (-zi[idx_lo]).max(1e-4);

    // Estimate low-frequency CPE exponent n_dl from lowest-frequency phase or log-log slope
    let mut n_est = 0.92f64;
    if n >= 5 {
        let mut pairs: Vec<(f64, f64)> = (0..n)
            .filter_map(|i| {
                if freq[i] > 0.0 && -zi[i] > 0.0 {
                    Some((freq[i], -zi[i]))
                } else {
                    None
                }
            })
            .collect();
        pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
        let k = pairs.len().min(6);
        if k >= 3 {
            let sx: f64 = pairs[..k].iter().map(|p| p.0.log10()).sum();
            let sy: f64 = pairs[..k].iter().map(|p| p.1.log10()).sum();
            let sxx: f64 = pairs[..k].iter().map(|p| p.0.log10().powi(2)).sum();
            let sxy: f64 = pairs[..k].iter().map(|p| p.0.log10() * p.1.log10()).sum();
            let kf = k as f64;
            let denom = kf * sxx - sx * sx;
            if denom.abs() > 1e-12 {
                let slope = -((kf * sxy - sx * sy) / denom);
                if slope.is_finite() {
                    n_est = slope.clamp(0.45, 1.0);
                }
            }
        }
    }

    let half_pi_n = 0.5 * std::f64::consts::PI * n_est;
    let q_est = (half_pi_n.sin() / (im_lo * w_lo.powf(n_est))).clamp(1e-10, 1e2);
    let cap_re = im_lo * half_pi_n.cos() / half_pi_n.sin().max(1e-3);
    let r_ion_est = (3.0 * (zr[idx_lo] - rs - cap_re)).max(span * 0.6).max(1e-3);

    vec![
        vec![rs, r_ion_est, q_est, n_est],
        vec![rs, (span * 3.0).max(1e-3), q_est * 0.8, 0.98],
        vec![rs, (r_ion_est * 0.5).max(1e-4), q_est * 1.4, (n_est * 0.92).max(0.35)],
        vec![rs, (r_ion_est * 2.0).max(1e-3), q_est * 0.6, (n_est * 1.05).min(1.0)],
    ]
}

pub(crate) fn guess_tlm_faradaic_seeds(spectrum: &SpectrumData) -> Vec<Vec<f64>> {
    let n = spectrum.n_points();
    if n == 0 {
        return vec![vec![1.0, 10.0, 30.0, 1e-4, 0.9]];
    }
    let zr = &spectrum.z_real_ohm;
    let zi = &spectrum.z_imag_ohm;
    let freq = &spectrum.freq_hz;

    let rs = zr.iter().copied().fold(f64::INFINITY, f64::min).max(1e-6);
    let zr_max = zr.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let span = (zr_max - rs).max(1e-4);

    let mut peak_idx = n / 2;
    let mut max_neg_im = f64::NEG_INFINITY;
    for i in 0..n {
        let neg_im = -zi[i];
        if neg_im > max_neg_im {
            max_neg_im = neg_im;
            peak_idx = i;
        }
    }
    let f_pk = freq[peak_idx].max(1e-4);
    let w_pk = 2.0 * std::f64::consts::PI * f_pk;

    let r_ct_1 = (span * 0.75).max(1e-4);
    let r_ion_1 = (span * 0.60).max(1e-4);
    let n_1 = 0.90f64;
    let q_1 = (1.0 / (r_ct_1 * w_pk.powf(n_1))).clamp(1e-11, 1e2);

    let r_ct_2 = (span * 0.90).max(1e-4);
    let r_ion_2 = (span * 0.25).max(1e-4);
    let q_2 = (1.0 / (r_ct_2 * w_pk.powf(0.95))).clamp(1e-11, 1e2);

    let r_ct_3 = (span * 0.35).max(1e-4);
    let r_ion_3 = (span * 1.60).max(1e-4);
    let q_3 = (1.0 / (r_ct_3 * w_pk.powf(0.85))).clamp(1e-11, 1e2);

    vec![
        vec![rs, r_ion_1, r_ct_1, q_1, n_1],
        vec![rs, r_ion_2, r_ct_2, q_2, 0.95],
        vec![rs, r_ion_3, r_ct_3, q_3, 0.85],
        vec![rs, span * 0.5, span * 0.5, q_1 * 1.5, 0.98],
    ]
}

// ---------------------------------------------------------------------------
// Template metadata
// ---------------------------------------------------------------------------

/// Circuit template descriptor (matches Python `CircuitTemplate`).
#[derive(Debug, Clone)]
pub struct CircuitTemplate {
    pub key: &'static str,
    pub label: &'static str,
    pub parameter_names: &'static [&'static str],
    pub primary_exports: &'static [&'static str],
}

/// All built-in circuit templates.
pub fn templates() -> &'static [CircuitTemplate] {
    &[
        CircuitTemplate {
            key: "zview_segmented_rq_rwo",
            label: "Single-arc R(QRWo)",
            parameter_names: &[
                "Rs",
                "CPE_T",
                "CPE_P",
                "Rct",
                "Wo_R",
                "Wo_T",
                "Wo_P",
                "split_freq_hz",
            ],
            primary_exports: &["Rs", "Rct"],
        },
        CircuitTemplate {
            key: "zview_double_rq_qrwo",
            label: "Double-arc R(QR)(Q(RWo))",
            parameter_names: &[
                "Rs",
                "Q1",
                "n1",
                "Rsei",
                "Q2",
                "n2",
                "Rct",
                "Wo_R",
                "Wo_T",
                "Wo_P",
                "split1_freq_hz",
                "split2_freq_hz",
            ],
            primary_exports: &["Rs", "Rsei", "Rct"],
        },
        CircuitTemplate {
            key: "zview_inductive_double_lrqqrwo",
            label: "Inductive Double L-R(QR)(Q(RWo))",
            parameter_names: &[
                "L",
                "Rs",
                "Q1",
                "n1",
                "Rsei",
                "Q2",
                "n2",
                "Rct",
                "Wo_R",
                "Wo_T",
                "Wo_P",
            ],
            primary_exports: &["L", "Rs", "Rsei", "Rct"],
        },
        CircuitTemplate {
            key: "zview_blocking_rq_q",
            label: "Blocking / Symmetric R(QR)Q",
            parameter_names: &["Rs", "Q1", "n1", "Rct", "Q_blk", "n_blk"],
            primary_exports: &["Rs", "Rct"],
        },
        CircuitTemplate {
            key: "zview_tlm_blocking",
            label: "Porous TLM Blocking (de Levie)",
            parameter_names: &["Rs", "R_ion", "Q_dl", "n_dl"],
            primary_exports: &["Rs", "R_ion"],
        },
        CircuitTemplate {
            key: "zview_tlm_faradaic",
            label: "Porous TLM Faradaic (Bisquert)",
            parameter_names: &["Rs", "R_ion", "R_ct", "Q_dl", "n_dl"],
            primary_exports: &["Rs", "R_ion", "R_ct"],
        },
    ]
}

/// Look up a template by key.
pub fn get_template(key: &str) -> Option<&'static CircuitTemplate> {
    templates().iter().find(|t| t.key == key)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpe_at_1khz() {
        let z = z_cpe(2.0 * std::f64::consts::PI * 1000.0, 1e-5, 0.9);
        assert!(z.im < 0.0);
        assert!(z.re > 0.0);
    }

    #[test]
    fn warburg_open_dc_limit() {
        let z = z_warburg_open(0.001, 10.0, 1.0, 0.5);
        assert!(z.re.is_finite());
        assert!(z.im.is_finite());
    }

    #[test]
    fn warburg_open_high_freq() {
        let z = z_warburg_open(1e6, 10.0, 1e-3, 0.5);
        assert!(z.re.is_finite());
        assert!(z.im.is_finite());
    }

    #[test]
    fn single_model_produces_correct_count() {
        let freqs = vec![1e5, 1e4, 1e3, 1e2, 1e1];
        let params = [5.0, 1e-5, 0.9, 20.0, 10.0, 1.0, 0.5];
        let z = zview_single_model(&freqs, &params);
        assert_eq!(z.len(), 5);
        for val in &z {
            assert!(val.re.is_finite());
            assert!(val.im.is_finite());
        }
    }

    #[test]
    fn single_model_dc_resistance() {
        let freqs = vec![1e-6];
        let params = [10.0, 1e-5, 0.9, 50.0, 10.0, 1.0, 0.5];
        let z = zview_single_model(&freqs, &params);
        assert!(z[0].re.is_finite());
        assert!(z[0].im.is_finite());
    }

    #[test]
    fn double_model_produces_correct_count() {
        let freqs = vec![1e5, 1e3, 1e1, 0.1];
        let params = [5.0, 1e-5, 0.9, 20.0, 1e-4, 0.85, 30.0, 10.0, 1.0, 0.5];
        let z = zview_double_model(&freqs, &params);
        assert_eq!(z.len(), 4);
        for val in &z {
            assert!(val.re.is_finite());
            assert!(val.im.is_finite());
        }
    }

    #[test]
    fn template_keys_exist() {
        assert!(get_template("zview_segmented_rq_rwo").is_some());
        assert!(get_template("zview_double_rq_qrwo").is_some());
        assert!(get_template("zview_tlm_blocking").is_some());
        assert!(get_template("zview_tlm_faradaic").is_some());
        assert!(get_template("nonexistent").is_none());
    }

    #[test]
    fn template_param_names_match_python() {
        let single = get_template("zview_segmented_rq_rwo").unwrap();
        assert_eq!(
            single.parameter_names,
            &[
                "Rs",
                "CPE_T",
                "CPE_P",
                "Rct",
                "Wo_R",
                "Wo_T",
                "Wo_P",
                "split_freq_hz"
            ]
        );
        let double = get_template("zview_double_rq_qrwo").unwrap();
        assert_eq!(
            double.parameter_names,
            &[
                "Rs",
                "Q1",
                "n1",
                "Rsei",
                "Q2",
                "n2",
                "Rct",
                "Wo_R",
                "Wo_T",
                "Wo_P",
                "split1_freq_hz",
                "split2_freq_hz"
            ]
        );
    }

    #[test]
    fn single_model_real_increases_toward_dc() {
        let freqs = vec![1e5, 1e4, 1e3, 1e2, 1e1, 1.0];
        let params = [1.0, 1e-5, 0.9, 10.0, 5.0, 1.0, 0.5];
        let z = zview_single_model(&freqs, &params);
        assert!(
            z.last().unwrap().re > z.first().unwrap().re,
            "Z_real should increase toward DC"
        );
    }

    #[test]
    fn single_model_imag_negative_for_capacitive() {
        let freqs = vec![1e3];
        let params = [1.0, 1e-5, 0.9, 10.0, 5.0, 1.0, 0.5];
        let z = zview_single_model(&freqs, &params);
        assert!(z[0].im < 0.0, "Z_imag should be negative (capacitive)");
    }
}
