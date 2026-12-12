// Desk pet shell: the always-on-top pet window, its placement and the single tray icon.
use crate::native;
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::{mpsc, Mutex},
    time::Duration,
};
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder, Window,
    WindowBuilder,
};

pub const PET: &str = "pet";
const TRAY: &str = "main-tray";
/// Room for menus and the battery panel, whatever the pet's size.
const MIN_WIDTH: f64 = 260.0;
/// Above the pet: a short speech bubble. The window grows upward by PANEL_ROOM only while a panel is open,
/// so its transparent area blocks as little of the desktop as possible.
const BUBBLE_ROOM: f64 = 90.0;
const PANEL_ROOM: f64 = 260.0;

struct Preferences(Mutex<Value>);
struct PositionChanges(mpsc::SyncSender<()>);
struct Selection(Mutex<()>);

fn valid_option(key: &str, value: &Value) -> bool {
    match key {
        "scale" => matches!(value.as_u64(), Some(75 | 100 | 125 | 150)),
        "sleep" => matches!(value.as_u64(), Some(0 | 5 | 15 | 30)),
        "chat" | "badge" | "still" | "compatibility" | "shelfOnDemand" => value.is_boolean(),
        "retention" => matches!(value.as_str(), Some("5m" | "15m" | "1d")),
        _ => false,
    }
}

fn preferences(saved: &Value) -> Value {
    let mut result = json!({"scale":100, "sleep":5, "chat":true, "badge":true, "still":false, "retention":"15m", "compatibility":false, "shelfOnDemand":false});
    for (key, option) in result.as_object_mut().unwrap() {
        if valid_option(key, &saved[key]) {
            *option = saved[key].clone();
        }
    }
    result
}

pub fn setup(app: &AppHandle) {
    let saved = settings_path(app)
        .and_then(|path| fs::read(path.with_file_name("pet-options.json")).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null);
    app.manage(Preferences(Mutex::new(preferences(&saved))));
    app.manage(Selection(Mutex::new(())));
    let (send, changes) = mpsc::sync_channel(1);
    app.manage(PositionChanges(send));
    let app = app.clone();
    let _ = std::thread::Builder::new().name("pet-position".into()).spawn(move || {
        while changes.recv().is_ok() {
            while changes.recv_timeout(Duration::from_millis(350)).is_ok() {}
            flush_position(&app);
        }
    });
}

pub fn options(app: &AppHandle) -> Value {
    app.state::<Preferences>().0.lock().unwrap().clone()
}

fn save_option(app: &AppHandle, key: &str, value: Value) -> Result<(), String> {
    if !valid_option(key, &value) {
        return Err("不支持的桌宠选项。".into());
    }
    let path = settings_path(app).ok_or("桌宠数据目录不可用。")?.with_file_name("pet-options.json");
    let temporary = path.with_extension("tmp");
    let prefs = app.state::<Preferences>();
    let mut options = prefs.0.lock().unwrap();
    if options[key] == value {
        return Ok(());
    }
    let mut next = options.clone();
    next[key] = value;
    fs::create_dir_all(path.parent().unwrap())
        .and_then(|_| fs::write(&temporary, next.to_string()))
        .and_then(|_| fs::rename(temporary, path))
        .map_err(|_| "无法保存桌宠选项。")?;
    *options = next;
    Ok(())
}

/// Window (width, height, height with a panel open) for the active look, in logical pixels.
fn window_size(app: &AppHandle) -> (f64, f64, f64) {
    let (w, h) = crate::look::size(app);
    let scale = app.state::<Preferences>().0.lock().unwrap()["scale"].as_f64().unwrap_or(100.0) / 100.0;
    let height = (h as f64 * scale).round();
    ((w as f64 * scale + 40.0).round().max(MIN_WIDTH), height + BUBBLE_ROOM, height + PANEL_ROOM)
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("pet.json"))
}

/// The pet is anchored by its bottom-left corner, which stays put while the window grows or shrinks.
fn saved_anchor(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
    let value: Value = serde_json::from_slice(&fs::read(settings_path(app)?).ok()?).ok()?;
    Some(PhysicalPosition::new(value["x"].as_i64()? as i32, value["bottom"].as_i64()? as i32))
}

