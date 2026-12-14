// Desk pet shell: the companion window, its placement and the single tray icon.
use crate::native;
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc, Mutex,
    },
    time::Duration,
};
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindowBuilder, Window, WindowBuilder,
};

pub const PET: &str = "pet";
const TRAY: &str = "main-tray";
/// Room for menus and the battery panel, whatever the pet's size.
const MIN_WIDTH: f64 = 260.0;
/// Above the pet: a short speech bubble. The window grows upward by PANEL_ROOM only while a panel is open,
/// so its transparent area blocks as little of the desktop as possible.
pub(crate) const BUBBLE_ROOM: f64 = 90.0;
const PANEL_ROOM: f64 = 260.0;

struct Preferences(Mutex<Value>);
struct PositionChanges(mpsc::SyncSender<()>);
struct Selection(Mutex<()>);

fn valid_option(key: &str, value: &Value) -> bool {
    match key {
        "scale" => value.as_u64().is_some_and(|n| (50..=400).contains(&n) && n % 5 == 0),
        "sleep" => matches!(value.as_u64(), Some(0 | 5 | 15 | 30)),
        "chat" | "badge" | "still" | "originalLighting" | "compatibility" | "shelfOnDemand"
        | "alwaysOnTop" | "batteryAuto" => value.is_boolean(),
        "retention" => matches!(value.as_str(), Some("5m" | "15m" | "1d")),
        _ => false,
    }
}

