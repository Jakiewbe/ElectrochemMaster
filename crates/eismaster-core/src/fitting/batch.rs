use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::models::SpectrumData;
use crate::parse_any_spectrum;
use crate::quality::{assess_spectrum_quality, QualityReport};

use super::models::model_label;
use super::{fit_spectrum, fit_spectrum_with_filter, FitOutcome, SpectrumFilter};

fn default_true() -> bool {
    true
}

/// Per-spectrum fit specification used when running batch fitting (either per-spectrum or uniform).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSpectrumSpec {
    pub spectrum: SpectrumData,
    pub model_key: String,
    #[serde(default)]
    pub manual_splits: Option<Vec<usize>>,
    #[serde(default = "default_true")]
    pub remove_inductive: bool,
    #[serde(default)]
    pub f_min_hz: Option<f64>,
    #[serde(default)]
    pub f_max_hz: Option<f64>,
    #[serde(default)]
    pub excluded_indices: Vec<usize>,
}

// ---------------------------------------------------------------------------
// Batch fitting
// ---------------------------------------------------------------------------

/// Result of fitting one spectrum in a batch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchItemResult {
    pub file: String,
    pub label: String,
    pub quality: Option<QualityReport>,
    pub fit: Option<FitOutcome>,
    pub error: Option<String>,
    #[serde(default)]
    pub potential_v: Option<f64>,
    #[serde(default)]
    pub potential_source: String,
    #[serde(default)]
    pub needs_refit: bool,
    /// Experimental Z_real for export (not serialized to JSON by default via skip).
    #[serde(skip)]
    pub z_real_ohm: Vec<f64>,
    #[serde(skip)]
    pub z_imag_ohm: Vec<f64>,
}

/// Summary of a batch fitting run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSummary {
    pub model_key: String,
    pub model_label: String,
    pub items: Vec<BatchItemResult>,
    pub n_total: usize,
    pub n_ok: usize,
    pub n_warn: usize,
    pub n_failed: usize,
}

/// Extract a display label from a file stem, reusing the DRT module's logic.
pub(super) fn batch_label_from_stem(stem: &str) -> String {
    crate::drt::label_from_stem(stem)
}

/// Fit a circuit model to every `.txt`/`.csv`/`.bin` EIS spectrum in a folder.
pub fn fit_batch(dir: &Path, model_key: &str) -> Result<BatchSummary, String> {
    if !dir.is_dir() {
        return Err(format!("目录不存在: {}", dir.display()));
    }

    let mut paths: Vec<PathBuf> = Vec::new();
    let entries = std::fs::read_dir(dir).map_err(|e| format!("无法读取目录: {e}"))?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase());
            match ext.as_deref() {
                Some("txt") | Some("csv") | Some("bin") => paths.push(p),
                _ => {}
            }
        }
    }
    paths.sort();

    if paths.is_empty() {
        return Err("目录中没有找到 .txt/.csv/.bin 文件".to_string());
    }

    fit_batch_paths(&paths, model_key)
}

fn fit_single_batch_path(path: &Path, model_key: &str) -> BatchItemResult {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let item_label = batch_label_from_stem(stem);

    let spectrum = match parse_any_spectrum(path) {
        Ok(s) => s,
        Err(e) => {
            return BatchItemResult {
                file: stem.to_string(),
                label: item_label,
                quality: None,
                fit: None,
                error: Some(format!("解析失败: {e}")),
                potential_v: None,
                potential_source: String::new(),
                needs_refit: false,
                z_real_ohm: vec![],
                z_imag_ohm: vec![],
            };
        }
    };

    let quality = assess_spectrum_quality(&spectrum);
    let outcome = fit_spectrum(&spectrum, model_key);
    BatchItemResult {
        file: stem.to_string(),
        label: item_label,
        quality: Some(quality),
        fit: Some(outcome),
        error: None,
        potential_v: None,
        potential_source: String::new(),
        needs_refit: false,
        z_real_ohm: spectrum.z_real_ohm.clone(),
        z_imag_ohm: spectrum.z_imag_ohm.clone(),
    }
}

fn fit_single_batch_spec(spec: &BatchSpectrumSpec) -> BatchItemResult {
    let stem = spec
        .spectrum
        .metadata
        .file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let item_label = batch_label_from_stem(stem);
    let quality = assess_spectrum_quality(&spec.spectrum);
    let ex_slice = if spec.excluded_indices.is_empty() {
        None
    } else {
        Some(spec.excluded_indices.as_slice())
    };
    let outcome = fit_spectrum_with_filter(
        &spec.spectrum,
        &spec.model_key,
        spec.manual_splits.as_deref(),
        spec.remove_inductive,
        SpectrumFilter {
            f_min_hz: spec.f_min_hz,
            f_max_hz: spec.f_max_hz,
            excluded_indices: ex_slice,
        },
    );
    BatchItemResult {
        file: stem.to_string(),
        label: item_label,
        quality: Some(quality),
        fit: Some(outcome),
        error: None,
        potential_v: None,
        potential_source: String::new(),
        needs_refit: false,
        z_real_ohm: spec.spectrum.z_real_ohm.clone(),
        z_imag_ohm: spec.spectrum.z_imag_ohm.clone(),
    }
}

