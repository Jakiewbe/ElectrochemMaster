//! CHI Chronopotentiometry (CP) and Multi-Current Steps (ISTEP) CC curve parser,
//! segment merger, and workbook/CSV/TXT exporter.
//!
//! Ported with 100% behavioral parity from Python `eismaster.io.cc`, `cc_curves`, and `cc_exporters`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};

const CC_COUNT_OFFSET: usize = 0x262;
const CC_INTERVAL_OFFSET: usize = 0x45E;
const CC_CURRENT_OFFSET: usize = 0x4C4;
const CC_DATA_HEADER_END: usize = 0x696;
const CC_TECHNIQUE_MARKER: &[u8] = b"Chronopotentiometry";

const ISTEP_DATA_OFFSET: usize = 0x699;
const ISTEP_TECHNIQUE_MARKER: &[u8] = b"Multi-Current Steps";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CCSegment {
    pub source_path: PathBuf,
    pub source_name: String,
    pub sample_id: String,
    pub target_voltage_v: Option<f64>,
    pub mode: String, // "charge" | "discharge"
    pub sample_interval_s: f64,
    pub voltage_v: Vec<f64>,
    pub current_sign_raw: i16,
    pub sequence_key: Option<f64>,
}

impl CCSegment {
    pub fn n_points(&self) -> usize {
        self.voltage_v.len()
    }