/// Keep the pet on a visible monitor: a point from a disconnected screen falls back to the primary one.
fn on_some_monitor(app: &AppHandle, point: PhysicalPosition<i32>) -> bool {
    app.available_monitors().unwrap_or_default().iter().any(|m| {
        let area = m.work_area();
        point.x >= area.position.x - 40
            && point.y >= area.position.y + 40
            && point.x < area.position.x + area.size.width as i32 - 40
            && point.y <= area.position.y + area.size.height as i32 + 40
    })
}

fn default_anchor(app: &AppHandle) -> PhysicalPosition<i32> {
    match app.primary_monitor().ok().flatten() {
        Some(m) => {
            let area = m.work_area();
            PhysicalPosition::new(
                area.position.x + area.size.width as i32 - ((window_size(app).0 + 24.0) * m.scale_factor()) as i32,
                area.position.y + area.size.height as i32,
            )
        }
        None => PhysicalPosition::new(100, 600),
    }
}

fn place(window: &Window, anchor: PhysicalPosition<i32>, height: f64) -> tauri::Result<()> {
    let width = window_size(window.app_handle()).0;
    let monitor = window.available_monitors()?.into_iter().find(|m| {
        let area = m.work_area();
        anchor.x >= area.position.x - 40
            && anchor.x < area.position.x + area.size.width as i32 - 40
            && anchor.y >= area.position.y + 40
            && anchor.y <= area.position.y + area.size.height as i32 + 40
    });
    let scale = monitor.as_ref().map(|m| m.scale_factor()).unwrap_or(window.scale_factor()?);
    let size = LogicalSize::new(width, height).to_physical::<u32>(scale);
    let mut position = PhysicalPosition::new(anchor.x, anchor.y - size.height as i32);
    if let Some(m) = monitor {
        let area = m.work_area();
        position.x =
            position.x.clamp(area.position.x, area.position.x + area.size.width.saturating_sub(size.width) as i32);
        position.y = position
            .y
            .clamp(area.position.y, area.position.y + area.size.height.saturating_sub(size.height) as i32);
    }
    window.set_size(size)?;
    window.set_position(position)
}

pub fn create_pet_window(app: &AppHandle) -> tauri::Result<()> {
    if native::available(app) {
        let window = WindowBuilder::new(app, native::PET)
            .title("Pet")
            .inner_size(window_size(app).0, window_size(app).1)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .build()?;
        if !native::attach(&window, false) {
            window.destroy()?;
        }
    }
    apply_renderer(app, true)
}

fn create_web_pet(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, PET, WebviewUrl::App("pet.html".into()))
        .title("Pet")
        .inner_size(window_size(app).0, window_size(app).1)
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
    Ok(())
}

fn current(app: &AppHandle) -> Option<Window> {
    app.get_window(PET).or_else(|| app.get_window(native::PET))
}

fn anchor(window: &Window) -> Option<PhysicalPosition<i32>> {
    let pos = window.outer_position().ok()?;
    Some(PhysicalPosition::new(pos.x, pos.y + window.outer_size().ok()?.height as i32))
}

fn apply_renderer(app: &AppHandle, startup: bool) -> tauri::Result<()> {
    let old = current(app);
    let visible = startup || old.as_ref().is_some_and(|w| w.is_visible().unwrap_or(true));
    let point = if startup { saved_anchor(app) } else { old.as_ref().and_then(anchor) };
    let point = point.filter(|p| on_some_monitor(app, *p)).unwrap_or_else(|| default_anchor(app));
    let native_window = app.get_window(native::PET);
    let use_native = native_window.is_some() && native::load_look(app);
    let window = if use_native {
        if let Some(web) = app.get_window(PET) {
            web.destroy()?;
        }
        native::configure(app, true);
        native_window.unwrap()
    } else {
        if app.get_window(PET).is_none() {
            create_web_pet(app)?;
        }
        if let Some(window) = native_window {
            window.hide()?;
        }
        app.get_window(PET).ok_or_else(|| std::io::Error::other("WebView unavailable"))?
    };
    place(&window, point, window_size(app).1)?;
    if visible {
        window.show()?;
    }
    notify(app);
    Ok(())
}

