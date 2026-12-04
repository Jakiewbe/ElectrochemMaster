//! OriginPro (`.opju`) export orchestrator invoking bundled `origin_bridge/*.py`
//! via the self-contained `origin_runtime` (or a discovered local Python fallback).

use std::env;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::drt::label_from_stem;
use crate::fitting::FitOutcome;
use crate::models::SpectrumData;
use crate::native_drt::{compute_native_drt, NativeDrtResult};

const ORIGIN_SUBPROCESS_TIMEOUT: Duration = Duration::from_secs(120);
const PYTHON_PROBE_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize)]
struct OriginSpectrumEntry {
    label: String,
    file_name: String,
    freq_hz: Vec<f64>,
    z_real_ohm: Vec<f64>,
    z_imag_ohm: Vec<f64>,
    fit: Option<FitOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OriginDrtEntry {
    pub file_label: String,
    pub log10_tau: Vec<f64>,
    pub gamma_ohm: Vec<f64>,
}

#[derive(Debug, Clone, Serialize)]
struct OriginExportPayload {
    spectra: Vec<OriginSpectrumEntry>,
    drt: Vec<OriginDrtEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plot_font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    style_preset: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct OriginUserConfig {
    #[serde(default)]
    python_path: Option<String>,
}

enum TimedCommandOutcome {
    Completed(Output),
    TimedOut,
}

fn configure_clean_python_command(cmd: &mut Command) {
    // Strip host PYTHONHOME/PYTHONPATH (e.g. ChemOffice/ChemDraw Python 2 pollution)
    // and force UTF-8 stdio so Greek/CJK characters never fail on GBK Windows pipes.
    cmd.env_remove("PYTHONHOME");
    cmd.env_remove("PYTHONPATH");
    cmd.env("PYTHONNOUSERSITE", "1");
    cmd.env("PYTHONDONTWRITEBYTECODE", "1");
    cmd.env("PYTHONUTF8", "1");
    cmd.env("PYTHONIOENCODING", "utf-8");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
}

fn is_windows_store_python_stub(path: &Path) -> bool {
    let lower = path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    lower.contains("\\microsoft\\windowsapps\\")
}

fn is_valid_bundled_origin_runtime(py_exe: &Path) -> bool {
    if !py_exe.is_file() || is_windows_store_python_stub(py_exe) {
        return false;
    }
    let Some(rt_dir) = py_exe.parent() else {
        return false;
    };
    let site = rt_dir.join("site-packages");
    site.join("originpro").join("__init__.py").is_file()
        && site.join("OriginExt").join("_OriginExt.pyd").is_file()
}

fn kill_process_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(0x0800_0000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pid;
    }
}

fn run_command_with_timeout(
    cmd: &mut Command,
    timeout: Duration,
) -> Result<TimedCommandOutcome, std::io::Error> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn()?;
    let pid = child.id();