    pub fn duration_s(&self) -> f64 {
        if self.voltage_v.len() <= 1 {
            0.0
        } else {
            ((self.voltage_v.len() - 1) as f64 * self.sample_interval_s).max(0.0)
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CCCurve {
    pub sample_id: String,
    pub mode: String,
    pub segments: Vec<CCSegment>,
    pub total_time_s: Vec<f64>,
    pub segment_time_s: Vec<f64>,
    pub voltage_v: Vec<f64>,
    pub segment_index: Vec<usize>,
    pub source_file: Vec<String>,
}

impl CCCurve {
    pub fn n_points(&self) -> usize {
        self.voltage_v.len()
    }

    pub fn duration_s(&self) -> f64 {
        self.total_time_s.last().copied().unwrap_or(0.0)
    }
}

pub fn is_cc_bytes(raw: &[u8]) -> bool {
    raw.len() >= 96
        && raw.get(8..10) == Some(b"CP")
        && raw[..96]
            .windows(CC_TECHNIQUE_MARKER.len())
            .any(|w| w == CC_TECHNIQUE_MARKER)
}

pub fn is_istep_bytes(raw: &[u8]) -> bool {
    raw.len() >= 96
        && raw.get(8..13) == Some(b"ISTEP")
        && raw[..96]
            .windows(ISTEP_TECHNIQUE_MARKER.len())
            .any(|w| w == ISTEP_TECHNIQUE_MARKER)
}

pub fn is_supported_cc_binary(raw: &[u8]) -> bool {
    is_cc_bytes(raw) || is_istep_bytes(raw)
}

/// Parse `<prefix>_CC_<digits>p<digits>V` case-insensitively.
fn match_cc_stem(stem: &str) -> Option<(String, f64)> {
    let upper = stem.to_ascii_uppercase();
    let idx = upper.rfind("_CC_")?;
    let prefix = &stem[..idx];
    let rest = &stem[idx + 4..];
    if prefix.is_empty() || !rest.to_ascii_uppercase().ends_with('V') {
        return None;
    }
    let target_raw = &rest[..rest.len() - 1];
    let p_idx = target_raw.find(['p', 'P'])?;
    let int_part = &target_raw[..p_idx];
    let frac_part = &target_raw[p_idx + 1..];
    if int_part.is_empty()
        || frac_part.is_empty()
        || !int_part.chars().all(|c| c.is_ascii_digit())
        || !frac_part.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let val = format!("{int_part}.{frac_part}").parse::<f64>().ok()?;
    let sample_id = prefix.rsplit('_').next().unwrap_or(prefix).to_string();
    Some((sample_id, val))
}

/// Parse `<prefix>_CC_T<number>M` case-insensitively.
fn match_istep_stem(stem: &str) -> Option<(String, f64)> {
    let upper = stem.to_ascii_uppercase();
    let idx = upper.rfind("_CC_T")?;
    let prefix = &stem[..idx];
    let rest = &stem[idx + 5..];
    if prefix.is_empty() || !rest.to_ascii_uppercase().ends_with('M') {
        return None;
    }
    let num_raw = &rest[..rest.len() - 1];
    if num_raw.is_empty() || !num_raw.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return None;
    }
    let seq = num_raw.parse::<f64>().ok()?;
    let sample_id = prefix.rsplit('_').next().unwrap_or(prefix).to_string();
    Some((sample_id, seq))
}

pub fn parse_cc_bin(path: &Path) -> Result<CCSegment, String> {
    let raw = std::fs::read(path)
        .map_err(|e| format!("无法读取 CC 文件 {}: {e}", path.display()))?;
    parse_cc_bin_bytes(path, &raw)
}

pub fn parse_cc_bin_bytes(source_path: &Path, raw: &[u8]) -> Result<CCSegment, String> {
    if is_cc_bytes(raw) {
        return parse_chronopotentiometry(source_path, raw);
    }
    if is_istep_bytes(raw) {
        return parse_istep(source_path, raw);
    }
    let name = source_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    Err(format!("Not a supported CHI CC file: {name}"))
}

fn parse_chronopotentiometry(source_path: &Path, raw: &[u8]) -> Result<CCSegment, String> {
    let name = source_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let (sample_id, target_voltage_v) =
        match_cc_stem(stem).ok_or_else(|| format!("Invalid CC filename pattern: {name}"))?;

    if raw.len() < CC_DATA_HEADER_END + 8 {
        return Err(format!("Invalid CC data length: {name}"));
    }
    let count = u16::from_le_bytes([raw[CC_COUNT_OFFSET], raw[CC_COUNT_OFFSET + 1]]) as usize;
    let interval_s = f32::from_le_bytes([
        raw[CC_INTERVAL_OFFSET],
        raw[CC_INTERVAL_OFFSET + 1],
        raw[CC_INTERVAL_OFFSET + 2],
        raw[CC_INTERVAL_OFFSET + 3],
    ]) as f64;
    let current_sign_raw =
        i16::from_le_bytes([raw[CC_CURRENT_OFFSET], raw[CC_CURRENT_OFFSET + 1]]);

    let byte_len = count.checked_mul(4).ok_or_else(|| format!("Invalid CC count: {name}"))?;
    if count < 2 || raw.len() < byte_len + CC_DATA_HEADER_END {
        return Err(format!("Invalid CC data length: {name}"));
    }
    let data_start = raw.len() - byte_len;
    if !interval_s.is_finite() || interval_s <= 0.0 {
        return Err(format!("Invalid CC sampling interval: {name}"));
    }
    if current_sign_raw == 0 {
        return Err(format!("Missing CC current direction: {name}"));
    }

    let mut voltage_v = Vec::with_capacity(count);
    for idx in 0..count {
        let off = data_start + idx * 4;
        let v = f32::from_le_bytes([raw[off], raw[off + 1], raw[off + 2], raw[off + 3]]) as f64;
        if !v.is_finite() {
            return Err(format!("Non-finite CC voltage data: {name}"));
        }
        voltage_v.push(v);
    }

    let mode = if current_sign_raw < 0 {
        "charge"
    } else {
        "discharge"
    };
    let voltage_delta = voltage_v[voltage_v.len() - 1] - voltage_v[0];
    if mode == "charge" && voltage_delta <= 0.0 {
        return Err(format!("CC voltage direction conflicts with charge: {name}"));
    }
    if mode == "discharge" && voltage_delta >= 0.0 {
        return Err(format!(
            "CC voltage direction conflicts with discharge: {name}"
        ));
    }

    Ok(CCSegment {
        source_path: source_path.to_path_buf(),
        source_name: name,
        sample_id,
        target_voltage_v: Some(target_voltage_v),
        mode: mode.to_string(),
        sample_interval_s: interval_s,
        voltage_v,
        current_sign_raw,
        sequence_key: None,
    })
}

fn parse_istep(source_path: &Path, raw: &[u8]) -> Result<CCSegment, String> {
    let name = source_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let (sample_id, sequence_key) =
        match_istep_stem(stem).ok_or_else(|| format!("Invalid ISTEP CC filename pattern: {name}"))?;

    if raw.len() <= ISTEP_DATA_OFFSET {
        return Err(format!("Incomplete ISTEP CC data: {name}"));
    }
    let data_length = raw.len() - ISTEP_DATA_OFFSET;
    let count = data_length / 4;
    let remainder = data_length % 4;
    if remainder != 0 || count < 2 {
        return Err(format!("Incomplete ISTEP CC data: {name}"));
    }

    let mut voltage_v = Vec::with_capacity(count);
    for idx in 0..count {
        let off = ISTEP_DATA_OFFSET + idx * 4;
        let v = f32::from_le_bytes([raw[off], raw[off + 1], raw[off + 2], raw[off + 3]]) as f64;
        if !v.is_finite() {
            return Err(format!("Non-finite ISTEP CC voltage data: {name}"));
        }
        voltage_v.push(v);
    }

    let voltage_delta = voltage_v[voltage_v.len() - 1] - voltage_v[0];
    if voltage_delta == 0.0 {
        return Err(format!("Cannot determine ISTEP CC direction: {name}"));
    }
    let mode = if voltage_delta > 0.0 {
        "charge"
    } else {
        "discharge"
    };

    Ok(CCSegment {
        source_path: source_path.to_path_buf(),
        source_name: name,
        sample_id,
        target_voltage_v: None,
        mode: mode.to_string(),
        sample_interval_s: 1.0,
        voltage_v,
        current_sign_raw: if mode == "charge" { -1 } else { 1 },
        sequence_key: Some(sequence_key),
    })
}

/// Extract full `<prefix>` before `_CC_T...M` or `_CC_...V` from a CC filename or stem.
fn extract_cc_full_prefix(source_name: &str) -> Option<String> {
    let stem = Path::new(source_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(source_name);
    let upper = stem.to_ascii_uppercase();
    if let Some(idx) = upper.rfind("_CC_T") {
        let prefix = &stem[..idx];
        if !prefix.is_empty() {
            return Some(prefix.to_string());
        }
    }
    if let Some(idx) = upper.rfind("_CC_") {
        let prefix = &stem[..idx];
        if !prefix.is_empty() {
            return Some(prefix.to_string());
        }
    }
    None
}

/// Keep short `sample_id` (`"S01"`) when its full prefix is unique across the batch,
/// and upgrade colliding short `sample_id`s to their full prefix (`"LFP_S01"` vs `"NCM_S01"`).
pub fn disambiguate_cc_sample_ids(segments: &mut [CCSegment]) {
    let mut prefix_sets: BTreeMap<String, std::collections::BTreeSet<String>> = BTreeMap::new();
    let mut full_prefixes: Vec<Option<String>> = Vec::with_capacity(segments.len());
    for seg in segments.iter() {
        let full = extract_cc_full_prefix(&seg.source_name);
        if let Some(ref p) = full {
            prefix_sets
                .entry(seg.sample_id.clone())
                .or_default()
                .insert(p.to_ascii_lowercase());
        }
        full_prefixes.push(full);
    }
    for (seg, full) in segments.iter_mut().zip(full_prefixes.into_iter()) {
        if let Some(full_prefix) = full {
            if prefix_sets
                .get(&seg.sample_id)
                .map(|s| s.len() > 1)
                .unwrap_or(false)
            {
                seg.sample_id = full_prefix;
            }
        }
    }
}

pub fn normalize_istep_modes(mut segments: Vec<CCSegment>) -> Vec<CCSegment> {
    disambiguate_cc_sample_ids(&mut segments);
    let mut grouped: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (idx, seg) in segments.iter().enumerate() {
        if seg.sequence_key.is_some() {
            grouped.entry(seg.sample_id.clone()).or_default().push(idx);
        }
    }

    for indices in grouped.values() {
        if indices.len() < 2 {
            continue;
        }
        let mut ordered = indices.clone();
        ordered.sort_by(|&a, &b| {
            let ka = segments[a].sequence_key.unwrap_or(0.0);
            let kb = segments[b].sequence_key.unwrap_or(0.0);
            ka.total_cmp(&kb)
        });
        let first_seg = &segments[ordered[0]];
        let last_seg = &segments[*ordered.last().unwrap()];
        let overall_delta =
            last_seg.voltage_v[last_seg.voltage_v.len() - 1] - first_seg.voltage_v[0];
        if overall_delta == 0.0 {
            continue;
        }
        let mode = if overall_delta > 0.0 {
            "charge"
        } else {
            "discharge"
        };
        let sign = if mode == "charge" { -1 } else { 1 };
        for &idx in indices {
            segments[idx].mode = mode.to_string();
            segments[idx].current_sign_raw = sign;
        }
    }
    segments
}

pub fn load_cc_segments_from_paths(raw_paths: &[PathBuf]) -> Result<Vec<CCSegment>, String> {
    let mut paths: Vec<PathBuf> = raw_paths
        .iter()
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.eq_ignore_ascii_case("bin"))
                    .unwrap_or(false)
        })
        .cloned()
        .collect();

