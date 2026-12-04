use std::collections::HashMap;
use std::f64::consts::PI;
use std::path::PathBuf;

use eismaster_core::circuit_expr::CompiledCircuit;
use eismaster_core::circuits::{
    get_template, z_tlm_open, z_tlm_short, zview_double_model, zview_single_model,
    zview_tlm_blocking_model, zview_tlm_faradaic_model,
};
use eismaster_core::fitting::{
    compute_effective_capacitance_metrics, fit_spectrum, fit_spectrum_with_filter, SpectrumFilter,
};
use eismaster_core::models::{SpectrumData, SpectrumMetadata};
use eismaster_core::native_drt::{
    compute_native_drt, compute_native_drt_configured, export_native_drt_workbook, NativeDrtOptions,
};
use num_complex::Complex64;

fn make_spectrum(name: &str, freq: Vec<f64>, zr: Vec<f64>, zi: Vec<f64>) -> SpectrumData {
    let z_mod: Vec<f64> = zr.iter().zip(&zi).map(|(r, i)| r.hypot(*i)).collect();
    let phase: Vec<f64> = zr
        .iter()
        .zip(&zi)
        .map(|(r, i)| i.atan2(*r).to_degrees())
        .collect();
    SpectrumData {
        metadata: SpectrumMetadata {
            file_path: PathBuf::from(name),
            technique: "A.C. Impedance".to_string(),
            instrument_model: "OracleSynthetic".to_string(),
            acquired_at: None,
            note: String::new(),
            header: HashMap::new(),
            source_format: "txt".to_string(),
        },
        freq_hz: freq,
        z_real_ohm: zr,
        z_imag_ohm: zi,
        z_mod_ohm: z_mod,
        phase_deg: phase,
    }
}

/// Independent 80-stage symmetric T-section discrete ladder Oracle for uniform porous TLM.
/// Each slice `k = 1..=n_stages` has `[dR/2] -- (shunt dY) -- [dR/2]`, with `dR = R_ion / N`
/// and `dY = Y_wall / N`, terminated at `x = L` by either open circuit (`short_end = false`)
/// or axial short circuit (`short_end = true`).
fn discrete_ladder_tlm_oracle(
    r_ion: f64,
    y_wall: Complex64,
    n_stages: usize,
    short_end: bool,
) -> Complex64 {
    let half_dr = Complex64::new(0.5 * r_ion / (n_stages as f64), 0.0);
    let dy = y_wall / (n_stages as f64);
    let one = Complex64::new(1.0, 0.0);

    // Start from pore end x = L
    let mut z_acc = if short_end {
        Complex64::new(0.0, 0.0)
    } else {
        Complex64::new(1e30, 0.0)
    };

    for _ in 0..n_stages {
        let z_right = z_acc + half_dr;
        let y_right = if z_right.norm() > 1e28 {
            Complex64::new(0.0, 0.0)
        } else {
            one / z_right
        };
        let y_total = dy + y_right;
        let z_parallel = one / y_total;
        z_acc = half_dr + z_parallel;
    }
    z_acc
}

// ===========================================================================
// Task 1: Porous Electrode TLM (Blocking, Faradaic & Shorted-End) Oracles
// ===========================================================================

