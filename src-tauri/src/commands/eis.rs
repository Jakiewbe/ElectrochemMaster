use std::fs;
use std::path::{Path, PathBuf};

use eismaster_core::drt::label_from_stem;
use eismaster_core::fitting::{
    export_eis_bundle_with_drt, fit_batch_spectra, fit_batch_spectra_with_specs,
    fit_spectrum_with_filter, model_label, BatchItemResult, BatchSpectrumSpec, BatchSummary,
    FitOutcome, SpectrumFilter,
};
use eismaster_core::models::SpectrumData;
use eismaster_core::native_drt::NativeDrtResult;
use eismaster_core::quality::{
    assess_spectrum_quality, run_lin_kk_filtered, LinKkResult, QualityReport,
};
use eismaster_core::segmentation::{detect_segments, SegmentDetection};
use eismaster_core::{parse_any_spectrum, parse_spectrum_bytes};
use serde::Serialize;
use tauri::command;

use super::run_blocking;

#[command]
pub async fn parse_file(path: String) -> Result<SpectrumData, String> {
    run_blocking(move || parse_any_spectrum(Path::new(&path))).await
}

#[command]
pub async fn parse_eis_bytes_cmd(file_name: String, bytes: Vec<u8>) -> Result<SpectrumData, String> {
    run_blocking(move || parse_spectrum_bytes(Path::new(&file_name), &bytes)).await
}

#[command]
pub async fn parse_folder(dir: String) -> Result<Vec<SpectrumData>, String> {
    run_blocking(move || {
        let dir_path = Path::new(&dir);
        if !dir_path.is_dir() {
            return Err(format!("目录不存在: {dir}"));
        }

        let entries: Vec<PathBuf> = fs::read_dir(dir_path)
            .map_err(|e| format!("无法读取目录: {e}"))?
            .filter_map(|e| e.ok().map(|v| v.path()))
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|ext| ext.to_str())
                        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "txt" | "csv" | "bin"))
                        .unwrap_or(false)
            })
            .collect();

        let mut results = Vec::new();
        for path in &entries {
            if let Ok(spectrum) = parse_any_spectrum(path) {
                results.push(spectrum);
            }
        }

        if results.is_empty() {
            return Err(
                "所选文件夹中未找到有效的 EIS 阻抗文件（.bin / .txt / .csv）。".to_string(),
            );
        }

        results.sort_by(|a, b| {
            let dt_cmp = match (a.metadata.acquired_at, b.metadata.acquired_at) {
                (Some(a_dt), Some(b_dt)) => a_dt.cmp(&b_dt),
                (None, Some(_)) => std::cmp::Ordering::Less,
                (Some(_), None) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            };
            dt_cmp.then_with(|| {
                a.display_name()
                    .to_ascii_lowercase()
                    .cmp(&b.display_name().to_ascii_lowercase())
            })
        });

        Ok(results)
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
pub struct InspectDataResult {
    pub n_points: usize,
    pub quality: QualityReport,
    pub segmentation: SegmentDetection,
}

#[command]
pub async fn inspect_spectrum_data(
    spectrum: SpectrumData,
    mode: Option<String>,
    manual_splits: Option<Vec<usize>>,
) -> Result<InspectDataResult, String> {
    run_blocking(move || {
        let quality = assess_spectrum_quality(&spectrum);
        let seg_mode = mode.as_deref().unwrap_or("auto");
        let ms1 = manual_splits.as_ref().and_then(|s| s.first().copied());
        let ms2 = manual_splits.as_ref().and_then(|s| s.get(1).copied());
        let segmentation = detect_segments(&spectrum, seg_mode, ms1, ms2, None, None);
        Ok(InspectDataResult {
            n_points: spectrum.n_points(),
            quality,
            segmentation,
        })
    })
    .await
}

#[command]
pub async fn run_lin_kk_cmd(
    spectrum: SpectrumData,
    f_min_hz: Option<f64>,
    f_max_hz: Option<f64>,
    excluded_indices: Option<Vec<usize>>,
) -> Result<LinKkResult, String> {
    run_blocking(move || {
        run_lin_kk_filtered(
            &spectrum,
            f_min_hz,
            f_max_hz,
            excluded_indices.as_deref(),
        )
    })
    .await
}

