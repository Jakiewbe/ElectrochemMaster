use std::collections::HashMap;
use std::path::Path;

use chrono::NaiveDateTime;

use crate::models::{SpectrumData, SpectrumMetadata};

/// Date formats tried on the first line of a CHI TXT file.
const DATE_FORMATS: &[&str] = &[
    "%b. %d, %Y   %H:%M:%S",
    "%b %d, %Y   %H:%M:%S",
    "%Y-%m-%d %H:%M:%S",
];

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Parse a CHI TXT/CSV file (or plain-numeric EIS text) and return SpectrumData.
pub fn parse_chi_txt(path: &Path) -> Result<SpectrumData, String> {
    let raw = std::fs::read(path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    let text = String::from_utf8_lossy(&raw);
    parse_chi_txt_str(path, &text)
}

/// Parse CHI TXT/CSV text content with an associated path hint.
pub fn parse_chi_txt_str(path: &Path, text: &str) -> Result<SpectrumData, String> {
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return Err(format!("empty file: {}", path.display()));
    }

    let first_non_empty = lines
        .iter()
        .map(|l| l.trim_start_matches('\u{feff}').trim())
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let is_ec_lab = first_non_empty.starts_with("EC-Lab ASCII FILE");
    if is_ec_lab || lines.iter().any(|l| is_biologic_eis_header_line(l)) {
        return parse_biologic_mpt_eis(path, &lines);
    }

    let source_format = match path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("csv") => "csv",
        _ => "txt",
    };

    let has_chi_freq_header = lines.iter().any(|l| l.trim().starts_with("Freq/Hz"));

    // Plain numeric or 1-header CSV/TXT table (when not CHI "Freq/Hz" export).
    if !has_chi_freq_header && looks_like_tabular_numeric_eis(&lines) {
        let rows = parse_numeric_text_rows(&lines);
        return build_spectrum(
            path,
            source_format,
            "A.C. Impedance",
            "CHI660F",
            None,
            "",
            HashMap::new(),
            &rows,
        );
    }

    // Otherwise parse the CHI header format.
    if lines.len() < 5 {
        return Err(format!("text file too short: {}", path.display()));
    }

    let acquired_at = parse_datetime_line(lines[0].trim());
    let technique = lines
        .get(1)
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let mut header: HashMap<String, String> = HashMap::new();
    let mut instrument_model = String::new();
    let mut note = String::new();
    let mut data_start: Option<usize> = None;

    for (idx, line) in lines.iter().enumerate() {
        let stripped = line.trim();
        if stripped.starts_with("Freq/Hz") {
            // Data starts two lines after the column header (skip the units row).
            data_start = Some(idx + 2);
            break;
        }
        if let Some((key, value)) = stripped.split_once(':') {
            let k = key.trim().to_string();
            let v = value.trim().to_string();
            if k == "Instrument Model" {
                instrument_model = v.clone();
            } else if k == "Note" {
                note = v.clone();
            }
            header.insert(k, v);
        }
    }

    let data_start = data_start
        .ok_or_else(|| format!("unable to find 'Freq/Hz' data header in {}", path.display()))?;

    let mut rows: Vec<(f64, f64, f64, Option<f64>, Option<f64>)> = Vec::new();
    for line in lines.get(data_start..).unwrap_or(&[]) {
        let stripped = line.trim();
        if stripped.is_empty() {
            continue;
        }
        let parts: Vec<&str> = stripped.split(',').map(|s| s.trim()).collect();
        if parts.len() < 3 {
            continue;
        }
        let freq = match parts[0].parse::<f64>() {
            Ok(v) if v.is_finite() && v > 0.0 => v,
            _ => continue,
        };
        let z_real = match parts[1].parse::<f64>() {
            Ok(v) if v.is_finite() => v,
            _ => continue,
        };
        let z_imag = match parts[2].parse::<f64>() {
            Ok(v) if v.is_finite() => v,
            _ => continue,
        };
        let z_mod = if parts.len() > 3 && !parts[3].is_empty() {
            parts[3].parse::<f64>().ok().filter(|v| v.is_finite())
        } else {
            None
        };
        let phase = if parts.len() > 4 && !parts[4].is_empty() {
            parts[4].parse::<f64>().ok().filter(|v| v.is_finite())
        } else {
            None
        };
        rows.push((freq, z_real, z_imag, z_mod, phase));
    }

    build_spectrum(
        path,
        source_format,
        &technique,
        &instrument_model,
        acquired_at,
        &note,
        header,
        &rows,
    )
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

