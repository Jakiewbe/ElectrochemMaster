use std::fs;
use std::path::Path;

use eismaster_core::cc::is_supported_cc_binary;
use eismaster_core::chi_bin::is_chi_eis_bin;
use serde::Serialize;
use tauri::command;

use super::run_blocking;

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
    if ASCII_AND_UTF8_MARKERS
        .iter()
        .any(|m| lower_head.contains(m))
    {
        return true;
    }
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

#[cfg(test)]
mod tests {
    use super::classify_name_and_header;

    #[test]
    fn classifier_recognizes_session_json_and_pulse_formats() {
        assert_eq!(classify_name_and_header("session.ecmaster.json", b"{}"), "project");
        assert_eq!(classify_name_and_header("study.ecproject", b"PK\x03\x04"), "project");
        assert_eq!(classify_name_and_header("cell.gittdcr", b"{}"), "project");
        assert_eq!(classify_name_and_header("cell.ndax", b"PK"), "pulse");
        assert_eq!(classify_name_and_header("eis_ocv.txt", b"Freq/Hz"), "eis");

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
        assert_eq!(classify_name_and_header("neware_export.xlsx", b"PK\x03\x04"), "pulse");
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
        long_mpt.extend_from_slice(
            b"\nfreq/Hz\tRe(Z)/Ohm\t-Im(Z)/Ohm\ttime/s\t<I>/mA\n1000\t1.2\t0.3\n",
        );
        let dir = std::env::temp_dir().join("electrochemmaster_classify_long_mpt_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mpt_path = dir.join("long_peis.mpt");
        std::fs::write(&mpt_path, &long_mpt).unwrap();
        let mut head = Vec::new();
        {
            use std::io::Read;
            std::fs::File::open(&mpt_path)
                .unwrap()
                .take(65536)
                .read_to_end(&mut head)
                .unwrap();
        }
        assert_eq!(classify_name_and_header("long_peis.mpt", &head), "eis");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifier_matches_shared_golden_fixture() {
        let raw = include_str!("../../../tests/fixtures/file-classification-golden.json");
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
