use std::collections::HashMap;
use std::env;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::command;

use super::resources::clean_win_path;
use super::run_blocking;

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

static ATOMIC_WRITE_SESSIONS: OnceLock<Mutex<HashMap<String, AtomicWriteSession>>> =
    OnceLock::new();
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
        return Err(format!(
            "写入临时文件失败 {}: {err}",
            session.tmp_path.display()
        ));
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

#[cfg(test)]
mod tests {
    use super::{
        abort_atomic_write_sync, append_atomic_write_sync, begin_atomic_write_sync,
        finish_atomic_write_sync, safe_export_file_name, write_path_chunk_sync,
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
    fn atomic_file_write_commits_cleanly_and_aborts_without_corrupting_target() {
        let dir = std::env::temp_dir().join("electrochemmaster_atomic_write_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("study.ecproject");
        std::fs::write(&target, b"PREVIOUS_INTACT").unwrap();

        let aborted_id = begin_atomic_write_sync(&target).unwrap();
        assert_eq!(append_atomic_write_sync(&aborted_id, b"HALF_").unwrap(), 5);
        abort_atomic_write_sync(&aborted_id);
        assert_eq!(std::fs::read(&target).unwrap(), b"PREVIOUS_INTACT");
        let leftover_tmp: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".ecmtmp"))
            .collect();
        assert!(
            leftover_tmp.is_empty(),
            "expected no leftover .ecmtmp files after abort"
        );

        let write_id = begin_atomic_write_sync(&target).unwrap();
        assert_eq!(append_atomic_write_sync(&write_id, b"PK\x03\x04").unwrap(), 4);
        assert_eq!(
            append_atomic_write_sync(&write_id, b"PAYLOAD_END").unwrap(),
            11
        );
        let saved = finish_atomic_write_sync(&write_id).unwrap();
        assert!(saved.ends_with("study.ecproject"));
        assert_eq!(std::fs::read(&target).unwrap(), b"PK\x03\x04PAYLOAD_END");
        let leftover_tmp2: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".ecmtmp"))
            .collect();
        assert!(
            leftover_tmp2.is_empty(),
            "expected no leftover .ecmtmp files after finish"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
