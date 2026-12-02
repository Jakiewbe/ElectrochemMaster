use std::collections::HashMap;
use std::env;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use eismaster_core::cc::{
    export_cc_curves, is_supported_cc_binary, load_cc_segments_from_folder,
    load_cc_segments_from_paths, load_cc_segments_from_payloads, merge_cc_segments, CCCurve,
};
use eismaster_core::chi_bin::is_chi_eis_bin;
use eismaster_core::drt::{label_from_stem, parse_drt_file};
use eismaster_core::drt_export::{write_drt_workbook, LineXAxis};
use eismaster_core::fitting::{
    export_eis_bundle_with_drt, fit_batch_spectra, fit_batch_spectra_with_specs,
    fit_spectrum_with_filter, model_label, BatchItemResult, BatchSpectrumSpec, BatchSummary,
    FitOutcome, SpectrumFilter,
};
use eismaster_core::matlab_drt::{
    discover_matlab_executable, execute_matlab_drt_pipeline_with_progress, MatlabDrtConfig,
    MatlabDrtResult,
};
use eismaster_core::models::SpectrumData;
use eismaster_core::native_drt::{
    compute_native_drt, export_native_drt_workbook, NativeDrtResult,
};
use eismaster_core::origin_export::{
    export_eis_to_origin_opju, export_pulse_to_origin_opju, preflight_origin_export,
};
use eismaster_core::quality::{
    assess_spectrum_quality, run_lin_kk_filtered, LinKkResult, QualityReport,
};
use eismaster_core::segmentation::{detect_segments, SegmentDetection};
use eismaster_core::{parse_any_spectrum, parse_spectrum_bytes};
use serde::{Deserialize, Serialize};
use tauri::{command, Emitter, Manager};

async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务执行异常: {e}"))?
}

// ============================================================================
// 1. Chunked Export Bridge (Inherited from PulseLab + Custom Save Path)
// ============================================================================

fn safe_export_file_name(file_name: &str) -> Result<&str, String> {
    let path = Path::new(file_name);
    let safe_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty() && *value != "." && *value != "..")
        .ok_or_else(|| "invalid_export_file_name".to_string())?;
    if safe_name != file_name || safe_name.contains(':') {
        return Err("invalid_export_file_name".to_string());
    }
    Ok(safe_name)
}

fn export_download_path(file_name: &str) -> Result<PathBuf, String> {
    let safe_name = safe_export_file_name(file_name)?;
    let user_profile = env::var("USERPROFILE")
        .map_err(|error| format!("export_user_profile_unavailable:{error}"))?;
    let download_dir = PathBuf::from(user_profile).join("Downloads");
    Ok(download_dir.join(safe_name))
}

fn write_path_chunk_sync(path: &Path, bytes: &[u8], append: bool) -> Result<String, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建目标目录 {}: {e}", parent.display()))?;
        }
    }
    let mut options = OpenOptions::new();
    options.create(true).write(true);
    if append {
        options.append(true);
    } else {
        options.truncate(true);
    }
    let mut file = options
        .open(path)
        .map_err(|e| format!("无法打开目标文件 {}: {e}", path.display()))?;
    file.write_all(bytes)
        .map_err(|e| format!("无法写入文件 {}: {e}", path.display()))?;
    Ok(path.to_string_lossy().to_string())
}

#[command]
pub async fn write_export_chunk(
    file_name: String,
    bytes: Vec<u8>,
    append: bool,
) -> Result<String, String> {
    run_blocking(move || {
        let path = export_download_path(&file_name)?;
        write_path_chunk_sync(&path, &bytes, append)
    })
    .await
}

/// Write or append a chunk of bytes to an explicit user-selected file path (from Tauri save dialog).
#[command]
pub async fn write_file_bytes_to_path_cmd(
    target_path: String,
    bytes: Vec<u8>,
    append: Option<bool>,
) -> Result<String, String> {
    run_blocking(move || {
        let p = Path::new(&target_path);
        write_path_chunk_sync(p, &bytes, append.unwrap_or(false))
    })
    .await
}

struct AtomicWriteSession {
    target_path: PathBuf,
    tmp_path: PathBuf,
    file: File,
}

static ATOMIC_WRITE_SESSIONS: OnceLock<Mutex<HashMap<String, AtomicWriteSession>>> = OnceLock::new();
static ATOMIC_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

