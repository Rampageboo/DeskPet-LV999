//! The console is the only browser needed for normal use. Create it on demand.
//! navigation waits until the new webview has installed its listeners.
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
struct Pending {
    opening: bool,
    ready: bool,
    preserved: bool,
    page: Option<String>,
}

#[derive(Default)]
pub struct Console(Mutex<Pending>);

pub fn open(app: &AppHandle, page: Option<String>) {
    let Some(state) = app.try_state::<Console>() else { return };
    let mut pending = state.0.lock().unwrap();
    // Reopening a hidden draft must not silently navigate away from it.
    if std::mem::take(&mut pending.preserved) {
        pending.page = None;
    } else if page.is_some() {
        pending.page = page;
    }
    if pending.opening {
        return;
    }
    let ready = pending.ready;
    drop(pending);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if ready {
            let destination = state.0.lock().unwrap().page.take();
            if let Some(id) = destination {
                let _ = window.emit_to("main", "console://navigate", id);
            }
        }
        return;
    }

    let mut pending = state.0.lock().unwrap();
    if pending.opening {
        return;
    }
    pending.opening = true;
    pending.ready = false;
    drop(pending);
    let app = app.clone();
    // Building a WebView synchronously inside a window/menu callback can deadlock WebView2.
    tauri::async_runtime::spawn_blocking(move || {
        let result = app.config().app.windows.iter().find(|w| w.label == "main").and_then(|config| {
            WebviewWindowBuilder::from_config(&app, config).and_then(|builder| builder.visible(true).build()).ok()
        });
        app.state::<Console>().0.lock().unwrap().opening = false;
        if let Some(window) = result {
            let _ = window.set_focus();
        } else {
            crate::pet::alert(&app, "无法打开控制台，请重试。");
        }
    });
}

#[tauri::command]
pub fn console_ready(window: WebviewWindow, state: tauri::State<'_, Console>) -> Option<String> {
    if window.label() != "main" {
        return None;
    }
    let mut pending = state.0.lock().unwrap();
    pending.ready = true;
    pending.page.take()
}

#[tauri::command]
pub fn console_close(window: WebviewWindow, page: String, preserve: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the console can close itself.".into());
    }
    if preserve {
        window.state::<Console>().0.lock().unwrap().preserved = true;
        return window.hide().map_err(|e| e.to_string());
    }
    window.state::<Console>().0.lock().unwrap().page = Some(page);
    window.destroy().map_err(|e| e.to_string())
}

pub fn closed(app: &AppHandle) {
    let console = app.state::<Console>();
    let mut pending = console.0.lock().unwrap();
    pending.ready = false;
    pending.preserved = false;
}