fn build_spectrum(
    path: &Path,
    source_format: &str,
    technique: &str,
    instrument_model: &str,
    acquired_at: Option<NaiveDateTime>,
    note: &str,
    header: HashMap<String, String>,
    rows: &[(f64, f64, f64, Option<f64>, Option<f64>)],
) -> Result<SpectrumData, String> {
    if rows.is_empty() {
        return Err(format!("no EIS rows parsed from {}", path.display()));
    }

    let mut freq_hz = Vec::with_capacity(rows.len());
    let mut z_real_ohm = Vec::with_capacity(rows.len());
    let mut z_imag_ohm = Vec::with_capacity(rows.len());
    let mut z_mod_ohm = Vec::with_capacity(rows.len());
    let mut phase_deg = Vec::with_capacity(rows.len());

    for &(freq, zr, zi, zm, ph) in rows {
        freq_hz.push(freq);
        z_real_ohm.push(zr);
        z_imag_ohm.push(zi);
        z_mod_ohm.push(zm.unwrap_or_else(|| zr.hypot(zi)));
        // Phase: atan2(imag, real) in degrees, matching Python's math.degrees(atan2(z_imag, z_real)).
        phase_deg.push(ph.unwrap_or_else(|| zi.atan2(zr).to_degrees()));
    }

    let metadata = SpectrumMetadata {
        file_path: path.to_path_buf(),
        technique: technique.to_string(),
        instrument_model: instrument_model.to_string(),
        acquired_at,
        note: note.to_string(),
        header,
        source_format: source_format.to_string(),
    };

    Ok(SpectrumData {
        metadata,
        freq_hz,
        z_real_ohm,
        z_imag_ohm,
        z_mod_ohm,
        phase_deg,
    })
}

fn parse_datetime_line(text: &str) -> Option<NaiveDateTime> {
    for fmt in DATE_FORMATS {
        if let Ok(dt) = NaiveDateTime::parse_from_str(text, fmt) {
            return Some(dt);
        }
    }
    None
}