/// Grow the pet window upward for a panel, or shrink it back, keeping the pet itself where it is.
#[tauri::command]
pub fn pet_expand(app: AppHandle, expanded: bool) -> Result<(), String> {
    let window = app.get_window(PET).ok_or("Pet window unavailable.")?;
    let position = window.outer_position().map_err(|_| "Pet position unavailable.")?;
    let size = window.outer_size().map_err(|_| "Pet size unavailable.")?;
    let anchor = PhysicalPosition::new(position.x, position.y + size.height as i32);
    let (_, normal, panel) = window_size(&app);
    place(&window, anchor, if expanded { panel } else { normal })
        .map_err(|_| "Pet window could not be resized.".to_string())
}

/// Resize the pet window for a new look, keeping its bottom-left corner in place.
pub fn fit_to_look(app: &AppHandle) {
    let Some(window) = current(app) else { return };
    let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else { return };
    let _ = place(&window, PhysicalPosition::new(position.x, position.y + size.height as i32), window_size(app).1);
}

fn toggle_pet(app: &AppHandle) {
    if let Some(window) = current(app) {
        if window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.unminimize();
            let _ = window.show();
        }
    }
    notify(app);
}

fn status(app: &AppHandle) -> Value {
    let window = current(app);
    let visible =
        window.as_ref().is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
    json!({"visible":visible, "lightweight":window.is_some_and(|w|w.label()==native::PET), "strip":crate::taskbar::enabled(app), "look":crate::look::preview(app),
        "options": app.state::<Preferences>().0.lock().unwrap().clone()})
}

fn notify(app: &AppHandle) {
    native::configure(app, false);
    for label in ["main", PET] {
        let _ = app.emit_to(label, "pet://status", ());
    }
}

#[tauri::command]
pub fn pet_status(app: AppHandle) -> Result<Value, String> {
    if app.try_state::<Preferences>().is_none() || app.try_state::<crate::taskbar::Taskbar>().is_none() {
        return Err("正在启动桌宠…".into());
    }
    Ok(status(&app))
}

#[tauri::command]
pub async fn pet_packs(app: AppHandle) -> Result<Vec<(String, String)>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::look::list(&app))
        .await
        .map_err(|_| "无法扫描角色包。".into())
}

#[tauri::command]
pub async fn pet_control(app: AppHandle, action: String, value: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || control(&app, action.as_str(), value))
        .await
        .map_err(|_| "桌宠控制失败。")?
}

fn control(app: &AppHandle, action: &str, value: Value) -> Result<(), String> {
    let selection = app.state::<Selection>();
    let _guard = selection.0.lock().unwrap();
    let window = current(app).ok_or("桌宠窗口尚未就绪。")?;
    match action {
        "visible" if value.is_boolean() => {
            if value == true { window.unminimize().and_then(|_| window.show()) } else { window.hide() }
                .map_err(|_| "无法切换桌宠的显示状态。")?;
        }
        "reset" => {
            place(&window, default_anchor(&app), window_size(&app).1).map_err(|_| "无法重置桌宠位置。")?;
            window.show().map_err(|_| "无法显示桌宠。")?;
        }
        "folder" => crate::look::open_folder(&app)?,
        "look" if value.is_string() => {
            crate::look::choose(app, value.as_str().filter(|id| !id.is_empty()))?;
            apply_renderer(app, false).map_err(|_| "切换桌宠窗口失败。")?;
            refresh_tray(app);
        }
        "strip" if value.is_boolean() => {
            crate::taskbar::set_enabled(&app, value == true)?;
        }
        key => {
            save_option(&app, key, value)?;
            if key == "scale" {
                fit_to_look(&app);
            }
            if key == "compatibility" {
                apply_renderer(app, false).map_err(|_| "切换桌宠窗口失败。")?;
            }
        }
    }
    notify(app);
    Ok(())
}