    paths.sort_by(|a, b| {
        let na = a
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let nb = b
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        na.cmp(&nb)
    });

    let mut segments = Vec::new();
    let mut errors = Vec::new();

    for path in &paths {
        let raw = match std::fs::read(path) {
            Ok(b) => b,
            Err(e) => {
                errors.push(format!("{}: {e}", path.display()));
                continue;
            }
        };
        if !is_supported_cc_binary(&raw) {
            continue;
        }
        match parse_cc_bin_bytes(path, &raw) {
            Ok(seg) => segments.push(seg),
            Err(exc) => {
                if is_istep_bytes(&raw) && raw.len() <= ISTEP_DATA_OFFSET + 4 {
                    continue;
                }
                let fname = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("unknown");
                errors.push(format!("{fname}: {exc}"));
            }
        }
    }

    if !errors.is_empty() {
        return Err(format!("CC 文件解析失败:\n{}", errors.join("\n")));
    }
    if segments.is_empty() {
        return Err("未找到有效的辰华 CC (CP / ISTEP) .bin 文件".to_string());
    }
    Ok(normalize_istep_modes(segments))
}

pub fn load_cc_segments_from_folder(folder: &Path) -> Result<Vec<CCSegment>, String> {
    if !folder.is_dir() {
        return Err(format!("目录不存在: {}", folder.display()));
    }
    let paths: Vec<PathBuf> = std::fs::read_dir(folder)
        .map_err(|e| format!("无法读取目录 {}: {e}", folder.display()))?
        .filter_map(|e| e.ok().map(|v| v.path()))
        .collect();

    load_cc_segments_from_paths(&paths).map_err(|err| {
        if err.starts_with("未找到有效的辰华") {
            format!(
                "所选目录中未找到有效的辰华 CC (CP / ISTEP) .bin 文件: {}",
                folder.display()
            )
        } else {
            err
        }
    })
}