    let stdout_handle = child.stdout.take().map(|mut out| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = out.read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|mut err| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.read_to_end(&mut buf);
            buf
        })
    });

    let start = Instant::now();
    loop {
        match child.try_wait()? {
            Some(status) => {
                let stdout = stdout_handle
                    .and_then(|h| h.join().ok())
                    .unwrap_or_default();
                let stderr = stderr_handle
                    .and_then(|h| h.join().ok())
                    .unwrap_or_default();
                return Ok(TimedCommandOutcome::Completed(Output {
                    status,
                    stdout,
                    stderr,
                }));
            }
            None => {
                if start.elapsed() >= timeout {
                    kill_process_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(h) = stdout_handle {
                        let _ = h.join();
                    }
                    if let Some(h) = stderr_handle {
                        let _ = h.join();
                    }
                    return Ok(TimedCommandOutcome::TimedOut);
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

fn python_has_originpro(py_exe: &Path) -> bool {
    if is_windows_store_python_stub(py_exe) {
        return false;
    }
    if py_exe.components().count() > 1 && !py_exe.is_file() {
        return false;
    }
    let mut cmd = Command::new(py_exe);
    configure_clean_python_command(&mut cmd);
    cmd.args(["-c", "import originpro; print('ORIGINPRO_OK')"]);
    match run_command_with_timeout(&mut cmd, PYTHON_PROBE_TIMEOUT) {
        Ok(TimedCommandOutcome::Completed(out)) => {
            out.status.success()
                && String::from_utf8_lossy(&out.stdout).contains("ORIGINPRO_OK")
        }
        _ => false,
    }
}

fn read_persisted_python_override() -> Option<PathBuf> {
    let appdata = env::var("APPDATA").ok()?;
    let cfg_path = PathBuf::from(appdata)
        .join("ElectrochemMaster")
        .join("origin-config.json");
    let raw = std::fs::read_to_string(cfg_path).ok()?;
    let parsed: OriginUserConfig = serde_json::from_str(&raw).ok()?;
    let py = parsed.python_path?.trim().to_string();
    if py.is_empty() {
        None
    } else {
        Some(PathBuf::from(py))
    }
}

fn bundled_runtime_candidates(origin_bridge_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut cands = Vec::new();
    if let Some(bridge) = origin_bridge_dir {
        if let Some(root) = bridge.parent() {
            cands.push(root.join("origin_runtime").join("python.exe"));
        }
    }
    if let Ok(exe_path) = env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            cands.push(exe_dir.join("origin_runtime").join("python.exe"));
            cands.push(exe_dir.join("resources").join("origin_runtime").join("python.exe"));
            if let Some(parent) = exe_dir.parent() {
                cands.push(parent.join("origin_runtime").join("python.exe"));
            }
        }
    }
    #[cfg(debug_assertions)]
    cands.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("origin_runtime")
            .join("python.exe"),
    );
    cands
}

fn fallback_python_cache() -> &'static Mutex<Option<PathBuf>> {
    static CACHE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn push_conda_root_candidates(root: &Path, out: &mut Vec<PathBuf>) {
    if !root.is_dir() {
        return;
    }
    let envs = root.join("envs");
    if envs.is_dir() {
        out.push(envs.join("py311").join("python.exe"));
        out.push(envs.join("origin").join("python.exe"));
        if let Ok(rd) = std::fs::read_dir(&envs) {
            for entry in rd.flatten() {
                out.push(entry.path().join("python.exe"));
            }
        }
    }
    let base_py = root.join("python.exe");
    if base_py.is_file() {
        out.push(base_py);
    }
}

#[cfg(target_os = "windows")]
fn collect_py_launcher_candidates(out: &mut Vec<PathBuf>) {
    let mut cmd = Command::new("py");
    configure_clean_python_command(&mut cmd);
    cmd.arg("-0p");
    if let Ok(TimedCommandOutcome::Completed(res)) =
        run_command_with_timeout(&mut cmd, Duration::from_secs(3))
    {
        if res.status.success() {
            for line in String::from_utf8_lossy(&res.stdout).lines() {
                // Format: ` -V:3.11 *        C:\Path\To\python.exe`
                if let Some(idx) = line.find(":\\") {
                    if idx >= 1 {
                        let path_part = line[idx - 1..].trim().trim_matches('"');
                        let pb = PathBuf::from(path_part);
                        if pb.is_file() && !is_windows_store_python_stub(&pb) {
                            out.push(pb);
                        }
                    }
                }
            }
        }
    }
}

/// Locate a Python runtime capable of driving OriginPro (`origin_runtime` first, then local fallbacks).
pub fn discover_python_with_originpro_near(origin_bridge_dir: Option<&Path>) -> Option<PathBuf> {
    // 1. Explicit environment variable override
    if let Ok(explicit) = env::var("ELECTROCHEMMASTER_ORIGIN_PYTHON") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if is_valid_bundled_origin_runtime(&p) || python_has_originpro(&p) {
                return Some(p);
            }
        }
    }

    // 2. Persisted user config override (%APPDATA%\ElectrochemMaster\origin-config.json)
    if let Some(cfg_py) = read_persisted_python_override() {
        if is_valid_bundled_origin_runtime(&cfg_py) || python_has_originpro(&cfg_py) {
            return Some(cfg_py);
        }
    }

    // 3. Bundled isolated Python 3.11 + originpro + OriginExt runtime (0 subprocess overhead)
    for cand in bundled_runtime_candidates(origin_bridge_dir) {
        if is_valid_bundled_origin_runtime(&cand) {
            return Some(cand);
        }
    }

    // 4. Cached positive fallback hit (never caches None, so live installs work without restart)
    if let Ok(guard) = fallback_python_cache().lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.components().count() == 1 || cached.is_file() {
                return Some(cached.clone());
            }
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(up) = env::var("USERPROFILE") {
        let home = PathBuf::from(up);
        for name in [".conda", "miniconda3", "anaconda3", "miniforge3", "Miniconda3", "Anaconda3"] {
            push_conda_root_candidates(&home.join(name), &mut candidates);
        }
    }
    if let Ok(local_app) = env::var("LOCALAPPDATA") {
        let la = PathBuf::from(local_app);
        for name in ["miniconda3", "anaconda3", "miniforge3"] {
            push_conda_root_candidates(&la.join(name), &mut candidates);
        }
        let py_progs = la.join("Programs").join("Python");
        if let Ok(rd) = std::fs::read_dir(&py_progs) {
            for entry in rd.flatten() {
                candidates.push(entry.path().join("python.exe"));
            }
        }
    }
    for drive in ["C:\\", "D:\\", "E:\\"] {
        let root = Path::new(drive);
        if !root.is_dir() {
            continue;
        }
        for sub in [
            "ProgramData\\miniconda3",
            "ProgramData\\anaconda3",
            "ProgramData\\Miniforge3",
            "miniconda3",
            "anaconda3",
            "Miniconda3",
            "Anaconda3",
        ] {
            push_conda_root_candidates(&root.join(sub), &mut candidates);
        }
    }

    #[cfg(target_os = "windows")]
    collect_py_launcher_candidates(&mut candidates);

    candidates.push(PathBuf::from("python"));
    candidates.push(PathBuf::from("python3"));

    for cand in candidates {
        if is_windows_store_python_stub(&cand) {
            continue;
        }
        if cand.components().count() == 1 || cand.is_file() {
            if python_has_originpro(&cand) {
                if let Ok(mut guard) = fallback_python_cache().lock() {
                    *guard = Some(cand.clone());
                }
                return Some(cand);
            }
        }
    }
    None
}

/// Locate a Python interpreter on Windows/PATH that has the `originpro` package installed.
pub fn discover_python_with_originpro() -> Option<PathBuf> {
    discover_python_with_originpro_near(None)
}

