//! Resident Windows surfaces. No embedded browser, paint loop or background
//! animation thread: input, battery and shelf changes invalidate the last frame.
mod animation;
mod canvas;
mod meters;
mod scene;
pub mod tray;

use crate::{battery, pet, shelf, taskbar};
use canvas::{Canvas, Graphics};
use scene::Scene;
use serde_json::Value;
use std::{
    ptr::null_mut,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
    time::Instant,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    AppHandle, Manager, Window,
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{GetDoubleClickTime, ReleaseCapture, SetCapture},
        Shell::{
            DefSubclassProc, DragAcceptFiles, DragFinish, DragQueryFileW, RemoveWindowSubclass, SetWindowSubclass,
        },
        WindowsAndMessaging::*,
    },
};

pub const PET: &str = "companion";
const CAT: usize = 1;
const STRIP: usize = 2;
const REPAINT: u32 = WM_APP + 304;
const FRAME: usize = 0x4c91;
const CLICK: usize = 0x4c92;

struct Native {
    _graphics: Graphics,
    pet: AtomicUsize,
    strip: AtomicUsize,
    scene: Mutex<Scene>,
}

pub fn setup(app: &AppHandle) {
    if let Some(graphics) = Graphics::start() {
        app.manage(Native {
            _graphics: graphics,
            pet: AtomicUsize::new(0),
            strip: AtomicUsize::new(0),
            scene: Mutex::new(Scene::new()),
        });
    }
}
pub fn available(app: &AppHandle) -> bool {
    app.try_state::<Native>().is_some()
}

// Tao reapplies its own extended style when a window is shown, hidden or
// focused. Keep the layered pixels and the shell drop target on every change.
fn overlay_style(style: u32, strip: bool) -> u32 {
    (style & !WS_EX_APPWINDOW)
        | WS_EX_LAYERED
        | WS_EX_TOOLWINDOW
        | if strip { WS_EX_NOACTIVATE } else { WS_EX_ACCEPTFILES }
}

/// Installed on the UI thread, once for each native HWND. A boxed application
/// handle is owned by the subclass until its matching WM_NCDESTROY.
pub fn attach(window: &Window, strip: bool) -> bool {
    let app = window.app_handle();
    let Some(native) = app.try_state::<Native>() else { return false };
    let Ok(raw) = window.hwnd() else { return false };
    let hwnd = raw.0 as HWND;
    let data = Box::into_raw(Box::new(app.clone()));
    let id = if strip { STRIP } else { CAT };
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, overlay_style(style as u32, strip) as isize);
        if (GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_LAYERED as isize) == 0
            || SetWindowSubclass(hwnd, Some(subclass), id, data as usize) == 0
        {
            drop(Box::from_raw(data));
            return false;
        }
        if !strip {
            DragAcceptFiles(hwnd, 1);
        }
    }
    let slot = if strip { &native.strip } else { &native.pet };
    slot.store(hwnd as usize, Ordering::Release);
    true
}

fn invalidate(handle: &AtomicUsize) {
    let hwnd = handle.load(Ordering::Acquire) as HWND;
    if !hwnd.is_null() {
        unsafe {
            PostMessageW(hwnd, REPAINT, 0, 0);
        }
    }
}
pub fn repaint_strip(app: &AppHandle) {
    if let Some(native) = app.try_state::<Native>() {
        invalidate(&native.strip);
    }
}
pub(super) fn wake(app: &AppHandle) {
    if let Some(native) = app.try_state::<Native>() {
        invalidate(&native.pet);
    }
}

/// WebView2 remains available for formats requiring a browser decoder.
pub fn load_look(app: &AppHandle) -> bool {
    let Some(native) = app.try_state::<Native>() else { return false };
    let pack = crate::look::active(app);
    let compatible = pet::options(app)["compatibility"] == true;
    let use_builtin = pack.is_none();
    let playback = if compatible { None } else { pack.and_then(|p| animation::Playback::new(app, p)) };
    let supported = !compatible && (use_builtin || playback.is_some());
    native.scene.lock().unwrap().playback = playback;
    supported
}

pub fn configure(app: &AppHandle, changed: bool) {
    if let Some(native) = app.try_state::<Native>() {
        let options = pet::options(app);
        native.scene.lock().unwrap().configure(&options, changed);
        invalidate(&native.pet);
    }
}
pub fn alert(app: &AppHandle, text: &str) {
    if let Some(native) = app.try_state::<Native>() {
        let mut scene = native.scene.lock().unwrap();
        scene.message(text.to_string(), 8);
        scene.react("worried");
        invalidate(&native.pet);
    }
}

