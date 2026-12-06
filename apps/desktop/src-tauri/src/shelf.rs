// LocalShelf: the LAN file shelf engine, run as a windowless .NET helper (`lv999-shelf.exe`).
// It shares %LOCALAPPDATA%\LocalShelf with standalone LocalShelf, so existing pairings carry over.
use std::{sync::{Arc, Mutex}, time::Duration};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use crate::{runtime, sidecar::Sidecar};

pub const CHANNEL: &str = "shelf://event";

#[derive(Default)]
pub struct Shelf { sidecar: Mutex<Option<Arc<Sidecar>>>, failure: Mutex<Option<String>> }

pub fn setup(app: &AppHandle) {
    app.manage(Shelf::default());
    let state = app.state::<Shelf>();
    match start(app) {
        Ok(sidecar) => *state.sidecar.lock().unwrap() = Some(sidecar),
        Err(error) => *state.failure.lock().unwrap() = Some(error),
    }
}

fn start(app: &AppHandle) -> Result<Arc<Sidecar>, String> {
    let exe = runtime::bundled(app, "lv999-shelf.exe").ok_or("LocalShelf 组件未安装（运行 npm run prepare:shelf）。")?;
    let mut command = runtime::hidden(exe);
    if let Ok(downloads) = app.path().download_dir() { command.arg("--downloads").arg(downloads); }
    // Development: a separate profile, so the app can run beside the standalone LocalShelf.
    if let Some(dir) = std::env::var_os("LV999_SHELF_DATA_DIR") { command.arg("--data-dir").arg(dir); }
    Sidecar::spawn(app, "LocalShelf", CHANNEL, command)
}

pub fn stop(app: &AppHandle) {
    if let Some(sidecar) = app.state::<Shelf>().sidecar.lock().unwrap().take() { sidecar.stop(Duration::from_secs(3)); }
}

fn current(state: &Shelf) -> Result<Arc<Sidecar>, String> {
    state.sidecar.lock().unwrap().clone().ok_or_else(|| state.failure.lock().unwrap().clone().unwrap_or("LocalShelf is not running.".into()))
}

#[tauri::command]
pub fn shelf_status(state: State<'_, Shelf>) -> Value {
    match current(&state) { Ok(sidecar) => sidecar.status(), Err(message) => json!({"state": "failed", "message": message}) }
}

#[tauri::command]
pub async fn shelf_request(method: String, params: Value, state: State<'_, Shelf>) -> Result<Value, String> {
    const METHODS: &[&str] = &["snapshot", "publish", "unshare", "pair", "refresh", "plan_pull", "pull", "share_text",
        "remote_clipboard", "restore_backup", "delete_backup"];
    if !METHODS.contains(&method.as_str()) { return Err("Unsupported LocalShelf operation.".into()); }
    let sidecar = current(&state)?;
    // Pairing waits for the other computer; everything slow beyond that answers at once and reports through events.
    tauri::async_runtime::spawn_blocking(move || sidecar.request(&method, params, Duration::from_secs(45)))
        .await.map_err(|_| "LocalShelf request failed.".to_string())?
}
