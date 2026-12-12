// Wireless device batteries. One background poller serves every window: it reads devices with our own reader
// (packages/battery: Bluetooth via Windows, Logitech HID++, ASUS ROG receivers), keeps the latest result and
// broadcasts it.
use std::{sync::{mpsc, Mutex}, time::{Duration, SystemTime, UNIX_EPOCH}};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

pub const CHANNEL: &str = "battery://update";
const INTERVAL: Duration = Duration::from_secs(60);

pub struct Battery { latest: Mutex<Value>, wake: mpsc::SyncSender<()>, app: AppHandle }

pub fn setup(app: &AppHandle) {
    let (wake, woken) = mpsc::sync_channel(1);
    app.manage(Battery { latest: Mutex::new(json!({"pending": true})), wake, app: app.clone() });
    let worker_app = app.clone();
    let worker = std::thread::Builder::new().name("battery poller".into()).spawn(move || loop {
        let state = worker_app.state::<Battery>();
        mark_pending(&state);
        // A driver/reader failure must not strand every window in "reading" forever.
        let reading = match std::panic::catch_unwind(read) {
            Ok(devices) => {
                crate::native::batteries(&worker_app, &devices);
                json!({"devices": devices, "at": now(), "pending": false})
            }
            Err(_) => {
                let mut previous = state.latest.lock().unwrap_or_else(|e| e.into_inner()).clone();
                previous["error"] = json!("设备读取失败，请重试。");
                previous["pending"] = json!(false);
                previous
            }
        };
        publish(&state, reading);
        // Sleep until the next interval, or until someone asks for a fresh read; drain extra wake-ups.
        if woken.recv_timeout(INTERVAL).is_err_and(|e| e == mpsc::RecvTimeoutError::Disconnected) { break; }
        while woken.try_recv().is_ok() {}
    });
    if let Err(error) = worker {
        publish(&app.state::<Battery>(), json!({"pending": false, "error": format!("无法启动设备读取：{error}")}));
    }
}

fn publish(state: &Battery, reading: Value) {
    let mut latest = state.latest.lock().unwrap_or_else(|e| e.into_inner());
    *latest = reading.clone();
    // Serialize emissions with state changes so a concurrent refresh cannot deliver old pending state last.
    let _ = state.app.emit(CHANNEL, reading);
}

fn mark_pending(state: &Battery) -> bool {
    let mut latest = state.latest.lock().unwrap_or_else(|e| e.into_inner());
    if latest["pending"].as_bool() == Some(true) { return false; }
    latest["pending"] = json!(true);
    if let Some(object) = latest.as_object_mut() { object.remove("error"); }
    let reading = latest.clone();
    let _ = state.app.emit(CHANNEL, reading);
    true
}

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

fn read() -> Vec<lv999_battery::Device> { lv999_battery::read_all() }

#[tauri::command]
pub fn battery_snapshot(state: State<'_, Battery>) -> Value { state.latest.lock().unwrap_or_else(|e| e.into_inner()).clone() }

#[tauri::command]
pub fn battery_refresh(state: State<'_, Battery>) {
    request(&state);
}

pub fn request(state: &Battery) {
    if mark_pending(&state) {
        if let Err(mpsc::TrySendError::Disconnected(_)) = state.wake.try_send(()) {
            let mut reading = state.latest.lock().unwrap_or_else(|e| e.into_inner()).clone();
            reading["pending"] = json!(false);
            reading["error"] = json!("设备读取线程已停止，请重启应用。");
            publish(&state, reading);
        }
    }
}