fn parse_finite_f64(raw: &str) -> Option<f64> {
    raw.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

struct TabularHeaderMapping {
    delimiter: BiologicDelimiter,
    freq_col: usize,
    freq_scale: f64,
    re_col: usize,
    re_scale: f64,
    im_col: usize,
    im_scale: f64,
    negate_imag: bool,
    mod_col: Option<usize>,
    mod_scale: f64,
    phase_col: Option<usize>,
    negate_phase: bool,
}

fn is_unit_boundary_char(c: char) -> bool {
    matches!(c, '/' | '(' | '[' | '{' | '_' | '-' | ':' | ' ' | '\t')
}

fn si_prefix_scale(prefix: char) -> Option<f64> {
    match prefix {
        'G' => Some(1e9),
        'M' => Some(1e6),
        'k' | 'K' => Some(1e3),
        'm' => Some(1e-3),
        'u' | '\u{00b5}' | '\u{03bc}' => Some(1e-6),
        _ => None,
    }
}

/// Extract SI scale for Ohm/Ω/Ω unit tokens while strictly preserving `'M'` (`1e6`) vs `'m'` (`1e-3`).
fn impedance_unit_scale_raw(raw_header: &str) -> f64 {
    let compact: Vec<char> = raw_header
        .trim_start_matches('\u{feff}')
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let n = compact.len();
    for i in 0..n {
        let ch = compact[i];
        let root_len = if ch == '\u{03a9}' || ch == '\u{2126}' || ch == '\u{03c9}' {
            1usize
        } else if i + 3 <= n
            && compact[i].eq_ignore_ascii_case(&'o')
            && compact[i + 1].eq_ignore_ascii_case(&'h')
            && compact[i + 2].eq_ignore_ascii_case(&'m')
        {
            if i + 4 <= n && compact[i + 3].eq_ignore_ascii_case(&'s') {
                4usize
            } else {
                3usize
            }
        } else {
            0usize
        };
        if root_len == 0 {
            continue;
        }
        let end = i + root_len;
        let valid_end = end == n || matches!(compact[end], ')' | ']' | '}' | '.' | '\u{00b7}' | '*');
        if !valid_end {
            continue;
        }
        if i == 0 || is_unit_boundary_char(compact[i - 1]) {
            return 1.0;
        }
        if let Some(scale) = si_prefix_scale(compact[i - 1]) {
            if i == 1 || is_unit_boundary_char(compact[i - 2]) {
                return scale;
            }
        }
    }
    1.0
}

/// Extract SI scale for Hz unit tokens while preserving `'M'` (`MHz -> 1e6`) vs `'m'` (`mHz -> 1e-3`).
fn freq_unit_scale_raw(raw_header: &str) -> f64 {
    let compact: Vec<char> = raw_header
        .trim_start_matches('\u{feff}')
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let n = compact.len();
    for i in 0..n.saturating_sub(1) {
        if !(compact[i].eq_ignore_ascii_case(&'h') && compact[i + 1].eq_ignore_ascii_case(&'z')) {
            continue;
        }
        let end = i + 2;
        if !(end == n || matches!(compact[end], ')' | ']' | '}')) {
            continue;
        }
        if i == 0 || is_unit_boundary_char(compact[i - 1]) {
            return 1.0;
        }
        if let Some(scale) = si_prefix_scale(compact[i - 1]) {
            if i == 1 || is_unit_boundary_char(compact[i - 2]) {
                return scale;
            }
        }
    }
    1.0
}

fn parse_tabular_header_mapping(header_line: &str) -> Option<TabularHeaderMapping> {
    let clean = header_line.trim_start_matches('\u{feff}').trim();
    if clean.is_empty() {
        return None;
    }
    let delimiter = detect_biologic_delimiter(clean);
    let cells = split_biologic_line(clean, delimiter);
    if cells.len() < 3 {
        return None;
    }

    let mut freq_col: Option<usize> = None;
    let mut freq_scale = 1.0;
    let mut re_col: Option<usize> = None;
    let mut re_scale = 1.0;
    let mut im_col: Option<usize> = None;
    let mut im_scale = 1.0;
    let mut negate_imag = false;
    let mut mod_col: Option<usize> = None;
    let mut mod_scale = 1.0;
    let mut phase_col: Option<usize> = None;
    let mut negate_phase = false;

    for (idx, raw_cell) in cells.iter().enumerate() {
        let c: String = raw_cell
            .trim_start_matches('\u{feff}')
            .chars()
            .filter(|ch| !ch.is_whitespace())
            .collect::<String>()
            .to_lowercase();
        if c.is_empty() {
            continue;
        }
        let is_im = c.contains("z''")
            || c.contains("z\"")
            || c.contains("z\u{2033}")
            || c.contains("z\u{2032}\u{2032}")
            || c.contains("zimag")
            || c.contains("z_imag")
            || c.contains("zim")
            || c.contains("z_im")
            || c.contains("im(z)")
            || c.contains("imag(z)")
            || c.contains("imz")
            || c.contains("imag_pos")
            || c == "zi"
            || c == "-zi"
            || c.starts_with("zi(")
            || c.starts_with("-zi(")
            || c.starts_with("zi/")
            || c.starts_with("-zi/")
            || c.starts_with("zi[")
            || c.starts_with("-zi[")
            || c.starts_with("zi_")
            || c.starts_with("-zi_");
        if is_im {
            let is_neg = c.starts_with('-')
                || c.contains("-z''")
                || c.contains("-z\"")
                || c.contains("-z\u{2033}")
                || c.contains("-zim")
                || c.contains("-z_im")
                || c.contains("-im")
                || c.contains("imag_pos");
            if im_col.is_none() || (is_neg && !negate_imag) {
                im_col = Some(idx);
                im_scale = impedance_unit_scale_raw(raw_cell);
                negate_imag = is_neg;
            }
            continue;
        }

        let is_re = c.contains("z'")
            || c.contains("z\u{2032}")
            || c.contains("zreal")
            || c.contains("z_real")
            || c.contains("zre")
            || c.contains("z_re")
            || c.contains("re(z)")
            || c.contains("real(z)")
            || c.contains("rez")
            || c == "zr"
            || c.starts_with("zr(")
            || c.starts_with("zr/")
            || c.starts_with("zr[")
            || c.starts_with("zr_");
        if re_col.is_none() && is_re {
            re_col = Some(idx);
            re_scale = impedance_unit_scale_raw(raw_cell);
            continue;
        }

        let is_freq = c.contains("freq")
            || c == "f"
            || c == "hz"
            || c.starts_with("f(")
            || c.starts_with("f/")
            || c.starts_with("f[")
            || c.starts_with("f_");
        if freq_col.is_none() && is_freq {
            freq_col = Some(idx);
            freq_scale = freq_unit_scale_raw(raw_cell);
            continue;
        }

        let is_mod = c.contains("|z|") || c.contains("zmod") || c.contains("z_mod") || c.contains("modulus");
        if mod_col.is_none() && is_mod {
            mod_col = Some(idx);
            mod_scale = impedance_unit_scale_raw(raw_cell);
            continue;
        }

        let is_phase = c.contains("phase") || c.contains("zphz") || c.contains("phi");
        if phase_col.is_none() && is_phase {
            phase_col = Some(idx);
            negate_phase = c.starts_with('-') || c.contains("-phase") || c.contains("-phi");
        }
    }

    let freq_idx = freq_col.unwrap_or(0);
    let re_idx = re_col.unwrap_or(1);
    let im_idx = im_col.unwrap_or(2);
    if freq_idx == re_idx || freq_idx == im_idx || re_idx == im_idx {
        return None;
    }
    if freq_col.is_none() {
        freq_scale = freq_unit_scale_raw(cells[freq_idx]);
    }
    if re_col.is_none() {
        re_scale = impedance_unit_scale_raw(cells[re_idx]);
    }
    if im_col.is_none() {
        im_scale = impedance_unit_scale_raw(cells[im_idx]);
        negate_imag = cells[im_idx].trim().starts_with('-');
    }

    Some(TabularHeaderMapping {
        delimiter,
        freq_col: freq_idx,
        freq_scale,
        re_col: re_idx,
        re_scale,
        im_col: im_idx,
        im_scale,
        negate_imag,
        mod_col,
        mod_scale,
        phase_col,
        negate_phase,
    })
}

fn looks_like_tabular_numeric_eis(lines: &[&str]) -> bool {
    let non_empty_lines: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|l| !l.trim().is_empty())
        .take(12)
        .collect();
    if non_empty_lines.is_empty() {
        return false;
    }

    let first_parts = split_numeric_line(non_empty_lines[0]);
    let first_is_numeric = first_parts.len() >= 3
        && parse_finite_f64(&first_parts[0]).is_some()
        && parse_finite_f64(&first_parts[1]).is_some()
        && parse_finite_f64(&first_parts[2]).is_some();

    if first_is_numeric {
        for line in &non_empty_lines[1..] {
            let parts = split_numeric_line(line);
            if parts.len() < 3
                || parse_finite_f64(&parts[0]).is_none()
                || parse_finite_f64(&parts[1]).is_none()
                || parse_finite_f64(&parts[2]).is_none()
            {
                return false;
            }
        }
        return true;
    }

    if non_empty_lines.len() < 2 {
        return false;
    }
    let Some(mapping) = parse_tabular_header_mapping(non_empty_lines[0]) else {
        return false;
    };
    let max_req = mapping.freq_col.max(mapping.re_col).max(mapping.im_col);
    for line in &non_empty_lines[1..] {
        let parts = split_biologic_line(line, mapping.delimiter);
        if parts.len() <= max_req
            || parse_finite_f64(parts[mapping.freq_col]).is_none()
            || parse_finite_f64(parts[mapping.re_col]).is_none()
            || parse_finite_f64(parts[mapping.im_col]).is_none()
        {
            return false;
        }
    }
    true
}

