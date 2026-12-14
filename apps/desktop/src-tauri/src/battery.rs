// A single worker owns the device readers. The default mode has no timeout:
// neither startup, window creation nor a hover should talk to a receiver.
use serde_json::{json, Value};
use std::{
    sync::{mpsc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use windows_sys::Win32::{
    System::SystemInformation::GetTickCount,
    UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
};

pub const CHANNEL: &str = "battery://update";
const INTERVAL: Duration = Duration::from_secs(60);
const ACTIVE_WINDOW: Duration = Duration::from_secs(15);

pub struct Battery {
    latest: Mutex<Value>,
    wake: mpsc::SyncSender<()>,
    app: AppHandle,
}

fn idle_for() -> Option<Duration> {
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return None;
    }
    // The Win32 timestamp wraps. A backwards or unknown sample should skip a read.
    Some(Duration::from_millis(unsafe { GetTickCount() }.wrapping_sub(info.dwTime) as u64))
}

fn may_poll(enabled: bool, since_read: Option<Duration>, idle: impl FnOnce() -> Option<Duration>) -> bool {
    enabled && since_read.is_none_or(|d| d >= INTERVAL) && idle().is_some_and(|d| d < ACTIVE_WINDOW)
}

fn wait_for_work(woken: &mpsc::Receiver<()>, automatic: bool) -> bool {
    if automatic {
        !matches!(woken.recv_timeout(INTERVAL), Err(mpsc::RecvTimeoutError::Disconnected))
    } else {
        woken.recv().is_ok()
    }
}

pub fn setup(app: &AppHandle) {
    let (wake, woken) = mpsc::sync_channel(1);
    app.manage(Battery { latest: Mutex::new(json!({"pending": false})), wake, app: app.clone() });
    let worker_app = app.clone();
    let worker = std::thread::Builder::new().name("battery reader".into()).spawn(move || {
        let state = worker_app.state::<Battery>();
        let mut last: Option<Instant> = None;
        loop {
            let automatic = crate::pet::options(&worker_app)["batteryAuto"] == true;
            // Only explicit reads set pending before signaling. A mode change
            // wakes this worker to reconsider its wait, never to force a scan.
            let requested = state.latest.lock().unwrap_or_else(|e| e.into_inner())["pending"] == true;
            if requested
                || (may_poll(automatic, last.map(|at| at.elapsed()), idle_for) && mark_pending(&state))
            {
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
                last = Some(Instant::now());
                publish(&state, reading);
            }
            // Don't drain this channel: a new manual request can race publication.
            if !wait_for_work(&woken, automatic) {
                break;
            }
        }
    });
    if let Err(error) = worker {
        publish(
            &app.state::<Battery>(),
            json!({"pending": false, "error": format!("无法启动设备读取：{error}")}),
        );
    }
}

pub fn schedule_changed(app: &AppHandle) {
    let _ = app.state::<Battery>().wake.try_send(());
}

fn publish(state: &Battery, reading: Value) {
    let mut latest = state.latest.lock().unwrap_or_else(|e| e.into_inner());
    *latest = reading.clone();
    // Serialize emissions with state changes so a concurrent refresh cannot deliver old pending state last.
    let _ = state.app.emit(CHANNEL, reading);
}

fn mark_pending(state: &Battery) -> bool {
    let mut latest = state.latest.lock().unwrap_or_else(|e| e.into_inner());
    if latest["pending"].as_bool() == Some(true) {
        return false;
    }
    latest["pending"] = json!(true);
    if let Some(object) = latest.as_object_mut() {
        object.remove("error");
    }
    let reading = latest.clone();
    let _ = state.app.emit(CHANNEL, reading);
    true
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn read() -> Vec<lv999_battery::Device> {
    lv999_battery::read_all()
}

#[tauri::command]
pub fn battery_snapshot(state: State<'_, Battery>) -> Value {
    state.latest.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_mode_and_the_cooldown_do_not_even_sample_input() {
        assert!(!may_poll(false, None, || panic!("manual mode")));
        assert!(!may_poll(true, Some(INTERVAL - Duration::from_secs(1)), || panic!("too early")));
        let (wake, woken) = mpsc::sync_channel(1);
        wake.try_send(()).unwrap();
        assert!(wait_for_work(&woken, false));
        drop(wake);
        assert!(!wait_for_work(&woken, false));
    }
    #[test]
    fn automatic_reads_require_recent_session_input_and_fail_closed() {
        assert!(!may_poll(true, None, || None));
        assert!(!may_poll(true, Some(INTERVAL), || Some(ACTIVE_WINDOW)));
        assert!(!may_poll(true, None, || Some(Duration::from_secs(1200))));
        assert!(may_poll(true, Some(INTERVAL), || Some(Duration::from_secs(2))));
    }
}