fn atomic_sessions() -> &'static Mutex<HashMap<String, AtomicWriteSession>> {
    ATOMIC_WRITE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn begin_atomic_write_sync(target_path: &Path) -> Result<String, String> {
    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建目标目录 {}: {e}", parent.display()))?;
        }
    }
    let seq = ATOMIC_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let write_id = format!("w-{}-{seq}", std::process::id());
    let mut tmp_os = OsString::from(target_path.as_os_str());
    tmp_os.push(format!(".{write_id}.ecmtmp"));
    let tmp_path = PathBuf::from(tmp_os);
    let file = File::create(&tmp_path)
        .map_err(|e| format!("无法创建临时保存文件 {}: {e}", tmp_path.display()))?;

    let mut guard = atomic_sessions()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.insert(
        write_id.clone(),
        AtomicWriteSession {
            target_path: target_path.to_path_buf(),
            tmp_path,
            file,
        },
    );
    Ok(write_id)
}

fn append_atomic_write_sync(write_id: &str, bytes: &[u8]) -> Result<usize, String> {
    let mut guard = atomic_sessions()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let session = guard
        .get_mut(write_id)
        .ok_or_else(|| format!("无效的文件写入会话: {write_id}"))?;
    if let Err(err) = session.file.write_all(bytes) {
        let _ = session.file.flush();
        return Err(format!("写入临时文件失败 {}: {err}", session.tmp_path.display()));
    }
    Ok(bytes.len())
}

fn finish_atomic_write_sync(write_id: &str) -> Result<String, String> {
    let session = {
        let mut guard = atomic_sessions()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard
            .remove(write_id)
            .ok_or_else(|| format!("无效的文件写入会话: {write_id}"))?
    };

    let AtomicWriteSession {
        target_path,
        tmp_path,
        mut file,
    } = session;

    let io_res = file.flush().and_then(|_| file.sync_all());
    drop(file);
    if let Err(err) = io_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("刷盘临时文件失败 {}: {err}", tmp_path.display()));
    }
    if let Err(err) = fs::rename(&tmp_path, &target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "提交工程文件失败 {} -> {}: {err}",
            tmp_path.display(),
            target_path.display()
        ));
    }
    Ok(clean_win_path(&target_path))
}

fn abort_atomic_write_sync(write_id: &str) {
    let session = {
        let mut guard = atomic_sessions()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.remove(write_id)
    };
    if let Some(AtomicWriteSession { tmp_path, file, .. }) = session {
        drop(file);
        let _ = fs::remove_file(&tmp_path);
    }
}

/// Start an atomic same-directory staging write session before streaming raw chunks.
#[command]
pub async fn begin_atomic_file_write_cmd(target_path: String) -> Result<String, String> {
    run_blocking(move || begin_atomic_write_sync(Path::new(&target_path))).await
}

/// Append raw binary IPC bytes (`InvokeBody::Raw`) to an active atomic write session.
#[command]
pub fn append_atomic_file_chunk_cmd(request: tauri::ipc::Request<'_>) -> Result<usize, String> {
    let write_id = request
        .headers()
        .get("x-write-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "缺少 x-write-id 写入会话请求头".to_string())?;
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.as_slice(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("append_atomic_file_chunk_cmd 仅接受二进制 Uint8Array 载荷".to_string());
        }
    };
    append_atomic_write_sync(write_id, bytes)
}

/// Flush, close, and atomically rename the staged temporary file onto its target path.
#[command]
pub async fn finish_atomic_file_write_cmd(write_id: String) -> Result<String, String> {
    run_blocking(move || finish_atomic_write_sync(&write_id)).await
}

/// Abort an incomplete atomic write session and delete its staged `.ecmtmp` file.
#[command]
pub async fn abort_atomic_file_write_cmd(write_id: String) -> Result<(), String> {
    run_blocking(move || {
        abort_atomic_write_sync(&write_id);
        Ok(())
    })
    .await
}

// ============================================================================
// 2. Smart File Classifier (Auto-routing across EIS / CC / GITT-DCR / Project)
// ============================================================================

#[derive(Debug, Clone, Serialize)]
pub struct ClassifiedFile {
    pub path: String,
    pub name: String,
    /// "eis" | "cc" | "pulse" | "project" | "unknown"
    pub domain: String,
}