#[test]
fn tlm_blocking_matches_80_stage_discrete_ladder_and_physical_limits() {
    assert!(get_template("zview_tlm_blocking").is_some());
    assert!(get_template("zview_tlm_faradaic").is_some());

    let rs = 4.5;
    let r_ion = 36.0;
    let q_dl = 2.5e-4;
    let n_dl = 1.0;
    // Span from deep blocking regime (1e-3 Hz, |gamma_l| << 1) through 45-deg regime (2e3 Hz, |gamma_l| ~ 11)
    // where 80-stage spatial step dx = L/80 resolves the AC penetration depth cleanly.
    let freqs: Vec<f64> = (0..55)
        .map(|i| 10f64.powf(3.3 - (i as f64) * (6.3 / 54.0)))
        .collect();
    let z_analytic = zview_tlm_blocking_model(&freqs, &[rs, r_ion, q_dl, n_dl]);

    for (idx, &f) in freqs.iter().enumerate() {
        let omega = 2.0 * PI * f;
        let y_dl = q_dl * Complex64::new(0.0, omega).powf(n_dl);
        let z_oracle = Complex64::new(rs, 0.0) + discrete_ladder_tlm_oracle(r_ion, y_dl, 80, false);
        let rel_err = (z_analytic[idx] - z_oracle).norm() / z_oracle.norm().max(1e-12);
        assert!(
            rel_err < 2.5e-3,
            "f={f:.3e} Hz: analytic={:?} vs 80-stage ladder={:?}, rel_err={rel_err:.4e}",
            z_analytic[idx],
            z_oracle
        );
    }

    // Exact low-frequency limit: Re(Z(omega -> 0)) = Rs + R_ion / 3 for n_dl = 1
    let z_dc = zview_tlm_blocking_model(&[1e-9, 1e-12], &[rs, r_ion, q_dl, 1.0]);
    for z in &z_dc {
        let expected_re = rs + r_ion / 3.0;
        assert!(
            (z.re - expected_re).abs() < 1e-9,
            "DC Re(Z)={}, expected Rs + R_ion/3 = {}",
            z.re,
            expected_re
        );
    }

    // High-frequency semi-infinite 45-degree phase limit for n_dl = 1 (and extreme |gamma_l.re| > 50 stability)
    let z_hf = zview_tlm_blocking_model(&[1e6, 1e10], &[rs, r_ion, q_dl, 1.0]);
    let z_pore_hf = z_hf[0] - Complex64::new(rs, 0.0);
    let phase_deg = z_pore_hf.im.atan2(z_pore_hf.re).to_degrees();
    assert!(
        (phase_deg - (-45.0)).abs() < 0.05,
        "High-freq TLM phase={phase_deg:.4} deg, expected -45 deg"
    );
    assert!(z_hf[1].re.is_finite() && z_hf[1].im.is_finite());

    // CNLS parameter recovery on non-ideal CPE porous blocking electrode (n_dl = 0.90)
    let fit_freqs: Vec<f64> = (0..45)
        .map(|i| 10f64.powf(5.0 - (i as f64) * (7.0 / 44.0)))
        .collect();
    let true_blk = [3.2, 27.0, 4.0e-3, 0.90];
    let z_blk = zview_tlm_blocking_model(&fit_freqs, &true_blk);
    let spec_blk = make_spectrum(
        "tlm_blk.txt",
        fit_freqs,
        z_blk.iter().map(|z| z.re).collect(),
        z_blk.iter().map(|z| z.im).collect(),
    );
    let fit_blk = fit_spectrum(&spec_blk, "zview_tlm_blocking");
    assert_eq!(fit_blk.status, "ok", "msg={}", fit_blk.message);
    assert!((fit_blk.parameters["Rs"] - true_blk[0]).abs() < 0.05);
    assert!((fit_blk.parameters["R_ion"] - true_blk[1]).abs() < 0.5);
    assert!((fit_blk.parameters["Q_dl"] - true_blk[2]).abs() / true_blk[2] < 0.03);
    assert!((fit_blk.parameters["n_dl"] - true_blk[3]).abs() < 0.01);
}

#[test]
fn tlm_faradaic_and_short_end_match_80_stage_ladder_and_dc_limits() {
    let rs = 2.8;
    let r_ion = 12.0;
    let r_ct = 180.0; // R_ion << R_ct regime
    let q_dl = 1.2e-4;
    let n_dl = 0.92;
    let freqs: Vec<f64> = (0..50)
        .map(|i| 10f64.powf(4.2 - (i as f64) * (7.2 / 49.0)))
        .collect();
    let z_far = zview_tlm_faradaic_model(&freqs, &[rs, r_ion, r_ct, q_dl, n_dl]);

    for (idx, &f) in freqs.iter().enumerate() {
        let omega = 2.0 * PI * f;
        let y_wall =
            Complex64::new(1.0 / r_ct, 0.0) + q_dl * Complex64::new(0.0, omega).powf(n_dl);
        // Verify closed-end faradaic TLM against 80-stage open-end ladder
        let z_oracle_open =
            Complex64::new(rs, 0.0) + discrete_ladder_tlm_oracle(r_ion, y_wall, 80, false);
        let rel_open = (z_far[idx] - z_oracle_open).norm() / z_oracle_open.norm();
        assert!(rel_open < 2.0e-3, "open TLM mismatch at {f} Hz: {rel_open:.4e}");

        // Verify shorted-end z_tlm_short against 80-stage short-terminated ladder
        let z_short = z_tlm_short(omega, r_ion, y_wall);
        let z_oracle_short = discrete_ladder_tlm_oracle(r_ion, y_wall, 80, true);
        let rel_short = (z_short - z_oracle_short).norm() / z_oracle_short.norm();
        assert!(rel_short < 2.0e-3, "short TLM mismatch at {f} Hz: {rel_short:.4e}");

        // Exact transmission-line duality identity: Z_open * Z_short == Z_0^2 = R_ion / Y_wall
        let z_open_only = z_tlm_open(omega, r_ion, y_wall);
        let z0_sq = Complex64::new(r_ion, 0.0) / y_wall;
        let prod_err = (z_open_only * z_short - z0_sq).norm() / z0_sq.norm();
        assert!(prod_err < 1e-10, "duality Z_open*Z_short != R_ion/Y_wall: {prod_err:.3e}");
    }

    // Low-frequency DC limit check: exact Rs + sqrt(R_ion*R_ct)*coth(sqrt(R_ion/R_ct)) vs Taylor Rs + R_ion/3 + R_ct
    let z_dc = zview_tlm_faradaic_model(&[1e-12], &[rs, r_ion, r_ct, q_dl, n_dl])[0];
    let ratio = (r_ion / r_ct).sqrt();
    let exact_dc = rs + (r_ion * r_ct).sqrt() / ratio.tanh();
    let taylor_dc =
        rs + r_ion / 3.0 + r_ct - r_ion * r_ion / (45.0 * r_ct) + 2.0 * r_ion * ratio.powi(4) / 945.0;
    assert!((z_dc.re - exact_dc).abs() < 1e-9);
    assert!((exact_dc - taylor_dc).abs() < 1e-6);
    assert!((z_dc.re - (rs + r_ion / 3.0 + r_ct)).abs() / exact_dc < 2e-3);

    // CNLS fit recovery for zview_tlm_faradaic
    let true_far = [3.0, 24.0, 45.0, 5.0e-4, 0.90];
    let z_synth = zview_tlm_faradaic_model(&freqs, &true_far);
    let spec_far = make_spectrum(
        "tlm_far.txt",
        freqs,
        z_synth.iter().map(|z| z.re).collect(),
        z_synth.iter().map(|z| z.im).collect(),
    );
    let fit_far = fit_spectrum_with_filter(
        &spec_far,
        "zview_tlm_faradaic",
        None,
        true,
        SpectrumFilter::default(),
    );
    assert!(
        fit_far.status == "ok" || fit_far.status == "warn",
        "faradaic TLM fit failed: {}",
        fit_far.message
    );
    assert!((fit_far.parameters["Rs"] - true_far[0]).abs() < 0.1);
    assert!((fit_far.parameters["R_ion"] - true_far[1]).abs() < 1.5);
    assert!((fit_far.parameters["R_ct"] - true_far[2]).abs() < 1.5);
}