fn refresh_tray(app: &AppHandle) {
    native::tray::rescan(app);
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "pet" => toggle_pet(app),
        "taskbar" => {
            if let Err(error) = crate::taskbar::set_enabled(app, !crate::taskbar::enabled(app)) {
                alert(app, &error);
                refresh_tray(app);
            }
            notify(app);
        }
        "console" => crate::console::open(app, None),
        "recover-pet" => {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = control(&app, "reset", Value::Null) {
                    alert(&app, &error);
                }
            });
        }
        "quit" => app.exit(0),
        "looks-open" => {
            if let Err(error) = crate::look::open_folder(app) {
                alert(app, &error);
            }
        }
        "looks-rescan" => refresh_tray(app),
        "quick-battery" => pet_open(app.clone(), "battery".into()),
        "quick-menu" => {
            let _ = native::popup(app, false);
        }
        key if key.starts_with("device:") => crate::console::open(app, Some("Battery".into())),
        key if key.starts_with("jump:") => crate::console::open(app, Some(key[5..].to_owned())),
        _ => {
            if let Some(pack) = id.strip_prefix("look:") {
                let app = app.clone();
                let id = Value::String(pack.to_owned());
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(error) = control(&app, "look", id) {
                        alert(&app, &error);
                        refresh_tray(&app);
                    }
                });
            }
        }
    }
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    app.manage(native::tray::Packs::default());
    refresh_tray(app);
    let builder = TrayIconBuilder::with_id(TRAY)
        .tooltip("DeskPet LV999\n左键显示或隐藏桌宠，右键打开菜单")
        .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => {
                    toggle_pet(app)
                }
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    button_state: MouseButtonState::Up,
                    position,
                    ..
                } => {
                    let visible = current(app)
                        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
                    match native::tray::show(app, position.x as i32, position.y as i32, visible) {
                        Ok(Some(command)) => on_menu(app, &command),
                        Ok(None) => {}
                        Err(()) => crate::console::open(app, None),
                    }
                }
                _ => {}
            }
        });
    builder.build(app)?;
    Ok(())
}

pub fn alert(app: &AppHandle, message: &str) {
    if app.get_window(PET).is_some() {
        let _ = app.emit_to(PET, "pet://say", message);
    } else {
        native::alert(app, message);
    }
}

pub fn moved(window: &Window) {
    if let Some(changes) = window.try_state::<PositionChanges>() {
        let _ = changes.0.try_send(());
    }
}

pub fn flush_position(app: &AppHandle) {
    let Some(window) = current(app) else { return };
    // Windows reports minimized windows at (-32000, -32000); only real placements are remembered.
    let Some(anchor) = anchor(&window) else { return };
    if window.is_minimized().unwrap_or(false) || !on_some_monitor(app, anchor) || saved_anchor(app) == Some(anchor)
    {
        return;
    }
    if let Some(path) = settings_path(window.app_handle()) {
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let temporary = path.with_extension("tmp");
        if fs::write(&temporary, json!({"x": anchor.x, "bottom": anchor.y}).to_string()).is_ok() {
            let _ = fs::rename(&temporary, &path);
        }
    }
}

/// Open the console, optionally on a page (e.g. "Shelf"), from the pet.
#[tauri::command]
pub fn show_console(app: AppHandle, page: Option<String>) {
    crate::console::open(&app, page);
}

/// Bring the pet forward with one of its panels open (e.g. "battery" from the taskbar strip).
#[tauri::command]
pub fn pet_open(app: AppHandle, panel: String) {
    if let Some(window) = current(&app) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if window.label() == native::PET {
            let _ = native::popup(&app, panel == "battery");
        } else {
            let _ = window.emit_to(PET, "pet://open", panel);
        }
        notify(&app);
    }
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preferences_recover_invalid_fields_without_losing_other_choices() {
        let saved = json!({"scale":999, "sleep":0, "chat":false, "badge":1, "extra":"x"});
        assert_eq!(
            preferences(&saved),
            json!({"scale":100, "sleep":0, "chat":false, "badge":true, "still":false, "compatibility":false, "retention":"15m", "shelfOnDemand":false})
        );
        assert!(valid_option("scale", &json!(125)));
        assert!(!valid_option("sleep", &json!(-1)));
        assert!(!valid_option("unknown", &json!(true)));
    }
}