fn contains_ascii_or_gbk_pulse_marker(head: &[u8], lower_head: &str) -> bool {
    const ASCII_AND_UTF8_MARKERS: &[&str] = &[
        "step type",
        "step_type",
        "step_index",
        "step index",
        "工步类型",
        "工步号",
        "cc_dchg",
        "cc_chg",
        "dchg",
        "rest",
        "total time",
        "总时间",
        "voltage(v)",
        "电压(v)",
        "current(ma)",
        "电流(ma)",
        "current(a)",
        "电流(a)",
        "time/s",
        "time(s)",
        "time (s)",
        "test_time",
        "step time",
        "step_time",
        "ewe/v",
        "ecell/v",
        "<i/ma>",
        "<i>/ma",
        "i/ma",
        "i/ua",
        "i/a",
        "voltage/v",
        "voltage (v)",
        "current/ma",
        "current/a",
        "q charge",
        "q discharge",
        "工步时间",
        "测试时间",
    ];
    if ASCII_AND_UTF8_MARKERS.iter().any(|m| lower_head.contains(m)) {
        return true;
    }
    // Support GBK/GB18030 Chinese column headers without requiring UTF-8 conversion:
    // "工步类型", "工步号", "总时间", "工步时间", "测试时间"
    const GBK_MARKERS: &[&[u8]] = &[
        b"\xb9\xa4\xb2\xbd\xc0\xe0\xd0\xcd",
        b"\xb9\xa4\xb2\xbd\xba\xc5",
        b"\xd7\xdc\xca\xb1\xbc\xe4",
        b"\xb9\xa4\xb2\xbd\xca\xb1\xbc\xe4",
        b"\xb2\xe2\xca\xd4\xca\xb1\xbc\xe4",
    ];
    GBK_MARKERS
        .iter()
        .any(|needle| head.windows(needle.len()).any(|w| w == *needle))
}

fn has_eis_frequency_marker(lower_head: &str) -> bool {
    lower_head.contains("freq/hz")
        || lower_head.contains("|z|")
        || lower_head.contains("z'")
        || lower_head.contains("re(z)")
}

pub fn classify_name_and_header(name: &str, head: &[u8]) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".ndax")
        || lower.ends_with(".ndc")
        || lower.ends_with(".cex")
        || lower.ends_with(".xlsx")
    {
        return "pulse";
    }
    if lower.ends_with(".pulselab")
        || lower.ends_with(".ecproject")
        || lower.ends_with(".ecmaster")
        || lower.ends_with(".gittdcr")
        || lower.ends_with(".json")
    {
        return "project";
    }
    if lower.ends_with(".bin") {
        if is_supported_cc_binary(head) {
            return "cc";
        }
        if is_chi_eis_bin(head) {
            return "eis";
        }
        return "unknown";
    }
    if lower.ends_with(".mpt") {
        let lower_head = String::from_utf8_lossy(head).to_ascii_lowercase();
        if has_eis_frequency_marker(&lower_head)
            || lower_head.contains("potentio electrochemical impedance")
            || lower_head.contains("galvano electrochemical impedance")
        {
            return "eis";
        }
        return "pulse";
    }
    if lower.ends_with(".txt") || lower.ends_with(".csv") || lower.ends_with(".tsv") {
        let lower_head = String::from_utf8_lossy(head).to_ascii_lowercase();
        if !has_eis_frequency_marker(&lower_head)
            && contains_ascii_or_gbk_pulse_marker(head, &lower_head)
        {
            return "pulse";
        }
        return "eis";
    }
    "unknown"
}

#[command]
pub async fn classify_paths_cmd(paths: Vec<String>) -> Result<Vec<ClassifiedFile>, String> {
    run_blocking(move || {
        use std::io::Read;
        let mut out = Vec::with_capacity(paths.len());
        for p_str in paths {
            let p = Path::new(&p_str);
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&p_str)
                .to_string();
            let mut head = Vec::with_capacity(8192);
            let _ = fs::File::open(p).and_then(|f| f.take(65536).read_to_end(&mut head));
            let domain = classify_name_and_header(&name, &head).to_string();
            out.push(ClassifiedFile {
                path: p_str,
                name,
                domain,
            });
        }
        Ok(out)
    })
    .await
}