fn parse_numeric_text_rows(lines: &[&str]) -> Vec<(f64, f64, f64, Option<f64>, Option<f64>)> {
    let mut non_empty = lines.iter().copied().filter(|l| !l.trim().is_empty());
    let Some(first_line) = non_empty.next() else {
        return Vec::new();
    };
    let first_parts = split_numeric_line(first_line);
    let headerless = first_parts.len() >= 3
        && parse_finite_f64(&first_parts[0]).is_some()
        && parse_finite_f64(&first_parts[1]).is_some()
        && parse_finite_f64(&first_parts[2]).is_some();

    let mut rows = Vec::new();
    if headerless {
        for line in lines {
            let parts = split_numeric_line(line);
            if parts.len() < 3 {
                continue;
            }
            let (Some(freq), Some(zr), Some(zi)) = (
                parse_finite_f64(&parts[0]).filter(|&f| f > 0.0),
                parse_finite_f64(&parts[1]),
                parse_finite_f64(&parts[2]),
            ) else {
                continue;
            };
            let z_mod = parts.get(3).and_then(|s| parse_finite_f64(s));
            let phase = parts.get(4).and_then(|s| parse_finite_f64(s));
            rows.push((freq, zr, zi, z_mod, phase));
        }
        return rows;
    }

    let Some(mapping) = parse_tabular_header_mapping(first_line) else {
        return rows;
    };
    let max_req = mapping.freq_col.max(mapping.re_col).max(mapping.im_col);
    for line in non_empty {
        let parts = split_biologic_line(line, mapping.delimiter);
        if parts.len() <= max_req {
            continue;
        }
        let (Some(f_raw), Some(zr_raw), Some(zi_raw)) = (
            parse_finite_f64(parts[mapping.freq_col]),
            parse_finite_f64(parts[mapping.re_col]),
            parse_finite_f64(parts[mapping.im_col]),
        ) else {
            continue;
        };
        let freq = f_raw * mapping.freq_scale;
        if !freq.is_finite() || freq <= 0.0 {
            continue;
        }
        let zr = zr_raw * mapping.re_scale;
        let zi_scaled = zi_raw * mapping.im_scale;
        let zi = if mapping.negate_imag && zi_scaled != 0.0 {
            -zi_scaled
        } else {
            zi_scaled
        };
        let z_mod = mapping
            .mod_col
            .and_then(|idx| parts.get(idx))
            .and_then(|s| parse_finite_f64(s))
            .map(|v| v * mapping.mod_scale);
        let phase = mapping
            .phase_col
            .and_then(|idx| parts.get(idx))
            .and_then(|s| parse_finite_f64(s))
            .map(|v| if mapping.negate_phase && v != 0.0 { -v } else { v });
        rows.push((freq, zr, zi, z_mod, phase));
    }
    rows
}

