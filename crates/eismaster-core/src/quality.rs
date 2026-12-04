use serde::{Deserialize, Serialize};

use crate::models::SpectrumData;

// ---------------------------------------------------------------------------
// Data structures
// ---------------------------------------------------------------------------

/// A single quality issue found during assessment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QualityIssue {
    pub severity: String,
    pub message: String,
}

/// Quality assessment result for a spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QualityReport {
    pub status: String,
    pub issues: Vec<QualityIssue>,
    pub kk_status: String,
    pub kk_message: String,
    #[serde(default)]
    pub suspected_outlier_indices: Vec<usize>,
}

// ---------------------------------------------------------------------------
// Assessment
// ---------------------------------------------------------------------------

/// Assess the quality of an EIS spectrum.
///
/// Checks: point count, finite values, positive frequency, descending frequency,
/// duplicate frequencies, negative z_real, inductive start, outliers.
/// KK/Z-HIT is always "not_run" (Python-only feature).
pub fn assess_spectrum_quality(spectrum: &SpectrumData) -> QualityReport {
    let mut issues: Vec<QualityIssue> = Vec::new();
    let n = spectrum.n_points();

    if n < 8 {
        issues.push(QualityIssue {
            severity: "error".to_string(),
            message: "数据点过少，无法稳定拟合。".to_string(),
        });
    }

    let length_mismatch = spectrum.freq_hz.len() != spectrum.z_real_ohm.len()
        || spectrum.freq_hz.len() != spectrum.z_imag_ohm.len();
    if length_mismatch {
        issues.push(QualityIssue {
            severity: "error".to_string(),
            message: "阻抗谱频率、实部与虚部数组长度不一致。".to_string(),
        });
    }

    let has_non_finite = spectrum.freq_hz[..n].iter().any(|v| !v.is_finite())
        || spectrum.z_real_ohm[..n].iter().any(|v| !v.is_finite())
        || spectrum.z_imag_ohm[..n].iter().any(|v| !v.is_finite());
    if has_non_finite {
        issues.push(QualityIssue {
            severity: "error".to_string(),
            message: "谱图中存在非有限值。".to_string(),
        });
    }

    if spectrum.freq_hz[..n].iter().any(|&v| v <= 0.0) {
        issues.push(QualityIssue {
            severity: "error".to_string(),
            message: "频率必须为正值。".to_string(),
        });
    }

    if n >= 2 && spectrum.freq_hz[..n].windows(2).any(|w| w[0] <= w[1]) {
        issues.push(QualityIssue {
            severity: "warning".to_string(),
            message: "频率序列不是严格降序。".to_string(),
        });
    }

    if has_duplicate_freqs(&spectrum.freq_hz[..n]) {
        issues.push(QualityIssue {
            severity: "warning".to_string(),
            message: "检测到重复频点。".to_string(),
        });
    }

    if spectrum.z_real_ohm[..n].iter().any(|&v| v < 0.0) {
        issues.push(QualityIssue {
            severity: "warning".to_string(),
            message: "检测到负实部阻抗。".to_string(),
        });
    }

    if let Some(&first_zi) = spectrum.z_imag_ohm[..n].first() {
        if first_zi > 0.0 {
            issues.push(QualityIssue {
                severity: "info".to_string(),
                message: "高频端虚部起点高于零。".to_string(),
            });
        }
    }

    let outlier_indices = if has_non_finite {
        Vec::new()
    } else {
        detect_outlier_indices(spectrum)
    };
    if !outlier_indices.is_empty() {
        issues.push(QualityIssue {
            severity: "warning".to_string(),
            message: format!("检测到 {} 个可能异常点。", outlier_indices.len()),
        });
    }

    let status = if issues.iter().any(|i| i.severity == "error") {
        "fail"
    } else if issues.iter().any(|i| i.severity == "warning") {
        "warn"
    } else {
        "pass"
    };

    QualityReport {
        status: status.to_string(),
        issues,
        kk_status: "not_run".to_string(),
        kk_message: "KK/Z-HIT 未执行。".to_string(),
        suspected_outlier_indices: outlier_indices,
    }
}

