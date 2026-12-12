// LocalShelf: the LAN file shelf engine, run as a windowless .NET helper (`lv999-shelf.exe`).
// It shares %LOCALAPPDATA%\LocalShelf with standalone LocalShelf, so existing pairings carry over.
use crate::{runtime, sidecar::Sidecar};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

pub const CHANNEL: &str = "shelf://event";

#[derive(Default)]
pub struct Shelf {
    sidecar: Mutex<Option<Arc<Sidecar>>>,
    failure: Mutex<Option<String>>,
}

pub fn setup(app: &AppHandle) {
    app.manage(Shelf::default());
    if crate::pet::options(app)["shelfOnDemand"] != true {
        let _ = ensure_started(app);
    }
}

/// Serialise an initial drop and a simultaneous visit to the shelf. An activated
/// shelf stays up until Quit so saving memory never interrupts a share.
fn ensure_started(app: &AppHandle) -> Result<Arc<Sidecar>, String> {
    let state = app.state::<Shelf>();
    let mut slot = state.sidecar.lock().unwrap();
    if let Some(sidecar) = &*slot {
        return Ok(sidecar.clone());
    }
    if let Some(error) = state.failure.lock().unwrap().clone() {
        return Err(error);
    }
    match start(app) {
        Ok(sidecar) => {
            *slot = Some(sidecar.clone());
            Ok(sidecar)
        }
        Err(error) => {
            *state.failure.lock().unwrap() = Some(error.clone());
            Err(error)
        }
    }
}

fn start(app: &AppHandle) -> Result<Arc<Sidecar>, String> {
    let exe =
        runtime::bundled(app, "lv999-shelf.exe").ok_or("LocalShelf 组件未安装（运行 npm run prepare:shelf）。")?;
    let mut command = runtime::hidden(exe);
    if let Ok(downloads) = app.path().download_dir() {
        command.arg("--downloads").arg(downloads);
    }
    // Development: a separate profile, so the app can run beside the standalone LocalShelf.
    if let Some(dir) = std::env::var_os("LV999_SHELF_DATA_DIR") {
        command.arg("--data-dir").arg(dir);
    }
    Sidecar::spawn(app, "LocalShelf", CHANNEL, command)
}

pub fn stop(app: &AppHandle) {
    if let Some(sidecar) = app.state::<Shelf>().sidecar.lock().unwrap().take() {
        sidecar.stop(Duration::from_secs(3));
    }
}

fn current(state: &Shelf) -> Result<Arc<Sidecar>, String> {
    state
        .sidecar
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| state.failure.lock().unwrap().clone().unwrap_or("LocalShelf is not running.".into()))
}

/// Native drops use the same asynchronous publish operation as the WebView.
pub fn dropped(app: AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let retention = crate::pet::options(&app)["retention"].clone();
    let params = json!({"paths":paths,"retention":retention});
    tauri::async_runtime::spawn_blocking(move || {
        let result = ensure_started(&app).and_then(|sidecar| {
            // stdin queues this request until the host has announced ready.
            let status = sidecar.status();
            if matches!(status["state"].as_str(), Some("failed" | "stopped")) {
                return Err(status["message"].as_str().unwrap_or("文件架不可用。").to_string());
            }
            sidecar.request("publish", params, Duration::from_secs(45))
        });
        if let Err(error) = result {
            crate::pet::alert(&app, &error);
        }
    });
}

#[tauri::command]
pub async fn shelf_status(app: AppHandle, activate: Option<bool>) -> Value {
    let state = app.state::<Shelf>();
    if activate == Some(true) {
        let _ = ensure_started(&app);
    }
    if let Some(sidecar) = state.sidecar.lock().unwrap().as_ref() {
        return sidecar.status();
    }
    if let Some(message) = state.failure.lock().unwrap().as_ref() {
        return json!({"state":"failed","message":message});
    }
    json!({"state":"idle","message":"按需启动 · 打开文件架或拖入文件后开始共享。"})
}

#[tauri::command]
pub async fn shelf_request(
    app: AppHandle,
    method: String,
    params: Value,
    state: State<'_, Shelf>,
) -> Result<Value, String> {
    const METHODS: &[&str] = &[
        "snapshot",
        "publish",
        "unshare",
        "pair",
        "refresh",
        "plan_pull",
        "pull",
        "share_text",
        "remote_clipboard",
        "restore_backup",
        "delete_backup",
    ];
    if !METHODS.contains(&method.as_str()) {
        return Err("Unsupported LocalShelf operation.".into());
    }
    let sidecar = if method == "publish" { ensure_started(&app)? } else { current(&state)? };
    // Pairing waits for the other computer; everything slow beyond that answers at once and reports through events.
    tauri::async_runtime::spawn_blocking(move || sidecar.request(&method, params, Duration::from_secs(45)))
        .await
        .map_err(|_| "LocalShelf request failed.".to_string())?
}
