//! CLI benchmark runner for CHI EIS single-spectrum and batch fitting.
//!
//! Pass spectrum file paths as CLI arguments (or omit arguments to run against
//! the built-in synthetic test fixtures):
//! `cargo run -p eismaster-core --example eis_baseline_runner --release -- <file1.bin> <file2.txt>`

use std::path::{Path, PathBuf};

use eismaster_core::fitting::{
    export_eis_bundle, fit_batch_spectra, fit_spectrum_with_filter, SpectrumFilter,
};
use eismaster_core::parse_any_spectrum;
use eismaster_core::quality::assess_spectrum_quality;
use eismaster_core::segmentation::detect_segments;

fn fmt_opt(v: Option<f64>) -> String {
    match v {
        Some(x) if x.is_finite() => format!("{x:.6}"),
        _ => "null".to_string(),
    }
}

fn main() {
    let args: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let default_fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/plain_numeric_eis.txt");
    let inputs = if args.is_empty() {
        vec![default_fixture]
    } else {
        args
    };

    let mut spectra = Vec::new();
    println!("=== SINGLE-SPECTRUM RUNS (ElectrochemMaster) ===");
    for p in &inputs {
        if !Path::new(p).is_file() {
            println!("SKIP missing file: {}", p.display());
            continue;
        }
        let sp = parse_any_spectrum(p).expect("parse spectrum");
        let seg = detect_segments(&sp, "single", None, None, None, None);
        let fit = fit_spectrum_with_filter(&sp, "auto", None, true, SpectrumFilter::default());
        let used_pts = sp.n_points().saturating_sub(fit.masked_points);
        let f_min = sp.freq_hz.iter().copied().fold(f64::INFINITY, f64::min);
        let f_max = sp.freq_hz.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        println!(
            "file={} | res={} | status={} | pts={}/{} (masked={}) | f=[{f_min:.4},{f_max:.1}] | splits={:?} | Rs={} | Rsei={} | Rct={} | Wo_R={} | chi2={}",
            sp.display_name(),
            fit.model_key,
            fit.status,
            used_pts,
            sp.n_points(),
            fit.masked_points,
            seg.split_indices,
            fmt_opt(fit.parameters.get("Rs").copied()),
            fmt_opt(fit.parameters.get("Rsei").copied()),
            fmt_opt(fit.parameters.get("Rct").copied()),
            fmt_opt(fit.parameters.get("Wo_R").copied()),
            fmt_opt(fit.statistics.get("chi2_reduced").copied()),
        );
        spectra.push(sp);
    }

    if spectra.is_empty() {
        return;
    }

    println!("=== BATCH AUTO RUN (fit_batch_spectra 'auto') ===");
    let batch = fit_batch_spectra(&spectra, "auto").expect("batch fit");
    for it in &batch.items {
        let f = it.fit.as_ref();
        println!(
            "file={} | label={} | model={} | status={} | masked={} | Rs={} | Rsei={} | Rct={} | Wo_R={}",
            it.file,
            it.label,
            f.map(|x| x.model_key.as_str()).unwrap_or("none"),
            f.map(|x| x.status.as_str()).unwrap_or("none"),
            f.map(|x| x.masked_points).unwrap_or(0),
            fmt_opt(f.and_then(|x| x.parameters.get("Rs").copied())),
            fmt_opt(f.and_then(|x| x.parameters.get("Rsei").copied())),
            fmt_opt(f.and_then(|x| x.parameters.get("Rct").copied())),
            fmt_opt(f.and_then(|x| x.parameters.get("Wo_R").copied())),
        );
    }

    let tmp_dir = std::env::temp_dir().join("ecm_baseline_runner_export");
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).unwrap();
    if let (Some(sp0), Some(f0)) = (spectra.first(), batch.items.first().and_then(|i| i.fit.as_ref())) {
        let q0 = assess_spectrum_quality(sp0);
        let single_files = export_eis_bundle(
            &tmp_dir.join("single_fit.xlsx"),
            &fit_batch_spectra(std::slice::from_ref(sp0), &f0.model_key).unwrap(),
            Some((sp0, &q0, f0)),
            "xlsx",
        )
        .expect("single xlsx export");
        println!("Single XLSX exported: {}", single_files[0].display());
    }
    let batch_files = export_eis_bundle(&tmp_dir.join("batch_cohort.xlsx"), &batch, None, "xlsx")
        .expect("batch xlsx export");
    println!("Batch XLSX exported: {}", batch_files[0].display());
    let _ = std::fs::remove_dir_all(&tmp_dir);
}
