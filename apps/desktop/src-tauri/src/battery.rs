// Wireless device batteries. One background poller serves every window: it runs the bundled, unmodified
// BatteryHub reader (a separate GPL-3.0 program), keeps the latest result and broadcasts it.
use std::{io::Read, process::Stdio, sync::{mpsc, Mutex}, time::{Duration, SystemTime, UNIX_EPOCH}};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use crate::runtime;

pub const CHANNEL: &str = "battery://update";
const INTERVAL: Duration = Duration::from_secs(60);
const READ_TIMEOUT: Duration = Duration::from_secs(30);

pub struct Battery { latest: Mutex<Value>, wake: Mutex<mpsc::Sender<()>> }

pub fn setup(app: &AppHandle) {
    let (wake, woken) = mpsc::channel();
    app.manage(Battery { latest: Mutex::new(json!({"pending": true})), wake: Mutex::new(wake) });
    let app = app.clone();
    let _ = std::thread::Builder::new().name("battery poller".into()).spawn(move || loop {
        let reading = match read(&app) {
            Ok(devices) => json!({"devices": devices, "at": now()}),
            Err(error) => json!({"error": error, "at": now()}),
        };
        *app.state::<Battery>().latest.lock().unwrap() = reading.clone();
        let _ = app.emit(CHANNEL, reading);
        // Sleep until the next interval, or until someone asks for a fresh read; drain extra wake-ups.
        if woken.recv_timeout(INTERVAL).is_err_and(|e| e == mpsc::RecvTimeoutError::Disconnected) { break; }
        while woken.try_recv().is_ok() {}
    });
}

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

fn read(app: &AppHandle) -> Result<Value, String> {
    let exe = runtime::bundled(app, "batteryhub-json.exe").ok_or("电量组件未安装（运行 npm run prepare:battery）。")?;
    let mut child = runtime::hidden(exe).stdin(Stdio::null()).stdout(Stdio::piped()).spawn().map_err(|_| "电量组件无法启动。".to_string())?;
    let mut stdout = child.stdout.take().ok_or("电量组件输出不可用。")?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || { let mut buffer = Vec::new(); let _ = stdout.read_to_end(&mut buffer); let _ = send.send(buffer); });
    let output = match receive.recv_timeout(READ_TIMEOUT) {
        Ok(buffer) => { let _ = child.wait(); buffer }
        Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("电量读取超时。".into()); }
    };
    let devices: Value = serde_json::from_slice(&output).map_err(|_| "电量组件返回了无法识别的数据。".to_string())?;
    if devices.is_array() { Ok(devices) } else { Err("电量组件返回了无法识别的数据。".into()) }
}

#[tauri::command]
pub fn battery_snapshot(state: State<'_, Battery>) -> Value { state.latest.lock().unwrap().clone() }

#[tauri::command]
pub fn battery_refresh(state: State<'_, Battery>) { let _ = state.wake.lock().unwrap().send(()); }