// ---------------------------------------------------------------------------
// Outlier detection
// ---------------------------------------------------------------------------

/// Detect suspected outlier point indices using curvature/slope/log-frequency MAD voting.
pub fn detect_outlier_indices(spectrum: &SpectrumData) -> Vec<usize> {
    let n = spectrum.n_points();
    if n < 7 {
        return Vec::new();
    }
    if spectrum.freq_hz[..n].iter().any(|v| !v.is_finite())
        || spectrum.z_real_ohm[..n].iter().any(|v| !v.is_finite())
        || spectrum.z_imag_ohm[..n].iter().any(|v| !v.is_finite())
    {
        return Vec::new();
    }

    let curvature_scale = 6.0;
    let slope_scale = 6.0;
    let gradient_scale = 7.0;
    let vote_threshold = 2;

    // y = -z_imag
    let y: Vec<f64> = spectrum.z_imag_ohm[..n].iter().map(|&v| -v).collect();

    // Curvature: |y[i-1] - 2*y[i] + y[i+1]|
    let mut curv = vec![0.0; n];
    for i in 1..n - 1 {
        curv[i] = (y[i - 1] - 2.0 * y[i] + y[i + 1]).abs();
    }
    let med_c = median(&curv);
    let mad_c = scaled_mad(&curv);
    let thresh_c = med_c + curvature_scale * mad_c.max(1e-12);

    // Slope difference: |slopes[k] - slopes[k-1]|
    // Python: slopes = arctan2(dy, dx), slope_diff[1:-1] = |diff(slopes)|
    let x = &spectrum.z_real_ohm;
    let mut slopes: Vec<f64> = Vec::with_capacity(n - 1);
    for i in 0..n - 1 {
        let dx = x[i + 1] - x[i];
        let dy = y[i + 1] - y[i];
        slopes.push(dy.atan2(dx.abs().max(1e-30)));
    }
    let mut slope_diff = vec![0.0; n];
    for k in 1..n - 1 {
        if k < slopes.len() && k - 1 < slopes.len() {
            slope_diff[k] = (slopes[k] - slopes[k - 1]).abs();
        }
    }
    let med_s = median(&slope_diff);
    let mad_s = scaled_mad(&slope_diff);
    let thresh_s = med_s + slope_scale * mad_s.max(1e-12);

    // Log-frequency gradient smoothness
    // Python: log_grad = np.gradient(y, log_f), smooth_jump[1:-1] = |diff(log_grad, 2)|
    let log_f: Vec<f64> = spectrum.freq_hz[..n]
        .iter()
        .map(|&v| v.max(1e-30).log10())
        .collect();
    let mut log_grad = vec![0.0; n];
    for i in 0..n {
        if i == 0 && n >= 2 {
            log_grad[i] = (y[1] - y[0]) / (log_f[1] - log_f[0]).max(1e-30);
        } else if i == n - 1 && n >= 2 {
            log_grad[i] = (y[n - 1] - y[n - 2]) / (log_f[n - 1] - log_f[n - 2]).max(1e-30);
        } else if n >= 3 {
            log_grad[i] = (y[i + 1] - y[i - 1]) / (log_f[i + 1] - log_f[i - 1]).max(1e-30);
        }
    }
    let mut smooth_jump = vec![0.0; n];
    if n >= 3 {
        for i in 1..n - 1 {
            smooth_jump[i] = (log_grad[i + 1] - 2.0 * log_grad[i] + log_grad[i - 1]).abs();
        }
    }
    let med_g = median(&smooth_jump);
    let mad_g = scaled_mad(&smooth_jump);
    let thresh_g = med_g + gradient_scale * mad_g.max(1e-12);

    // Vote
    let mut indices = Vec::new();
    for k in 1..n - 1 {
        let mut score = 0;
        if curv[k] > thresh_c {
            score += 1;
        }
        if slope_diff[k] > thresh_s {
            score += 1;
        }
        if smooth_jump[k] > thresh_g {
            score += 1;
        }
        if score >= vote_threshold {
            indices.push(k);
        }
    }
    indices
}

