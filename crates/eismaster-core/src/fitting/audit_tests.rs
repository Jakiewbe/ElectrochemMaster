use std::collections::HashMap;
use std::f64::consts::PI;
use std::path::{Path, PathBuf};

use super::models::{double_bounds, inductive_double_bounds, single_bounds};
use super::*;
use crate::cc::{merge_cc_segments, parse_cc_bin_bytes};
use crate::chi_txt::parse_chi_txt_str;
use crate::circuit_expr::CompiledCircuit;
use crate::circuits::zview_tlm_faradaic_model;
use crate::drt::{parse_drt_file, DrtCurve};
use crate::drt_export::{
    integrate_native_region_area, logtau_regions, write_drt_workbook, LineXAxis,
};
use crate::matlab_drt::{run_matlab_process_with_timeout, MatlabDrtConfig};
use crate::models::{SpectrumData, SpectrumMetadata};
use crate::native_drt::{
    cole_cole_fwhm_decades, compute_native_drt, solve_cpe_n_from_fwhm,
};
use crate::quality::{assess_spectrum_quality, run_lin_kk_test};
use crate::segmentation::detect_segments;

fn make_spec(name: &str, freq: Vec<f64>, zr: Vec<f64>, zi: Vec<f64>) -> SpectrumData {
    let n = freq.len().min(zr.len()).min(zi.len());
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
fn b1_biologic_mpt_preserves_mohm_vs_megaohm_and_unicode_omega() {
    let mega_mpt = [
        "EC-Lab ASCII FILE",
        "freq/kHz\tRe(Z)/MOhm\t-Im(Z)/MOhm\t|Z|/GOhm",
        "1.5\t2.5\t0.75\t0.00261",
    ]
    .join("\n");
    let sp_mega = parse_chi_txt_str(Path::new("sse_pellet.mpt"), &mega_mpt).unwrap();
    assert!((sp_mega.freq_hz[0] - 1500.0).abs() < 1e-6);
    assert!((sp_mega.z_real_ohm[0] - 2.5e6).abs() < 1.0);
    assert!((sp_mega.z_imag_ohm[0] - (-0.75e6)).abs() < 1.0);
    assert!((sp_mega.z_mod_ohm[0] - 2.61e6).abs() < 1.0);

    let milli_unicode = [
        "EC-Lab ASCII FILE",
        "freq/Hz\tRe(Z)/mΩ\t-Im(Z)/mΩ",
        "1000\t12.0\t3.5",
    ]
    .join("\n");
    let sp_milli = parse_chi_txt_str(Path::new("cell_mohm.mpt"), &milli_unicode).unwrap();
    assert!((sp_milli.z_real_ohm[0] - 0.012).abs() < 1e-9);
    assert!((sp_milli.z_imag_ohm[0] - (-0.0035)).abs() < 1e-9);

    let mega_unicode = [
        "EC-Lab ASCII FILE",
        "freq/Hz\tRe(Z)/MΩ\tIm(Z)/kΩ",
        "100\t1.2\t-45.0",
    ]
    .join("\n");
    let sp_mu = parse_chi_txt_str(Path::new("coating.mpt"), &mega_unicode).unwrap();
    assert!((sp_mu.z_real_ohm[0] - 1.2e6).abs() < 1.0);
    assert!((sp_mu.z_imag_ohm[0] - (-45_000.0)).abs() < 1e-3);
}

#[test]
fn b2_tabular_1_header_csv_negates_minus_z_imag_and_scales_units() {
    // 1-header ZView/Origin style with `-Z'' (kOhm)` and `Frequency (kHz)`
    let mut lines = vec!["Frequency (kHz), Z' (kOhm), -Z'' (kOhm)".to_string()];
    for i in 0..25 {
        let f_hz = 10f64.powf(5.0 - i as f64 * 0.25);
        let w = 2.0 * PI * f_hz;
        let r0 = 100.0;
        let r1 = 2000.0;
        let c1 = 1e-6;
        let d = 1.0 + (w * r1 * c1).powi(2);
        let zr_kohm = (r0 + r1 / d) / 1e3;
        let neg_zi_kohm = ((w * r1 * r1 * c1) / d) / 1e3; // positive `-Z''`!
        lines.push(format!("{:.8e}, {:.8e}, {:.8e}", f_hz / 1e3, zr_kohm, neg_zi_kohm));
    }
    let csv_text = lines.join("\n");
    let sp = parse_chi_txt_str(Path::new("zview_export.csv"), &csv_text).unwrap();
    assert_eq!(sp.n_points(), 25);
    assert!(sp.z_imag_ohm.iter().all(|&zi| zi < 0.0), "all capacitive Z'' must be negative");
    assert!((sp.freq_hz[0] - 1e5).abs() < 1e-3);
    let (mask, _) = preprocess_mask(&sp);
    assert_eq!(mask.iter().filter(|&&m| m).count(), 25, "capacitive points must not be stripped");

    let fit = fit_spectrum(&sp, "custom:R0 + (R1 || C1)");
    assert_eq!(fit.status, "ok", "fit failed: {}", fit.message);
    assert!((fit.parameters["R1"] - 2000.0).abs() < 20.0);

    // Headerless 3-column raw numeric behavior remains unchanged
    let raw_txt = "1000 15.0 -4.5\n100 25.0 -8.0\n";
    let sp_raw = parse_chi_txt_str(Path::new("raw.txt"), raw_txt).unwrap();
    assert!((sp_raw.z_imag_ohm[0] - (-4.5)).abs() < 1e-9);
}

#[test]
fn b3_cnls_jacobian_and_uncertainty_accurate_for_sub_picofarad_elements() {
    // Bulk pellet dielectric capacitance C1 = 1.0e-12 F (1 pF, 4 orders below legacy 1e-8 floor)
    let r0 = 50.0;
    let r1 = 5.0e4;
    let c1 = 1.0e-12;
    let freq: Vec<f64> = (0..35).map(|i| 10f64.powf(7.5 - i as f64 * 0.15)).collect();
    let mut zr = Vec::with_capacity(freq.len());
    let mut zi = Vec::with_capacity(freq.len());
    for (idx, &f) in freq.iter().enumerate() {
        let w = 2.0 * PI * f;
        let d = 1.0 + (w * r1 * c1).powi(2);
        let tiny_noise = if idx % 2 == 0 { 1e-3 } else { -1e-3 };
        zr.push(r0 + r1 / d + tiny_noise);
        zi.push(-(w * r1 * r1 * c1) / d - tiny_noise);
    }
    let sp = make_spec("pellet_1pf.txt", freq, zr, zi);
    let out = fit_spectrum(&sp, "custom:R0 + (R1 || C1)");
    assert_eq!(out.status, "ok", "1 pF fit should succeed cleanly: {}", out.message);
    let c1_hat = out.parameters["C1"];
    assert!(
        ((c1_hat - c1) / c1).abs() < 0.02,
        "expected C1 ~ 1e-12 F, got {c1_hat:.4e}"
    );
    assert!(
        !out.statistics.contains_key("jacobian_rank_deficient"),
        "identifiable 1 pF capacitor must not be flagged rank-deficient"
    );
    let (ci_lo, ci_hi) = out.confidence_intervals["C1"];
    assert!(ci_hi > ci_lo && (ci_hi - ci_lo) < 0.1 * c1);
}

#[test]
fn b4_cole_cole_fwhm_exact_formula_and_zarc_cpe_n_recovery() {
    assert_eq!(cole_cole_fwhm_decades(1.0), 0.0);
    let w_08 = cole_cole_fwhm_decades(0.8);
    let exact_08 = 2.0 * (2.0 + (0.8 * PI).cos()).acosh() / (0.8 * std::f64::consts::LN_10);
    assert!((w_08 - exact_08).abs() < 1e-12);
    assert!((w_08 - 0.6608).abs() < 5e-4);

    for &n_true in &[0.45, 0.60, 0.75, 0.85, 0.95, 0.99] {
        let w = cole_cole_fwhm_decades(n_true);
        let n_rec = solve_cpe_n_from_fwhm(w);
        assert!(
            (n_rec - n_true).abs() < 1e-6,
            "n_true={n_true}, w={w}, n_rec={n_rec}"
        );
    }

    // Ideal Debye RC (n = 1.0) vs depressed ZARC (n = 0.70)
    let make_zarc = |n_exp: f64| -> SpectrumData {
        let freq: Vec<f64> = (0..61).map(|i| 10f64.powf(5.0 - i as f64 * 0.1)).collect();
        let r = 50.0f64;
        let tau0 = 0.01f64;
        let mut zr = Vec::new();
        let mut zi = Vec::new();
        for &f in &freq {
            let x = crate::circuits::jw_pow(2.0 * PI * f, n_exp) * tau0.powf(n_exp);
            let z = 10.0 + r / (1.0 + x);
            zr.push(z.re);
            zi.push(z.im);
        }
        make_spec("zarc.txt", freq, zr, zi)
    };
    let drt_debye = compute_native_drt(&make_zarc(1.0), Some(1e-4), 20, false).unwrap();
    let drt_depressed = compute_native_drt(&make_zarc(0.70), Some(1e-4), 20, false).unwrap();
    let n_debye = drt_debye.peaks[0].cpe_n_est;
    let n_dep = drt_depressed.peaks[0].cpe_n_est;
    assert!(n_debye > 0.90, "Debye RC peak should estimate n > 0.90, got {n_debye}");
    assert!(n_dep < n_debye - 0.10 && (0.60..=0.82).contains(&n_dep), "ZARC(0.70) got {n_dep}");
}

#[test]
fn b5_default_matlab_drt_type_is_1_and_drt_parser_converts_g_density() {
    assert_eq!(MatlabDrtConfig::default().drt_type, 1);

    let dir = std::env::temp_dir().join("ecm_test_b5_drt_g");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    // True peak at tau_0 = 0.01 s (`f_0 = 1 / (2*pi*0.01) = 15.9154943 Hz`), gamma = 10 Ohm
    let taus = [0.001f64, 0.01, 0.1];
    let gammas = [1.0f64, 10.0, 2.0];

    let p_tau_gamma = dir.join("case1_DRT.txt");
    let mut s1 = String::from("L\t0\nR\t5\ntau\tgamma(tau)\n");
    for (&t, &g) in taus.iter().zip(&gammas) {
        s1.push_str(&format!("{t:.8e}\t{g:.8e}\n"));
    }
    std::fs::write(&p_tau_gamma, s1).unwrap();

    let p_freq_gamma = dir.join("case2_DRT.txt");
    let mut s2 = String::from("L\t0\nR\t5\nfreq\tgamma(freq)\n");
    for (&t, &g) in taus.iter().zip(&gammas) {
        let f_hz = 1.0 / (2.0 * PI * t);
        s2.push_str(&format!("{f_hz:.8e}\t{g:.8e}\n"));
    }
    std::fs::write(&p_freq_gamma, s2).unwrap();

    let p_tau_g = dir.join("case3_DRT.txt");
    let mut s3 = String::from("L\t0\nR\t5\ntau\tg(tau)\n");
    for (&t, &g) in taus.iter().zip(&gammas) {
        s3.push_str(&format!("{t:.8e}\t{:.8e}\n", g / t));
    }
    std::fs::write(&p_tau_g, s3).unwrap();

    let p_freq_g = dir.join("case4_DRT.txt");
    let mut s4 = String::from("L\t0\nR\t5\nfreq\tMAP g\n");
    for (&t, &g) in taus.iter().zip(&gammas) {
        let f_hz = 1.0 / (2.0 * PI * t);
        s4.push_str(&format!("{f_hz:.8e}\t{:.8e}\n", g / t));
    }
    std::fs::write(&p_freq_g, s4).unwrap();

    let c1 = parse_drt_file(&p_tau_gamma, "C1".into()).unwrap();
    let c2 = parse_drt_file(&p_freq_gamma, "C2".into()).unwrap();
    let c3 = parse_drt_file(&p_tau_g, "C3".into()).unwrap();
    let c4 = parse_drt_file(&p_freq_g, "C4".into()).unwrap();

    let a1: f64 = c1.area_dln_tau.iter().sum();
    for c in [&c2, &c3, &c4] {
        assert!((c.logtau[1] - (-2.0)).abs() < 1e-6);
        assert!((c.gamma_tau[1] - 10.0).abs() < 1e-5);
        let area: f64 = c.area_dln_tau.iter().sum();
        assert!((area - a1).abs() < 1e-5, "area={area} vs {a1}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn b6_drt_workbook_quant_area_invariant_to_reference_grid_density() {
    let build_gaussian_curve = |label: &str, step_dec: f64| -> DrtCurve {
        let n = ((4.0 / step_dec).round() as usize) + 1;
        let mut logtau = Vec::with_capacity(n);
        let mut tau_s = Vec::with_capacity(n);
        let mut gamma_tau = Vec::with_capacity(n);
        let mut area_dln_tau = Vec::with_capacity(n);
        for i in 0..n {
            let lt = -4.0 + (i as f64) * step_dec;
            let g = 15.0 * (-0.5 * ((lt - (-2.0)) / 0.35).powi(2)).exp();
            logtau.push(lt);
            tau_s.push(10f64.powf(lt));
            gamma_tau.push(g);
            area_dln_tau.push(g * step_dec * std::f64::consts::LN_10);
        }
        DrtCurve {
            label: label.to_string(),
            logtau,
            tau_s,
            gamma_tau,
            area_dln_tau,
        }
    };

    let dense = build_gaussian_curve("Dense", 0.02); // 201 pts
    let coarse = build_gaussian_curve("Coarse", 0.10); // 41 pts (5x coarser!)
    let expected_area: f64 = dense.area_dln_tau.iter().sum();

    let dir = std::env::temp_dir().join("ecm_test_b6_drt_xlsx");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let xlsx_path = dir.join("drt_matrix.xlsx");
    write_drt_workbook(&xlsx_path, &[dense.clone(), coarse.clone()], LineXAxis::Tau, &[-2.5, -1.5])
        .unwrap();
    assert!(xlsx_path.is_file());

    let regions = logtau_regions(&[-2.5, -1.5]);
    let dense_total = integrate_native_region_area(&dense, f64::NEG_INFINITY, f64::INFINITY);
    let coarse_total = integrate_native_region_area(&coarse, f64::NEG_INFINITY, f64::INFINITY);
    assert!((dense_total - expected_area).abs() < 0.05);
    assert!(
        (coarse_total - dense_total).abs() / dense_total < 0.01,
        "coarse total_area ({coarse_total}) must match dense ({dense_total}) without 5x grid-density inflation"
    );
    let coarse_regions: Vec<f64> = regions
        .iter()
        .map(|(_, lo, hi)| integrate_native_region_area(&coarse, *lo, *hi))
        .collect();
    let region_sum: f64 = coarse_regions.iter().sum();
    assert!((region_sum - coarse_total).abs() < 1e-9);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn b7_lin_kk_passes_ideal_blocking_capacitor_and_guards_all_negative_or_overflow() {
    // Ideal causal blocking electrode: Z(w) = 2 - j / (w * 1e-3) over 0.01..1e4 Hz
    let freq: Vec<f64> = (0..31).map(|i| 10f64.powf(4.0 - i as f64 * 0.2)).collect();
    let zr = vec![2.0; freq.len()];
    let zi: Vec<f64> = freq.iter().map(|&f| -1.0 / (2.0 * PI * f * 1e-3)).collect();
    let sp_blk = make_spec("blocking_rc.txt", freq.clone(), zr, zi);
    let kk = run_lin_kk_test(&sp_blk).expect("Lin-KK should succeed on blocking cell");
    assert_eq!(kk.status, "pass", "expected pass, got {} ({})", kk.status, kk.message);
    assert!(kk.rms_residual_pct < 0.05, "rms={}", kk.rms_residual_pct);

    // Non-passive all-negative Voigt resistance Z(w) = -50 / (1 + j*w*0.01) -> mu must be 0.0, not 1.0
    let mut zr_neg = Vec::new();
    let mut zi_neg = Vec::new();
    for &f in &freq {
        let wt = 2.0 * PI * f * 0.01;
        let d = 1.0 + wt * wt;
        zr_neg.push(-50.0 / d);
        zi_neg.push(50.0 * wt / d);
    }
    let kk_neg = run_lin_kk_test(&make_spec("neg_rc.txt", freq, zr_neg, zi_neg)).unwrap();
    assert!(kk_neg.mu_criterion <= 0.0, "mu={}", kk_neg.mu_criterion);

    // Overflowing impedance magnitudes (`hypot -> Inf`) or angular frequencies (`2*pi*f -> Inf`)
    // must return Err rather than silently returning 0% RMS `"pass"`!
    let huge_f: Vec<f64> = (0..10).map(|i| 10f64.powi(10 + i)).collect();
    let huge_z = vec![1.5e308; 10];
    let res_overflow = run_lin_kk_test(&make_spec("overflow.txt", huge_f, huge_z.clone(), huge_z));
    assert!(res_overflow.is_err());
    let omega_overflow_f: Vec<f64> = (0..10).map(|i| 5e307 + (i as f64) * 1e306).collect();
    let normal_z = vec![10.0; 10];
    assert!(
        run_lin_kk_test(&make_spec("omega_inf.txt", omega_overflow_f, normal_z.clone(), normal_z))
            .is_err()
    );
}

#[test]
fn b8_wo_p_upper_bound_capped_at_half_while_ws_p_allows_one() {
    assert!((single_bounds().1[6] - 0.5).abs() < 1e-12);
    assert!((double_bounds().1[9] - 0.5).abs() < 1e-12);
    assert!((inductive_double_bounds().1[10] - 0.5).abs() < 1e-12);

    let comp_wo = CompiledCircuit::parse("custom:R0 + Wo1").unwrap();
    assert_eq!(comp_wo.param_names[3], "Wo1_P");
    assert!((comp_wo.bounds_high[3] - 0.5).abs() < 1e-12);

    let comp_ws = CompiledCircuit::parse("custom:R0 + Ws1").unwrap();
    assert_eq!(comp_ws.param_names[3], "Ws1_P");
    assert!((comp_ws.bounds_high[3] - 1.0).abs() < 1e-12);
}

#[test]
fn b10_cc_disambiguates_colliding_sample_prefixes_while_preserving_unique_short_id() {
    let make_cp = |voltages: &[f32], sign: i16| -> Vec<u8> {
        let mut buf = vec![0u8; 0x696 + voltages.len() * 4];
        buf[8..10].copy_from_slice(b"CP");
        let marker = b"Chronopotentiometry";
        buf[16..16 + marker.len()].copy_from_slice(marker);
        buf[0x262..0x264].copy_from_slice(&(voltages.len() as u16).to_le_bytes());
        buf[0x45e..0x462].copy_from_slice(&1.0f32.to_le_bytes());
        buf[0x4c4..0x4c6].copy_from_slice(&sign.to_le_bytes());
        for (i, &v) in voltages.iter().enumerate() {
            let off = 0x696 + i * 4;
            buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
        }
        buf
    };

    let lfp = parse_cc_bin_bytes(Path::new("LFP_S01_CC_4p20V.bin"), &make_cp(&[3.4, 3.6], -1)).unwrap();
    let ncm = parse_cc_bin_bytes(Path::new("NCM_S01_CC_4p10V.bin"), &make_cp(&[3.7, 4.1], -1)).unwrap();
    assert_eq!(lfp.sample_id, "S01");
    let merged = merge_cc_segments(&[lfp, ncm]).unwrap();
    assert_eq!(merged.len(), 2);
    let ids: Vec<&str> = merged.iter().map(|c| c.sample_id.as_str()).collect();
    assert!(ids.contains(&"LFP_S01") && ids.contains(&"NCM_S01"));
}

#[test]
fn b11_parser_oob_nan_quality_ast_depth_ascending_fit_and_tlm_rct_export() {
    // 1. 5-line CHI text file ending at "Freq/Hz" without units/data rows must not slice-panic
    let truncated_chi = "Jan. 15, 2024   10:30:00\nA.C. Impedance\nInstrument Model: CHI660F\nNote: trunc\nFreq/Hz, Z_real/ohm, Z_imag/ohm";
    assert!(parse_chi_txt_str(Path::new("trunc.txt"), truncated_chi).is_err());

    // 2. Quality check on NaN + mismatched parallel array lengths must fail cleanly without panic
    let mut bad_spec = make_spec(
        "nan_spec.txt",
        vec![1e4, 1e3, 1e2, 10.0, 1.0, 0.1, 0.01, 0.001],
        vec![5.0, f64::NAN, 12.0, 20.0, 30.0, 40.0, 50.0, 60.0],
        vec![-1.0, -2.0, f64::INFINITY, -8.0, -10.0, -5.0, -2.0, -1.0],
    );
    bad_spec.freq_hz.push(0.0001); // length mismatch!
    let q = assess_spectrum_quality(&bad_spec);
    assert_eq!(q.status, "fail");
    assert!(q.suspected_outlier_indices.is_empty());

    // 3. Custom AST deep nesting & shared fan-out bounds
    let deep = format!("custom:{}R0{}", "(".repeat(40), ")".repeat(40));
    assert!(CompiledCircuit::parse(&deep).is_err());
    let fanout = format!(
        "custom:R0+{}",
        std::iter::repeat("@R0").take(70).collect::<Vec<_>>().join("+")
    );
    assert!(CompiledCircuit::parse(&fanout).is_err());

    // 4. Ascending-frequency CSV segments & fits identically to descending spectrum (I4)
    let freq_desc: Vec<f64> = (0..35).map(|i| 10f64.powf(5.0 - i as f64 * 0.2)).collect();
    let z = crate::circuits::zview_single_model(&freq_desc, &[5.0, 1e-5, 0.88, 45.0, 12.0, 0.8, 0.45]);
    let sp_desc = make_spec(
        "desc.txt",
        freq_desc.clone(),
        z.iter().map(|v| v.re).collect(),
        z.iter().map(|v| v.im).collect(),
    );
    let mut freq_asc = freq_desc;
    freq_asc.reverse();
    let mut z_asc = z;
    z_asc.reverse();
    let sp_asc = make_spec(
        "asc.csv",
        freq_asc,
        z_asc.iter().map(|v| v.re).collect(),
        z_asc.iter().map(|v| v.im).collect(),
    );
    let seg_d = detect_segments(&sp_desc, "single", None, None, None, None);
    let seg_a = detect_segments(&sp_asc, "single", None, None, None, None);
    assert_eq!(seg_a.peak_indices[0], sp_asc.n_points() - 1 - seg_d.peak_indices[0]);
    let fit_d = fit_spectrum(&sp_desc, "zview_segmented_rq_rwo");
    let fit_a = fit_spectrum(&sp_asc, "zview_segmented_rq_rwo");
    assert_eq!(fit_a.status, fit_d.status);
    assert!((fit_a.parameters["Rct"] - fit_d.parameters["Rct"]).abs() < 1e-6);
    assert!((fit_a.parameters["Rct"] - 45.0).abs() < 2.0);

    // 5. Faradaic TLM `R_ct` exported into `rs_rct` CSV/XLSX summary
    let f_tlm: Vec<f64> = (0..40).map(|i| 10f64.powf(5.0 - i as f64 * 0.2)).collect();
    let z_tlm = zview_tlm_faradaic_model(&f_tlm, &[3.0, 18.0, 42.0, 2e-4, 0.90]);
    let sp_tlm = make_spec(
        "tlm_faradaic.txt",
        f_tlm,
        z_tlm.iter().map(|v| v.re).collect(),
        z_tlm.iter().map(|v| v.im).collect(),
    );
    let fit_tlm = fit_spectrum(&sp_tlm, "zview_tlm_faradaic");
    assert!(fit_tlm.parameters.contains_key("R_ct"));
    let summary = BatchSummary {
        model_key: "zview_tlm_faradaic".into(),
        model_label: fit_tlm.model_label.clone(),
        n_total: 1,
        n_ok: 1,
        n_warn: 0,
        n_failed: 0,
        items: vec![BatchItemResult {
            file: "tlm_faradaic".into(),
            label: "TLM".into(),
            quality: None,
            fit: Some(fit_tlm),
            error: None,
            potential_v: None,
            potential_source: String::new(),
            needs_refit: false,
            z_real_ohm: sp_tlm.z_real_ohm.clone(),
            z_imag_ohm: sp_tlm.z_imag_ohm.clone(),
        }],
    };
    let dir = std::env::temp_dir().join("ecm_test_b11_tlm_rct");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let written = export_eis_bundle(&dir.join("out.csv"), &summary, None, "csv").unwrap();
    let rct_csv = std::fs::read_to_string(written.iter().find(|p| p.to_string_lossy().contains("rs_rct")).unwrap()).unwrap();
    let data_line = rct_csv.lines().nth(1).unwrap();
    let cols: Vec<&str> = data_line.split(',').collect();
    let exported_rct: f64 = cols[3].parse().expect("Rct column must be populated from R_ct");
    assert!(exported_rct > 10.0);
    let _ = std::fs::remove_dir_all(&dir);

    // 6. Subprocess timeout kills hung command promptly (I7)
    #[cfg(windows)]
    {
        let err = run_matlab_process_with_timeout(
            "powershell.exe",
            "Start-Sleep -Seconds 15",
            std::time::Duration::from_millis(200),
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("超时"));
    }
}
