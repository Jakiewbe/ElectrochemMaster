use std::path::{Path, PathBuf};

use eismaster_core::cc::{
    export_cc_curves, load_cc_segments_from_folder, load_cc_segments_from_paths,
    load_cc_segments_from_payloads, merge_cc_segments, CCCurve,
};
use serde::Deserialize;
use tauri::command;

use super::run_blocking;

#[derive(Debug, Deserialize)]
pub struct BinaryFilePayload {
    pub name: String,
    pub bytes: Vec<u8>,
}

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
