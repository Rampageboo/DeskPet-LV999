// Desk pet shell: the always-on-top pet window, its placement and the single tray icon.
use std::{fs, path::PathBuf};
use serde_json::{json, Value};
use tauri::{menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

pub const PET: &str = "pet";
const TRAY: &str = "main-tray";
/// Room for menus and the battery panel, whatever the pet's size.
const MIN_WIDTH: f64 = 260.0;
/// Above the pet: a short speech bubble. The window grows upward by PANEL_ROOM only while a panel is open,
/// so its transparent area blocks as little of the desktop as possible.
const BUBBLE_ROOM: f64 = 90.0;
const PANEL_ROOM: f64 = 260.0;

/// Window (width, height, height with a panel open) for the active look, in logical pixels.
fn window_size(app: &AppHandle) -> (f64, f64, f64) {
    let (w, h) = crate::look::size(app);
    ((w as f64 + 40.0).max(MIN_WIDTH), h as f64 + BUBBLE_ROOM, h as f64 + PANEL_ROOM)
}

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
            PhysicalPosition::new(area.position.x + area.size.width as i32 - ((window_size(app).0 + 24.0) * m.scale_factor()) as i32,
                area.position.y + area.size.height as i32)
        }
        None => PhysicalPosition::new(100, 600),
    }
}

fn place(window: &tauri::WebviewWindow, anchor: PhysicalPosition<i32>, height: f64) -> tauri::Result<()> {
    let physical = (height * window.scale_factor()?) as i32;
    window.set_size(LogicalSize::new(window_size(window.app_handle()).0, height))?;
    window.set_position(PhysicalPosition::new(anchor.x, anchor.y - physical))
}

pub fn create_pet_window(app: &AppHandle) -> tauri::Result<()> {
    let anchor = saved_anchor(app).filter(|p| on_some_monitor(app, *p)).unwrap_or_else(|| default_anchor(app));
    let window = WebviewWindowBuilder::new(app, PET, WebviewUrl::App("pet.html".into()))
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
    place(&window, anchor, window_size(app).1)?;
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
    let (_, normal, panel) = window_size(&app);
    place(&window, anchor, if expanded { panel } else { normal }).map_err(|_| "Pet window could not be resized.".to_string())
}

/// Resize the pet window for a new look, keeping its bottom-left corner in place.
pub fn fit_to_look(app: &AppHandle) {
    let Some(window) = app.get_webview_window(PET) else { return };
    let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else { return };
    let _ = place(&window, PhysicalPosition::new(position.x, position.y + size.height as i32), window_size(app).1);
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

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let pet = MenuItem::with_id(app, "pet", "显示 / 隐藏桌宠", true, None::<&str>)?;
    let console = MenuItem::with_id(app, "console", "打开控制台", true, None::<&str>)?;
    let strip = CheckMenuItem::with_id(app, "taskbar", "任务栏电量条", true, crate::taskbar::enabled(app), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    // Looks: the built-in one, then each installed character pack.
    let active = crate::look::active_id(app);
    let looks = Submenu::with_id(app, "looks", "形象", true)?;
    looks.append(&CheckMenuItem::with_id(app, "look:", "内置", true, active.is_none(), None::<&str>)?)?;
    for (id, name) in crate::look::list(app) {
        let label = if name.is_empty() || name == id { id.clone() } else { format!("{name}（{id}）") };
        looks.append(&CheckMenuItem::with_id(app, format!("look:{id}"), label, true, active.as_deref() == Some(id.as_str()), None::<&str>)?)?;
    }
    looks.append(&PredefinedMenuItem::separator(app)?)?;
    looks.append(&MenuItem::with_id(app, "looks-open", "打开形象文件夹", true, None::<&str>)?)?;
    looks.append(&MenuItem::with_id(app, "looks-rescan", "重新扫描", true, None::<&str>)?)?;
    Menu::with_items(app, &[&pet, &console, &looks, &strip, &PredefinedMenuItem::separator(app)?, &quit])
}

/// Rebuild the tray menu, e.g. after packs were added or the look changed.
fn refresh_tray(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY), tray_menu(app)) { let _ = tray.set_menu(Some(menu)); }
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "pet" => toggle_pet(app),
        "taskbar" => crate::taskbar::set_enabled(app, !crate::taskbar::enabled(app)),
        "console" => show_main(app),
        "quit" => app.exit(0),
        "looks-open" => crate::look::open_folder(app),
        "looks-rescan" => refresh_tray(app),
        _ => if let Some(pack) = id.strip_prefix("look:") {
            if let Err(error) = crate::look::choose(app, Some(pack).filter(|p| !p.is_empty())) {
                let _ = app.emit_to(PET, "pet://say", error);
            }
            refresh_tray(app);
        },
    }
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let mut builder = TrayIconBuilder::with_id(TRAY).tooltip("DeskPet LV999").menu(&tray_menu(app)?).show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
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

/// Open the console, optionally on a page (e.g. "Shelf"), from the pet.
#[tauri::command]
pub fn show_console(app: AppHandle, page: Option<String>) {
    show_main(&app);
    if let Some(page) = page { let _ = app.emit_to("main", "console://navigate", page); }
}

/// Bring the pet forward with one of its panels open (e.g. "battery" from the taskbar strip).
#[tauri::command]
pub fn pet_open(app: AppHandle, panel: String) {
    if let Some(window) = app.get_webview_window(PET) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit_to(PET, "pet://open", panel);
    }
}

#[tauri::command]
pub fn quit_app(app: AppHandle) { app.exit(0); }