pub fn batteries(app: &AppHandle, devices: &[lv999_battery::Device]) {
    let Some(native) = app.try_state::<Native>() else { return };
    let mut scene = native.scene.lock().unwrap();
    let (changed, warnings) = scene.meters.update(devices);
    if !changed {
        return;
    }
    if !warnings.is_empty() {
        scene.message(warnings.join("\n"), 12);
    }
    let width = scene.meters.width();
    drop(scene);
    if native.strip.load(Ordering::Acquire) != 0 {
        taskbar::taskbar_fit(app.clone(), width as f64);
        invalidate(&native.strip);
    }
    invalidate(&native.pet);
}

pub fn shelf_event(app: &AppHandle, message: &Value) {
    let Some(native) = app.try_state::<Native>() else { return };
    match message["event"].as_str() {
        Some("ready" | "state") => {
            let waiting = message["state"]["devices"].as_array().is_some_and(|v| {
                v.iter().any(|d| {
                    d["online"] == true
                        && d["paired"] == true
                        && d["files"].as_array().is_some_and(|f| !f.is_empty())
                })
            });
            native.scene.lock().unwrap().waiting = waiting;
        }
        Some("notice") => {
            let Some(text) = message["message"].as_str() else { return };
            let mut scene = native.scene.lock().unwrap();
            scene.message(text.to_string(), 6);
            scene.react(if message["error"] == true { "worried" } else { "happy" });
            invalidate(&native.pet);
        }
        _ => {}
    }
}

fn redraw(app: &AppHandle, hwnd: HWND, id: usize) {
    let native = app.state::<Native>();
    if id == STRIP {
        let light = taskbar::taskbar_theme();
        Canvas::paint(hwnd, |canvas| native.scene.lock().unwrap().meters.draw(canvas, light));
        return;
    }
    unsafe {
        KillTimer(hwnd, FRAME);
    }
    if unsafe { IsWindowVisible(hwnd) } == 0 {
        return;
    }
    let mut animate = 1i32;
    unsafe {
        SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&mut animate as *mut i32).cast(), 0);
    }
    let options = pet::options(app);
    let display = native.scene.lock().unwrap().display(&options, animate == 0, Instant::now());
    let light = taskbar::taskbar_theme();
    Canvas::paint(hwnd, |canvas| display.draw(canvas, light));
    if let Some(delay) = display.next {
        unsafe {
            SetTimer(hwnd, FRAME, delay.as_micros().div_ceil(1000).clamp(16, u32::MAX as u128) as u32, None);
        }
    }
}

fn cursor() -> (i32, i32) {
    let mut point = POINT::default();
    unsafe {
        GetCursorPos(&mut point);
    }
    (point.x, point.y)
}

fn drop_files(app: &AppHandle, handle: WPARAM) {
    let files = handle as *mut std::ffi::c_void;
    let mut paths = Vec::new();
    unsafe {
        let count = DragQueryFileW(files, u32::MAX, null_mut(), 0);
        for i in 0..count {
            let len = DragQueryFileW(files, i, null_mut(), 0);
            if len == 0 {
                continue;
            }
            let mut text = vec![0u16; len as usize + 1];
            if DragQueryFileW(files, i, text.as_mut_ptr(), len + 1) == len {
                if let Ok(path) = String::from_utf16(&text[..len as usize]) {
                    paths.push(path);
                }
            }
        }
        DragFinish(files);
    }
    if !paths.is_empty() {
        let state = app.state::<Native>();
        let mut scene = state.scene.lock().unwrap();
        scene.touch();
        scene.message(format!("正在上架 {} 项…", paths.len()), 5);
        drop(scene);
        invalidate(&state.pet);
        shelf::dropped(app.clone(), paths);
    }
}