fn preferences(saved: &Value) -> Value {
    let mut result = json!({"scale":100, "sleep":5, "chat":true, "badge":true, "still":false, "originalLighting":false, "retention":"15m", "compatibility":false, "shelfOnDemand":false, "alwaysOnTop":false, "batteryAuto":false});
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
    app.manage(Viewport::default());
    app.manage(Selection(Mutex::new(())));
    let (send, changes) = mpsc::sync_channel(1);
    app.manage(PositionChanges(send));
    let app = app.clone();
    let _ = std::thread::Builder::new().name("pet-position".into()).spawn(move || {
        while changes.recv().is_ok() {
            while changes.recv_timeout(Duration::from_millis(350)).is_ok() {}
            refit_on_move(&app);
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

fn requested(app: &AppHandle) -> u32 {
    app.state::<Preferences>().0.lock().unwrap()["scale"].as_u64().unwrap_or(100) as u32
}

#[derive(Default)]
struct Viewport {
    scale: AtomicU32,
    expanded: AtomicBool,
    previewing: AtomicBool,
}

pub fn display_scale(app: &AppHandle) -> u32 {
    let value = app.state::<Viewport>().scale.load(Ordering::Relaxed);
    if value == 0 {
        requested(app)
    } else {
        value
    }
}

pub fn end_preview(app: &AppHandle) {
    let Some(view) = app.try_state::<Viewport>() else { return };
    if view.previewing.swap(false, Ordering::Relaxed) {
        let _ = app.state::<PositionChanges>().0.try_send(());
    }
}

fn logical_size((w, h): (u32, u32), percent: u32, expanded: bool) -> LogicalSize<f64> {
    let scale = percent as f64 / 100.;
    let room = if expanded { PANEL_ROOM } else { BUBBLE_ROOM };
    LogicalSize::new(((w as f64 * scale).round() + 40.).max(MIN_WIDTH), (h as f64 * scale).round() + room)
}

/// Fit the body to this monitor without overwriting the saved zoom. In a
/// short work area the web menu may overlap the top of the pet, never its feet.
fn fitted(
    size: (u32, u32),
    zoom: u32,
    bounds: PhysicalSize<u32>,
    dpi: f64,
    expanded: bool,
) -> (PhysicalSize<u32>, u32) {
    let (w, h) = size;
    // A layered window accepts at most 16 megapixels.
    let available_w = bounds.width.min(4096);
    let available_h = bounds.height.min(4096);
    let x = (available_w as f64 / dpi - 40.) * 100. / w as f64;
    let y = (available_h as f64 / dpi - BUBBLE_ROOM) * 100. / h as f64;
    let actual = zoom.min(x.min(y).floor().max(1.) as u32);
    let needed = logical_size(size, actual, expanded).to_physical::<u32>(dpi);
    (PhysicalSize::new(needed.width.min(available_w), needed.height.min(available_h)), actual)
}

fn window_size(app: &AppHandle) -> LogicalSize<f64> {
    logical_size(crate::look::size(app), requested(app), false)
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
                area.position.x + area.size.width as i32
                    - ((window_size(app).width + 24.0) * m.scale_factor()) as i32,
                area.position.y + area.size.height as i32,
            )
        }
        None => PhysicalPosition::new(100, 600),
    }
}

/// Explicit zoom changes keep the centre of the feet stationary. The saved
/// position stays compatible with older builds, which store left and bottom.
fn place(
    window: &Window,
    anchor: PhysicalPosition<i32>,
    expanded: bool,
    zoom: Option<u32>,
) -> tauri::Result<()> {
    let app = window.app_handle();
    let monitor = window
        .available_monitors()?
        .into_iter()
        .find(|m| {
            let a = m.work_area();
            anchor.x >= a.position.x
                && anchor.x < a.position.x + a.size.width as i32
                && anchor.y > a.position.y
                && anchor.y <= a.position.y + a.size.height as i32
        })
        .or(window.current_monitor()?)
        .or(app.primary_monitor()?);
    let dpi = monitor.as_ref().map(|m| m.scale_factor()).unwrap_or(window.scale_factor()?);
    let bounds = monitor.as_ref().map(|m| m.work_area().size).unwrap_or(PhysicalSize::new(4096, 4096));
    let (size, actual) =
        fitted(crate::look::size(app), zoom.unwrap_or_else(|| requested(app)), bounds, dpi, expanded);
    let before = window.outer_size()?;
    let mut position = PhysicalPosition::new(anchor.x, anchor.y - size.height as i32);
    if zoom.is_some() {
        position.x += before.width as i32 / 2 - size.width as i32 / 2;
    }
    if let Some(m) = monitor {
        let area = m.work_area();
        position.x =
            position.x.clamp(area.position.x, area.position.x + (area.size.width - size.width) as i32);
        position.y =
            position.y.clamp(area.position.y, area.position.y + (area.size.height - size.height) as i32);
    }
    if before != size {
        window.set_size(size)?;
    }
    if window.outer_position()? != position {
        window.set_position(position)?;
    }
    let viewport = app.state::<Viewport>();
    viewport.expanded.store(expanded, Ordering::Relaxed);
    viewport.scale.store(actual, Ordering::Relaxed);
    Ok(())
}

pub fn create_pet_window(app: &AppHandle) -> tauri::Result<()> {
    if native::available(app) {
        let window = WindowBuilder::new(app, native::PET)
            .title("Pet")
            .inner_size(window_size(app).width, window_size(app).height)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .shadow(false)
            .always_on_top(options(app)["alwaysOnTop"] == true)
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
        .inner_size(window_size(app).width, window_size(app).height)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(options(app)["alwaysOnTop"] == true)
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
    app.state::<Viewport>().previewing.store(false, Ordering::Relaxed);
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
    // The native window can be reused after a change made in compatibility mode.
    window.set_always_on_top(options(app)["alwaysOnTop"] == true)?;
    place(&window, point, false, None)?;
    if visible {
        window.show()?;
    }
    notify(app);
    Ok(())
}

/// Grow the pet window upward for a panel while preserving the position of the feet.
#[tauri::command]
pub fn pet_expand(app: AppHandle, expanded: bool) -> Result<(), String> {
    let window = app.get_window(PET).ok_or("Pet window unavailable.")?;
    let at = anchor(&window).ok_or("Pet position unavailable.")?;
    place(&window, at, expanded, None).map_err(|_| "Pet window could not be resized.".to_string())
}

fn zoom_to(window: &Window, scale: u32) -> Result<(), String> {
    let at = anchor(window).ok_or("无法获取桌宠位置。")?;
    let expanded = window.label() == PET && window.state::<Viewport>().expanded.load(Ordering::Relaxed);
    place(window, at, expanded, Some(scale)).map_err(|_| "无法调整桌宠大小。".to_string())
}

/// The same requested zoom may fit differently after a monitor/DPI change.
/// Reuse the position debounce instead of polling the desktop.
fn refit_on_move(app: &AppHandle) {
    let owner = app.state::<Selection>();
    let Ok(_guard) = owner.0.try_lock() else { return };
    let view = app.state::<Viewport>();
    if view.previewing.load(Ordering::Relaxed) {
        return;
    }
    let Some(window) = current(app) else { return };
    if window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(Some(m)), Ok(before)) = (window.current_monitor(), window.outer_size()) else { return };
    let scale = requested(app);
    let expanded = window.label() == PET && view.expanded.load(Ordering::Relaxed);
    let (size, actual) =
        fitted(crate::look::size(app), scale, m.work_area().size, m.scale_factor(), expanded);
    if (actual != display_scale(app) || size != before) && zoom_to(&window, scale).is_ok() {
        notify(app);
    }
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
    let visible = window
        .as_ref()
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
    json!({"visible":visible, "displayScale":display_scale(app), "lightweight":window.is_some_and(|w|w.label()==native::PET), "strip":crate::taskbar::enabled(app), "look":crate::look::preview(app),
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
pub async fn pet_packs(app: AppHandle, window: tauri::WebviewWindow) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("请从控制台打开桌宠图鉴。".into());
    }
    tauri::async_runtime::spawn_blocking(move || crate::look::library(&app))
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
            place(&window, default_anchor(&app), false, None).map_err(|_| "无法重置桌宠位置。")?;
            window.show().map_err(|_| "无法显示桌宠。")?;
            let _ = window.set_focus();
        }
        "alwaysOnTop" if value.is_boolean() => {
            let previous = options(app)["alwaysOnTop"] == true;
            window.set_always_on_top(value == true).map_err(|_| "无法切换桌宠置顶。")?;
            if let Err(error) = save_option(app, action, value) {
                let _ = window.set_always_on_top(previous);
                return Err(error);
            }
        }
        "originalLighting" if value.is_boolean() => {
            let activate = crate::look::relight(app, value == true)?;
            save_option(app, action, value)?;
            activate();
            apply_renderer(app, false).map_err(|_| "无法切换着色风格。")?;
        }
        "zoom_preview" if valid_option("scale", &value) => {
            zoom_to(&window, value.as_u64().unwrap() as u32)?;
            app.state::<Viewport>().previewing.store(true, Ordering::Relaxed);
            if window.label() == PET {
                let _ = app.emit_to(PET, "pet://status", ());
            } else {
                native::wake(&app);
            }
            return Ok(());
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
            if key == "scale" {
                app.state::<Viewport>().previewing.store(false, Ordering::Relaxed);
            }
            save_option(&app, key, value)?;
            if key == "batteryAuto" {
                crate::battery::schedule_changed(app);
            }
            if key == "scale" {
                zoom_to(&window, requested(app))?;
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
        "pin" => {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let value = json!(options(&app)["alwaysOnTop"] != true);
                if let Err(error) = control(&app, "alwaysOnTop", value) {
                    alert(&app, &error);
                }
            });
        }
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
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => toggle_pet(app),
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    button_state: MouseButtonState::Up,
                    position,
                    ..
                } => {
                    let visible = current(app).is_some_and(|w| {
                        w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
                    });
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
    if app.state::<Viewport>().previewing.load(Ordering::Relaxed) {
        return;
    }
    let Some(window) = current(app) else { return };
    // Windows reports minimized windows at (-32000, -32000); only real placements are remembered.
    let Some(anchor) = anchor(&window) else { return };
    if window.is_minimized().unwrap_or(false)
        || !on_some_monitor(app, anchor)
        || saved_anchor(app) == Some(anchor)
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
    fn larger_pets_fit_dpi_and_keep_the_same_size_when_the_menu_opens() {
        let bounds = PhysicalSize::new(1920, 1040);
        let normal = fitted((150, 140), 400, bounds, 1., false);
        assert_eq!(normal, (PhysicalSize::new(640, 650), 400));
        let (body, zoom) = fitted((140, 256), 400, bounds, 1.5, false);
        let (menu, expanded_zoom) = fitted((140, 256), 400, bounds, 1.5, true);
        assert_eq!(zoom, 235);
        assert_eq!(zoom, expanded_zoom);
        assert_eq!(body.width, menu.width);
        assert!(body.height <= bounds.height && menu.height <= bounds.height);
        assert_eq!(fitted((140, 256), 400, PhysicalSize::new(3840, 2160), 1.5, false).1, 400);
        let (small, _) = fitted((320, 320), 400, PhysicalSize::new(900, 640), 2., false);
        assert!(small.width <= 900 && small.height <= 640);
    }

    #[test]
    fn preferences_recover_invalid_fields_without_losing_other_choices() {
        let saved = json!({"scale":999, "sleep":0, "chat":false, "badge":1, "extra":"x"});
        assert_eq!(
            preferences(&saved),
            json!({"scale":100, "sleep":0, "chat":false, "badge":true, "still":false, "originalLighting":false, "compatibility":false, "retention":"15m", "shelfOnDemand":false, "alwaysOnTop":false, "batteryAuto":false})
        );
        for zoom in [50, 75, 125, 150, 185, 200, 300, 400] {
            assert!(valid_option("scale", &json!(zoom)));
        }
        for zoom in [0, 45, 51, 401, 500] {
            assert!(!valid_option("scale", &json!(zoom)));
        }
        assert!(!valid_option("sleep", &json!(-1)));
        assert!(!valid_option("unknown", &json!(true)));
    }
}
