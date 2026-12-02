use std::env;
use std::path::{Path, PathBuf};

use eismaster_core::matlab_drt::discover_matlab_executable;
use serde::Serialize;
use tauri::{command, Manager};

pub(crate) fn clean_win_path(p: &Path) -> String {
    let raw = p
        .canonicalize()
        .unwrap_or_else(|_| p.to_path_buf())
        .to_string_lossy()
        .to_string();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

/// Canonical ordered candidate directories for bundled desktop resources
/// (`matlab_bridge`, `matlab-DRTtools-local`, `origin_bridge`).
pub(crate) fn discover_resource_roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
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
    {
        roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."));
    }
    roots
}

pub(crate) fn resolve_origin_bridge_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    discover_resource_roots(app)
        .into_iter()
        .map(|r| r.join("origin_bridge"))
        .find(|p| p.join("export_eis_origin.py").is_file())
        .ok_or_else(|| "未找到 origin_bridge/export_eis_origin.py 资源目录。".to_string())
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
    let search_roots = discover_resource_roots(&app);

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