pub fn popup(app: &AppHandle, batteries: bool) -> tauri::Result<()> {
    let Some(window) = app.get_window(PET) else { return Ok(()) };
    let (waiting, devices) = {
        let state = app.state::<Native>();
        let mut scene = state.scene.lock().unwrap();
        scene.touch();
        invalidate(&state.pet);
        (scene.waiting, scene.meters.devices.clone())
    };
    let menu = Menu::new(app)?;
    let item = |id: &str, title: &str, enabled: bool| {
        menu.append(&MenuItem::with_id(app, id, title, enabled, None::<&str>)?)
    };
    if batteries {
        battery::request(&app.state::<battery::Battery>());
        if devices.is_empty() {
            item("quick-empty", "尚未读取到无线设备", false)?;
        }
        for (i, device) in devices.iter().enumerate() {
            item(&format!("device:{i}"), &device.label(), true)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        item("jump:Battery", "查看全部设备", true)?;
        item("quick-menu", "返回主菜单", true)?;
    } else {
        item("jump:Home", "控制台概览", true)?;
        item("jump:Pet", "桌宠设置", true)?;
        item("quick-battery", "设备电量", true)?;
        item("jump:Shelf", if waiting { "文件架 · 有可取文件" } else { "文件架" }, true)?;
        item("jump:Workspaces", "Notion 工作区", true)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        item("pet", "隐藏桌宠", true)?;
        item("quit", "退出应用", true)?;
    }
    window.set_focus()?;
    let width = window.inner_size()?.width as i32;
    window.popup_menu_at(&menu, tauri::PhysicalPosition::new(width / 2, 0))
}

fn handle(app: &AppHandle, hwnd: HWND, id: usize, msg: u32, w: WPARAM, l: LPARAM) -> bool {
    match msg {
        REPAINT => {
            redraw(app, hwnd, id);
            return true;
        }
        WM_SIZE | WM_DPICHANGED | WM_SETTINGCHANGE | WM_SHOWWINDOW => {
            unsafe {
                PostMessageW(hwnd, REPAINT, 0, 0);
            }
            return false;
        }
        WM_ERASEBKGND => return true,
        _ => {}
    }
    if id == STRIP {
        if msg == WM_LBUTTONUP || msg == WM_KEYDOWN && matches!(w, 13 | 32) {
            pet::pet_open(app.clone(), "battery".into());
            return true;
        }
        return false;
    }
    let native = app.state::<Native>();
    match msg {
        WM_TIMER if w == FRAME => redraw(app, hwnd, id),
        WM_TIMER if w == CLICK => {
            unsafe {
                KillTimer(hwnd, CLICK);
            }
            let clicked = std::mem::take(&mut native.scene.lock().unwrap().pending_click);
            if clicked {
                native.scene.lock().unwrap().play("poke");
                let _ = popup(app, false);
            }
        }
        WM_LBUTTONDOWN | WM_LBUTTONDBLCLK => {
            unsafe {
                SetCapture(hwnd);
            }
            let mut scene = native.scene.lock().unwrap();
            scene.touch();
            scene.press = Some(cursor());
        }
        WM_MOUSEMOVE if w & 1 != 0 => {
            let (x, y) = cursor();
            let mut scene = native.scene.lock().unwrap();
            if scene.press.is_some_and(|(a, b)| (x - a).abs() + (y - b).abs() > 4) {
                scene.press = None;
                scene.pending_click = false;
                scene.drag(true);
                drop(scene);
                unsafe {
                    KillTimer(hwnd, CLICK);
                    ReleaseCapture();
                    redraw(app, hwnd, id);
                    SendMessageW(
                        hwnd,
                        WM_NCLBUTTONDOWN,
                        HTCAPTION as usize,
                        ((x as u16 as u32) | ((y as u16 as u32) << 16)) as isize,
                    );
                }
                native.scene.lock().unwrap().drag(false);
                invalidate(&native.pet);
            }
        }
        WM_LBUTTONUP => {
            let mut scene = native.scene.lock().unwrap();
            if scene.press.take().is_none() {
                return false;
            }
            if scene.pending_click {
                scene.pending_click = false;
                scene.double_click();
                unsafe {
                    KillTimer(hwnd, CLICK);
                }
                invalidate(&native.pet);
            } else {
                scene.pending_click = true;
                unsafe {
                    SetTimer(hwnd, CLICK, GetDoubleClickTime(), None);
                }
            }
            drop(scene);
            unsafe {
                ReleaseCapture();
            }
        }
        WM_CAPTURECHANGED => {
            native.scene.lock().unwrap().press = None;
            return false;
        }
        WM_RBUTTONUP | WM_CONTEXTMENU => {
            let _ = popup(app, false);
        }
        WM_KEYDOWN if matches!(w, 13 | 32) => {
            let _ = popup(app, false);
        }
        WM_DROPFILES => drop_files(app, w),
        _ => {
            let _ = l;
            return false;
        }
    }
    true
}

unsafe extern "system" fn subclass(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM, id: usize, data: usize) -> LRESULT {
    if msg == WM_STYLECHANGING && w as i32 == GWL_EXSTYLE && l != 0 {
        let style = &mut *(l as *mut STYLESTRUCT);
        style.styleNew = overlay_style(style.styleNew, id == STRIP);
    }
    let owned = data as *mut AppHandle;
    if msg == WM_NCDESTROY {
        RemoveWindowSubclass(hwnd, Some(subclass), id);
        let app = Box::from_raw(owned);
        if let Some(native) = app.try_state::<Native>() {
            let slot = if id == CAT { &native.pet } else { &native.strip };
            slot.store(0, Ordering::Release);
        }
        return DefSubclassProc(hwnd, msg, w, l);
    }
    // Native menu and drag callbacks can reenter the message loop.
    let app = (*owned).clone();
    if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| handle(&app, hwnd, id, msg, w, l)))
        .unwrap_or(false)
    {
        return 0;
    }
    DefSubclassProc(hwnd, msg, w, l)
}