fn summarize_batch_items(model_key: &str, items: Vec<BatchItemResult>) -> BatchSummary {
    let mut n_ok = 0usize;
    let mut n_warn = 0usize;
    let mut n_failed = 0usize;
    for item in &items {
        match item.fit.as_ref().map(|f| f.status.as_str()) {
            Some("ok") => n_ok += 1,
            Some("warn") => n_warn += 1,
            _ => n_failed += 1,
        }
    }
    let n_total = items.len();
    let summary_label = if model_key == "per_spectrum" {
        "逐谱独立设置 (Per-Spectrum)".to_string()
    } else {
        model_label(model_key).to_string()
    };
    BatchSummary {
        model_key: model_key.to_string(),
        model_label: summary_label,
        items,
        n_total,
        n_ok,
        n_warn,
        n_failed,
    }
}

fn run_parallel_batch<T: Sync>(
    inputs: &[T],
    fallback_identity: impl Fn(&T) -> (String, String) + Sync,
    worker_fn: impl Fn(&T) -> BatchItemResult + Sync,
) -> Vec<BatchItemResult> {
    let run_one = |item: &T| match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        worker_fn(item)
    })) {
        Ok(res) => res,
        Err(_) => {
            let (file, label) = fallback_identity(item);
            BatchItemResult {
                file,
                label,
                quality: None,
                fit: None,
                error: Some("拟合任务发生内部异常，已安全隔离该谱图。".to_string()),
                potential_v: None,
                potential_source: String::new(),
                needs_refit: false,
                z_real_ohm: vec![],
                z_imag_ohm: vec![],
            }
        }
    };
    if inputs.len() == 1 {
        return vec![run_one(&inputs[0])];
    }
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(inputs.len());
    let chunk_size = inputs.len().div_ceil(workers);
    std::thread::scope(|scope| {
        let handles: Vec<_> = inputs
            .chunks(chunk_size)
            .map(|chunk| scope.spawn(|| chunk.iter().map(run_one).collect::<Vec<_>>()))
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().unwrap_or_default())
            .collect()
    })
}

/// Fit a circuit model to a list of spectrum file paths in parallel while preserving input order.
pub fn fit_batch_paths(paths: &[PathBuf], model_key: &str) -> Result<BatchSummary, String> {
    if paths.is_empty() {
        return Err("没有提供谱图路径".to_string());
    }
    let items = run_parallel_batch(
        paths,
        |p| {
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("unknown");
            (stem.to_string(), batch_label_from_stem(stem))
        },
        |p| fit_single_batch_path(p, model_key),
    );
    Ok(summarize_batch_items(model_key, items))
}

/// Fit per-spectrum `BatchSpectrumSpec` requests in parallel while preserving exact input order.
pub fn fit_batch_spectra_with_specs(
    specs: &[BatchSpectrumSpec],
    summary_model_key: &str,
) -> Result<BatchSummary, String> {
    if specs.is_empty() {
        return Err("当前队列中没有可拟合的谱图。".to_string());
    }
    let items = run_parallel_batch(
        specs,
        |s| {
            let stem = s
                .spectrum
                .metadata
                .file_path
                .file_stem()
                .and_then(|x| x.to_str())
                .unwrap_or("unknown");
            (stem.to_string(), batch_label_from_stem(stem))
        },
        fit_single_batch_spec,
    );
    Ok(summarize_batch_items(summary_model_key, items))
}

/// Fit a uniform circuit model directly to an ordered slice of already-loaded `SpectrumData` in parallel.
pub fn fit_batch_spectra(spectra: &[SpectrumData], model_key: &str) -> Result<BatchSummary, String> {
    if spectra.is_empty() {
        return Err("当前队列中没有可拟合的谱图。".to_string());
    }
    let specs: Vec<BatchSpectrumSpec> = spectra
        .iter()
        .map(|sp| BatchSpectrumSpec {
            spectrum: sp.clone(),
            model_key: model_key.to_string(),
            manual_splits: None,
            remove_inductive: true,
            f_min_hz: None,
            f_max_hz: None,
            excluded_indices: Vec::new(),
        })
        .collect();
    fit_batch_spectra_with_specs(&specs, model_key)
}