pub fn load_cc_segments_from_payloads(payloads: &[(String, Vec<u8>)]) -> Result<Vec<CCSegment>, String> {
    let mut sorted: Vec<&(String, Vec<u8>)> = payloads.iter().collect();
    sorted.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));

    let mut segments = Vec::new();
    let mut errors = Vec::new();

    for (name, raw) in sorted {
        if !name.to_ascii_lowercase().ends_with(".bin") || !is_supported_cc_binary(raw) {
            continue;
        }
        let path = PathBuf::from(name);
        match parse_cc_bin_bytes(&path, raw) {
            Ok(seg) => segments.push(seg),
            Err(exc) => {
                if is_istep_bytes(raw) && raw.len() <= ISTEP_DATA_OFFSET + 4 {
                    continue;
                }
                errors.push(format!("{name}: {exc}"));
            }
        }
    }

    if !errors.is_empty() {
        return Err(format!("CC 文件解析失败:\n{}", errors.join("\n")));
    }
    if segments.is_empty() {
        return Err("未在导入文件中识别出有效的辰华 CP / ISTEP 充放电分段文件。".to_string());
    }
    Ok(normalize_istep_modes(segments))
}

pub fn merge_cc_segments(segments: &[CCSegment]) -> Result<Vec<CCCurve>, String> {
    let mut normalized = segments.to_vec();
    disambiguate_cc_sample_ids(&mut normalized);
    let mut grouped: BTreeMap<(String, String), Vec<CCSegment>> = BTreeMap::new();
    for seg in normalized {
        if seg.mode != "charge" && seg.mode != "discharge" {
            return Err(format!("Unsupported CC mode: {}", seg.mode));
        }
        grouped
            .entry((seg.sample_id.clone(), seg.mode.clone()))
            .or_default()
            .push(seg);
    }

    let mut curves = Vec::with_capacity(grouped.len());
    for ((sample_id, mode), mut group) in grouped {
        if group.iter().any(|s| s.sequence_key.is_some()) {
            group.sort_by(|a, b| {
                let ka = a.sequence_key.unwrap_or(f64::INFINITY);
                let kb = b.sequence_key.unwrap_or(f64::INFINITY);
                ka.total_cmp(&kb)
            });
        } else {
            group.sort_by(|a, b| {
                let va = a.target_voltage_v.unwrap_or(0.0);
                let vb = b.target_voltage_v.unwrap_or(0.0);
                if mode == "discharge" {
                    vb.total_cmp(&va)
                } else {
                    va.total_cmp(&vb)
                }
            });
        }

        let total_pts: usize = group.iter().map(|s| s.n_points()).sum();
        let mut total_time_s = Vec::with_capacity(total_pts);
        let mut segment_time_s = Vec::with_capacity(total_pts);
        let mut voltage_v = Vec::with_capacity(total_pts);
        let mut segment_index = Vec::with_capacity(total_pts);
        let mut source_file = Vec::with_capacity(total_pts);

        let mut offset_s = 0.0f64;
        for (idx0, seg) in group.iter().enumerate() {
            let seg_idx = idx0 + 1;
            let n = seg.n_points();
            for p in 0..n {
                let t = p as f64 * seg.sample_interval_s;
                total_time_s.push(t + offset_s);
                segment_time_s.push(t);
                voltage_v.push(seg.voltage_v[p]);
                segment_index.push(seg_idx);
                source_file.push(seg.source_name.clone());
            }
            offset_s += n as f64 * seg.sample_interval_s;
        }

        curves.push(CCCurve {
            sample_id,
            mode,
            segments: group,
            total_time_s,
            segment_time_s,
            voltage_v,
            segment_index,
            source_file,
        });
    }

    Ok(curves)
}

