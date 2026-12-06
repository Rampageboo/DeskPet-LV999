// Desk pet shell: the always-on-top pet window, the single tray icon and wireless battery readings.
use std::{fs, path::PathBuf, process::{Command, Stdio}, time::Duration};
use serde_json::{json, Value};
use tauri::{menu::{Menu, MenuItem, PredefinedMenuItem}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

pub const PET: &str = "pet";
const PET_WIDTH: f64 = 260.0;
/// Pet plus a short speech bubble. The window grows upward to PET_PANEL_HEIGHT only while a panel is open,
/// so its transparent area blocks as little of the desktop as possible.
const PET_HEIGHT: f64 = 230.0;
const PET_PANEL_HEIGHT: f64 = 400.0;

fn settings_path(app: &AppHandle) -> Option<PathBuf> { app.path().app_local_data_dir().ok().map(|d| d.join("pet.json")) }

/// The pet is anchored by its bottom-left corner, which stays put while the window grows or shrinks.
fn saved_anchor(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
    let value: Value = serde_json::from_slice(&fs::read(settings_path(app)?).ok()?).ok()?;
    Some(PhysicalPosition::new(value["x"].as_i64()? as i32, value["bottom"].as_i64()? as i32))
}

/// Keep the pet on a visible monitor: a point from a disconnected screen falls back to the primary one.
fn on_some_monitor(app: &AppHandle, point: PhysicalPosition<i32>) -> bool {
    app.available_monitors().unwrap_or_default().iter().any(|m| {
        let area = m.work_area();
        point.x >= area.position.x - 40 && point.y >= area.position.y + 40
            && point.x < area.position.x + area.size.width as i32 - 40 && point.y <= area.position.y + area.size.height as i32 + 40
    })
}

fn default_anchor(app: &AppHandle) -> PhysicalPosition<i32> {
    match app.primary_monitor().ok().flatten() {
        Some(m) => {
            let area = m.work_area();
            PhysicalPosition::new(area.position.x + area.size.width as i32 - ((PET_WIDTH + 24.0) * m.scale_factor()) as i32,
                area.position.y + area.size.height as i32)
        }
        None => PhysicalPosition::new(100, 600),
    }
}

fn place(window: &tauri::WebviewWindow, anchor: PhysicalPosition<i32>, height: f64) -> tauri::Result<()> {
    let physical = (height * window.scale_factor()?) as i32;
    window.set_size(LogicalSize::new(PET_WIDTH, height))?;
    window.set_position(PhysicalPosition::new(anchor.x, anchor.y - physical))
}

pub fn create_pet_window(app: &AppHandle) -> tauri::Result<()> {
    let anchor = saved_anchor(app).filter(|p| on_some_monitor(app, *p)).unwrap_or_else(|| default_anchor(app));
    let window = WebviewWindowBuilder::new(app, PET, WebviewUrl::App("pet.html".into()))
        .title("Pet")
        .inner_size(PET_WIDTH, PET_HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()?;
    place(&window, anchor, PET_HEIGHT)?;
    window.show()?;
    Ok(())
}

/// Grow the pet window upward for a panel, or shrink it back, keeping the pet itself where it is.
#[tauri::command]
pub fn pet_expand(app: AppHandle, expanded: bool) -> Result<(), String> {
    let window = app.get_webview_window(PET).ok_or("Pet window unavailable.")?;
    let position = window.outer_position().map_err(|_| "Pet position unavailable.")?;
    let size = window.outer_size().map_err(|_| "Pet size unavailable.")?;
    let anchor = PhysicalPosition::new(position.x, position.y + size.height as i32);
    place(&window, anchor, if expanded { PET_PANEL_HEIGHT } else { PET_HEIGHT }).map_err(|_| "Pet window could not be resized.".to_string())
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn toggle_pet(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(PET) {
        if window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false) { let _ = window.hide(); }
        else { let _ = window.unminimize(); let _ = window.show(); }
    }
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let pet = MenuItem::with_id(app, "pet", "显示 / 隐藏桌宠", true, None::<&str>)?;
    let console = MenuItem::with_id(app, "console", "打开控制台", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&pet, &console, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main-tray").tooltip("LV999").menu(&menu).show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "pet" => toggle_pet(app),
            "console" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_pet(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() { builder = builder.icon(icon.clone()); }
    builder.build(app)?;
    Ok(())
}

pub fn remember_position(window: &tauri::Window, position: PhysicalPosition<i32>) {
    // Windows reports minimized windows at (-32000, -32000); only real placements are remembered.
    let Ok(size) = window.outer_size() else { return };
    let anchor = PhysicalPosition::new(position.x, position.y + size.height as i32);
    if window.is_minimized().unwrap_or(false) || !on_some_monitor(window.app_handle(), anchor) { return; }
    if let Some(path) = settings_path(window.app_handle()) {
        if let Some(dir) = path.parent() { let _ = fs::create_dir_all(dir); }
        let temporary = path.with_extension("tmp");
        if fs::write(&temporary, json!({"x": anchor.x, "bottom": anchor.y}).to_string()).is_ok() { let _ = fs::rename(&temporary, &path); }
    }
}

fn runtime_dir(app: &AppHandle) -> Option<PathBuf> {
    if cfg!(debug_assertions) { Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("runtime")) }
    else { app.path().resource_dir().ok().map(|d| d.join("runtime")) }
}

/// One read of every supported wireless device through the bundled, unmodified BatteryHub reader (separate GPL process).
#[tauri::command]
pub async fn battery_read(app: AppHandle) -> Result<Value, String> {
    let exe = runtime_dir(&app).map(|d| d.join("batteryhub-json.exe")).filter(|p| p.is_file())
        .ok_or("电量组件未安装（运行 npm run prepare:battery）。")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(exe);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
        let mut child = command.spawn().map_err(|_| "电量组件无法启动。".to_string())?;
        let mut stdout = child.stdout.take().ok_or("电量组件输出不可用。")?;
        let (send, receive) = std::sync::mpsc::channel();
        std::thread::spawn(move || { let mut buffer = Vec::new(); let _ = std::io::Read::read_to_end(&mut stdout, &mut buffer); let _ = send.send(buffer); });
        let output = match receive.recv_timeout(Duration::from_secs(30)) {
            Ok(buffer) => { let _ = child.wait(); buffer }
            Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("电量读取超时。".into()); }
        };
        let devices: Value = serde_json::from_slice(&output).map_err(|_| "电量组件返回了无法识别的数据。".to_string())?;
        if !devices.is_array() { return Err("电量组件返回了无法识别的数据。".into()); }
        Ok(devices)
    }).await.map_err(|_| "电量读取失败。".to_string())?
}

#[tauri::command]
pub fn show_console(app: AppHandle) { show_main(&app); }

#[tauri::command]
pub fn quit_app(app: AppHandle) { app.exit(0); }