// ===========================================================================
// Task 2: Safe Constrained Custom Equivalent Circuit Parser & CNLS
// ===========================================================================

#[test]
fn custom_circuit_matches_builtin_single_and_double_arc_models() {
    let freqs: Vec<f64> = (0..45)
        .map(|i| 10f64.powf(5.0 - (i as f64) * (7.0 / 44.0)))
        .collect();

    // 1. Single-arc equivalence: custom:R0 + parallel(Q1, R1 + Wo1) vs zview_segmented_rq_rwo
    let s_params = [5.0, 1.5e-5, 0.88, 42.0, 35.0, 2.5, 0.5];
    let z_s = zview_single_model(&freqs, &s_params);
    let spec_s = make_spectrum(
        "single_eq.txt",
        freqs.clone(),
        z_s.iter().map(|z| z.re).collect(),
        z_s.iter().map(|z| z.im).collect(),
    );
    let fit_builtin_s = fit_spectrum(&spec_s, "zview_segmented_rq_rwo");
    let fit_custom_s = fit_spectrum(&spec_s, "custom:R0 + parallel(Q1, R1 + Wo1)");
    assert!(
        fit_custom_s.status == "ok" || fit_custom_s.status == "warn",
        "msg={}",
        fit_custom_s.message
    );
    assert!((fit_custom_s.parameters["R0"] - fit_builtin_s.parameters["Rs"]).abs() < 0.05);
    assert!((fit_custom_s.parameters["R1"] - fit_builtin_s.parameters["Rct"]).abs() < 0.2);
    assert!((fit_custom_s.parameters["Wo1_R"] - fit_builtin_s.parameters["Wo_R"]).abs() < 0.5);

    // 2. Double-arc compact syntax equivalence: custom:R0-(R1||Q1)-(Q2||(R2-Wo1)) vs zview_double_rq_qrwo
    let d_params = [2.5, 1.0e-6, 0.92, 18.0, 2.0e-4, 0.88, 35.0, 14.0, 0.4, 0.5];
    let z_d = zview_double_model(&freqs, &d_params);
    let spec_d = make_spectrum(
        "double_eq.txt",
        freqs.clone(),
        z_d.iter().map(|z| z.re).collect(),
        z_d.iter().map(|z| z.im).collect(),
    );
    let fit_builtin_d = fit_spectrum(&spec_d, "zview_double_rq_qrwo");
    let fit_custom_d = fit_spectrum(&spec_d, "custom:R0-(R1||Q1)-(Q2||(R2-Wo1))");
    assert!(
        fit_custom_d.status == "ok" || fit_custom_d.status == "warn",
        "custom double failed: {}",
        fit_custom_d.message
    );
    // Exact AST forward-evaluation parity at identical parameters (< 1e-13)
    let comp_d = CompiledCircuit::parse("custom:R0-(R1||Q1)-(Q2||(R2-Wo1))").unwrap();
    // d_params = [Rs, Q1, n1, Rsei, Q2, n2, Rct, Wo_R, Wo_T, Wo_P]
    // comp_d   = [R0, R1, Q1_T, Q1_P, Q2_T, Q2_P, R2, Wo1_R, Wo1_T, Wo1_P]
    let z_d_ast = comp_d.evaluate(
        &freqs,
        &[2.5, 18.0, 1.0e-6, 0.92, 2.0e-4, 0.88, 35.0, 14.0, 0.4, 0.5],
    );
    for i in 0..freqs.len() {
        assert!((z_d[i] - z_d_ast[i]).norm() < 1e-12);
    }

    let pr_b = fit_builtin_d.predicted_real_ohm.as_ref().unwrap();
    let pi_b = fit_builtin_d.predicted_imag_ohm.as_ref().unwrap();
    let pr_c = fit_custom_d.predicted_real_ohm.as_ref().unwrap();
    let pi_c = fit_custom_d.predicted_imag_ohm.as_ref().unwrap();
    for i in 0..freqs.len() {
        let diff = (pr_b[i] - pr_c[i]).hypot(pi_b[i] - pi_c[i]);
        let mag = z_d[i].norm().max(1.0);
        assert!(diff / mag < 1e-2, "freq={} rel_diff={}", freqs[i], diff / mag);
    }
    assert!((fit_custom_d.parameters["R0"] - fit_builtin_d.parameters["Rs"]).abs() < 0.2);
    assert!((fit_custom_d.parameters["R1"] - fit_builtin_d.parameters["Rsei"]).abs() < 1.0);
    assert!((fit_custom_d.parameters["R2"] - fit_builtin_d.parameters["Rct"]).abs() < 1.0);
}

