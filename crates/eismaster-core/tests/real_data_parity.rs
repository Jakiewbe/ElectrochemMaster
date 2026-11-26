use std::path::{Path, PathBuf};

use eismaster_core::cc::{load_cc_segments_from_folder, merge_cc_segments};
use eismaster_core::fitting::{
    export_eis_bundle, fit_batch_spectra_with_specs, fit_spectrum, fit_spectrum_with_filter,
    BatchSpectrumSpec, SpectrumFilter,
};
use eismaster_core::matlab_drt::{
    discover_matlab_executable, execute_matlab_drt_pipeline, MatlabDrtConfig,
};
use eismaster_core::native_drt::{compute_native_drt, export_native_drt_workbook};
use eismaster_core::parse_any_spectrum;
use eismaster_core::quality::{assess_spectrum_quality, run_lin_kk_test};

#[test]
fn synthetic_fixture_single_batch_parity_and_exports() {
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/plain_numeric_eis.txt");
    let sp = parse_any_spectrum(&fixture).expect("parse plain_numeric_eis.txt");
    assert!(sp.n_points() >= 50);

    let kk = run_lin_kk_test(&sp).expect("Lin-KK should run on synthetic EIS fixture");
    assert!(kk.rms_residual_pct.is_finite());

    let drt = compute_native_drt(&sp, None, 15, false)
        .expect("Native DRT should converge on synthetic EIS fixture");
    assert!(drt.rs_ohm >= 0.0);

    let excluded = [1usize, 3usize];
    let single = fit_spectrum_with_filter(
        &sp,
        "zview_segmented_rq_rwo",
        Some(&[24]),
        true,
        SpectrumFilter {
            f_min_hz: Some(0.05),
            f_max_hz: Some(80_000.0),
            excluded_indices: Some(&excluded),
        },
    );
    assert!(single.status == "ok" || single.status == "warn");

    let specs = vec![BatchSpectrumSpec {
        spectrum: sp.clone(),
        model_key: "zview_segmented_rq_rwo".to_string(),
        manual_splits: Some(vec![24]),
        remove_inductive: true,
        f_min_hz: Some(0.05),
        f_max_hz: Some(80_000.0),
        excluded_indices: excluded.to_vec(),
    }];
    let batch = fit_batch_spectra_with_specs(&specs, "per_spectrum").expect("per_spectrum batch");
    let bf = batch.items[0].fit.as_ref().expect("batch fit item");
    assert_eq!(bf.applied_conditions, single.applied_conditions);
    assert_eq!(bf.masked_points, single.masked_points);
    for (k, v) in &single.parameters {
        let bv = bf.parameters.get(k).copied().unwrap_or(f64::NAN);
        assert!((v - bv).abs() < 1e-12, "param {k}: single={v} vs batch={bv}");
    }

    let out_dir = std::env::temp_dir().join("ecm_parity_export_check");
    let _ = std::fs::remove_dir_all(&out_dir);
    std::fs::create_dir_all(&out_dir).unwrap();

    let xlsx_paths =
        export_eis_bundle(&out_dir.join("cohort.xlsx"), &batch, None, "xlsx").expect("xlsx");
    assert!(std::fs::metadata(&xlsx_paths[0]).unwrap().len() > 2000);

    let csv_paths =
        export_eis_bundle(&out_dir.join("cohort.csv"), &batch, None, "csv").expect("csv");
    assert_eq!(csv_paths.len(), 3);
    let rct_csv = std::fs::read_to_string(&csv_paths[1]).unwrap();
    assert_eq!(rct_csv.lines().next().unwrap_or(""), "label,file,Rs,Rct,Rsei,Wo_R,Wo_T,Wo_P");

    let drt_xlsx = out_dir.join("native_drt.xlsx");
    export_native_drt_workbook(&drt_xlsx, &[drt]).expect("export native drt xlsx");
    assert!(std::fs::metadata(&drt_xlsx).unwrap().len() > 2000);

    let _ = std::fs::remove_dir_all(&out_dir);
}

#[test]
fn external_chi_folder_eis_and_cc_integration_when_configured() {
    let Some(dir_os) = std::env::var_os("ECM_TEST_CHI_DIR") else {
        return;
    };
    let chi_dir = Path::new(&dir_os);
    if !chi_dir.is_dir() {
        return;
    }

    let segments = load_cc_segments_from_folder(chi_dir)
        .expect("load CP CC segments from configured folder");
    if !segments.is_empty() {
        let curves = merge_cc_segments(&segments).expect("merge CC curves");
        assert!(!curves.is_empty());
    }
}

#[test]
fn external_matlab_drt_pipeline_when_configured() {
    let Some(matlab_exe) = discover_matlab_executable() else {
        return;
    };
    let Some(eis_os) = std::env::var_os("ECM_TEST_EIS_BIN") else {
        return;
    };
    let eis_bin = Path::new(&eis_os);
    if !eis_bin.is_file() {
        return;
    }

    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("repo root");
    let clean_str = |p: PathBuf| -> String {
        let s = p.to_string_lossy().to_string();
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
    };

    let bridge_dir = repo_root.join("matlab_bridge");
    let drttools_dir = repo_root.join("matlab-DRTtools-local");
    let out_dir = std::env::temp_dir().join("electrochemmaster_matlab_drt_test");
    let _ = std::fs::remove_dir_all(&out_dir);

    let spec = parse_any_spectrum(eis_bin).expect("parse configured EIS spectrum");
    assert!(spec.n_points() >= 5);
    let quality = assess_spectrum_quality(&spec);
    assert!(!quality.status.is_empty());
    let fit = fit_spectrum(&spec, "auto");
    assert!(fit.status == "ok" || fit.status == "warn");

    let config = MatlabDrtConfig {
        matlab_exe: clean_str(matlab_exe),
        drttools_dir: clean_str(drttools_dir),
        matlab_bridge_dir: clean_str(bridge_dir),
        ..MatlabDrtConfig::default()
    };

    let res = execute_matlab_drt_pipeline(&config, &[spec], &out_dir, "logtau", &[-3.0, 0.0])
        .expect("MATLAB DRT pipeline should execute");
    assert_eq!(res.return_code, Some(0));
    let _ = std::fs::remove_dir_all(&out_dir);
}