/// Median of a slice.
fn median(values: &[f64]) -> f64 {
    let mut sorted: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let n = sorted.len();
    if n == 0 {
        return 0.0;
    }
    if n % 2 == 0 {
        (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0
    } else {
        sorted[n / 2]
    }
}

/// Scaled MAD: 1.4826 * median(|x - median(x)|).
fn scaled_mad(values: &[f64]) -> f64 {
    let med = median(values);
    let abs_dev: Vec<f64> = values
        .iter()
        .filter(|v| v.is_finite())
        .map(|&v| (v - med).abs())
        .collect();
    1.4826 * median(&abs_dev)
}

/// Check for duplicate frequencies (rounded to 12 decimal places).
fn has_duplicate_freqs(freq: &[f64]) -> bool {
    if freq.len() < 2 {
        return false;
    }
    let mut rounded: Vec<i64> = freq
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .map(|v| (v * 1e12).round().clamp(i64::MIN as f64, i64::MAX as f64) as i64)
        .collect();
    if rounded.len() < 2 {
        return false;
    }
    rounded.sort_unstable();
    rounded.windows(2).any(|w| w[0] == w[1])
}

// ---------------------------------------------------------------------------
// On-Demand Linear Kramers–Kronig (Lin-KK) Validity Check (Schönleber 2014)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct LinKkResult {
    pub status: String, // "pass" | "warn" | "fail"
    pub message: String,
    pub n_rc_elements: usize,
    pub mu_criterion: f64,
    pub rms_residual_pct: f64,
    pub max_residual_pct: f64,
    pub freq_hz: Vec<f64>,
    pub residual_real_pct: Vec<f64>,
    pub residual_imag_pct: Vec<f64>,
}

/// Run Schönleber's Linear Kramers–Kronig test on a spectrum.
///
/// Fits a series of Voigt RC elements + R_ohm + L_ind across logarithmically spaced
/// time constants, increasing `M` until the overfitting index `mu <= 0.85` (or `M >= n_valid`).
pub fn run_lin_kk_test(spectrum: &SpectrumData) -> Result<LinKkResult, String> {
    run_lin_kk_filtered(spectrum, None, None, None)
}