#[test]
fn custom_circuit_primitives_inductance_retention_syntax_errors_and_c_brug_guard() {
    let freqs: Vec<f64> = (0..45)
        .map(|i| 10f64.powf(5.5 - (i as f64) * 0.2))
        .collect();

    // 1. Inductive custom circuit `custom:L1 + R0 + parallel(R1, C1) + W1` retains Z'' > 0 points!
    let expr_ind = "custom:L1 + R0 + parallel(R1, C1) + W1";
    let compiled = CompiledCircuit::parse(expr_ind).expect("parse inductive Randles");
    assert!(compiled.has_inductor());
    let true_p = [3.2e-6, 4.0, 28.0, 2.0e-5, 3.5]; // [L1, R0, R1, C1, W1_sigma]
    let z_ind = compiled.evaluate(&freqs, &true_p);
    assert!(z_ind[0].im > 0.0, "highest freq must be inductive (Z'' > 0)");
    let spec_ind = make_spectrum(
        "ind_custom.txt",
        freqs.clone(),
        z_ind.iter().map(|z| z.re).collect(),
        z_ind.iter().map(|z| z.im).collect(),
    );
    // Default fit_spectrum passes remove_inductive = true, yet L1 circuit must keep Z'' > 0 points!
    let out_ind = fit_spectrum(&spec_ind, expr_ind);
    assert_eq!(out_ind.masked_points, 0, "inductive points must NOT be stripped when circuit has L");
    assert_eq!(out_ind.status, "ok", "msg={}", out_ind.message);
    assert!((out_ind.parameters["L1"] - 3.2e-6).abs() < 1e-7);
    assert!((out_ind.parameters["R0"] - 4.0).abs() < 0.05);
    assert!((out_ind.parameters["R1"] - 28.0).abs() < 0.2);
    assert!((out_ind.parameters["W1_sigma"] - 3.5).abs() < 0.1);

    // 2. Transmissive Warburg Ws & Shorted TLM Tlms primitives evaluate and fit cleanly
    let comp_ws = CompiledCircuit::parse("custom:R0 + (Q1 || (R1 + Ws1))").unwrap();
    let z_ws = comp_ws.evaluate(&freqs, &[3.0, 1e-4, 0.9, 15.0, 12.0, 0.2, 0.5]);
    assert!((comp_ws.evaluate(&[1e-9], &[3.0, 1e-4, 0.9, 15.0, 12.0, 0.2, 0.5])[0].re - 30.0).abs() < 1e-4);
    let spec_ws = make_spectrum(
        "ws.txt",
        freqs.clone(),
        z_ws.iter().map(|z| z.re).collect(),
        z_ws.iter().map(|z| z.im).collect(),
    );
    let out_ws = fit_spectrum(&spec_ws, "custom:R0 + (Q1 || (R1 + Ws1))");
    assert!(out_ws.status == "ok" || out_ws.status == "warn");

    let comp_tlms = CompiledCircuit::parse("custom:R0 + Tlms1").unwrap();
    let z_tlms_dc = comp_tlms.evaluate(&[1e-9], &[2.0, 15.0, 1e-3, 1.0])[0];
    assert!((z_tlms_dc.re - 17.0).abs() < 1e-6, "Shorted TLM DC limit = R0 + R_ion");

    // 3. Missing Rs NEVER fabricates `c_brug_*` (both custom circuit without Rs AND built-in models with Rs <= 0)
    let comp_no_rs = CompiledCircuit::parse("custom:parallel(R1, Q1)").unwrap();
    let z_no_rs = comp_no_rs.evaluate(&freqs, &[25.0, 5e-5, 0.85]);
    let spec_no_rs = make_spectrum(
        "no_rs.txt",
        freqs.clone(),
        z_no_rs.iter().map(|z| z.re).collect(),
        z_no_rs.iter().map(|z| z.im).collect(),
    );
    let out_no_rs = fit_spectrum(&spec_no_rs, "custom:parallel(R1, Q1)");
    assert_eq!(out_no_rs.status, "ok");
    assert!(out_no_rs.statistics.contains_key("c_eff_f"));
    assert!(out_no_rs.statistics.contains_key("tau_eff_s"));
    assert!(
        !out_no_rs.statistics.contains_key("c_brug_f"),
        "must NOT fabricate c_brug_f when Rs is absent!"
    );

    let mut fake_params = HashMap::new();
    fake_params.insert("Rs".to_string(), 0.0);
    fake_params.insert("CPE_T".to_string(), 1e-4);
    fake_params.insert("CPE_P".to_string(), 0.85);
    fake_params.insert("Rct".to_string(), 40.0);
    let m_zero_rs = compute_effective_capacitance_metrics("zview_segmented_rq_rwo", &fake_params);
    assert!(m_zero_rs.contains_key("c_eff_f"));
    assert!(!m_zero_rs.contains_key("c_brug_f"));

    fake_params.remove("Rs");
    let m_missing_rs = compute_effective_capacitance_metrics("zview_segmented_rq_rwo", &fake_params);
    assert!(m_missing_rs.contains_key("c_eff_f"));
    assert!(!m_missing_rs.contains_key("c_brug_f"));

    // 4. Collinear redundant series resistors trigger rank-deficiency / low-identifiability warning
    // AND omit unidentifiable parameters from 95% confidence_intervals (no fake narrow ridge CIs!)
    let out_collinear = fit_spectrum(&spec_no_rs, "custom:R1 + R2 + parallel(R3, Q1)");
    assert_eq!(out_collinear.status, "warn");
    assert_eq!(out_collinear.diagnosis_type, "identifiability");
    let ci_col = &out_collinear.confidence_intervals;
    assert!(!ci_col.contains_key("R1"), "collinear R1 must NOT receive fake CI");
    assert!(!ci_col.contains_key("R2"), "collinear R2 must NOT receive fake CI");
    assert_eq!(out_collinear.statistics.get("unidentifiable_R1").copied(), Some(1.0));
    assert_eq!(out_collinear.statistics.get("unidentifiable_R2").copied(), Some(1.0));
    assert!(!out_collinear.statistics.contains_key("se_pct_R1"));
    assert!(ci_col.contains_key("R3"), "identifiable parallel R3 should retain valid CI");

    // Pure resistor pair custom:R1-R2: completely collinear, empty confidence_intervals
    let pure_r_spec = make_spectrum("pure_r.txt", freqs.clone(), vec![20.0; freqs.len()], vec![0.0; freqs.len()]);
    let out_pure_r = fit_spectrum(&pure_r_spec, "custom:R1-R2");
    assert_eq!(out_pure_r.status, "warn");
    assert_eq!(out_pure_r.diagnosis_type, "identifiability");
    assert!(out_pure_r.confidence_intervals.is_empty());
    assert_eq!(out_pure_r.statistics.get("unidentifiable_R1").copied(), Some(1.0));
    assert_eq!(out_pure_r.statistics.get("unidentifiable_R2").copied(), Some(1.0));

    // Parallel resistor conductance summing: custom:Rs-parallel(R1,R2,Q1) with R1=R2=100 => R_eq = 50 Ohm
    let comp_par_r = CompiledCircuit::parse("custom:Rs-parallel(R1,R2,Q1)").unwrap();
    let mut par_r_map = HashMap::new();
    par_r_map.insert("Rs".to_string(), 10.0);
    par_r_map.insert("R1".to_string(), 100.0);
    par_r_map.insert("R2".to_string(), 100.0);
    par_r_map.insert("Q1_T".to_string(), 1.0e-4);
    par_r_map.insert("Q1_P".to_string(), 0.80);
    let par_metrics = comp_par_r.effective_capacitance_metrics(&par_r_map);
    let expected_c_hm = (1.0e-4_f64 * 50.0_f64.powf(0.20)).powf(1.0 / 0.80);
    let expected_c_brug = (1.0e-4_f64).powf(1.0 / 0.80) * (1.0 / 10.0 + 1.0 / 50.0_f64).powf(-0.20 / 0.80);
    assert!((par_metrics["c_eff_f"] - expected_c_hm).abs() / expected_c_hm < 1e-12);
    assert!((par_metrics["tau_eff_s"] - 50.0 * expected_c_hm).abs() / (50.0 * expected_c_hm) < 1e-12);
    assert!((par_metrics["c_brug_f"] - expected_c_brug).abs() / expected_c_brug < 1e-12);

    // Ambiguous parallel C shunt custom:Rs-parallel(R1,C1,Q1) must not fabricate single R||Q effective C
    let comp_ambig = CompiledCircuit::parse("custom:Rs-parallel(R1,C1,Q1)").unwrap();
    let mut ambig_map = par_r_map.clone();
    ambig_map.insert("C1".to_string(), 1.0e-5);
    assert!(comp_ambig.effective_capacitance_metrics(&ambig_map).is_empty());

    // Associative parenthesization equivalence: `(R0+L1)+parallel(R1,R2,Q1)` and `R0+L1+((R1||R2)||Q1)`
    // must extract identical effective capacitance & Brug metrics to `R0+L1+parallel(R1,R2,Q1)`!
    let mut assoc_map = HashMap::new();
    assoc_map.insert("R0".to_string(), 10.0);
    assoc_map.insert("L1".to_string(), 1.5e-6);
    assoc_map.insert("R1".to_string(), 100.0);
    assoc_map.insert("R2".to_string(), 100.0);
    assoc_map.insert("Q1_T".to_string(), 1.0e-4);
    assoc_map.insert("Q1_P".to_string(), 0.80);
    let m_base = CompiledCircuit::parse("custom:R0+L1+parallel(R1,R2,Q1)").unwrap().effective_capacitance_metrics(&assoc_map);
    let m_grp_s = CompiledCircuit::parse("custom:(R0+L1)+parallel(R1,R2,Q1)").unwrap().effective_capacitance_metrics(&assoc_map);
    let m_grp_p = CompiledCircuit::parse("custom:R0+L1+((R1||R2)||Q1)").unwrap().effective_capacitance_metrics(&assoc_map);
    assert_eq!(m_base.len(), 4);
    for key in ["c_eff_f", "c_brug_f", "tau_eff_s", "fc_hz"] {
        assert!((m_base[key] - m_grp_s[key]).abs() < 1e-18, "mismatch on {key} for (R0+L1)");
        assert!((m_base[key] - m_grp_p[key]).abs() < 1e-18, "mismatch on {key} for ((R1||R2)||Q1)");
    }

    // Transmissive Warburg DC limit in parallel branch: `custom:R0+parallel(Q1,R1+Ws1)` with R1=10, Ws1_R=90 => Rp = 100 Ohm!
    let mut ws_br_map = HashMap::new();
    ws_br_map.insert("R0".to_string(), 10.0);
    ws_br_map.insert("Q1_T".to_string(), 1.0e-4);
    ws_br_map.insert("Q1_P".to_string(), 0.80);
    ws_br_map.insert("R1".to_string(), 10.0);
    ws_br_map.insert("Ws1_R".to_string(), 90.0);
    ws_br_map.insert("Ws1_T".to_string(), 1.0);
    ws_br_map.insert("Ws1_P".to_string(), 0.5);
    let m_ws_br = CompiledCircuit::parse("custom:R0+parallel(Q1,R1+Ws1)").unwrap().effective_capacitance_metrics(&ws_br_map);
    let expected_ws_c_hm = (1.0e-4_f64 * 100.0_f64.powf(0.20)).powf(1.0 / 0.80);
    assert!((m_ws_br["c_eff_f"] - expected_ws_c_hm).abs() / expected_ws_c_hm < 1e-12);
    assert!((m_ws_br["tau_eff_s"] - 100.0 * expected_ws_c_hm).abs() / (100.0 * expected_ws_c_hm) < 1e-12);

    // Scale-invariant 95% CI on `custom:R0+C1` (omega = 500..=1500 step 50, zr = 1000 + 10*sin(i), C1 = 1 uF):
    // Orthogonal columns spanning 19 orders of magnitude in J^T J must NOT crush R0's CI (~2.19 Ohm)!
    let mut ci_freqs = Vec::new();
    let mut ci_zr = Vec::new();
    let mut ci_zi = Vec::new();
    for (i, w_int) in (500..=1500).step_by(50).enumerate() {
        let w = w_int as f64;
        ci_freqs.push(w / (2.0 * PI));
        ci_zr.push(1000.0 + 10.0 * (i as f64).sin());
        ci_zi.push(-1.0 / (w * 1.0e-6));
    }
    let ci_spec = make_spectrum("scale_ci.txt", ci_freqs, ci_zr, ci_zi);
    let ci_fit = fit_spectrum(&ci_spec, "custom:R0+C1");
    assert!(ci_fit.status == "ok" || ci_fit.status == "warn", "msg={}", ci_fit.message);
    let (r0_lo, r0_hi) = ci_fit.confidence_intervals["R0"];
    let r0_half = 0.5 * (r0_hi - r0_lo);
    assert!(
        (r0_half - 2.19).abs() < 0.15,
        "R0 95% CI half-width={r0_half:.4} Ohm (expected ~2.19 Ohm, never crushed to ~0.002 Ohm)"
    );

    // 5. Illegal syntax, unmatched brackets, unknown elements, duplicate IDs, >16 elements, and DOF shortage
    for bad_expr in [
        "custom:   ",
        "custom:R0 + (R1 || Q1",
        "custom:R0 + R1 || Q1)",
        "custom:R0 + parallel(R1)",
        "custom:R0 + UnknownElem1",
        "custom:R1 + parallel(R1, Q1)",
        "custom:R0 + R1 + R2 + R3 + R4 + R5 + R6 + R7 + R8 + R9 + R10 + R11 + R12 + R13 + R14 + R15 + R16",
    ] {
        let bad = fit_spectrum(&spec_ind, bad_expr);
        assert_eq!(bad.status, "failed", "expected failed for {bad_expr}");
        assert!(!bad.message.is_empty());
    }

    // DOF shortage: 5 points -> 2 * N_used = 10 <= 10 params on double-arc custom expression
    let tiny_spec = make_spectrum(
        "tiny.txt",
        vec![1e4, 1e3, 1e2, 1e1, 1.0],
        vec![5.0, 10.0, 20.0, 35.0, 50.0],
        vec![-1.0, -5.0, -8.0, -10.0, -6.0],
    );
    let dof_fail = fit_spectrum(&tiny_spec, "custom:R0-(R1||Q1)-(Q2||(R2-Wo1))");
    assert_eq!(dof_fail.status, "failed");
    assert!(dof_fail.message.contains("自由度不足"));
}

