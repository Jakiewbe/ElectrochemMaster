pub mod cc;
pub mod classify;
pub mod drt;
pub mod eis;
pub mod io;
pub mod origin;
pub mod resources;

pub(crate) async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务执行异常: {e}"))?
}
