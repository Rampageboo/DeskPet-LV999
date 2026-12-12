//! ASUS ROG wireless mice through a ROG receiver (e.g. ROG OMNI RECEIVER, 0B05:1ACE).
//!
//! There is no public documentation; the messages below come only from our own USB capture of the vendor's app
//! talking to a Harpe Ace through the OMNI receiver. Every message is a 64-byte output report whose first byte is the
//! report ID (each ID lives on its own vendor collection), answered by a 64-byte input report echoing the first three bytes:
//! - `01 a0 00 00` (receiver) → `[3]` = 1 when a device is paired, `[5..7]` = its product ID, little-endian;
//! - `03 12 07 00` (paired device) → `[5]` = battery percent, `[8..10]` = cell voltage in mV, little-endian.
//!
//! Not yet seen: what the replies look like while the mouse charges, sleeps or is switched off. A device that stops
//! answering keeps its last reading for a while, marked asleep, the same as Logitech devices.
use std::{collections::HashMap, sync::Mutex, time::{Duration, Instant}};
use hidapi::{HidApi, HidDevice};
use crate::{interface_of, kind_from_name, Device, Kind};

const VENDOR: u16 = 0x0B05;
const REPORT: usize = 64;
const RECEIVER_INFO: [u8; 4] = [0x01, 0xA0, 0x00, 0x00];
const BATTERY: [u8; 4] = [0x03, 0x12, 0x07, 0x00];
const REPLY_TIMEOUT: Duration = Duration::from_millis(400);
const GRACE: Duration = Duration::from_secs(30 * 60);

/// Product names for device IDs we have seen; others get a generic name.
const NAMES: &[(u16, &str)] = &[(0x1A94, "ROG Harpe Ace Aim Lab Edition")];

static LAST: Mutex<Option<HashMap<String, (Device, Instant)>>> = Mutex::new(None);

pub fn read() -> Vec<Device> {
    let Ok(api) = HidApi::new() else { return Vec::new() };
    // Windows opens each vendor collection separately, and each carries one report ID: group them per receiver
    // interface and send each request to whichever collection accepts it.
    let mut receivers: HashMap<String, Vec<HidDevice>> = HashMap::new();
    for info in api.device_list().filter(|d| d.vendor_id() == VENDOR && d.usage_page() >= 0xFF00) {
        let Ok(handle) = info.open_device(&api) else { continue };
        receivers.entry(interface_of(&info.path().to_string_lossy().to_lowercase())).or_default().push(handle);
    }
    let mut found = Vec::new();
    for (receiver, handles) in &receivers {
        let ask = |head| handles.iter().find_map(|handle| call(handle, head));
        let Some(paired) = ask(RECEIVER_INFO) else { continue };
        if paired[3] == 0 { continue; }
        let product = u16::from_le_bytes([paired[5], paired[6]]);
        if let Some(device) = ask(BATTERY).and_then(|reply| parse_battery(&reply, product, receiver)) { found.push(device); }
    }
    let mut guard = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let last = guard.get_or_insert_with(HashMap::new);
    for device in &found { last.insert(device.key.clone(), (device.clone(), Instant::now())); }
    last.retain(|_, (_, at)| at.elapsed() < GRACE);
    for (key, (device, _)) in last.iter() {
        if !found.iter().any(|d| &d.key == key) { found.push(Device { asleep: true, ..device.clone() }); }
    }
    found
}

/// Send one request and wait for the reply that echoes its first three bytes.
fn call(handle: &HidDevice, head: [u8; 4]) -> Option<[u8; REPORT]> {
    let mut request = [0u8; REPORT];
    request[..4].copy_from_slice(&head);
    let mut reply = [0u8; REPORT];
    for _ in 0..64 {
        if handle.read_timeout(&mut reply, 0).ok()? == 0 { break; }
    }
    handle.write(&request).ok()?;
    let deadline = Instant::now() + REPLY_TIMEOUT;
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        let n = handle.read_timeout(&mut reply, left.as_millis() as i32).ok()?;
        if n == 0 { return None; }
        if n >= 10 && reply[..3] == head[..3] { return Some(reply); }
    }
    None
}

fn parse_battery(reply: &[u8], product: u16, receiver: &str) -> Option<Device> {
    if reply.len() < 10 || reply[..3] != BATTERY[..3] { return None; }
    let percent = reply[5];
    if percent > 100 { return None; }
    let millivolts = u16::from_le_bytes([reply[8], reply[9]]);
    let name = NAMES.iter().find(|(id, _)| *id == product).map(|(_, n)| n.to_string())
        .unwrap_or_else(|| format!("ROG device {product:04X}"));
    let kind = match kind_from_name(&name) { Kind::Other => Kind::Mouse, kind => kind };
    Some(Device {
        // Two receivers can carry the same model; product ID alone is not a device identity.
        key: format!("rog:{receiver}:{product:04x}"), name, via: "ROG receiver".into(), kind,
        percent: percent as i32, level: String::new(),
        detail: if millivolts > 0 { format!("{millivolts} mV") } else { String::new() },
        charging: false, full: percent >= 100, asleep: false, connected: true,
    })
}

#[cfg(test)]
mod tests {
    use super::parse_battery;
    #[test]
    fn reads_the_captured_battery_reply() {
        let mut reply = [0u8; 64];
        reply[..10].copy_from_slice(&[0x03, 0x12, 0x07, 0x00, 0x00, 0x32, 0x02, 0x14, 0xE3, 0x0E]);
        let device = parse_battery(&reply, 0x1A94, "receiver-a").unwrap();
        assert_eq!((device.percent, device.key.as_str(), device.detail.as_str()), (50, "rog:receiver-a:1a94", "3811 mV"));
        assert_ne!(device.key, parse_battery(&reply, 0x1A94, "receiver-b").unwrap().key);
        assert!(parse_battery(&reply[..9], 0x1A94, "receiver-a").is_none());
        reply[0] = 1;
        assert!(parse_battery(&reply, 0x1A94, "receiver-a").is_none());
        reply[0] = 3;
        reply[5] = 0xFF;
        assert!(parse_battery(&reply, 0x1A94, "receiver-a").is_none());
    }
}