pub fn export_cc_curves(target: &Path, curves: &[CCCurve], fmt: &str) -> Result<Vec<PathBuf>, String> {
    if curves.is_empty() {
        return Err("没有可导出的 CC 曲线数据。".to_string());
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建导出目录 {}: {e}", parent.display()))?;
    }

    let fmt_lower = fmt.to_ascii_lowercase();
    if fmt_lower == "xlsx" {
        let out_path = if target
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("xlsx"))
            .unwrap_or(false)
        {
            target.to_path_buf()
        } else {
            target.with_extension("xlsx")
        };

        let mut wb = Workbook::new();
        let header_fmt = Format::new().set_bold();

        let ws_curve = wb
            .add_worksheet()
            .set_name("cc_curve")
            .map_err(|e| e.to_string())?;
        let curve_headers = [
            "sample_id",
            "mode",
            "total_time_s",
            "segment_time_s",
            "voltage_v",
            "segment_index",
            "source_file",
        ];
        for (c, h) in curve_headers.iter().enumerate() {
            ws_curve
                .write_string_with_format(0, c as u16, *h, &header_fmt)
                .map_err(|e| e.to_string())?;
        }
        let mut row: u32 = 1;
        for curve in curves {
            for i in 0..curve.n_points() {
                ws_curve
                    .write_string(row, 0, &curve.sample_id)
                    .map_err(|e| e.to_string())?;
                ws_curve
                    .write_string(row, 1, &curve.mode)
                    .map_err(|e| e.to_string())?;
                ws_curve
                    .write_number(row, 2, curve.total_time_s[i])
                    .map_err(|e| e.to_string())?;
                ws_curve
                    .write_number(row, 3, curve.segment_time_s[i])
                    .map_err(|e| e.to_string())?;
                ws_curve
                    .write_number(row, 4, curve.voltage_v[i])
                    .map_err(|e| e.to_string())?;
                ws_curve
                    .write_number(row, 5, curve.segment_index[i] as f64)
                    .map_err(|e| e.to_string())?;
                ws_curve
                    .write_string(row, 6, &curve.source_file[i])
                    .map_err(|e| e.to_string())?;
                row += 1;
            }
        }

        let ws_seg = wb
            .add_worksheet()
            .set_name("cc_segments")
            .map_err(|e| e.to_string())?;
        let seg_headers = [
            "sample_id",
            "mode",
            "segment_index",
            "source_file",
            "target_voltage_v",
            "start_voltage_v",
            "end_voltage_v",
            "point_count",
            "duration_s",
            "order",
        ];
        for (c, h) in seg_headers.iter().enumerate() {
            ws_seg
                .write_string_with_format(0, c as u16, *h, &header_fmt)
                .map_err(|e| e.to_string())?;
        }
        let mut srow: u32 = 1;
        let mut order: u32 = 0;
        for curve in curves {
            for (seg_idx0, seg) in curve.segments.iter().enumerate() {
                order += 1;
                ws_seg
                    .write_string(srow, 0, &curve.sample_id)
                    .map_err(|e| e.to_string())?;
                ws_seg
                    .write_string(srow, 1, &curve.mode)
                    .map_err(|e| e.to_string())?;
                ws_seg
                    .write_number(srow, 2, (seg_idx0 + 1) as f64)
                    .map_err(|e| e.to_string())?;
                ws_seg
                    .write_string(srow, 3, &seg.source_name)
                    .map_err(|e| e.to_string())?;
                if let Some(tv) = seg.target_voltage_v {
                    ws_seg
                        .write_number(srow, 4, tv)
                        .map_err(|e| e.to_string())?;
                }
                ws_seg
                    .write_number(srow, 5, seg.voltage_v[0])
                    .map_err(|e| e.to_string())?;
                ws_seg
                    .write_number(srow, 6, *seg.voltage_v.last().unwrap_or(&0.0))
                    .map_err(|e| e.to_string())?;
                ws_seg
                    .write_number(srow, 7, seg.n_points() as f64)
                    .map_err(|e| e.to_string())?;
                ws_seg
                    .write_number(srow, 8, seg.duration_s())
                    .map_err(|e| e.to_string())?;
                ws_seg
                    .write_number(srow, 9, order as f64)
                    .map_err(|e| e.to_string())?;
                srow += 1;
            }
        }

        wb.save(&out_path).map_err(|e| e.to_string())?;
        return Ok(vec![out_path]);
    }

    if fmt_lower == "csv" || fmt_lower == "txt" {
        let ext = if fmt_lower == "csv" { "csv" } else { "txt" };
        let stem = target
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("cc_export");
        let parent = target.parent().unwrap_or_else(|| Path::new("."));
        let curve_path = parent.join(format!("{stem}_curve.{ext}"));
        let seg_path = parent.join(format!("{stem}_segments.{ext}"));

        let mut curve_csv =
            String::from("sample_id,mode,total_time_s,segment_time_s,voltage_v,segment_index,source_file\n");
        for curve in curves {
            for i in 0..curve.n_points() {
                curve_csv.push_str(&format!(
                    "{},{},{},{},{},{},{}\n",
                    curve.sample_id,
                    curve.mode,
                    curve.total_time_s[i],
                    curve.segment_time_s[i],
                    curve.voltage_v[i],
                    curve.segment_index[i],
                    curve.source_file[i]
                ));
            }
        }
        std::fs::write(&curve_path, curve_csv).map_err(|e| e.to_string())?;

        let mut seg_csv = String::from(
            "sample_id,mode,segment_index,source_file,target_voltage_v,start_voltage_v,end_voltage_v,point_count,duration_s,order\n",
        );
        let mut order = 0usize;
        for curve in curves {
            for (seg_idx0, seg) in curve.segments.iter().enumerate() {
                order += 1;
                let tv = seg
                    .target_voltage_v
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                seg_csv.push_str(&format!(
                    "{},{},{},{},{},{},{},{},{},{}\n",
                    curve.sample_id,
                    curve.mode,
                    seg_idx0 + 1,
                    seg.source_name,
                    tv,
                    seg.voltage_v[0],
                    seg.voltage_v.last().copied().unwrap_or(0.0),
                    seg.n_points(),
                    seg.duration_s(),
                    order
                ));
            }
        }
        std::fs::write(&seg_path, seg_csv).map_err(|e| e.to_string())?;
        return Ok(vec![curve_path, seg_path]);
    }

    Err(format!("Unsupported CC export format: {fmt}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_cp_bytes(voltages: &[f32], interval_s: f32, current_sign: i16) -> Vec<u8> {
        let mut buf = vec![0u8; CC_DATA_HEADER_END + voltages.len() * 4];
        buf[8..10].copy_from_slice(b"CP");
        buf[16..16 + CC_TECHNIQUE_MARKER.len()].copy_from_slice(CC_TECHNIQUE_MARKER);
        let count = voltages.len() as u16;
        buf[CC_COUNT_OFFSET..CC_COUNT_OFFSET + 2].copy_from_slice(&count.to_le_bytes());
        buf[CC_INTERVAL_OFFSET..CC_INTERVAL_OFFSET + 4]
            .copy_from_slice(&interval_s.to_le_bytes());
        buf[CC_CURRENT_OFFSET..CC_CURRENT_OFFSET + 2]
            .copy_from_slice(&current_sign.to_le_bytes());
        for (i, &v) in voltages.iter().enumerate() {
            let off = CC_DATA_HEADER_END + i * 4;
            buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
        }
        buf
    }

    fn synthetic_istep_bytes(voltages: &[f32]) -> Vec<u8> {
        let mut buf = vec![0u8; ISTEP_DATA_OFFSET + voltages.len() * 4];
        buf[8..13].copy_from_slice(b"ISTEP");
        buf[20..20 + ISTEP_TECHNIQUE_MARKER.len()].copy_from_slice(ISTEP_TECHNIQUE_MARKER);
        for (i, &v) in voltages.iter().enumerate() {
            let off = ISTEP_DATA_OFFSET + i * 4;
            buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
        }
        buf
    }

    #[test]
    fn parses_and_merges_cp_charge_and_discharge() {
        let raw1 = synthetic_cp_bytes(&[3.5, 3.8, 4.0], 2.0, -1);
        let raw2 = synthetic_cp_bytes(&[4.0, 4.1, 4.2], 2.0, -1);
        let raw_dis = synthetic_cp_bytes(&[4.2, 3.6, 3.0], 2.0, 1);

        let seg1 = parse_cc_bin_bytes(Path::new("L_S01_CC_4p00V.bin"), &raw1).unwrap();
        let seg2 = parse_cc_bin_bytes(Path::new("L_S01_CC_4p20V.bin"), &raw2).unwrap();
        let seg3 = parse_cc_bin_bytes(Path::new("L_S01_CC_3p00V.bin"), &raw_dis).unwrap();

        assert_eq!(seg1.sample_id, "S01");
        assert_eq!(seg1.mode, "charge");
        assert_eq!(seg3.mode, "discharge");

        let curves = merge_cc_segments(&[seg2, seg1, seg3]).unwrap();
        assert_eq!(curves.len(), 2);
        let charge = curves.iter().find(|c| c.mode == "charge").unwrap();
        assert_eq!(charge.n_points(), 6);
        assert!((charge.voltage_v[0] - 3.5).abs() < 1e-5);
        assert!((charge.voltage_v[5] - 4.2).abs() < 1e-5);
        assert!((charge.total_time_s[3] - 6.0).abs() < 1e-9);
    }

    #[test]
    fn parses_and_normalizes_istep_segments() {
        let raw1 = synthetic_istep_bytes(&[3.1, 2.9, 2.7]);
        let raw2 = synthetic_istep_bytes(&[2.7, 2.75, 2.6]); // small rebound locally, overall discharge
        let seg1 = parse_cc_bin_bytes(Path::new("CFx_S02_CC_T20M.bin"), &raw1).unwrap();
        let seg2 = parse_cc_bin_bytes(Path::new("CFx_S02_CC_T40M.bin"), &raw2).unwrap();
        let norm = normalize_istep_modes(vec![seg2, seg1]);
        let curves = merge_cc_segments(&norm).unwrap();
        assert_eq!(curves.len(), 1);
        assert_eq!(curves[0].mode, "discharge");
        assert_eq!(curves[0].segments[0].sequence_key, Some(20.0));
        assert_eq!(curves[0].segments[1].sequence_key, Some(40.0));
    }
}