fn parse_reg_sz_value(reg_stdout: &str) -> Option<String> {
    for line in reg_stdout.lines() {
        for marker in ["REG_EXPAND_SZ", "REG_SZ"] {
            if let Some((_, rhs)) = line.split_once(marker) {
                let val = rhs.trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

fn expand_windows_env_vars(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '%') {
                let end = i + 1 + rel_end;
                let var_name: String = chars[i + 1..end].iter().collect();
                if !var_name.is_empty() {
                    if let Ok(val) = env::var(&var_name) {
                        out.push_str(&val);
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn extract_exe_path_from_local_server32(raw: &str) -> Option<PathBuf> {
    let expanded = expand_windows_env_vars(raw.trim());
    if expanded.is_empty() {
        return None;
    }
    if let Some(stripped) = expanded.strip_prefix('"') {
        if let Some(end_quote) = stripped.find('"') {
            let exe = stripped[..end_quote].trim();
            if !exe.is_empty() {
                return Some(PathBuf::from(exe));
            }
        }
    }
    let lower = expanded.to_ascii_lowercase();
    if let Some(pos) = lower.find(".exe") {
        let end = pos + 4;
        let after_ok = end == expanded.len()
            || expanded[end..]
                .chars()
                .next()
                .map(|c| c.is_whitespace() || c == '/' || c == '-')
                .unwrap_or(true);
        if after_ok {
            let exe = expanded[..end].trim();
            if !exe.is_empty() {
                return Some(PathBuf::from(exe));
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn query_registry_default_value(key: &str) -> Option<String> {
    let mut cmd = Command::new("reg");
    configure_clean_python_command(&mut cmd);
    cmd.args(["query", key, "/ve"]);
    match run_command_with_timeout(&mut cmd, Duration::from_secs(4)) {
        Ok(TimedCommandOutcome::Completed(out)) if out.status.success() => {
            parse_reg_sz_value(&String::from_utf8_lossy(&out.stdout))
        }
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn find_unregistered_origin_exe() -> Option<PathBuf> {
    for drive in ["C:\\", "D:\\", "E:\\", "F:\\"] {
        let root = Path::new(drive);
        if !root.is_dir() {
            continue;
        }
        for parent_rel in [
            "Program Files\\OriginLab",
            "Program Files (x86)\\OriginLab",
            "OriginLab",
        ] {
            let parent = root.join(parent_rel);
            if let Ok(rd) = std::fs::read_dir(&parent) {
                for entry in rd.flatten() {
                    let dir = entry.path();
                    for exe_name in ["Origin64.exe", "Origin.exe"] {
                        let cand = dir.join(exe_name);
                        if cand.is_file() {
                            return Some(cand);
                        }
                    }
                }
            }
        }
        if let Ok(rd) = std::fs::read_dir(root) {
            for entry in rd.flatten() {
                let name_lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name_lower.starts_with("origin") {
                    let dir = entry.path();
                    for exe_name in ["Origin64.exe", "Origin.exe"] {
                        let cand = dir.join(exe_name);
                        if cand.is_file() {
                            return Some(cand);
                        }
                    }
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn check_origin_com_ready() -> Result<(), String> {
    let clsid = query_registry_default_value(r"HKCR\Origin.Application\CLSID")
        .or_else(|| query_registry_default_value(r"HKCR\Origin.ApplicationSI\CLSID"));

    let Some(clsid) = clsid else {
        if let Some(found_exe) = find_unregistered_origin_exe() {
            return Err(format!(
                "检测到本机存在 OriginPro（{}），但尚未完成 Windows 组件注册（常见于免安装绿色解压版）。请右键该文件选择“以管理员身份运行”打开一次 OriginPro，进入主界面后关闭，再回来点击导出。",
                found_exe.display()
            ));
        }
        return Err(
            "未检测到本机安装的 OriginPro（需 Origin 2021 及以上版本）。若本机未装 Origin，您可以先直接导出 Excel 数据表（.xlsx）或图片；若使用的是免安装绿色版 OriginPro，请找到 Origin64.exe 右键“以管理员身份运行”打开一次完成注册后再试。"
                .to_string(),
        );
    };

    let server_raw = query_registry_default_value(&format!(r"HKCR\CLSID\{clsid}\LocalServer32"))
        .or_else(|| {
            query_registry_default_value(&format!(
                r"HKCR\WOW6432Node\CLSID\{clsid}\LocalServer32"
            ))
        });

    if let Some(raw) = server_raw {
        if let Some(exe_path) = extract_exe_path_from_local_server32(&raw) {
            if !exe_path.is_file() {
                if let Some(alt_exe) = find_unregistered_origin_exe() {
                    return Err(format!(
                        "系统记录的旧 OriginPro 路径已失效（{}），检测到新目录 {}。请右键新目录下的 Origin64.exe 选择“以管理员身份运行”打开一次以刷新注册，关闭后再试。",
                        exe_path.display(),
                        alt_exe.display()
                    ));
                }
                return Err(format!(
                    "系统注册表记录的 OriginPro 主程序已不存在（{}），可能已被移动或卸载。请重新安装 OriginPro（2021 及以上版本），或在当前目录右键 Origin64.exe 以管理员身份打开一次完成注册后再试。",
                    exe_path.display()
                ));
            }
        }
    }

    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn check_origin_com_ready() -> Result<(), String> {
    Err("Origin (.opju) 导出依赖 Windows 版 OriginPro 组件，当前系统不支持直接调用。".to_string())
}

pub const REQUIRED_ORIGIN_BRIDGE_FILES: &[&str] = &[
    "origin_styles.py",
    "export_eis_origin.py",
    "export_pulse_origin.py",
    "export_kinetics_origin.py",
    "kinetics_cycling.py",
    "kinetics_cv.py",
    "kinetics_transient.py",
    "kinetics_cross_modal.py",
    "pulse_data.py",
    "pulse_gitt.py",
    "pulse_dcr.py",
];

fn verify_origin_bridge_files(origin_bridge_dir: &Path) -> Result<(), String> {
    let missing: Vec<&str> = REQUIRED_ORIGIN_BRIDGE_FILES
        .iter()
        .copied()
        .filter(|name| !origin_bridge_dir.join(name).is_file())
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "软件内置的 Origin 导出脚本目录（{}）缺少必需文件（{}），请重新完整安装软件后再试。",
            origin_bridge_dir.display(),
            missing.join(", ")
        ));
    }
    Ok(())
}

fn verify_origin_bridge_imports(py_exe: &Path, origin_bridge_dir: &Path) -> Result<(), String> {
    let bridge_arg = strip_win_extended_prefix(origin_bridge_dir);
    let mut cmd = Command::new(py_exe);
    configure_clean_python_command(&mut cmd);
    cmd.args([
        "-c",
        "import sys; sys.path.insert(0, sys.argv[1]); import export_eis_origin, export_pulse_origin, export_kinetics_origin",
        bridge_arg.as_str(),
    ]);
    match run_command_with_timeout(&mut cmd, Duration::from_secs(10)) {
        Ok(TimedCommandOutcome::Completed(out)) if out.status.success() => Ok(()),
        Ok(TimedCommandOutcome::Completed(out)) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            let detail = stderr
                .lines()
                .chain(stdout.lines())
                .rev()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with("Traceback "))
                .unwrap_or("导入脚本失败");
            Err(format!(
                "软件内置的 Origin 导出脚本初始化检查失败（{detail}），请重新完整安装软件后再试。"
            ))
        }
        Ok(TimedCommandOutcome::TimedOut) => Err(
            "检查软件内置 Origin 导出脚本时超时，请关闭占用 Python 进程后重试。".to_string(),
        ),
        Err(e) => Err(format!("启动内置 Origin 导出预检失败: {e}")),
    }
}

/// Fast preflight check invoked before opening the native Save File dialog.
pub fn preflight_origin_export(origin_bridge_dir: &Path) -> Result<(), String> {
    verify_origin_bridge_files(origin_bridge_dir)?;

    check_origin_com_ready()?;

    let py_exe = discover_python_with_originpro_near(Some(origin_bridge_dir)).ok_or_else(|| {
        "软件内置的 Origin 桥接运行组件（origin_runtime）缺失或不完整，请使用安装包重新安装软件后再试。"
            .to_string()
    })?;

    verify_origin_bridge_imports(&py_exe, origin_bridge_dir)?;

    Ok(())
}

fn classify_origin_export_error(stderr: &str, stdout: &str) -> String {
    let combined = format!("{}\n{}", stderr.trim(), stdout.trim());
    let lower = combined.to_ascii_lowercase();

    if lower.contains("0x80080005")
        || lower.contains("co_e_server_exec_failure")
        || lower.contains("server execution failed")
        || combined.contains("服务器运行失败")
    {
        return "无法连接本机 OriginPro（进程权限不一致）。通常是因为 Origin64.exe 被勾选了“以管理员身份运行”：请右键 Origin64.exe → 属性 → 兼容性，取消勾选“以管理员身份运行”（或同样以管理员身份启动本软件）后再试。".to_string();
    }

    if lower.contains("0x80040154")
        || lower.contains("regdb_e_classnotreg")
        || lower.contains("class not registered")
        || lower.contains("invalid class string")
        || combined.contains("没有注册类")
        || combined.contains("无效的类字符串")
    {
        return "本机 OriginPro 尚未完成 Windows 组件注册（常见于免安装绿色版）。请找到 Origin64.exe 右键选择“以管理员身份运行”打开一次，关闭后再重新导出。".to_string();
    }

    if lower.contains("dll load failed") || (lower.contains("importerror") && lower.contains("_originext")) {
        return "加载 Origin 桥接组件失败：请确认系统为 64 位 Windows 10/11，并已安装 Microsoft Visual C++ 2015–2022 (x64) 运行库。".to_string();
    }

    if lower.contains("permissionerror")
        || lower.contains("access is denied")
        || combined.contains("拒绝访问")
        || combined.contains("另一个程序正在使用此文件")
    {
        return "无法写入目标 .opju 文件（同名文件可能已在 OriginPro 中打开被占用，或目标文件夹无写入权限）。请先关闭已打开的同名 .opju 文件或更换保存文件名后再试。".to_string();
    }

    let last_meaningful = combined
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("Traceback "))
        .unwrap_or("OriginPro 返回未知错误");

    format!("调用本机 OriginPro 生成工程失败（{last_meaningful}）。请确认本机 OriginPro（2021 及以上版本）可正常打开并已激活。")
}

fn strip_win_extended_prefix(p: &Path) -> String {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s.into_owned()
    }
}

fn cleanup_staged_origin_files(paths: &[&Path]) {
    for attempt in 0..5 {
        let mut last_failure: Option<(PathBuf, std::io::Error)> = None;
        for path in paths {
            if !path.exists() {
                continue;
            }
            if let Err(err) = std::fs::remove_file(path) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    last_failure = Some(((*path).to_path_buf(), err));
                }
            }
        }
        if last_failure.is_none() {
            return;
        }
        if attempt < 4 {
            std::thread::sleep(Duration::from_millis(60));
        } else if let Some((failed_path, err)) = last_failure {
            eprintln!(
                "[origin_export] warning: failed to remove staged file {}: {err}",
                failed_path.display()
            );
        }
    }
}

static ORIGIN_STAGE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn build_staged_opju_paths(output_opju: &Path, stamp: u128) -> (PathBuf, PathBuf) {
    let ext = output_opju
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("opju");
    let seq = ORIGIN_STAGE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let stage_base = format!("__ecmtmp_{}_{}_{}", std::process::id(), stamp, seq);
    let staged_opju = output_opju.with_file_name(format!("{stage_base}.{ext}"));
    let staged_py_opju = output_opju.with_file_name(format!("{stage_base}_py.{ext}"));
    (staged_opju, staged_py_opju)
}

fn run_origin_python_script(
    script_path: &Path,
    payload_json: &str,
    output_opju: &Path,
    temp_prefix: &str,
) -> Result<PathBuf, String> {
    if !script_path.is_file() {
        return Err(format!(
            "未找到软件内置的 Origin 导出脚本（{}），请重新安装软件后再试。",
            script_path.display()
        ));
    }
    if let Some(bridge_dir) = script_path.parent() {
        verify_origin_bridge_files(bridge_dir)?;
    }

    check_origin_com_ready()?;

    let py_exe = discover_python_with_originpro_near(script_path.parent()).ok_or_else(|| {
        "软件内置的 Origin 桥接运行组件（origin_runtime）缺失或不完整，请使用安装包重新安装软件后再试。"
            .to_string()
    })?;

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_json = env::temp_dir().join(format!(
        "{}_{}_{}.json",
        temp_prefix,
        std::process::id(),
        stamp
    ));
    std::fs::write(&tmp_json, payload_json)
        .map_err(|e| format!("写入临时导出数据失败: {e}"))?;

    if let Some(parent) = output_opju.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let (staged_opju, staged_py_opju) = build_staged_opju_paths(output_opju, stamp);
    let staged_cleanup = [staged_opju.as_path(), staged_py_opju.as_path()];

    let script_arg = strip_win_extended_prefix(script_path);
    let tmp_json_arg = strip_win_extended_prefix(&tmp_json);
    let output_arg = strip_win_extended_prefix(&staged_opju);

    let mut cmd = Command::new(&py_exe);
    configure_clean_python_command(&mut cmd);
    cmd.args([
        script_arg.as_str(),
        "--input",
        tmp_json_arg.as_str(),
        "--output",
        output_arg.as_str(),
    ]);

    let outcome = run_command_with_timeout(&mut cmd, ORIGIN_SUBPROCESS_TIMEOUT);
    let _ = std::fs::remove_file(&tmp_json);

    let out = match outcome {
        Ok(TimedCommandOutcome::Completed(o)) => o,
        Ok(TimedCommandOutcome::TimedOut) => {
            cleanup_staged_origin_files(&staged_cleanup);
            return Err(
                "连接本机 OriginPro 超时（超过 120 秒未响应）。若本机刚安装完 OriginPro 还未打开过，或后台弹出了首次用户目录/许可确认窗口，请先手动打开一次 OriginPro、关闭弹窗后再试。"
                    .to_string(),
            );
        }
        Err(e) => {
            cleanup_staged_origin_files(&staged_cleanup);
            return Err(format!("启动内置 Origin 桥接进程失败: {e}"));
        }
    };

    if !out.status.success() {
        cleanup_staged_origin_files(&staged_cleanup);
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        return Err(classify_origin_export_error(&stderr, &stdout));
    }
    if !staged_opju.is_file() {
        cleanup_staged_origin_files(&staged_cleanup);
        return Err(
            "OriginPro 已退出但未生成目标 .opju 文件。请确认本机 OriginPro（2021 及以上版本）已正常激活，且首次启动设置已完成。"
                .to_string(),
        );
    }
    if let Err(err) = std::fs::rename(&staged_opju, output_opju) {
        cleanup_staged_origin_files(&staged_cleanup);
        return Err(classify_origin_export_error(&err.to_string(), ""));
    }
    cleanup_staged_origin_files(&staged_cleanup);
    Ok(output_opju.to_path_buf())
}

/// Export EIS spectra, fitted outcomes, and DRT curves into an OriginPro `.opju` project.
pub fn export_eis_to_origin_opju(
    origin_bridge_dir: &Path,
    output_opju: &Path,
    spectra: &[SpectrumData],
    fits: &[Option<FitOutcome>],
    provided_drt: &[NativeDrtResult],
    plot_font: Option<&str>,
    style_preset: Option<&str>,
) -> Result<PathBuf, String> {
    if spectra.is_empty() {
        return Err("没有可导出为 Origin 工程的阻抗谱图。".to_string());
    }
    let script_path = origin_bridge_dir.join("export_eis_origin.py");

    let mut entries = Vec::with_capacity(spectra.len());
    for (idx, sp) in spectra.iter().enumerate() {
        let stem = sp
            .metadata
            .file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("spectrum");
        let fname = sp
            .metadata
            .file_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(stem);
        entries.push(OriginSpectrumEntry {
            label: label_from_stem(stem),
            file_name: fname.to_string(),
            freq_hz: sp.freq_hz.clone(),
            z_real_ohm: sp.z_real_ohm.clone(),
            z_imag_ohm: sp.z_imag_ohm.clone(),
            fit: fits.get(idx).cloned().flatten(),
        });
    }

    // Use existing computed DRT curves if provided; otherwise compute built-in NNLS DRT automatically
    let drt_entries: Vec<OriginDrtEntry> = if !provided_drt.is_empty() {
        provided_drt
            .iter()
            .map(|r| OriginDrtEntry {
                file_label: r.file_label.clone(),
                log10_tau: r.log10_tau.clone(),
                gamma_ohm: r.gamma_ohm.clone(),
            })
            .collect()
    } else {
        let mut auto_drt = Vec::new();
        for (idx, sp) in spectra.iter().enumerate() {
            if let Ok(r) = compute_native_drt(sp, None, 10, false) {
                auto_drt.push(OriginDrtEntry {
                    file_label: entries
                        .get(idx)
                        .map(|e| e.label.clone())
                        .unwrap_or(r.file_label),
                    log10_tau: r.log10_tau,
                    gamma_ohm: r.gamma_ohm,
                });
            }
        }
        auto_drt
    };

    let payload = OriginExportPayload {
        spectra: entries,
        drt: drt_entries,
        plot_font: plot_font
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        style_preset: style_preset
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    };

    let json_text = serde_json::to_string(&payload)
        .map_err(|e| format!("序列化 Origin 导出数据失败: {e}"))?;

    run_origin_python_script(&script_path, &json_text, output_opju, "electrochemmaster_origin")
}

/// Export GITT and/or DCR datasets into an OriginPro `.opju` project via `export_pulse_origin.py`.
pub fn export_pulse_to_origin_opju(
    origin_bridge_dir: &Path,
    output_opju: &Path,
    payload: &serde_json::Value,
) -> Result<PathBuf, String> {
    let script_path = origin_bridge_dir.join("export_pulse_origin.py");
    let json_text = serde_json::to_string(payload)
        .map_err(|e| format!("序列化 GITT/DCR Origin 导出数据失败: {e}"))?;
    run_origin_python_script(
        &script_path,
        &json_text,
        output_opju,
        "electrochemmaster_pulse_origin",
    )
}

/// Export Cycling, CV, Transference, PITT, and Cross-Modal Kinetics into an OriginPro `.opju` project.
pub fn export_kinetics_to_origin_opju(
    origin_bridge_dir: &Path,
    output_opju: &Path,
    payload: &serde_json::Value,
) -> Result<PathBuf, String> {
    let script_path = origin_bridge_dir.join("export_kinetics_origin.py");
    let json_text = serde_json::to_string(payload)
        .map_err(|e| format!("序列化循环与动力学 Origin 导出数据失败: {e}"))?;
    run_origin_python_script(
        &script_path,
        &json_text,
        output_opju,
        "electrochemmaster_kinetics_origin",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fitting::{fit_spectrum_with_filter, SpectrumFilter};
    use crate::parse_any_spectrum;

    #[test]
    fn registry_and_server_path_parsers_handle_english_chinese_and_short_paths() {
        let en = "\r\nHKEY_CLASSES_ROOT\\Origin.Application\\CLSID\r\n    (Default)    REG_SZ    {B0F21977-8AAB-4632-A73D-528B909C5663}\r\n";
        let zh = "\r\nHKEY_CLASSES_ROOT\\Origin.Application\\CLSID\r\n    (默认)    REG_SZ    {B0F21977-8AAB-4632-A73D-528B909C5663}\r\n";
        assert_eq!(
            parse_reg_sz_value(en).as_deref(),
            Some("{B0F21977-8AAB-4632-A73D-528B909C5663}")
        );
        assert_eq!(
            parse_reg_sz_value(zh).as_deref(),
            Some("{B0F21977-8AAB-4632-A73D-528B909C5663}")
        );

        assert_eq!(
            extract_exe_path_from_local_server32(
                r#""C:\Program Files\OriginLab\Origin2024\Origin64.exe" /Automation"#
            ),
            Some(PathBuf::from(
                r"C:\Program Files\OriginLab\Origin2024\Origin64.exe"
            ))
        );
        assert_eq!(
            extract_exe_path_from_local_server32(r"D:\ORIGIN~2\Origin64.exe"),
            Some(PathBuf::from(r"D:\ORIGIN~2\Origin64.exe"))
        );
        assert_eq!(
            extract_exe_path_from_local_server32(
                r"C:\Program Files\OriginLab\Origin2022\Origin64.exe -Embedding"
            ),
            Some(PathBuf::from(
                r"C:\Program Files\OriginLab\Origin2022\Origin64.exe"
            ))
        );
    }

    #[test]
    fn rejects_windows_store_python_stubs_and_classifies_com_errors_cleanly() {
        assert!(is_windows_store_python_stub(Path::new(
            r"C:\Users\alice\AppData\Local\Microsoft\WindowsApps\python.exe"
        )));
        assert!(!is_windows_store_python_stub(Path::new(
            r"C:\Program Files\ElectrochemMaster\origin_runtime\python.exe"
        )));

        let msg_elev = classify_origin_export_error("pywintypes.com_error: (-2146959355, 'Server execution failed', 0x80080005)", "");
        assert!(msg_elev.contains("以管理员身份运行") && !msg_elev.contains("conda"));

        let msg_unreg = classify_origin_export_error("COM Error 0x80040154: Class not registered", "");
        assert!(msg_unreg.contains("组件注册") && !msg_unreg.contains("py311"));

        let msg_lock = classify_origin_export_error("PermissionError: [Errno 13] Permission denied: 'out.opju'", "");
        assert!(msg_lock.contains("占用"));
    }

    #[test]
    fn bundled_origin_runtime_ignores_hostile_pythonpath_and_handles_utf8() {
        let bridge_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("origin_bridge");
        let rt_py = bridge_dir.parent().unwrap().join("origin_runtime").join("python.exe");
        if !rt_py.is_file() {
            return;
        }
        assert!(is_valid_bundled_origin_runtime(&rt_py));

        let mut cmd = Command::new(&rt_py);
        // Simulate hostile ChemOffice2020 environment variables before sanitizing
        cmd.env(
            "PYTHONPATH",
            r"C:\Program Files\PerkinElmerInformatics\ChemOffice2020\ChemScript\Lib",
        );
        cmd.env("PYTHONHOME", r"C:\BrokenNonExistentPythonHome");
        configure_clean_python_command(&mut cmd);
        cmd.args([
            "-c",
            "import sys, originpro, OriginExt, export_eis_origin, export_pulse_origin; print('UTF8_OK: τ¹ᐟ² 阻抗 Ω')",
        ]);
        let res = run_command_with_timeout(&mut cmd, Duration::from_secs(8))
            .expect("spawn bundled python");
        match res {
            TimedCommandOutcome::Completed(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                let stderr = String::from_utf8_lossy(&out.stderr);
                assert!(out.status.success(), "stderr: {stderr}");
                assert!(stdout.contains("UTF8_OK: τ¹ᐟ² 阻抗 Ω"), "stdout: {stdout}");
            }
            TimedCommandOutcome::TimedOut => panic!("bundled python timed out"),
        }
    }

    #[test]
    fn origin_export_synthetic_eis_drt_templates_when_origin_available() {
        if check_origin_com_ready().is_err() || discover_python_with_originpro().is_none() {
            return;
        }
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let bridge_dir = manifest_dir.join("..").join("..").join("origin_bridge");
        let fixture = manifest_dir.join("tests/fixtures/plain_numeric_eis.txt");
        let mut sp1 = parse_any_spectrum(&fixture).expect("parse synthetic EIS");
        sp1.metadata.file_path = PathBuf::from("Sample_OCV.txt");
        let mut sp2 = sp1.clone();
        sp2.metadata.file_path = PathBuf::from("Sample_T10M.txt");
        for z in &mut sp2.z_real_ohm {
            *z *= 0.85;
        }
        for z in &mut sp2.z_imag_ohm {
            *z *= 0.85;
        }
        let f1 = fit_spectrum_with_filter(&sp1, "auto", None, true, SpectrumFilter::default());
        let f2 = fit_spectrum_with_filter(&sp2, "auto", None, true, SpectrumFilter::default());
        let d1 = crate::native_drt::compute_native_drt(&sp1, None, 15, true).expect("drt 1");
        let d2 = crate::native_drt::compute_native_drt(&sp2, None, 15, true).expect("drt 2");

        let out_opju = env::temp_dir().join("electrochemmaster_test_synth_eis_drt.opju");
        let _ = std::fs::remove_file(&out_opju);
        let saved = export_eis_to_origin_opju(
            &bridge_dir,
            &out_opju,
            &[sp1, sp2],
            &[Some(f1), Some(f2)],
            &[d1, d2],
            None,
            Some("classic_heavy"),
        )
        .expect("export synthetic EIS+DRT using cleaned Origin templates");
        assert!(saved.is_file());
        assert!(std::fs::metadata(&saved).unwrap().len() > 40_000);
        let _ = std::fs::remove_file(&saved);
    }

    #[test]
    fn origin_export_external_eis_cohort_when_origin_available() {
        if check_origin_com_ready().is_err() || discover_python_with_originpro().is_none() {
            return;
        }
        let Some(eis_dir_os) = env::var_os("ECM_TEST_EIS_DIR") else {
            return;
        };
        let eis_dir = Path::new(&eis_dir_os);
        if !eis_dir.is_dir() {
            return;
        }
        let bridge_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("origin_bridge");
        let mut bin_paths: Vec<PathBuf> = std::fs::read_dir(eis_dir)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("bin"))
            .take(4)
            .collect();
        bin_paths.sort();
        if bin_paths.len() < 2 {
            return;
        }

        let mut spectra = Vec::new();
        let mut fits = Vec::new();
        for p in bin_paths {
            let sp = parse_any_spectrum(&p).expect("parse EIS .bin");
            let fit = fit_spectrum_with_filter(
                &sp,
                "auto",
                None,
                true,
                SpectrumFilter {
                    f_min_hz: None,
                    f_max_hz: None,
                    excluded_indices: None,
                },
            );
            spectra.push(sp);
            fits.push(Some(fit));
        }

        let out_opju = env::temp_dir().join("electrochemmaster_test_cfx_origin.opju");
        let _ = std::fs::remove_file(&out_opju);
        let saved = export_eis_to_origin_opju(
            &bridge_dir,
            &out_opju,
            &spectra,
            &fits,
            &[],
            None,
            Some("classic_heavy"),
        )
        .expect("export real CFx cohort to .opju");
        assert!(saved.is_file());
        let meta = std::fs::metadata(&saved).unwrap();
        assert!(meta.len() > 20_000, "unexpectedly small .opju: {}", meta.len());
        let _ = std::fs::remove_file(&saved);
    }

    #[test]
    fn origin_export_pulse_gitt_dcr_when_origin_available() {
        if check_origin_com_ready().is_err() || discover_python_with_originpro().is_none() {
            return;
        }
        let bridge_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("origin_bridge");
        let payload = serde_json::json!({
            "scope": "project",
            "style_preset": "classic_heavy",
            "reverse_dli_y": false,
            "gitt_samples": [
                {
                    "label": "CFx-Base",
                    "file_name": "CFx-Base.ndax",
                    "time_min": [0.0, 20.0, 260.0, 280.0, 520.0],
                    "voltage_v": [3.05, 2.42, 2.86, 2.38, 2.81],
                    "pulse_order": 2,
                    "pulse_start_time_min": 40.1,
                    "pulse_delta_es_v": -0.05,
                    "pulse_delta_et_v": -0.14,
                    "pulse_response": {
                        "pre_rest_time_min": [0.0, 20.0, 40.0],
                        "pre_rest_voltage_v": [2.85, 2.86, 2.86],
                        "pulse_time_min": [40.1, 50.0, 60.0],
                        "pulse_voltage_v": [2.52, 2.44, 2.38],
                        "post_rest_time_min": [61.0, 120.0, 300.0],
                        "post_rest_voltage_v": [2.66, 2.78, 2.81]
                    },
                    "tau_sqrt_s": [1.0, 5.0, 10.0, 20.0, 34.6],
                    "tau_voltage_v": [2.52, 2.49, 2.46, 2.42, 2.38],
                    "median_voltage_v": [2.85, 2.75, 2.65, 2.50, 2.30],
                    "d_li_cm2_s": [2.1e-11, 1.8e-11, 1.2e-11, 8.5e-12, 4.2e-12]
                },
                {
                    "label": "CFx-Mod",
                    "file_name": "CFx-Mod.ndax",
                    "time_min": [0.0, 20.0, 260.0, 280.0, 520.0],
                    "voltage_v": [3.10, 2.58, 2.91, 2.54, 2.87],
                    "pulse_order": 2,
                    "pulse_delta_es_v": -0.04,
                    "pulse_delta_et_v": -0.09,
                    "pulse_response": {
                        "pre_rest_time_min": [0.0, 20.0, 40.0],
                        "pre_rest_voltage_v": [2.90, 2.91, 2.91],
                        "pulse_time_min": [40.1, 50.0, 60.0],
                        "pulse_voltage_v": [2.63, 2.58, 2.54],
                        "post_rest_time_min": [61.0, 120.0, 300.0],
                        "post_rest_voltage_v": [2.75, 2.84, 2.87]
                    },
                    "tau_sqrt_s": [1.0, 5.0, 10.0, 20.0, 34.6],
                    "tau_voltage_v": [2.63, 2.61, 2.59, 2.56, 2.54],
                    "median_voltage_v": [2.90, 2.80, 2.70, 2.55, 2.35],
                    "d_li_cm2_s": [6.5e-11, 5.9e-11, 4.4e-11, 3.1e-11, 1.6e-11]
                }
            ],
            "dcr_samples": [
                {
                    "label": "CFx-Base",
                    "file_name": "CFx-Base-DCR.ndax",
                    "time_min": [0.0, 50.0, 150.0, 250.0, 350.0],
                    "voltage_v": [3.02, 2.65, 2.58, 2.49, 2.35],
                    "dcr_time_min": [50, 150, 250, 350],
                    "dcr_ohm": [14.2, 16.8, 19.5, 25.4]
                },
                {
                    "label": "CFx-Mod",
                    "file_name": "CFx-Mod-DCR.ndax",
                    "time_min": [0.0, 50.0, 150.0, 250.0, 350.0],
                    "voltage_v": [3.08, 2.78, 2.72, 2.64, 2.51],
                    "dcr_time_min": [50, 150, 250, 350],
                    "dcr_ohm": [8.6, 9.8, 11.4, 14.9]
                }
            ]
        });

        let out_opju = env::temp_dir().join("electrochemmaster_test_pulse_origin.opju");
        std::fs::write(&out_opju, b"pre-existing-opju-sentinel").unwrap();
        let saved = export_pulse_to_origin_opju(&bridge_dir, &out_opju, &payload)
            .expect("export GITT+DCR to .opju");
        assert!(saved.is_file());
        let meta = std::fs::metadata(&saved).unwrap();
        assert!(meta.len() > 20_000, "unexpectedly small pulse .opju: {}", meta.len());
        let _ = std::fs::remove_file(&saved);
    }

    #[test]
    fn preflight_origin_export_rejects_missing_pulse_submodule() {
        let tmp_dir = env::temp_dir().join(format!(
            "electrochemmaster_preflight_missing_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        for name in REQUIRED_ORIGIN_BRIDGE_FILES {
            if *name != "pulse_dcr.py" {
                std::fs::write(tmp_dir.join(name), "# stub\n").unwrap();
            }
        }
        let err = preflight_origin_export(&tmp_dir).expect_err("missing pulse_dcr.py must fail preflight");
        assert!(err.contains("pulse_dcr.py"), "unexpected preflight error: {err}");
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn cleanup_staged_origin_files_removes_staged_and_nested_temps_preserving_target() {
        let tmp_dir = env::temp_dir().join(format!(
            "electrochemmaster_stage_cleanup_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let long_stem = "a".repeat(220);
        let long_target = tmp_dir.join(format!("{long_stem}.opju"));
        let (long_staged, long_staged_py) = build_staged_opju_paths(&long_target, 123456);
        assert!(
            long_staged.file_name().unwrap().len() < 64
                && long_staged_py.file_name().unwrap().len() < 64,
            "staged filenames must stay short regardless of target filename length"
        );

        let target = tmp_dir.join("sample.opju");
        std::fs::write(&target, b"ORIGINAL").unwrap();
        let (staged, staged_py) = build_staged_opju_paths(&target, 123456);
        let unrelated = tmp_dir.join(format!(
            "{}.notes.txt",
            staged.file_stem().unwrap().to_string_lossy()
        ));
        std::fs::write(&staged, b"STAGED").unwrap();
        std::fs::write(&staged_py, b"NESTED").unwrap();
        std::fs::write(&unrelated, b"KEEP_ME").unwrap();

        cleanup_staged_origin_files(&[staged.as_path(), staged_py.as_path()]);

        assert!(!staged.exists());
        assert!(!staged_py.exists());
        assert_eq!(std::fs::read(&target).unwrap(), b"ORIGINAL");
        assert_eq!(std::fs::read(&unrelated).unwrap(), b"KEEP_ME");

        // Verify atomic rename overwrites an existing target cleanly on Windows/POSIX.
        std::fs::write(&staged, b"REPLACED").unwrap();
        std::fs::rename(&staged, &target).expect("rename should replace existing target");
        assert_eq!(std::fs::read(&target).unwrap(), b"REPLACED");
        assert!(!staged.exists());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn preflight_origin_export_passes_on_real_bridge_when_origin_available() {
        if check_origin_com_ready().is_err() || discover_python_with_originpro().is_none() {
            return;
        }
        let bridge_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("origin_bridge");
        preflight_origin_export(&bridge_dir).expect("preflight should validate all origin_bridge modules");
    }
}
