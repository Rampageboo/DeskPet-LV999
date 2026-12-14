// Taskbar battery strip: a small, non-activating window that sits on the primary taskbar just left of the
// notification area. Written against the documented Win32 shell and window APIs.
//
// Windows 11 draws the taskbar itself and does not host third-party content, so the strip is a separate
// topmost window kept in place by a light watcher thread:
// - placement follows the taskbar and notification-area rectangles (DPI, resolution and taskbar size changes);
// - it hides for full-screen apps and presentations, an auto-hidden taskbar, a vertical taskbar, or when the
//   taskbar's app icons would be covered;
// - it is raised again whenever another window took the foreground, because clicking the taskbar lifts it
//   above other topmost windows.
use std::{fs, path::PathBuf, sync::{mpsc, Mutex}, thread, time::Duration};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder, WindowBuilder};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTOPRIMARY},
    System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD},
    UI::{HiDpi::GetDpiForWindow,
        Shell::{SHAppBarMessage, SHQueryUserNotificationState, ABM_GETSTATE, ABS_AUTOHIDE, APPBARDATA,
            QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN},
        WindowsAndMessaging::{FindWindowExW, FindWindowW, GetClassNameW, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect,
            SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
            SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW}}};

pub const TASKBAR: &str = "taskbar";
const TICK: Duration = Duration::from_millis(500);
/// Gap, in logical pixels, between the strip and its neighbours on the taskbar.
const GAP: f64 = 6.0;

/// Only the watcher thread moves the window: SetWindowPos waits on the UI thread, so commands (which run on
/// the UI thread) just record what they want and wake the watcher.
pub struct Taskbar { inner: Mutex<Inner>, wake: mpsc::SyncSender<()> }

#[derive(Default)]
struct Inner {
    enabled: bool,
    /// Content width the page asked for, in CSS pixels; 0 means nothing to show.
    width: f64,
    shown: Option<RECT>,
    light: Option<bool>,
    foreground: usize,
    ticks: u32,
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> { app.path().app_local_data_dir().ok().map(|d| d.join("taskbar.json")) }

pub fn enabled(app: &AppHandle) -> bool {
    app.state::<Taskbar>().inner.lock().unwrap().enabled
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let enabled = settings_path(app).and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v["enabled"].as_bool()).unwrap_or(false);
    let (wake, woken) = mpsc::sync_channel(1);
    app.manage(Taskbar { inner: Mutex::new(Inner { enabled, ..Default::default() }), wake });
    let hwnd = if crate::native::available(app) {
        let window = WindowBuilder::new(app, TASKBAR)
            .title("Taskbar battery").inner_size(10.0,10.0)
            .resizable(false).maximizable(false).minimizable(false)
            .decorations(false).shadow(false).always_on_top(true)
            .skip_taskbar(true).focused(false).visible(false).build()?;
        if !crate::native::attach(&window,true) {
            return Err(std::io::Error::other("Cannot create battery surface").into());
        }
        window.hwnd()?.0 as HWND
    } else {
        WebviewWindowBuilder::new(app, TASKBAR, WebviewUrl::App("taskbar.html".into()))
            .title("Taskbar battery").inner_size(10.0, 10.0)
            .resizable(false).maximizable(false).minimizable(false)
            .decorations(false).transparent(true).shadow(false)
            .always_on_top(true).skip_taskbar(true).focused(false).visible(false)
            .build()?.hwnd()?.0 as HWND
    };
    // Never take focus from the app the user is typing in, and stay out of Alt+Tab.
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize);
    }
    let app = app.clone();
    let handle = hwnd as usize;
    thread::Builder::new().name("taskbar-strip".into()).spawn(move || loop {
        update(&app, handle as HWND);
        let watch = {
            let state=app.state::<Taskbar>();
            let inner=state.inner.lock().unwrap();
            inner.enabled && inner.width > 0.0
        };
        if watch {
            if let Err(mpsc::RecvTimeoutError::Disconnected) = woken.recv_timeout(TICK) { break; }
        } else if woken.recv().is_err() { break; }
        while woken.try_recv().is_ok() {}
    })?;
    Ok(())
}

pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let path = settings_path(app).ok_or("任务栏设置目录不可用。")?;
    let temporary = path.with_extension("tmp");
    fs::create_dir_all(path.parent().unwrap())
        .and_then(|_| fs::write(&temporary, json!({"enabled":enabled}).to_string()))
        .and_then(|_| fs::rename(temporary, path)).map_err(|_| "无法保存任务栏设置。")?;
    app.state::<Taskbar>().inner.lock().unwrap().enabled = enabled;
    refresh(app);
    Ok(())
}

fn refresh(app: &AppHandle) { let _ = app.state::<Taskbar>().wake.try_send(()); }

/// The page reports how wide its content is; 0 hides the strip.
#[tauri::command]
pub fn taskbar_fit(app: AppHandle, width: f64) {
    app.state::<Taskbar>().inner.lock().unwrap().width = if width.is_finite() { width.clamp(0.0, 4096.0) } else { 0.0 };
    refresh(&app);
}

/// Whether the taskbar uses the light theme; later changes arrive as `taskbar://theme`.
#[tauri::command]
pub fn taskbar_theme() -> bool { taskbar_light() }

fn wide(text: &str) -> Vec<u16> { text.encode_utf16().chain(Some(0)).collect() }

fn rect_of(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    (!hwnd.is_null() && unsafe { GetWindowRect(hwnd, &mut rect) } != 0).then_some(rect)
}

