use std::path::Path;

pub mod cc;
pub mod chi_bin;
pub mod chi_txt;
pub mod circuit_expr;
pub mod circuits;
pub mod drt;
pub mod drt_export;
pub mod fitting;
pub mod matlab_drt;
pub mod models;
pub mod native_drt;
pub mod origin_export;
pub mod quality;
pub mod segmentation;

/// Unified EIS spectrum parser dispatching `.bin` vs `.txt`/`.csv` by file extension or header magic.
pub fn parse_any_spectrum(path: &Path) -> Result<models::SpectrumData, String> {
    let raw = std::fs::read(path).map_err(|e| format!("无法读取文件 {}: {e}", path.display()))?;
    parse_spectrum_bytes(path, &raw)
}

/// Unified in-memory EIS spectrum parser supporting `.bin` (CHI IMP), `.txt`, and `.csv`.
pub fn parse_spectrum_bytes(path_hint: &Path, raw: &[u8]) -> Result<models::SpectrumData, String> {
    if cc::is_supported_cc_binary(raw) {
        return Err(format!(
            "{} 是辰华恒流充放电 (CP/ISTEP) 分段文件，请前往「恒流充放电 CC」模块打开。",
            path_hint
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("该文件")
        ));
    }
    let is_bin_ext = path_hint
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("bin"))
        .unwrap_or(false);

    if is_bin_ext || chi_bin::is_chi_eis_bin(raw) {
        return chi_bin::parse_chi_bin_bytes(path_hint, raw);
    }

    let text = String::from_utf8_lossy(raw);
    chi_txt::parse_chi_txt_str(path_hint, &text)
}
