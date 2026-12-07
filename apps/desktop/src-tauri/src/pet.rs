// Desk pet shell: the always-on-top pet window, its placement and the single tray icon.
use std::{fs, path::PathBuf};
use serde_json::{json, Value};
use tauri::{menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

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
    let strip = CheckMenuItem::with_id(app, "taskbar", "任务栏电量条", true, crate::taskbar::enabled(app), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&pet, &console, &strip, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main-tray").tooltip("DeskPet LV999").menu(&menu).show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "pet" => toggle_pet(app),
            "taskbar" => crate::taskbar::set_enabled(app, strip.is_checked().unwrap_or(true)),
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