/// Read raw file bytes from disk (legacy JSON byte array fallback).
#[command]
pub async fn read_file_bytes_cmd(path: String) -> Result<Vec<u8>, String> {
    run_blocking(move || fs::read(&path).map_err(|e| format!("无法读取文件 {path}: {e}"))).await
}

/// Zero-copy binary IPC transfer (`tauri::ipc::Response` -> JS `ArrayBuffer` without JSON serialization).
#[command]
pub async fn read_file_binary_cmd(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes =
        run_blocking(move || fs::read(&path).map_err(|e| format!("无法读取文件 {path}: {e}")))
            .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

// ============================================================================
// 3. EIS Parsing, Inspection, Lin-KK, Fitting & Export
// ============================================================================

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
            return Err("所选文件夹中未找到有效的 EIS 阻抗文件（.bin / .txt / .csv）。".to_string());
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

// ============================================================================
// 4. Built-in Fast Native DRT & External MATLAB DRTtools Bridge
// ============================================================================

#[command]
pub async fn compute_native_drt_cmd(
    spectra: Vec<SpectrumData>,
    lambda_reg: Option<f64>,
    points_per_decade: Option<usize>,
    high_precision: Option<bool>,
) -> Result<Vec<NativeDrtResult>, String> {
    run_blocking(move || {
        if spectra.is_empty() {
            return Err("请先导入并选择至少一张阻抗谱图。".to_string());
        }
        let ppd = points_per_decade.unwrap_or(15);
        let hp = high_precision.unwrap_or(false);
        if spectra.len() == 1 {
            return Ok(vec![compute_native_drt(&spectra[0], lambda_reg, ppd, hp)?]);
        }

        let workers = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .min(spectra.len());
        let chunk_size = spectra.len().div_ceil(workers);
        std::thread::scope(|scope| {
            let handles: Vec<_> = spectra
                .chunks(chunk_size)
                .map(|chunk| {
                    scope.spawn(move || -> Result<Vec<NativeDrtResult>, String> {
                        let mut part = Vec::with_capacity(chunk.len());
                        for sp in chunk {
                            part.push(compute_native_drt(sp, lambda_reg, ppd, hp)?);
                        }
                        Ok(part)
                    })
                })
                .collect();
            let mut out = Vec::with_capacity(spectra.len());
            for handle in handles {
                let part = handle
                    .join()
                    .map_err(|_| "原生 DRT 并行线程执行异常".to_string())??;
                out.extend(part);
            }
            Ok(out)
        })
    })
    .await
}

#[command]
pub async fn export_native_drt_cmd(
    output_path: String,
    results: Vec<NativeDrtResult>,
) -> Result<String, String> {
    run_blocking(move || {
        let out = Path::new(&output_path);
        export_native_drt_workbook(out, &results)?;
        Ok(out.to_string_lossy().to_string())
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct MatlabDrtRequest {
    pub spectra: Vec<SpectrumData>,
    pub output_dir: String,
    pub matlab_exe: String,
    pub drttools_dir: String,
    pub matlab_bridge_dir: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default = "default_drt_type")]
    pub drt_type: u32,
    #[serde(default = "default_lambda")]
    pub lambda_value: f64,
    #[serde(default = "default_coeff")]
    pub coeff_value: f64,
    #[serde(default = "default_inductance")]
    pub inductance_mode: u32,
    #[serde(default = "default_derivative")]
    pub derivative_order: String,
    #[serde(default = "default_data_used")]
    pub data_used: String,
    #[serde(default = "default_shape")]
    pub shape_control: String,
    #[serde(default = "default_line_x")]
    pub line_x_axis: String,
    pub logtau_breaks: Option<Vec<f64>>,
}

fn default_method() -> String {
    "simple".to_string()
}
fn default_drt_type() -> u32 {
    2
}
fn default_lambda() -> f64 {
    1e-3
}
fn default_coeff() -> f64 {
    0.5
}
fn default_inductance() -> u32 {
    1
}
fn default_derivative() -> String {
    "1st-order".to_string()
}
fn default_data_used() -> String {
    "Combined Re-Im Data".to_string()
}
fn default_shape() -> String {
    "FWHM Coefficient".to_string()
}
fn default_line_x() -> String {
    "logtau".to_string()
}
fn default_logtau_breaks() -> Vec<f64> {
    vec![-3.0, 0.0]
}

#[derive(Debug, Clone, Serialize)]
pub struct MatlabProgressPayload {
    pub current: usize,
    pub total: usize,
    pub file_name: String,
    pub message: String,
}

#[command]
pub async fn run_matlab_drt(
    app: tauri::AppHandle,
    req: MatlabDrtRequest,
) -> Result<MatlabDrtResult, String> {
    run_blocking(move || {
        if req.spectra.is_empty() {
            return Err("没有提供待分析的阻抗谱图。".to_string());
        }
        let total = req.spectra.len();
        let _ = app.emit(
            "matlab-drt-progress",
            MatlabProgressPayload {
                current: 0,
                total,
                file_name: String::new(),
                message: format!("正在后台启动 MATLAB 引擎并加载 DRTtools（共 {total} 张谱图）…"),
            },
        );

        let config = MatlabDrtConfig {
            matlab_exe: req.matlab_exe,
            drttools_dir: req.drttools_dir,
            matlab_bridge_dir: req.matlab_bridge_dir,
            method_tag: req.method,
            drt_type: req.drt_type,
            lambda_value: req.lambda_value,
            coeff_value: req.coeff_value,
            derivative_order: req.derivative_order,
            data_used: req.data_used,
            inductance_mode: req.inductance_mode,
            shape_control: req.shape_control,
        };
        let output_dir = Path::new(&req.output_dir);
        let breaks = req.logtau_breaks.unwrap_or_else(default_logtau_breaks);
        execute_matlab_drt_pipeline_with_progress(
            &config,
            &req.spectra,
            output_dir,
            &req.line_x_axis,
            &breaks,
            |line| {
                if let Some(rest) = line.strip_prefix("ECM_PROGRESS\t") {
                    let parts: Vec<&str> = rest.split('\t').collect();
                    if parts.len() >= 3 {
                        let cur = parts[0].parse::<usize>().unwrap_or(1);
                        let tot = parts[1].parse::<usize>().unwrap_or(total);
                        let fname = parts[2].trim().to_string();
                        let _ = app.emit(
                            "matlab-drt-progress",
                            MatlabProgressPayload {
                                current: cur,
                                total: tot,
                                file_name: fname.clone(),
                                message: format!("MATLAB DRT 反演中 ({cur}/{tot}): {fname}"),
                            },
                        );
                    }
                } else if line.starts_with("ECM_STAGE\tinit") {
                    let _ = app.emit(
                        "matlab-drt-progress",
                        MatlabProgressPayload {
                            current: 0,
                            total,
                            file_name: String::new(),
                            message: "MATLAB 引擎就绪，正在初始化 DRTtools 求解器…".to_string(),
                        },
                    );
                }
            },
        )
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct ExportFromDrtDirRequest {
    pub drt_dir: String,
    pub output_path: String,
    #[serde(default = "default_line_x")]
    pub line_x: String,
    #[serde(default = "default_logtau_breaks")]
    pub logtau_breaks: Vec<f64>,
}

#[command]
pub async fn export_workbook_from_drt_dir(req: ExportFromDrtDirRequest) -> Result<String, String> {
    run_blocking(move || {
        let dir = Path::new(&req.drt_dir);
        let drt_files = eismaster_core::matlab_drt::discover_drt_output_files(dir)?;

        let mut curves = Vec::new();
        for path in &drt_files {
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("unknown");
            let orig_stem = stem.strip_suffix("_DRT").unwrap_or(stem);
            let label = label_from_stem(orig_stem);
            if let Ok(curve) = parse_drt_file(path, label) {
                curves.push(curve);
            }
        }

        if curves.is_empty() {
            return Err("所选目录中未找到有效的 *_DRT.txt 结果文件。".to_string());
        }

        let x_axis = match req.line_x.as_str() {
            "tau" => LineXAxis::Tau,
            _ => LineXAxis::LogTau,
        };

        let out = Path::new(&req.output_path);
        write_drt_workbook(out, &curves, x_axis, &req.logtau_breaks)
            .map_err(|e| format!("XLSX 写入失败: {e}"))?;

        Ok(format!(
            "已将 {} 条 DRT 曲线导出至 {}",
            curves.len(),
            out.display()
        ))
    })
    .await
}

fn clean_win_path(p: &Path) -> String {
    let raw = p
        .canonicalize()
        .unwrap_or_else(|_| p.to_path_buf())
        .to_string_lossy()
        .to_string();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct DevResourcePaths {
    pub matlab_exe: Option<String>,
    pub matlab_bridge_dir: Option<String>,
    pub drttools_dir: Option<String>,
    pub default_output_dir: Option<String>,
}

#[command]
pub fn get_dev_resource_paths(app: tauri::AppHandle) -> Result<DevResourcePaths, String> {
    let matlab_exe = discover_matlab_executable().map(|p| clean_win_path(&p));

    let mut search_roots: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        search_roots.push(res_dir);
    }
    if let Ok(exe_path) = env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            search_roots.push(exe_dir.to_path_buf());
            if let Some(parent) = exe_dir.parent() {
                search_roots.push(parent.to_path_buf());
            }
        }
    }
    #[cfg(debug_assertions)]
    {
        let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        search_roots.push(crate_dir.join(".."));
    }

    let matlab_bridge_dir = search_roots
        .iter()
        .map(|r| r.join("matlab_bridge"))
        .find(|p| p.join("eismaster_batch_drt.m").is_file())
        .map(|p| clean_win_path(&p));

    let drttools_dir = search_roots
        .iter()
        .map(|r| r.join("matlab-DRTtools-local"))
        .find(|p| p.join("DRTtools.m").is_file())
        .map(|p| clean_win_path(&p));

    let default_output_dir = env::var("USERPROFILE")
        .ok()
        .map(|up| PathBuf::from(up).join("Documents").join("ElectrochemMaster_DRT"))
        .map(|p| p.to_string_lossy().to_string());

    Ok(DevResourcePaths {
        matlab_exe,
        matlab_bridge_dir,
        drttools_dir,
        default_output_dir,
    })
}

// ============================================================================
// 5. CHI Constant-Current (CP / ISTEP) CC Curve Commands
// ============================================================================

#[command]
pub async fn load_cc_folder_cmd(dir: String) -> Result<Vec<CCCurve>, String> {
    run_blocking(move || {
        let segments = load_cc_segments_from_folder(Path::new(&dir))?;
        merge_cc_segments(&segments)
    })
    .await
}

#[command]
pub async fn load_cc_paths_cmd(paths: Vec<String>) -> Result<Vec<CCCurve>, String> {
    run_blocking(move || {
        let pb: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let segments = load_cc_segments_from_paths(&pb)?;
        merge_cc_segments(&segments)
    })
    .await
}

#[derive(Debug, Deserialize)]
pub struct BinaryFilePayload {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[command]
pub async fn load_cc_payloads_cmd(files: Vec<BinaryFilePayload>) -> Result<Vec<CCCurve>, String> {
    run_blocking(move || {
        let tuples: Vec<(String, Vec<u8>)> = files.into_iter().map(|f| (f.name, f.bytes)).collect();
        let segments = load_cc_segments_from_payloads(&tuples)?;
        merge_cc_segments(&segments)
    })
    .await
}

#[command]
pub async fn export_cc_curves_cmd(
    output_path: String,
    curves: Vec<CCCurve>,
    fmt: String,
) -> Result<Vec<String>, String> {
    run_blocking(move || {
        let written = export_cc_curves(Path::new(&output_path), &curves, &fmt)?;
        Ok(written
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect())
    })
    .await
}

fn resolve_origin_bridge_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        roots.push(res_dir);
    }
    if let Ok(exe_path) = env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            roots.push(exe_dir.to_path_buf());
            if let Some(parent) = exe_dir.parent() {
                roots.push(parent.to_path_buf());
            }
        }
    }
    #[cfg(debug_assertions)]
    roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."));

    roots
        .into_iter()
        .map(|r| r.join("origin_bridge"))
        .find(|p| p.join("export_eis_origin.py").is_file())
        .ok_or_else(|| "未找到 origin_bridge/export_eis_origin.py 资源目录。".to_string())
}

