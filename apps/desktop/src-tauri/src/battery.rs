// Wireless device batteries. One background poller serves every window: it reads devices with our own reader
// (packages/battery: Bluetooth via Windows, Logitech HID++, ASUS ROG receivers), keeps the latest result and
// broadcasts it.
use std::{sync::{mpsc, Mutex}, time::{Duration, SystemTime, UNIX_EPOCH}};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

pub const CHANNEL: &str = "battery://update";
const INTERVAL: Duration = Duration::from_secs(60);

pub struct Battery { latest: Mutex<Value>, wake: Mutex<mpsc::Sender<()>> }

pub fn setup(app: &AppHandle) {
    let (wake, woken) = mpsc::channel();
    app.manage(Battery { latest: Mutex::new(json!({"pending": true})), wake: Mutex::new(wake) });
    let app = app.clone();
    let _ = std::thread::Builder::new().name("battery poller".into()).spawn(move || loop {
        let reading = json!({"devices": read(), "at": now()});
        *app.state::<Battery>().latest.lock().unwrap() = reading.clone();
        let _ = app.emit(CHANNEL, reading);
        // Sleep until the next interval, or until someone asks for a fresh read; drain extra wake-ups.
        if woken.recv_timeout(INTERVAL).is_err_and(|e| e == mpsc::RecvTimeoutError::Disconnected) { break; }
        while woken.try_recv().is_ok() {}
    });
}

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

fn read() -> Value {
    Value::Array(lv999_battery::read_all().iter().filter_map(|d| serde_json::to_value(d).ok()).collect())
}

#[tauri::command]
pub fn battery_snapshot(state: State<'_, Battery>) -> Value { state.latest.lock().unwrap().clone() }

#[tauri::command]
pub fn battery_refresh(state: State<'_, Battery>) { let _ = state.wake.lock().unwrap().send(()); }
