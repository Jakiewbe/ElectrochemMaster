use std::path::Path;

use eismaster_core::fitting::FitOutcome;
use eismaster_core::models::SpectrumData;
use eismaster_core::native_drt::NativeDrtResult;
use eismaster_core::origin_export::{
    export_eis_to_origin_opju, export_kinetics_to_origin_opju, export_pulse_to_origin_opju,
    preflight_origin_export,
};
use tauri::command;

use super::resources::{clean_win_path, resolve_origin_bridge_dir};
use super::run_blocking;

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

#[command]
pub async fn export_kinetics_origin_opju_cmd(
    app: tauri::AppHandle,
    output_path: String,
    payload: serde_json::Value,
) -> Result<String, String> {
    let bridge_dir = resolve_origin_bridge_dir(&app)?;
    run_blocking(move || {
        export_kinetics_to_origin_opju(&bridge_dir, Path::new(&output_path), &payload)
            .map(|p| clean_win_path(&p))
    })
    .await
}