// ===========================================================================
// Task 3: Native L-DRT & GCV / L-curve Auto-Regularization
// ===========================================================================

fn make_inductive_double_rc_spectrum(
    l_henry: f64,
    rs: f64,
    arcs: &[(f64, f64)],
    noise_amp: f64,
) -> SpectrumData {
    let n = 65;
    let freq: Vec<f64> = (0..n)
        .map(|i| 10f64.powf(5.5 - (i as f64) * (7.5 / ((n - 1) as f64))))
        .collect();
    let mut zr = Vec::with_capacity(n);
    let mut zi = Vec::with_capacity(n);
    // Deterministic pseudo-random zero-mean sequence for reproducible noisy tests
    let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut next_norm = || -> f64 {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let u1 = (((seed >> 11) as f64) + 1.0) / ((1u64 << 53) as f64 + 1.0);
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let u2 = ((seed >> 11) as f64) / ((1u64 << 53) as f64);
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    };

    for &f in &freq {
        let mut re = rs;
        let mut im = 2.0 * PI * f * l_henry;
        for &(r, tau) in arcs {
            let wt = 2.0 * PI * f * tau;
            let d = 1.0 + wt * wt;
            re += r / d;
            im -= r * wt / d;
        }
        if noise_amp > 0.0 {
            re += noise_amp * next_norm();
            im += noise_amp * next_norm();
        }
        zr.push(re);
        zi.push(im);
    }
    make_spectrum("ldrt_double_rc.txt", freq, zr, zi)
}