fn split_numeric_line(line: &str) -> Vec<String> {
    line.split(|c: char| c.is_whitespace() || c == ',' || c == ';')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect()
}

fn is_biologic_eis_header_line(line: &str) -> bool {
    let lower = line
        .trim_start_matches('\u{feff}')
        .to_ascii_lowercase()
        .replace(' ', "");
    (lower.contains("freq/hz") || lower.contains("freq/khz") || lower.contains("freq/mhz"))
        && (lower.contains("re(z)") || lower.contains("im(z)"))
}

#[derive(Copy, Clone)]
enum BiologicDelimiter {
    Tab,
    Semicolon,
    Comma,
    Whitespace,
}

fn detect_biologic_delimiter(header_line: &str) -> BiologicDelimiter {
    if header_line.contains('\t') {
        BiologicDelimiter::Tab
    } else if header_line.contains(';') {
        BiologicDelimiter::Semicolon
    } else if header_line.contains(',') {
        BiologicDelimiter::Comma
    } else {
        BiologicDelimiter::Whitespace
    }
}

fn split_biologic_line<'a>(line: &'a str, delimiter: BiologicDelimiter) -> Vec<&'a str> {
    match delimiter {
        BiologicDelimiter::Tab => line.split('\t').map(|s| s.trim()).collect(),
        BiologicDelimiter::Semicolon => line.split(';').map(|s| s.trim()).collect(),
        BiologicDelimiter::Comma => line.split(',').map(|s| s.trim()).collect(),
        BiologicDelimiter::Whitespace => line.split_whitespace().collect(),
    }
}

