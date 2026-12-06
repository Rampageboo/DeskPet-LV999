// Wireless device batteries. One background poller serves every window: it reads devices with our own reader
// (packages/battery: Bluetooth via Windows, Logitech HID++), keeps the latest result and broadcasts it.
// If the build also bundles BatteryHub (a separate, unmodified GPL-3.0 program), it only fills in devices our
// reader does not cover yet, such as ASUS ROG receivers; without it everything else still works.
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
    let native = lv999_battery::read_all();
    let mut devices: Vec<Value> = native.iter().filter_map(|d| serde_json::to_value(d).ok()).collect();
    if let Some(exe) = runtime::bundled(app, "batteryhub-json.exe") {
        let covered = |d: &Value| {
            let key = d["key"].as_str().unwrap_or("");
            let name = d["name"].as_str().unwrap_or("").to_lowercase();
            key.starts_with("logi:") || key.starts_with("bt:")
                || native.iter().any(|n| { let own = n.name.to_lowercase(); !own.is_empty() && (name.contains(&own) || own.contains(&name)) })
        };
        if let Ok(extra) = read_batteryhub(exe) { devices.extend(extra.into_iter().filter(|d| !covered(d))); }
    }
    Ok(Value::Array(devices))
}

fn read_batteryhub(exe: std::path::PathBuf) -> Result<Vec<Value>, String> {
    let mut child = runtime::hidden(exe).stdin(Stdio::null()).stdout(Stdio::piped()).spawn().map_err(|_| "BatteryHub could not start.".to_string())?;
    let mut stdout = child.stdout.take().ok_or("BatteryHub output unavailable.")?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || { let mut buffer = Vec::new(); let _ = stdout.read_to_end(&mut buffer); let _ = send.send(buffer); });
    let output = match receive.recv_timeout(READ_TIMEOUT) {
        Ok(buffer) => { let _ = child.wait(); buffer }
        Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("BatteryHub timed out.".into()); }
    };
    match serde_json::from_slice(&output) { Ok(Value::Array(list)) => Ok(list), _ => Err("BatteryHub returned unreadable data.".into()) }
}

#[tauri::command]
pub fn battery_snapshot(state: State<'_, Battery>) -> Value { state.latest.lock().unwrap().clone() }

#[tauri::command]
pub fn battery_refresh(state: State<'_, Battery>) { let _ = state.wake.lock().unwrap().send(()); }