#[test]
fn l_drt_recovers_series_inductance_and_double_relaxation_peaks() {
    let l_true = 2.5e-6;
    let rs_true = 6.0;
    let spec = make_inductive_double_rc_spectrum(l_true, rs_true, &[(18.0, 1e-4), (42.0, 2e-2)], 0.0);

    let res = compute_native_drt_configured(
        &spec,
        &NativeDrtOptions {
            lambda_reg: Some(1e-3),
            lambda_mode: Some("manual".to_string()),
            points_per_decade: 30,
            high_precision: false,
            fwhm_coeff: 0.5,
            inductance_mode: 2,
        },
    )
    .expect("L-DRT should succeed");

    assert_eq!(res.inductance_mode, 2);
    assert_eq!(res.lambda_source, "manual");

    // Explicit manual mode with non-positive or missing lambda must return Err instead of silently using 1e-3!
    for bad_lam in [None, Some(0.0), Some(-1e-3), Some(f64::NAN)] {
        let bad_res = compute_native_drt_configured(
            &spec,
            &NativeDrtOptions {
                lambda_reg: bad_lam,
                lambda_mode: Some("manual".to_string()),
                points_per_decade: 20,
                high_precision: false,
                fwhm_coeff: 0.5,
                inductance_mode: 1,
            },
        );
        assert!(bad_res.is_err(), "expected Err for manual lambda={bad_lam:?}");
    }
    assert!(
        (res.l_henry - l_true).abs() / l_true < 0.03,
        "recovered L={:.4e} H, expected {:.4e} H",
        res.l_henry,
        l_true
    );
    assert!((res.rs_ohm - rs_true).abs() < 0.3, "rs={}", res.rs_ohm);
    assert!(res.peaks.len() >= 2, "expected 2 peaks, got {:?}", res.peaks);
    assert!((res.peaks[0].log10_tau - (-4.0)).abs() < 0.06);
    assert!((res.peaks[1].log10_tau - (2e-2_f64).log10()).abs() < 0.06);
    assert!((res.peaks[0].area_r_ohm - 18.0).abs() < 2.0);
    assert!((res.peaks[1].area_r_ohm - 42.0).abs() < 3.0);
}

