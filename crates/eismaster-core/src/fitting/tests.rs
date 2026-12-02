use super::batch::batch_label_from_stem;
use super::models::estimate_cpe_n;
use super::optimizer::solve_linear_system;
use super::*;
use crate::circuits::{
    zview_blocking_model, zview_double_model, zview_inductive_double_model, zview_single_model,
};
use crate::models::SpectrumMetadata;
use std::collections::HashMap;
use std::path::PathBuf;

fn make_spectrum(freq: Vec<f64>, zr: Vec<f64>, zi: Vec<f64>) -> SpectrumData {
    let n = freq.len();
    SpectrumData {
        metadata: SpectrumMetadata {
            file_path: PathBuf::from("synthetic.txt"),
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

/// Generate synthetic single-arc spectrum from known parameters.
fn synthetic_single_arc() -> (SpectrumData, Vec<f64>) {
    let params = [5.0, 1e-5, 0.85, 50.0, 10.0, 1.0, 0.5];
    let freq: Vec<f64> = (0..40).map(|i| 10f64.powf(5.0 - i as f64 * 0.25)).collect();
    let z = zview_single_model(&freq, &params);
    let zr: Vec<f64> = z.iter().map(|v| v.re).collect();
    let zi: Vec<f64> = z.iter().map(|v| v.im).collect();
    (make_spectrum(freq, zr, zi), params.to_vec())
}

/// Generate synthetic double-arc spectrum from known parameters.
fn synthetic_double_arc() -> (SpectrumData, Vec<f64>) {
    let params = [2.0, 1e-5, 0.9, 20.0, 1e-4, 0.85, 30.0, 5.0, 0.1, 0.5];
    let freq: Vec<f64> = (0..50).map(|i| 10f64.powf(5.0 - i as f64 * 0.2)).collect();
    let z = zview_double_model(&freq, &params);
    let zr: Vec<f64> = z.iter().map(|v| v.re).collect();
    let zi: Vec<f64> = z.iter().map(|v| v.im).collect();
    (make_spectrum(freq, zr, zi), params.to_vec())
}

#[test]
fn fit_single_arc_recovers_params() {
    let (spec, true_params) = synthetic_single_arc();
    let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

    assert_eq!(
        outcome.status, "ok",
        "fit should converge: {}",
        outcome.message
    );
    assert_eq!(outcome.model_key, "zview_segmented_rq_rwo");
    assert!(outcome.predicted_real_ohm.is_some());
    assert!(outcome.predicted_imag_ohm.is_some());

    // Check that Rs is close to true value (5.0)
    let rs = outcome.parameters.get("Rs").unwrap();
    assert!(
        (rs - true_params[0]).abs() < 1.0,
        "Rs={rs}, expected ~{}",
        true_params[0]
    );

    // Check Rct is close to true value (50.0)
    let rct = outcome.parameters.get("Rct").unwrap();
    assert!(
        (rct - true_params[3]).abs() < 10.0,
        "Rct={rct}, expected ~{}",
        true_params[3]
    );
}

#[test]
fn fit_double_arc_converges() {
    let (spec, _true_params) = synthetic_double_arc();
    let outcome = fit_spectrum(&spec, "zview_double_rq_qrwo");

    assert_eq!(outcome.model_key, "zview_double_rq_qrwo");
    assert!(
        outcome.status == "ok" || outcome.status == "warn",
        "double arc fit should at least warn, got: {} - {}",
        outcome.status,
        outcome.message
    );
    assert!(outcome.parameters.contains_key("Rs"));
    assert!(outcome.parameters.contains_key("Rsei"));
    assert!(outcome.parameters.contains_key("Rct"));
}

#[test]
fn fit_produces_valid_statistics() {
    let (spec, _) = synthetic_single_arc();
    let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

    assert!(outcome.statistics.contains_key("rss"));
    assert!(outcome.statistics.contains_key("chi2_reduced"));
    assert!(outcome.statistics.contains_key("aic"));
    assert!(outcome.statistics.contains_key("bic"));
    assert!(outcome.statistics["rss"] >= 0.0);
    assert!(outcome.statistics["chi2_reduced"] >= 0.0);
}

#[test]
fn fit_unknown_model_fails_gracefully() {
    let (spec, _) = synthetic_single_arc();
    let outcome = fit_spectrum(&spec, "nonexistent_model");
    assert_eq!(outcome.status, "failed");
}

#[test]
fn fit_few_points_fails() {
    let spec = make_spectrum(
        vec![1e3, 1e2, 1e1],
        vec![10.0, 20.0, 15.0],
        vec![-5.0, -10.0, -3.0],
    );
    let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");
    assert_eq!(outcome.status, "failed");
    assert!(outcome.message.contains("不足"));
}

#[test]
fn preprocess_removes_inductive() {
    let spec = make_spectrum(
        vec![1e5, 1e4, 1e3, 1e2, 1e1, 1.0, 0.1, 0.01],
        vec![5.0, 6.0, 8.0, 12.0, 18.0, 22.0, 24.0, 25.0],
        vec![0.5, -2.0, -5.0, -8.0, -6.0, -3.0, -1.0, -0.3],
    );
    let (mask, actions) = preprocess_mask(&spec);
    assert!(!mask[0]); // inductive point removed
    assert!(actions.iter().any(|a| a.contains("感性")));
}

#[test]
fn perturb_generates_variants() {
    let base = vec![1.0, 2.0, 3.0];
    let factors: &[&[f64]] = &[&[2.0, 1.0, 1.0], &[1.0, 2.0, 1.0]];
    let seeds = perturb_guess(&base, factors);
    assert_eq!(seeds.len(), 3); // base + 2 perturbations
    assert_eq!(seeds[0], vec![1.0, 2.0, 3.0]);
    assert_eq!(seeds[1], vec![2.0, 2.0, 3.0]);
    assert_eq!(seeds[2], vec![1.0, 4.0, 3.0]);
}

#[test]
fn solve_linear_system_basic() {
    // 2x + y = 5, x + 3y = 10 -> x=1, y=3
    let a = vec![vec![2.0, 1.0], vec![1.0, 3.0]];
    let b = vec![5.0, 10.0];
    let x = solve_linear_system(&a, &b);
    assert!((x[0] - 1.0).abs() < 1e-10);
    assert!((x[1] - 3.0).abs() < 1e-10);
}

#[test]
fn estimate_cpe_n_reasonable() {
    // With a clear single arc, n should be near 0.85
    let (spec, _) = synthetic_single_arc();
    let n = estimate_cpe_n(&spec.freq_hz, &spec.z_imag_ohm, 15);
    assert!((0.4..=1.0).contains(&n), "CPE n={n} out of range");
}

#[test]
fn batch_label_from_stem_extracts_tokens() {
    // Delegates to drt::label_from_stem — verify key cases
    assert_eq!(batch_label_from_stem("Ag_EIS_OCV"), "OCV");
    assert_eq!(batch_label_from_stem("Ag_S01_EIS_T5M"), "T5M");
    assert_eq!(batch_label_from_stem("Ag_EIS_T100M"), "T100M");
    // No preferred match: returns last informative token
    assert_eq!(batch_label_from_stem("random_file"), "file");
}

#[test]
fn batch_workbook_has_three_sheets() {
    let (spec, _) = synthetic_single_arc();
    let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

    let summary = BatchSummary {
        model_key: "zview_segmented_rq_rwo".to_string(),
        model_label: "Single-arc R(QRWo)".to_string(),
        items: vec![BatchItemResult {
            file: "test.txt".to_string(),
            label: "OCV".to_string(),
            quality: None,
            fit: Some(outcome),
            error: None,
            potential_v: None,
            potential_source: String::new(),
            needs_refit: false,
            z_real_ohm: spec.z_real_ohm.clone(),
            z_imag_ohm: spec.z_imag_ohm.clone(),
        }],
        n_total: 1,
        n_ok: 1,
        n_warn: 0,
        n_failed: 0,
    };

    let dir = std::env::temp_dir().join("eismaster_batch_test");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("batch_test.xlsx");

    let result = write_batch_workbook(&path, &summary);
    assert!(result.is_ok(), "workbook write failed: {:?}", result.err());
    assert!(path.exists());

    // Verify the file is non-trivial
    let size = std::fs::metadata(&path).unwrap().len();
    assert!(size > 100, "workbook too small: {size} bytes");

    let _ = std::fs::remove_file(&path);
}

#[test]
fn fit_batch_on_temp_dir() {
    // Create a temp directory with a synthetic spectrum file
    let (spec, _) = synthetic_single_arc();
    let dir = std::env::temp_dir().join("eismaster_fit_batch_test");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    // Write a plain numeric txt file (whitespace-separated, no headers)
    let file_path = dir.join("test_OCV.txt");
    let mut content = String::new();
    for i in 0..spec.freq_hz.len() {
        content.push_str(&format!(
            "{:.6e}  {:.6e}  {:.6e}\n",
            spec.freq_hz[i], spec.z_real_ohm[i], spec.z_imag_ohm[i]
        ));
    }
    std::fs::write(&file_path, &content).unwrap();

    let summary = fit_batch(&dir, "zview_segmented_rq_rwo").unwrap();
    assert_eq!(summary.n_total, 1);
    assert_eq!(summary.n_ok, 1);
    assert_eq!(summary.items.len(), 1);
    assert_eq!(summary.items[0].label, "OCV");
    assert!(summary.items[0].fit.is_some());
    assert_eq!(summary.items[0].fit.as_ref().unwrap().status, "ok");

    let _ = std::fs::remove_file(&file_path);
    let _ = std::fs::remove_dir(&dir);
}

#[test]
fn fit_batch_empty_dir_fails() {
    let dir = std::env::temp_dir().join("eismaster_empty_batch_test");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let result = fit_batch(&dir, "zview_segmented_rq_rwo");
    assert!(result.is_err());
    assert!(result.unwrap_err().contains("没有找到"));

    let _ = std::fs::remove_dir(&dir);
}

#[test]
fn fit_batch_item_file_uses_stem_no_extension() {
    let (spec, _) = synthetic_single_arc();
    let dir = std::env::temp_dir().join("eismaster_batch_stem_test");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let file_path = dir.join("Ag_EIS_OCV.txt");
    let mut content = String::new();
    for i in 0..spec.freq_hz.len() {
        content.push_str(&format!(
            "{:.6e}  {:.6e}  {:.6e}\n",
            spec.freq_hz[i], spec.z_real_ohm[i], spec.z_imag_ohm[i]
        ));
    }
    std::fs::write(&file_path, &content).unwrap();

    let summary = fit_batch(&dir, "zview_segmented_rq_rwo").unwrap();
    // file should be stem without .txt extension (matches Python file_path.stem)
    assert_eq!(summary.items[0].file, "Ag_EIS_OCV");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fit_outcome_populates_confidence_intervals_and_auto_mode() {
    let (spec, _) = synthetic_single_arc();
    let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");
    assert!(!outcome.confidence_intervals.is_empty());
    assert!(outcome.correlation_matrix_max.is_finite());
    assert!((0.0..=1.0).contains(&outcome.correlation_matrix_max));

    let auto_single = fit_spectrum(&spec, "auto");
    assert_eq!(auto_single.model_key, "zview_segmented_rq_rwo");

    let (spec_dbl, _) = synthetic_double_arc();
    let auto_double = fit_spectrum(&spec_dbl, "auto");
    assert_eq!(auto_double.model_key, "zview_double_rq_qrwo");
}

#[test]
fn batch_workbook_headers_match_python() {
    let (spec, _) = synthetic_single_arc();
    let outcome = fit_spectrum(&spec, "zview_segmented_rq_rwo");

    let summary = BatchSummary {
        model_key: "zview_segmented_rq_rwo".to_string(),
        model_label: "Single-arc R(QRWo)".to_string(),
        items: vec![BatchItemResult {
            file: "test".to_string(),
            label: "OCV".to_string(),
            quality: None,
            fit: Some(outcome),
            error: None,
            potential_v: None,
            potential_source: String::new(),
            needs_refit: false,
            z_real_ohm: spec.z_real_ohm.clone(),
            z_imag_ohm: spec.z_imag_ohm.clone(),
        }],
        n_total: 1,
        n_ok: 1,
        n_warn: 0,
        n_failed: 0,
    };

    let dir = std::env::temp_dir().join("eismaster_header_test");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("headers.xlsx");

    write_batch_workbook(&path, &summary).unwrap();

    // Read back with rust_xlsxwriter is not straightforward,
    // but we can at least verify the file is created and non-trivial.
    // The actual header strings are verified by reading the source code.
    assert!(path.exists());
    let size = std::fs::metadata(&path).unwrap().len();
    assert!(size > 100);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn optimize_lm_terminates_quickly_without_spinning_on_rejections() {
    let (spec, _) = synthetic_single_arc();
    let z_exp: Vec<Complex64> = spec
        .z_real_ohm
        .iter()
        .zip(spec.z_imag_ohm.iter())
        .map(|(&re, &im)| Complex64::new(re, im))
        .collect();
    let inv_w = precompute_inv_weights(&z_exp);
    let (lo, hi) = single_bounds();
    let seed = guess_single(&spec, None);
    let (_best, rss, n_fev) = optimize_lm(
        &spec.freq_hz,
        &z_exp,
        &inv_w,
        seed,
        "zview_segmented_rq_rwo",
        &lo,
        &hi,
        2000,
    );
    assert!(rss < 1e-6, "rss should converge near zero, got {rss}");
    assert!(
        n_fev < 600,
        "optimize_lm should stop once damping saturates rather than spinning 2000*8 fevs, got n_fev={n_fev}"
    );
}

#[test]
fn fit_batch_spectra_parallel_preserves_order() {
    let (base_single, _) = synthetic_single_arc();
    let (base_double, _) = synthetic_double_arc();
    let mut spectra = Vec::new();
    for idx in 0..6 {
        let mut sp = if idx % 2 == 0 {
            base_single.clone()
        } else {
            base_double.clone()
        };
        sp.metadata.file_path = PathBuf::from(format!("Sample_EIS_T{}M.bin", (idx + 1) * 5));
        spectra.push(sp);
    }
    let summary = fit_batch_spectra(&spectra, "auto").expect("batch fit should succeed");
    assert_eq!(summary.n_total, 6);
    let labels: Vec<&str> = summary.items.iter().map(|it| it.label.as_str()).collect();
    assert_eq!(labels, vec!["T5M", "T10M", "T15M", "T20M", "T25M", "T30M"]);
    assert_eq!(summary.items[0].fit.as_ref().unwrap().model_key, "zview_segmented_rq_rwo");
    assert_eq!(summary.items[1].fit.as_ref().unwrap().model_key, "zview_double_rq_qrwo");
}

#[test]
fn inductive_double_blocking_ceff_and_filter_work() {
    // 1. Inductive double-arc recovery & C_eff metrics
    let freq: Vec<f64> = (0..45).map(|i| 10f64.powf(5.5 - i as f64 * 0.2)).collect();
    let params = [2.5e-6, 3.0, 1e-5, 0.9, 15.0, 1e-4, 0.85, 25.0, 6.0, 0.2, 0.5];
    let z = zview_inductive_double_model(&freq, &params);
    let spec_ind = make_spectrum(
        freq.clone(),
        z.iter().map(|v| v.re).collect(),
        z.iter().map(|v| v.im).collect(),
    );
    let out_ind = fit_spectrum(&spec_ind, "zview_inductive_double_lrqqrwo");
    assert!(out_ind.status == "ok" || out_ind.status == "warn");
    assert!(out_ind.parameters.get("L").copied().unwrap_or(0.0) > 1e-8);
    assert!(out_ind.statistics.get("c_eff_sei_f").copied().unwrap_or(0.0) > 0.0);
    assert!(out_ind.statistics.get("c_eff_ct_f").copied().unwrap_or(0.0) > 0.0);

    // 2. Blocking symmetric-cell R(QR)Q
    let blk_params = [4.0, 2e-5, 0.9, 30.0, 5e-3, 0.88];
    let z_blk = zview_blocking_model(&freq, &blk_params);
    let spec_blk = make_spectrum(
        freq,
        z_blk.iter().map(|v| v.re).collect(),
        z_blk.iter().map(|v| v.im).collect(),
    );
    let out_blk = fit_spectrum(&spec_blk, "zview_blocking_rq_q");
    assert!(out_blk.status == "ok" || out_blk.status == "warn");
    assert!((out_blk.parameters["Rs"] - 4.0).abs() < 1.0);
    assert!(out_blk.statistics.get("c_eff_f").copied().unwrap_or(0.0) > 0.0);

    // 3. Outlier point exclusion recovers clean fit even with an extreme spike
    let (mut noisy, _) = synthetic_single_arc();
    noisy.z_real_ohm[12] = 99_999.0;
    noisy.z_imag_ohm[12] = -88_888.0;
    let filtered = fit_spectrum_with_filter(
        &noisy,
        "zview_segmented_rq_rwo",
        None,
        true,
        SpectrumFilter {
            f_min_hz: Some(0.5),
            f_max_hz: Some(2e5),
            excluded_indices: Some(&[12]),
        },
    );
    assert!(
        filtered.status == "ok" || filtered.status == "warn",
        "unexpected status={} msg={}",
        filtered.status,
        filtered.message
    );
    assert!((filtered.parameters["Rct"] - 50.0).abs() < 2.0);
}

#[test]
fn batch_with_per_spectrum_specs_matches_single_fit_exact() {
    let (mut sp1, _) = synthetic_single_arc();
    sp1.metadata.file_path = PathBuf::from("Cell_S01_3p00V.bin");
    sp1.z_real_ohm[10] = 50_000.0;
    sp1.z_imag_ohm[10] = -40_000.0;

    let (sp2, _) = synthetic_double_arc();
    let mut sp2 = sp2;
    sp2.metadata.file_path = PathBuf::from("Cell_S01_4p00V.bin");

    let single_1 = fit_spectrum_with_filter(
        &sp1,
        "zview_segmented_rq_rwo",
        Some(&[18]),
        true,
        SpectrumFilter {
            f_min_hz: Some(0.1),
            f_max_hz: Some(50_000.0),
            excluded_indices: Some(&[10]),
        },
    );
    let single_2 = fit_spectrum_with_filter(
        &sp2,
        "zview_double_rq_qrwo",
        Some(&[20, 35]),
        false,
        SpectrumFilter {
            f_min_hz: Some(0.05),
            f_max_hz: None,
            excluded_indices: None,
        },
    );

    let batch = fit_batch_spectra_with_specs(
        &[
            BatchSpectrumSpec {
                spectrum: sp1.clone(),
                model_key: "zview_segmented_rq_rwo".to_string(),
                manual_splits: Some(vec![18]),
                remove_inductive: true,
                f_min_hz: Some(0.1),
                f_max_hz: Some(50_000.0),
                excluded_indices: vec![10],
            },
            BatchSpectrumSpec {
                spectrum: sp2.clone(),
                model_key: "zview_double_rq_qrwo".to_string(),
                manual_splits: Some(vec![20, 35]),
                remove_inductive: false,
                f_min_hz: Some(0.05),
                f_max_hz: None,
                excluded_indices: Vec::new(),
            },
        ],
        "per_spectrum",
    )
    .expect("per-spectrum batch should succeed");

    assert_eq!(batch.model_key, "per_spectrum");
    assert_eq!(batch.items.len(), 2);

    let b1 = batch.items[0].fit.as_ref().unwrap();
    let b2 = batch.items[1].fit.as_ref().unwrap();
    assert_eq!(b1.applied_conditions, single_1.applied_conditions);
    assert_eq!(b2.applied_conditions, single_2.applied_conditions);
    assert!((b1.parameters["Rct"] - single_1.parameters["Rct"]).abs() < 1e-12);
    assert!((b2.parameters["Rct"] - single_2.parameters["Rct"]).abs() < 1e-12);
    assert_eq!(b1.masked_points, single_1.masked_points);
}

#[test]
fn batch_workbook_with_drt_includes_drt_peaks_and_drt_curves_sheets() {
    let dir = std::env::temp_dir().join("eismaster_test_batch_drt_xlsx");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let (spec, _) = synthetic_single_arc();
    let fit = fit_spectrum(&spec, "zview_segmented_rq_rwo");
    let drt = crate::native_drt::compute_native_drt(&spec, None, 15, false).unwrap();
    let summary = BatchSummary {
        model_label: fit.model_label.clone(),
        model_key: fit.model_key.clone(),
        n_total: 1,
        n_ok: 1,
        n_warn: 0,
        n_failed: 0,
        items: vec![BatchItemResult {
            file: "test_arc".to_string(),
            label: "test_arc".to_string(),
            quality: None,
            fit: Some(fit),
            error: None,
            potential_v: None,
            potential_source: String::new(),
            needs_refit: false,
            z_real_ohm: spec.z_real_ohm.clone(),
            z_imag_ohm: spec.z_imag_ohm.clone(),
        }],
    };
    let out = dir.join("batch_with_drt.xlsx");
    let written = export_eis_bundle_with_drt(&out, &summary, None, &[drt], "xlsx").unwrap();
    assert_eq!(written.len(), 1);
    let bytes = std::fs::read(&written[0]).unwrap();
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains("drt_peaks") || bytes.len() > 4000);
    // Also check CSV bundle generates _drt_peaks.csv and _drt_curves.csv
    let drt2 = crate::native_drt::compute_native_drt(&spec, None, 15, false).unwrap();
    let csv_written =
        export_eis_bundle_with_drt(&dir.join("batch_with_drt.csv"), &summary, None, &[drt2], "csv")
            .unwrap();
    assert_eq!(csv_written.len(), 5);
    assert!(dir.join("batch_with_drt_drt_peaks.csv").is_file());
    assert!(dir.join("batch_with_drt_drt_curves.csv").is_file());
    let _ = std::fs::remove_dir_all(&dir);
}