#[command]
pub async fn fit_spectrum_data(
    spectrum: SpectrumData,
    model_key: String,
    manual_splits: Option<Vec<usize>>,
    remove_inductive: Option<bool>,
    f_min_hz: Option<f64>,
    f_max_hz: Option<f64>,
    excluded_indices: Option<Vec<usize>>,
) -> Result<FitOutcome, String> {
    run_blocking(move || {
        Ok(fit_spectrum_with_filter(
            &spectrum,
            &model_key,
            manual_splits.as_deref(),
            remove_inductive.unwrap_or(true),
            SpectrumFilter {
                f_min_hz,
                f_max_hz,
                excluded_indices: excluded_indices.as_deref(),
            },
        ))
    })
    .await
}

#[command]
pub async fn fit_batch_spectra_cmd(
    spectra: Vec<SpectrumData>,
    model_key: String,
) -> Result<BatchSummary, String> {
    run_blocking(move || fit_batch_spectra(&spectra, &model_key)).await
}

#[command]
pub async fn fit_batch_with_specs_cmd(
    specs: Vec<BatchSpectrumSpec>,
    summary_model_key: String,
) -> Result<BatchSummary, String> {
    run_blocking(move || fit_batch_spectra_with_specs(&specs, &summary_model_key)).await
}

#[command]
pub async fn export_eis_data_cmd(
    output_path: String,
    spectra: Vec<SpectrumData>,
    fits: Vec<Option<FitOutcome>>,
    fmt: String,
    single_mode: bool,
    potentials: Option<Vec<Option<f64>>>,
    potential_sources: Option<Vec<String>>,
    needs_refits: Option<Vec<bool>>,
    drt_results: Option<Vec<NativeDrtResult>>,
) -> Result<Vec<String>, String> {
    run_blocking(move || {
        if spectra.is_empty() {
            return Err("没有可导出的阻抗谱图。".to_string());
        }
        let mut items = Vec::with_capacity(spectra.len());
        let mut n_ok = 0usize;
        let mut n_warn = 0usize;
        let mut n_failed = 0usize;

        for (idx, spec) in spectra.iter().enumerate() {
            let stem = spec
                .metadata
                .file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("spectrum");
            let fit = fits.get(idx).cloned().flatten();
            if let Some(ref f) = fit {
                match f.status.as_str() {
                    "ok" => n_ok += 1,
                    "warn" => n_warn += 1,
                    _ => n_failed += 1,
                }
            }
            let potential_v = potentials.as_ref().and_then(|v| v.get(idx).copied()).flatten();
            let potential_source = potential_sources
                .as_ref()
                .and_then(|v| v.get(idx))
                .cloned()
                .unwrap_or_default();
            let needs_refit = needs_refits
                .as_ref()
                .and_then(|v| v.get(idx).copied())
                .unwrap_or(false);
            items.push(BatchItemResult {
                file: stem.to_string(),
                label: label_from_stem(stem),
                quality: Some(assess_spectrum_quality(spec)),
                fit,
                error: None,
                potential_v,
                potential_source,
                needs_refit,
                z_real_ohm: spec.z_real_ohm.clone(),
                z_imag_ohm: spec.z_imag_ohm.clone(),
            });
        }

        let first_model = items
            .iter()
            .find_map(|it| it.fit.as_ref().map(|f| f.model_key.clone()))
            .unwrap_or_else(|| "raw".to_string());
        let summary = BatchSummary {
            model_label: model_label(&first_model).to_string(),
            model_key: first_model,
            n_total: items.len(),
            n_ok,
            n_warn,
            n_failed,
            items,
        };

        let single_qual;
        let single_report = if single_mode && spectra.len() == 1 {
            if let Some(Some(ref f)) = fits.first() {
                single_qual = assess_spectrum_quality(&spectra[0]);
                Some((&spectra[0], &single_qual, f))
            } else {
                None
            }
        } else {
            None
        };

        let drt_slice = drt_results.unwrap_or_default();
        let written = export_eis_bundle_with_drt(
            Path::new(&output_path),
            &summary,
            single_report,
            &drt_slice,
            &fmt,
        )?;
        Ok(written
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect())
    })
    .await
}