#[test]
fn gcv_and_l_curve_auto_regularization_endpoint_warnings_and_ppd_grid_scaling() {
    // 1. Noisy inductive double-RC spectrum: GCV and L-curve select interior optima cleanly
    let noisy_spec =
        make_inductive_double_rc_spectrum(2.5e-6, 6.0, &[(18.0, 1e-4), (42.0, 2e-2)], 0.08);

    let gcv_res = compute_native_drt_configured(
        &noisy_spec,
        &NativeDrtOptions {
            lambda_reg: None,
            lambda_mode: Some("gcv".to_string()),
            points_per_decade: 25,
            high_precision: false,
            fwhm_coeff: 0.5,
            inductance_mode: 2,
        },
    )
    .expect("GCV L-DRT");

    assert_eq!(gcv_res.lambda_source, "gcv");
    assert_eq!(gcv_res.lambda_scan.len(), 25);
    assert!(
        gcv_res.lambda_used > 1e-6 && gcv_res.lambda_used < 1.0,
        "GCV should pick an interior lambda, got {:.3e}",
        gcv_res.lambda_used
    );
    assert!(gcv_res.selection_warning.is_none(), "warn={:?}", gcv_res.selection_warning);
    assert!((gcv_res.l_henry - 2.5e-6).abs() / 2.5e-6 < 0.08);
    assert!(gcv_res.peaks.len() >= 2);

    let lcurve_res = compute_native_drt_configured(
        &noisy_spec,
        &NativeDrtOptions {
            lambda_reg: None,
            lambda_mode: Some("l_curve".to_string()),
            points_per_decade: 25,
            high_precision: false,
            fwhm_coeff: 0.5,
            inductance_mode: 2,
        },
    )
    .expect("L-curve L-DRT");

    assert_eq!(lcurve_res.lambda_source, "l_curve");
    assert_eq!(lcurve_res.lambda_scan.len(), 25);
    assert!(
        lcurve_res.lambda_used > 1e-6 && lcurve_res.lambda_used < 1.0,
        "L-curve should pick an interior corner lambda, got {:.3e}",
        lcurve_res.lambda_used
    );
    assert!(lcurve_res.peaks.len() >= 2);

    // 2. Pure resistor + small noise (zero RC arcs): optimal smoothing hits upper boundary / flat corner -> warning!
    let flat_spec = make_inductive_double_rc_spectrum(0.0, 12.0, &[], 0.05);
    let flat_gcv = compute_native_drt_configured(
        &flat_spec,
        &NativeDrtOptions {
            lambda_reg: None,
            lambda_mode: Some("gcv".to_string()),
            points_per_decade: 20,
            high_precision: false,
            fwhm_coeff: 0.5,
            inductance_mode: 1,
        },
    )
    .expect("flat GCV");
    assert!(
        flat_gcv.selection_warning.is_some(),
        "monotonic boundary GCV on pure resistor + noise must emit selection_warning"
    );

    // 3. Verify `points_per_decade` actively scales the evaluated fine grid length within [80, 2400]
    let d12 = compute_native_drt(&noisy_spec, None, 12, false).unwrap();
    let d30 = compute_native_drt(&noisy_spec, None, 30, false).unwrap();
    let d65 = compute_native_drt(&noisy_spec, None, 65, false).unwrap();
    assert!(d12.tau_s.len() >= 80 && d65.tau_s.len() <= 2400);
    assert!(
        d12.tau_s.len() < d30.tau_s.len() && d30.tau_s.len() < d65.tau_s.len(),
        "grid lengths did not scale with ppd: {}, {}, {}",
        d12.tau_s.len(),
        d30.tau_s.len(),
        d65.tau_s.len()
    );

    // 4. Verify XLSX export includes L-DRT, lambda_source, selection_warning, and lambda_scan
    let out_xlsx = std::env::temp_dir().join("ecm_round1_ldrt_gcv_export.xlsx");
    let _ = std::fs::remove_file(&out_xlsx);
    export_native_drt_workbook(&out_xlsx, &[gcv_res, flat_gcv]).expect("export L-DRT workbook");
    assert!(std::fs::metadata(&out_xlsx).unwrap().len() > 2500);
    let _ = std::fs::remove_file(&out_xlsx);
}