/// Run Schönleber's Linear Kramers–Kronig test with optional frequency window and point exclusions.
pub fn run_lin_kk_filtered(
    spectrum: &SpectrumData,
    f_min_hz: Option<f64>,
    f_max_hz: Option<f64>,
    excluded_indices: Option<&[usize]>,
) -> Result<LinKkResult, String> {
    let mut freq = Vec::new();
    let mut zr = Vec::new();
    let mut zi = Vec::new();
    for i in 0..spectrum.n_points() {
        if excluded_indices.map_or(false, |ex| ex.contains(&i)) {
            continue;
        }
        let f = spectrum.freq_hz[i];
        let r = spectrum.z_real_ohm[i];
        let im = spectrum.z_imag_ohm[i];
        if !f.is_finite() || !r.is_finite() || !im.is_finite() || f <= 0.0 {
            continue;
        }
        if let Some(lo) = f_min_hz {
            if lo.is_finite() && f < lo {
                continue;
            }
        }
        if let Some(hi) = f_max_hz {
            if hi.is_finite() && hi > 0.0 && f > hi {
                continue;
            }
        }
        freq.push(f);
        zr.push(r);
        zi.push(im);
    }
    let n = freq.len();
    if n < 8 {
        return Err("有效频点少于 8 个，无法执行线性 Kramers–Kronig 校验。".to_string());
    }

    let omega: Vec<f64> = freq.iter().map(|&f| 2.0 * std::f64::consts::PI * f).collect();
    if omega.iter().any(|w| !w.is_finite() || *w <= 0.0)
        || (0..n).any(|i| !zr[i].hypot(zi[i]).is_finite())
    {
        return Err("阻抗模值或角频率超出有限浮点数范围，无法执行线性 Kramers–Kronig 校验。".to_string());
    }
    let w_max = omega.iter().copied().fold(0.0f64, f64::max);
    let w_min = omega.iter().copied().fold(f64::INFINITY, f64::min);
    let tau_min = 1.0 / w_max;
    let tau_max = 1.0 / w_min;
    if !tau_min.is_finite() || !tau_max.is_finite() || tau_min <= 0.0 || tau_max <= 0.0 {
        return Err("特征弛豫时间尺度溢出，无法执行线性 Kramers–Kronig 校验。".to_string());
    }

    let max_m = n.min(48).max(4);
    let mut chosen_m = 4usize;
    let mut chosen_mu = 1.0f64;
    let mut chosen_res_re = vec![0.0; n];
    let mut chosen_res_im = vec![0.0; n];
    let mut has_valid_candidate = false;

    for m in 4..=max_m {
        let mut taus = Vec::with_capacity(m);
        let lmin = tau_min.ln();
        let lmax = tau_max.ln();
        for k in 0..m {
            let t = (lmin + (lmax - lmin) * (k as f64) / ((m - 1).max(1) as f64)).exp();
            taus.push(t);
        }

        // Columns: R_0..R_{m-1}, R_ohm, X_L(w_max*L), X_C(1/(w_min*C_ser)) -> p = m + 3
        let p = m + 3;
        let mut ata = vec![vec![0.0f64; p]; p];
        let mut atb = vec![0.0f64; p];

        for i in 0..n {
            let mag = zr[i].hypot(zi[i]).max(1e-6);
            if !mag.is_finite() {
                continue;
            }
            let w = omega[i];
            let w_norm_hi = w / w_max.max(1e-30);
            let w_norm_lo = w_min / w.max(1e-30);
            let mut row_re = vec![0.0; p];
            let mut row_im = vec![0.0; p];
            for k in 0..m {
                let wt = w * taus[k];
                let d = 1.0 + wt * wt;
                if !d.is_finite() {
                    row_re[k] = 0.0;
                    row_im[k] = (-1.0 / wt.max(1e-30)) / mag;
                } else {
                    row_re[k] = (1.0 / d) / mag;
                    row_im[k] = (-wt / d) / mag;
                }
            }
            row_re[m] = 1.0 / mag; // R_ohm
            row_im[m + 1] = w_norm_hi / mag; // j * (omega / omega_max) * X_L
            row_im[m + 2] = -w_norm_lo / mag; // -j * (omega_min / omega) * X_C

            let b_re = zr[i] / mag;
            let b_im = zi[i] / mag;

            for c1 in 0..p {
                atb[c1] += row_re[c1] * b_re + row_im[c1] * b_im;
                for c2 in c1..p {
                    ata[c1][c2] += row_re[c1] * row_re[c2] + row_im[c1] * row_im[c2];
                }
            }
        }
        if ata.iter().any(|r| r.iter().any(|v| !v.is_finite()))
            || atb.iter().any(|v| !v.is_finite())
        {
            continue;
        }
        for c1 in 0..p {
            for c2 in 0..c1 {
                ata[c1][c2] = ata[c2][c1];
            }
            ata[c1][c1] += 1e-11;
        }

        let coeffs = solve_symmetric_ridge(&ata, &atb);
        if coeffs.iter().any(|v| !v.is_finite()) {
            continue;
        }

        let mut pos_sum = 0.0f64;
        let mut neg_sum = 0.0f64;
        for &rk in &coeffs[..m] {
            if rk >= 0.0 {
                pos_sum += rk;
            } else {
                neg_sum += rk.abs();
            }
        }
        let mu = if pos_sum > 1e-15 {
            1.0 - (neg_sum / pos_sum)
        } else {
            0.0
        };

        let mut res_re = Vec::with_capacity(n);
        let mut res_im = Vec::with_capacity(n);
        for i in 0..n {
            let mag = zr[i].hypot(zi[i]).max(1e-6);
            let w = omega[i];
            let w_norm_hi = w / w_max.max(1e-30);
            let w_norm_lo = w_min / w.max(1e-30);
            let mut fit_re = coeffs[m];
            let mut fit_im = w_norm_hi * coeffs[m + 1] - w_norm_lo * coeffs[m + 2];
            for k in 0..m {
                let wt = w * taus[k];
                let d = 1.0 + wt * wt;
                if !d.is_finite() {
                    fit_im += -coeffs[k] / wt.max(1e-30);
                } else {
                    fit_re += coeffs[k] / d;
                    fit_im += -coeffs[k] * wt / d;
                }
            }
            res_re.push(((zr[i] - fit_re) / mag) * 100.0);
            res_im.push(((zi[i] - fit_im) / mag) * 100.0);
        }
        if res_re.iter().any(|v| !v.is_finite()) || res_im.iter().any(|v| !v.is_finite()) {
            continue;
        }

        has_valid_candidate = true;
        chosen_m = m;
        chosen_mu = mu;
        chosen_res_re = res_re;
        chosen_res_im = res_im;

        if mu <= 0.85 {
            break;
        }
    }

    if !has_valid_candidate {
        return Err("线性 Kramers–Kronig 法方程求解数值溢出，无法得到有效残差评估。".to_string());
    }

    let mut sq = 0.0f64;
    let mut max_r = 0.0f64;
    for i in 0..n {
        let r1 = chosen_res_re[i].abs();
        let r2 = chosen_res_im[i].abs();
        max_r = max_r.max(r1).max(r2);
        sq += 0.5 * (r1 * r1 + r2 * r2);
    }
    let rms_pct = (sq / (n as f64)).sqrt();

    let (status, message) = if rms_pct <= 1.0 && max_r <= 3.0 {
        (
            "pass".to_string(),
            format!(
                "Lin-KK 通过：RMS 残差 {:.2}%（M={}，μ={:.2}），数据满足线性与因果稳态假设。",
                rms_pct, chosen_m, chosen_mu
            ),
        )
    } else if rms_pct <= 2.5 {
        (
            "warn".to_string(),
            format!(
                "Lin-KK 边缘警告：RMS 残差 {:.2}%，最大残差 {:.2}%（M={}，μ={:.2}），低频或高频可能存在轻微漂移。",
                rms_pct, max_r, chosen_m, chosen_mu
            ),
        )
    } else {
        (
            "fail".to_string(),
            format!(
                "Lin-KK 未通过：RMS 残差 {:.2}%，最大残差 {:.2}%（M={}），谱图可能存在非稳态漂移或强噪声。",
                rms_pct, max_r, chosen_m
            ),
        )
    };

    Ok(LinKkResult {
        status,
        message,
        n_rc_elements: chosen_m,
        mu_criterion: chosen_mu,
        rms_residual_pct: rms_pct,
        max_residual_pct: max_r,
        freq_hz: freq,
        residual_real_pct: chosen_res_re,
        residual_imag_pct: chosen_res_im,
    })
}

