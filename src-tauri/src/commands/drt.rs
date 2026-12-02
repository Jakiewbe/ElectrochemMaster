use std::path::Path;

use eismaster_core::drt::{label_from_stem, parse_drt_file};
use eismaster_core::drt_export::{write_drt_workbook, LineXAxis};
use eismaster_core::matlab_drt::{
    execute_matlab_drt_pipeline_with_progress, MatlabDrtConfig, MatlabDrtResult,
};
use eismaster_core::models::SpectrumData;
use eismaster_core::native_drt::{
    compute_native_drt, export_native_drt_workbook, NativeDrtResult,
};
use serde::{Deserialize, Serialize};
use tauri::{command, Emitter};

use super::run_blocking;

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