fn parse_mpt_f64(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = if trimmed.contains(',') && !trimmed.contains('.') {
        trimmed.replace(',', ".").parse::<f64>()
    } else {
        trimmed.parse::<f64>()
    };
    match parsed {
        Ok(v) if v.is_finite() => Some(v),
        _ => None,
    }
}

fn parse_biologic_mpt_eis(path: &Path, lines: &[&str]) -> Result<SpectrumData, String> {
    let header_idx = lines
        .iter()
        .position(|l| is_biologic_eis_header_line(l))
        .ok_or_else(|| {
            format!(
                "BioLogic .mpt file does not contain EIS columns (freq/Hz, Re(Z)/Im(Z)): {}",
                path.display()
            )
        })?;

    let mut header: HashMap<String, String> = HashMap::new();
    let mut instrument_model = String::new();
    let mut technique = String::new();
    let mut note = String::new();
    let mut acquired_at: Option<NaiveDateTime> = None;

    for line in &lines[..header_idx] {
        let stripped = line.trim_start_matches('\u{feff}').trim();
        if stripped.is_empty() {
            continue;
        }
        if let Some((key, value)) = stripped.split_once(':') {
            let k = key.trim();
            let v = value.trim();
            if !k.is_empty() {
                header.insert(k.to_string(), v.to_string());
            }
            if k.eq_ignore_ascii_case("Device") && !v.is_empty() {
                instrument_model = v.to_string();
            } else if k.eq_ignore_ascii_case("Comments") && !v.is_empty() {
                note = v.to_string();
            } else if k.eq_ignore_ascii_case("Technique") && !v.is_empty() {
                technique = v.to_string();
            } else if k.eq_ignore_ascii_case("Acquisition started on") && acquired_at.is_none() {
                for fmt in ["%m/%d/%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S"] {
                    if let Ok(dt) = NaiveDateTime::parse_from_str(v, fmt) {
                        acquired_at = Some(dt);
                        break;
                    }
                }
            }
        } else if !stripped.starts_with("EC-Lab ASCII FILE") && technique.is_empty() {
            technique = stripped.to_string();
        }
    }
    if instrument_model.is_empty() {
        instrument_model = "BioLogic".to_string();
    }
    if technique.is_empty() {
        technique = "A.C. Impedance".to_string();
    }

    let delimiter = detect_biologic_delimiter(lines[header_idx]);
    let raw_col_headers: Vec<&str> = split_biologic_line(lines[header_idx], delimiter);
    let col_headers: Vec<String> = raw_col_headers
        .iter()
        .map(|cell| {
            cell.trim_start_matches('\u{feff}')
                .trim()
                .to_ascii_lowercase()
                .replace(' ', "")
        })
        .collect();

    let mut freq_col: Option<usize> = None;
    let mut freq_scale = 1.0;
    let mut re_col: Option<usize> = None;
    let mut re_scale = 1.0;
    let mut im_col: Option<usize> = None;
    let mut im_scale = 1.0;
    let mut negate_imag = false;
    let mut mod_col: Option<usize> = None;
    let mut mod_scale = 1.0;
    let mut phase_col: Option<usize> = None;

    for (idx, h) in col_headers.iter().enumerate() {
        let raw_h = raw_col_headers[idx];
        if freq_col.is_none()
            && (h == "freq/hz"
                || h.starts_with("freq/hz")
                || h.starts_with("freq/khz")
                || h.starts_with("freq/mhz"))
        {
            freq_col = Some(idx);
            freq_scale = freq_unit_scale_raw(raw_h);
        } else if re_col.is_none() && h.contains("re(z)") {
            re_col = Some(idx);
            re_scale = impedance_unit_scale_raw(raw_h);
        } else if h.contains("-im(z)") {
            im_col = Some(idx);
            im_scale = impedance_unit_scale_raw(raw_h);
            negate_imag = true;
        } else if im_col.is_none() && h.contains("im(z)") {
            im_col = Some(idx);
            im_scale = impedance_unit_scale_raw(raw_h);
            negate_imag = false;
        } else if mod_col.is_none() && h.contains("|z|") {
            mod_col = Some(idx);
            mod_scale = impedance_unit_scale_raw(raw_h);
        } else if phase_col.is_none() && h.contains("phase(z)") {
            phase_col = Some(idx);
        }
    }

    let (Some(freq_idx), Some(re_idx), Some(im_idx)) = (freq_col, re_col, im_col) else {
        return Err(format!(
            "BioLogic .mpt file missing required freq/Hz, Re(Z), or Im(Z) column in {}",
            path.display()
        ));
    };

    let mut rows: Vec<(f64, f64, f64, Option<f64>, Option<f64>)> = Vec::new();
    for line in &lines[header_idx + 1..] {
        if line.trim().is_empty() {
            continue;
        }
        let parts = split_biologic_line(line, delimiter);
        let Some(freq_raw) = parts.get(freq_idx).and_then(|s| parse_mpt_f64(s)) else {
            continue;
        };
        let freq = freq_raw * freq_scale;
        if !freq.is_finite() || freq <= 0.0 {
            continue;
        }
        let Some(zr_raw) = parts.get(re_idx).and_then(|s| parse_mpt_f64(s)) else {
            continue;
        };
        let Some(zi_raw) = parts.get(im_idx).and_then(|s| parse_mpt_f64(s)) else {
            continue;
        };
        let zr = zr_raw * re_scale;
        let zi_scaled = zi_raw * im_scale;
        let zi = if negate_imag {
            if zi_scaled == 0.0 { 0.0 } else { -zi_scaled }
        } else {
            zi_scaled
        };
        let z_mod = mod_col
            .and_then(|idx| parts.get(idx))
            .and_then(|s| parse_mpt_f64(s))
            .map(|v| v * mod_scale);
        let phase = phase_col
            .and_then(|idx| parts.get(idx))
            .and_then(|s| parse_mpt_f64(s));
        rows.push((freq, zr, zi, z_mod, phase));
    }

    build_spectrum(
        path,
        "mpt",
        &technique,
        &instrument_model,
        acquired_at,
        &note,
        header,
        &rows,
    )
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
    }

    #[test]
    fn parse_plain_numeric_file() {
        let path = fixture_dir().join("plain_numeric_eis.txt");
        let spectrum = parse_chi_txt(&path).expect("failed to parse plain numeric fixture");
        assert_eq!(spectrum.n_points(), 71);
        // First point: 100000 5.000 -0.1592
        assert!((spectrum.freq_hz[0] - 100000.0).abs() < 1.0);
        assert!((spectrum.z_real_ohm[0] - 5.0).abs() < 1e-6);
        assert!((spectrum.z_imag_ohm[0] - (-0.1592)).abs() < 1e-6);
        // Last point: 0.01000 3794.0 -2146.0
        let last = spectrum.n_points() - 1;
        assert!((spectrum.freq_hz[last] - 0.01).abs() < 1e-6);
        assert!((spectrum.z_real_ohm[last] - 3794.0).abs() < 0.1);
        assert!((spectrum.z_imag_ohm[last] - (-2146.0)).abs() < 1.0);
        // z_mod should be computed from real/imag
        let expected_mod = (5.0_f64).hypot(-0.1592);
        assert!((spectrum.z_mod_ohm[0] - expected_mod).abs() < 1e-9);
    }

    #[test]
    fn parse_chi_header_format() {
        let path = fixture_dir().join("chi_header_sample.txt");
        let spectrum = parse_chi_txt(&path).expect("failed to parse CHI header fixture");
        assert_eq!(spectrum.n_points(), 5);
        assert_eq!(spectrum.metadata.technique, "A.C. Impedance");
        assert_eq!(spectrum.metadata.instrument_model, "CHI660F");
        assert!((spectrum.freq_hz[0] - 100000.0).abs() < 1.0);
        assert!((spectrum.z_real_ohm[0] - 10.0).abs() < 0.1);
        assert!((spectrum.z_imag_ohm[0] - (-0.5)).abs() < 0.1);
        // z_mod and phase from file columns
        assert!((spectrum.z_mod_ohm[0] - 10.012).abs() < 0.01);
        assert!((spectrum.phase_deg[0] - (-2.86)).abs() < 0.1);
    }

    #[test]
    fn parse_empty_file_errors() {
        let path = fixture_dir().join("empty.txt");
        let result = parse_chi_txt(&path);
        assert!(result.is_err());
    }

    #[test]
    fn parse_biologic_mpt_peis_with_comma_decimals_and_negated_im() {
        let content = [
            "EC-Lab ASCII FILE",
            "Nb header lines : 6",
            "Potentio Electrochemical Impedance Spectroscopy",
            "Device : VMP3",
            "Comments : NCM PEIS",
            "freq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\t|Z|/Ohm\tPhase(Z)/deg",
            "100000,0\t5,250\t0,500\t5,274\t-5,44",
            "100,0\t12,500\t4,250\t13,203\t-18,78",
        ]
        .join("\r\n");

        let spectrum = parse_chi_txt_str(Path::new("cell_peis.mpt"), &content)
            .expect("failed to parse BioLogic PEIS .mpt");
        assert_eq!(spectrum.metadata.source_format, "mpt");
        assert_eq!(spectrum.metadata.instrument_model, "VMP3");
        assert_eq!(spectrum.metadata.note, "NCM PEIS");
        assert_eq!(spectrum.n_points(), 2);
        assert!((spectrum.freq_hz[0] - 100000.0).abs() < 1e-6);
        assert!((spectrum.z_real_ohm[0] - 5.25).abs() < 1e-6);
        assert!((spectrum.z_imag_ohm[0] - (-0.5)).abs() < 1e-6);
        assert!((spectrum.z_mod_ohm[1] - 13.203).abs() < 1e-6);
        assert!((spectrum.phase_deg[1] - (-18.78)).abs() < 1e-6);
    }

    #[test]
    fn parse_stripped_biologic_header_with_positive_im_and_computed_polar() {
        let content = [
            "freq/Hz\tRe(Z)/Ohm\tIm(Z)/Ohm",
            "1000\t10.0\t-3.5",
        ]
        .join("\n");

        let spectrum = parse_chi_txt_str(Path::new("stripped_peis.txt"), &content)
            .expect("failed to parse stripped BioLogic header");
        assert_eq!(spectrum.metadata.source_format, "mpt");
        assert!((spectrum.z_real_ohm[0] - 10.0).abs() < 1e-9);
        assert!((spectrum.z_imag_ohm[0] - (-3.5)).abs() < 1e-9);
        assert!((spectrum.z_mod_ohm[0] - 10.0_f64.hypot(-3.5)).abs() < 1e-9);
    }
}