fn solve_symmetric_ridge(a: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
    let n = b.len();
    let mut aug = vec![vec![0.0; n + 1]; n];
    for i in 0..n {
        for j in 0..n {
            aug[i][j] = a[i][j];
        }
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
        for j in col..=n {
            aug[col][j] /= pivot;
        }
        for row in 0..n {
            if row == col {
                continue;
            }
            let factor = aug[row][col];
            if factor == 0.0 {
                continue;
            }
            for j in col..=n {
                aug[row][j] -= factor * aug[col][j];
            }
        }
    }
    (0..n).map(|i| aug[i][n]).collect()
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
                file_path: PathBuf::from("test.txt"),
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

    fn good_spectrum() -> SpectrumData {
        make_spectrum(
            vec![1e5, 1e4, 1e3, 1e2, 1e1, 1.0, 0.1, 0.01],
            vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![-0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        )
    }

    #[test]
    fn good_spectrum_passes() {
        let report = assess_spectrum_quality(&good_spectrum());
        assert_eq!(report.status, "pass");
        assert!(report.issues.is_empty());
    }

    #[test]
    fn too_few_points_is_error() {
        let spec = make_spectrum(
            vec![1e5, 1e4, 1e3],
            vec![5.0, 6.0, 8.0],
            vec![-0.5, -2.0, -5.0],
        );
        let report = assess_spectrum_quality(&spec);
        assert_eq!(report.status, "fail");
        assert!(report
            .issues
            .iter()
            .any(|i| i.severity == "error" && i.message.contains("数据点过少")));
    }

    #[test]
    fn non_finite_values_is_error() {
        let spec = make_spectrum(
            vec![1e5, 1e4, f64::NAN, 1e2, 1e1, 1.0, 0.1, 0.01],
            vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![-0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        );
        let report = assess_spectrum_quality(&spec);
        assert_eq!(report.status, "fail");
        assert!(report
            .issues
            .iter()
            .any(|i| i.severity == "error" && i.message.contains("非有限值")));
    }

    #[test]
    fn non_positive_freq_is_error() {
        let spec = make_spectrum(
            vec![1e5, 0.0, 1e3, 1e2, 1e1, 1.0, 0.1, 0.01],
            vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![-0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        );
        let report = assess_spectrum_quality(&spec);
        assert_eq!(report.status, "fail");
        assert!(report
            .issues
            .iter()
            .any(|i| i.severity == "error" && i.message.contains("频率必须为正值")));
    }

    #[test]
    fn non_descending_freq_is_warning() {
        let spec = make_spectrum(
            vec![1e3, 1e4, 1e2, 1e1, 1.0, 0.1, 0.01, 0.001],
            vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![-0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        );
        let report = assess_spectrum_quality(&spec);
        assert_eq!(report.status, "warn");
        assert!(report
            .issues
            .iter()
            .any(|i| i.severity == "warning" && i.message.contains("降序")));
    }

    #[test]
    fn duplicate_freq_is_warning() {
        let spec = make_spectrum(
            vec![1e5, 1e4, 1e4, 1e2, 1e1, 1.0, 0.1, 0.01],
            vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![-0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        );
        let report = assess_spectrum_quality(&spec);
        assert!(report
            .issues
            .iter()
            .any(|i| i.severity == "warning" && i.message.contains("重复频点")));
    }

    #[test]
    fn negative_z_real_is_warning() {
        let spec = make_spectrum(
            vec![1e5, 1e4, 1e3, 1e2, 1e1, 1.0, 0.1, 0.01],
            vec![5.0, 6.0, -1.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![-0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        );
        let report = assess_spectrum_quality(&spec);
        assert!(report
            .issues
            .iter()
            .any(|i| i.severity == "warning" && i.message.contains("负实部")));
    }

    #[test]
    fn inductive_start_is_info() {
        let spec = make_spectrum(
            vec![1e5, 1e4, 1e3, 1e2, 1e1, 1.0, 0.1, 0.01],
            vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
            vec![0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
        );
        let report = assess_spectrum_quality(&spec);
        assert!(report
            .issues
            .iter()
            .any(|i| i.severity == "info" && i.message.contains("虚部起点")));
    }

    #[test]
    fn kk_is_always_not_run() {
        let report = assess_spectrum_quality(&good_spectrum());
        assert_eq!(report.kk_status, "not_run");
    }

    #[test]
    fn median_odd_length() {
        assert_eq!(median(&[3.0, 1.0, 2.0]), 2.0);
    }

    #[test]
    fn median_even_length() {
        assert_eq!(median(&[1.0, 2.0, 3.0, 4.0]), 2.5);
    }

    #[test]
    fn scaled_mad_zero_for_constant() {
        let v = vec![5.0, 5.0, 5.0, 5.0, 5.0];
        assert_eq!(scaled_mad(&v), 0.0);
    }

    #[test]
    fn suspected_outlier_indices_pinpoints_spike() {
        let mut spec = good_spectrum();
        spec.z_real_ohm[4] = 88.0;
        spec.z_imag_ohm[4] = -95.0;
        let report = assess_spectrum_quality(&spec);
        assert!(report.suspected_outlier_indices.contains(&4));
        assert!(report
            .issues
            .iter()
            .any(|i| i.message.contains("可能异常点")));
    }
}