#[command]
pub async fn preflight_origin_export_cmd(app: tauri::AppHandle) -> Result<(), String> {
    let bridge_dir = resolve_origin_bridge_dir(&app)?;
    run_blocking(move || preflight_origin_export(&bridge_dir)).await
}

#[command]
pub async fn export_eis_origin_opju_cmd(
    app: tauri::AppHandle,
    output_path: String,
    spectra: Vec<SpectrumData>,
    fits: Vec<Option<FitOutcome>>,
    drt_results: Option<Vec<NativeDrtResult>>,
    plot_font: Option<String>,
    style_preset: Option<String>,
) -> Result<String, String> {
    let bridge_dir = resolve_origin_bridge_dir(&app)?;
    run_blocking(move || {
        let drt_slice = drt_results.unwrap_or_default();
        let saved = export_eis_to_origin_opju(
            &bridge_dir,
            Path::new(&output_path),
            &spectra,
            &fits,
            &drt_slice,
            plot_font.as_deref(),
            style_preset.as_deref(),
        )?;
        Ok(clean_win_path(&saved))
    })
    .await
}

#[command]
pub async fn export_pulse_origin_opju_cmd(
    app: tauri::AppHandle,
    output_path: String,
    payload: serde_json::Value,
) -> Result<String, String> {
    let bridge_dir = resolve_origin_bridge_dir(&app)?;
    run_blocking(move || {
        let saved = export_pulse_to_origin_opju(&bridge_dir, Path::new(&output_path), &payload)?;
        Ok(clean_win_path(&saved))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::{
        abort_atomic_write_sync, append_atomic_write_sync, begin_atomic_write_sync,
        classify_name_and_header, finish_atomic_write_sync, safe_export_file_name,
        write_path_chunk_sync,
    };

    #[test]
    fn rejects_path_traversal_export_names() {
        assert!(safe_export_file_name("..\\result.xlsx").is_err());
        assert!(safe_export_file_name("C:\\result.xlsx").is_err());
        assert_eq!(safe_export_file_name("result.xlsx"), Ok("result.xlsx"));
    }

    #[test]
    fn chunked_path_writer_truncates_then_appends() {
        let dir = std::env::temp_dir().join("electrochemmaster_chunk_test");
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("streamed.pulselab");

        write_path_chunk_sync(&file, b"stale_prefix", false).unwrap();
        write_path_chunk_sync(&file, b"part1_", false).unwrap();
        write_path_chunk_sync(&file, b"part2", true).unwrap();

        let content = std::fs::read(&file).unwrap();
        assert_eq!(content, b"part1_part2");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifier_recognizes_session_json_and_pulse_formats() {
        assert_eq!(classify_name_and_header("session.ecmaster.json", b"{}"), "project");
        assert_eq!(classify_name_and_header("study.ecproject", b"PK\x03\x04"), "project");
        assert_eq!(classify_name_and_header("cell.gittdcr", b"{}"), "project");
        assert_eq!(classify_name_and_header("cell.ndax", b"PK"), "pulse");
        assert_eq!(classify_name_and_header("eis_ocv.txt", b"Freq/Hz"), "eis");

        // BioLogic .mpt routes to pulse for GITT/DCIR and eis for PEIS/GEIS
        assert_eq!(
            classify_name_and_header(
                "ncm_gitt.mpt",
                b"EC-Lab ASCII FILE\nNb header lines : 4\ntime/s\tEwe/V\t<I>/mA\n",
            ),
            "pulse"
        );
        assert_eq!(
            classify_name_and_header(
                "cell_peis.mpt",
                b"EC-Lab ASCII FILE\nNb header lines : 4\nfreq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\n",
            ),
            "eis"
        );

        // .xlsx routes to pulse
        assert_eq!(classify_name_and_header("neware_export.xlsx", b"PK\x03\x04"), "pulse");

        // Tabular cycler CSV/TXT/TSV routes to pulse while keeping numeric/Freq EIS as eis
        assert_eq!(
            classify_name_and_header(
                "neware_dcir.csv",
                b"Step_Index,Step Type,Total Time,Voltage(V),Current(mA)\n1,Rest,0,3.6,0\n2,CC_DChg,10,3.5,-10\n",
            ),
            "pulse"
        );
        assert_eq!(
            classify_name_and_header(
                "zh_gitt.csv",
                "工步号,工步类型,总时间(s),电压(V),电流(mA)\n1,静置,0,3.6,0\n".as_bytes(),
            ),
            "pulse"
        );
        assert_eq!(
            classify_name_and_header("eis_table.csv", b"freq_hz,z_real,z_imag\n1000,5.2,-0.4\n"),
            "eis"
        );
        assert_eq!(
            classify_name_and_header(
                "biologic_export.txt",
                b"time/s\tEwe/V\t<I>/mA\tQ charge/mA.h\n0.0\t3.6\t0.0\t0.0\n",
            ),
            "pulse"
        );
        assert_eq!(
            classify_name_and_header(
                "cycler_alt.csv",
                b"Test_Time(s),Step_Time(s),Voltage (V),Current/mA\n0,0,3.6,0\n",
            ),
            "pulse"
        );
        assert_eq!(
            classify_name_and_header(
                "gbk_step_time.csv",
                b"\xb9\xa4\xb2\xbd\xca\xb1\xbc\xe4,\xb2\xe2\xca\xd4\xca\xb1\xbc\xe4,V\n0,0,3.6\n",
            ),
            "pulse"
        );
        assert_eq!(
            classify_name_and_header(
                "cell_peis_with_time.mpt",
                b"EC-Lab ASCII FILE\nNb header lines : 4\nfreq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\ttime/s\t<I>/mA\n1000\t1.2\t0.3\t0.1\t0.0\n",
            ),
            "eis"
        );
        let mut long_mpt = b"EC-Lab ASCII FILE\n".to_vec();
        long_mpt.extend(std::iter::repeat_n(b'#', 5800));
        long_mpt.extend_from_slice(b"\nfreq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\ttime/s\t<I>/mA\n1000\t1.2\t0.3\n");
        let dir = std::env::temp_dir().join("electrochemmaster_classify_long_mpt_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mpt_path = dir.join("long_peis.mpt");
        std::fs::write(&mpt_path, &long_mpt).unwrap();
        let mut head = Vec::new();
        {
            use std::io::Read;
            std::fs::File::open(&mpt_path).unwrap().take(65536).read_to_end(&mut head).unwrap();
        }
        assert_eq!(classify_name_and_header("long_peis.mpt", &head), "eis");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_file_write_commits_cleanly_and_aborts_without_corrupting_target() {
        let dir = std::env::temp_dir().join("electrochemmaster_atomic_write_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("study.ecproject");
        std::fs::write(&target, b"PREVIOUS_INTACT").unwrap();

        // Aborted write leaves target untouched and removes any .ecmtmp staging files
        let aborted_id = begin_atomic_write_sync(&target).unwrap();
        assert_eq!(append_atomic_write_sync(&aborted_id, b"HALF_").unwrap(), 5);
        abort_atomic_write_sync(&aborted_id);
        assert_eq!(std::fs::read(&target).unwrap(), b"PREVIOUS_INTACT");
        let leftover_tmp: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".ecmtmp"))
            .collect();
        assert!(leftover_tmp.is_empty(), "expected no leftover .ecmtmp files after abort");

        // Completed write atomically replaces target and cleans staging file
        let write_id = begin_atomic_write_sync(&target).unwrap();
        assert_eq!(append_atomic_write_sync(&write_id, b"PK\x03\x04").unwrap(), 4);
        assert_eq!(append_atomic_write_sync(&write_id, b"PAYLOAD_END").unwrap(), 11);
        let saved = finish_atomic_write_sync(&write_id).unwrap();
        assert!(saved.ends_with("study.ecproject"));
        assert_eq!(std::fs::read(&target).unwrap(), b"PK\x03\x04PAYLOAD_END");
        let leftover_tmp2: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".ecmtmp"))
            .collect();
        assert!(leftover_tmp2.is_empty(), "expected no leftover .ecmtmp files after finish");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifier_matches_shared_golden_fixture() {
        let raw = include_str!("../../tests/fixtures/file-classification-golden.json");
        let parsed: serde_json::Value = serde_json::from_str(raw).expect("valid golden json");
        let cases = parsed["cases"].as_array().expect("golden cases array");
        assert!(!cases.is_empty());
        for case in cases {
            let name = case["name"].as_str().expect("case name");
            let expected = case["expected"].as_str().expect("case expected");
            let bytes: Vec<u8> = if let Some(hex) = case.get("headHex").and_then(|v| v.as_str()) {
                (0..hex.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("valid hex byte"))
                    .collect()
            } else {
                case.get("headUtf8")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .as_bytes()
                    .to_vec()
            };
            assert_eq!(
                classify_name_and_header(name, &bytes),
                expected,
                "Rust classifier diverged from shared golden for {name}"
            );
        }
    }
}