/// The taskbar, not Windows apps, follows SystemUsesLightTheme.
fn taskbar_light() -> bool {
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let name = wide("SystemUsesLightTheme");
    let mut value: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_DWORD,
        std::ptr::null_mut(), &mut value as *mut u32 as *mut _, &mut size) };
    status == 0 && value != 0
}

fn monitor_rect(hwnd: HWND) -> Option<RECT> {
    let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    (unsafe { GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY), &mut info) } != 0).then_some(info.rcMonitor)
}

/// Full-screen games, videos and presentations on the taskbar's monitor: the taskbar steps aside, so does the strip.
/// QUNS_BUSY is not used: it also reports windows that are not covering anything.
fn something_fullscreen(tray: HWND) -> bool {
    let mut state = 0;
    if (unsafe { SHQueryUserNotificationState(&mut state) }) >= 0 && matches!(state, QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE) {
        return true;
    }
    let foreground = unsafe { GetForegroundWindow() };
    if foreground.is_null() || foreground == tray { return false; }
    let mut class = [0u16; 64];
    let length = unsafe { GetClassNameW(foreground, class.as_mut_ptr(), class.len() as i32) }.max(0) as usize;
    let class = String::from_utf16_lossy(&class[..length]);
    if matches!(class.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd") { return false; } // the desktop itself
    let (Some(window), Some(screen), Some(bar_screen)) = (rect_of(foreground), monitor_rect(foreground), monitor_rect(tray)) else { return false };
    let same = |a: &RECT, b: &RECT| a.left == b.left && a.top == b.top && a.right == b.right && a.bottom == b.bottom;
    same(&screen, &bar_screen) && window.left <= screen.left && window.top <= screen.top && window.right >= screen.right && window.bottom >= screen.bottom
}

/// Where the strip belongs right now, in physical pixels, or None when it should be hidden.
fn target(width_css: f64) -> Option<RECT> {
    if !width_css.is_finite() || width_css <= 0.0 { return None; }
    let tray = unsafe { FindWindowW(wide("Shell_TrayWnd").as_ptr(), std::ptr::null()) };
    let bar = rect_of(tray)?;
    if something_fullscreen(tray) { return None; }
    if bar.bottom - bar.top >= bar.right - bar.left { return None; } // vertical taskbar: no room for a strip
    // An auto-hidden taskbar slides off the screen; show the strip only while the taskbar is up.
    let mut data: APPBARDATA = unsafe { std::mem::zeroed() };
    data.cbSize = std::mem::size_of::<APPBARDATA>() as u32;
    if unsafe { SHAppBarMessage(ABM_GETSTATE, &mut data) } as u32 & ABS_AUTOHIDE != 0 {
        let screen = monitor_rect(tray)?;
        let visible = bar.bottom.min(screen.bottom) - bar.top.max(screen.top);
        if visible < (bar.bottom - bar.top) / 2 { return None; }
    }
    let notify = rect_of(unsafe { FindWindowExW(tray, std::ptr::null_mut(), wide("TrayNotifyWnd").as_ptr(), std::ptr::null()) })?;
    let scale = unsafe { GetDpiForWindow(tray) }.max(96) as f64 / 96.0;
    let width = (width_css * scale).ceil() as i32;
    let gap = (GAP * scale).round() as i32;
    let right = notify.left - gap;
    let left = right - width;
    if left < bar.left + gap || right > bar.right - gap { return None; }
    // Never cover the app icons; with a crowded taskbar the strip steps aside.
    let tasks = unsafe { FindWindowExW(tray, std::ptr::null_mut(), wide("ReBarWindow32").as_ptr(), std::ptr::null()) };
    if let Some(icons) = rect_of(tasks) { if left < icons.right + gap { return None; } }
    Some(RECT { left, top: bar.top, right, bottom: bar.bottom })
}

fn update(app: &AppHandle, hwnd: HWND) {
    let state = app.state::<Taskbar>();
    let (enabled, width) = { let inner = state.inner.lock().unwrap(); (inner.enabled, inner.width) };
    let light = enabled && width > 0.0 && taskbar_light();
    let wanted = if enabled { target(width) } else { None };
    let foreground = unsafe { GetForegroundWindow() } as usize;
    let mut inner = state.inner.lock().unwrap();
    if inner.light != Some(light) {
        inner.light = Some(light);
        if crate::native::available(app) { crate::native::repaint_strip(app); }
        else { let _ = app.emit_to(TASKBAR, "taskbar://theme", light); }
    }
    inner.ticks = inner.ticks.wrapping_add(1);
    let raise = foreground != inner.foreground || inner.ticks % 10 == 0;
    inner.foreground = foreground;
    let shown = inner.shown;
    inner.shown = wanted;
    drop(inner);
    let same = |a: &RECT, b: &RECT| a.left == b.left && a.top == b.top && a.right == b.right && a.bottom == b.bottom;
    unsafe {
        match (&wanted, &shown) {
            (None, None) => {}
            (None, Some(_)) => { ShowWindow(hwnd, SW_HIDE); }
            (Some(rect), shown) => {
                let moved = !shown.as_ref().is_some_and(|s| same(s, rect));
                if moved {
                    if let Some(window) = app.get_window(TASKBAR) {
                        let _ = window.set_size(PhysicalSize::new((rect.right - rect.left) as u32, (rect.bottom - rect.top) as u32));
                        let _ = window.set_position(PhysicalPosition::new(rect.left, rect.top));
                    }
                    if shown.is_none() { ShowWindow(hwnd, SW_SHOWNOACTIVATE); }
                    crate::native::repaint_strip(app);
                    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                } else if raise {
                    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                }
            }
        }
    }
}
