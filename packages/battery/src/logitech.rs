//! Logitech devices over HID++ 2.0, through a receiver (Unifying, LIGHTSPEED, Bolt) or a direct USB connection.
//!
//! Message layout and features follow Logitech's published HID++ 2.0 documentation:
//! - long report `0x11`: [report, device index, feature index, function << 4 | software id, 16 parameter bytes];
//! - feature index 0 is Root: function 0 looks up a feature's index, function 1 pings (and returns the protocol);
//! - 0x0003 Device Information (unit ID), 0x0005 Device Name and Type,
//!   0x1004 Unified Battery, 0x1000 Battery Level Status, 0x1001 Battery Voltage.
//!
//! Errors come back as HID++ 2.0 `[.., 0xFF, feature, function, code]` or, from a receiver, as the HID++ 1.0 short
//! report `[0x10, index, 0x8F, sub id, address, code]`. Paired devices that are off or asleep answer with an error.
use std::{collections::HashMap, sync::Mutex, time::{Duration, Instant}};
use hidapi::{HidApi, HidDevice};
use crate::{interface_of, Device, Kind};

const VENDOR: u16 = 0x046D;
const SHORT: u8 = 0x10;
const LONG: u8 = 0x11;
const SOFTWARE_ID: u8 = 0x0B;
const RECEIVER: u8 = 0xFF;
/// A device that stops answering keeps its last reading this long, marked asleep.
const GRACE: Duration = Duration::from_secs(30 * 60);
const REPLY_TIMEOUT: Duration = Duration::from_millis(600);

const DEVICE_INFO: u16 = 0x0003;
const DEVICE_NAME: u16 = 0x0005;
const UNIFIED_BATTERY: u16 = 0x1004;
const BATTERY_STATUS: u16 = 0x1000;
const BATTERY_VOLTAGE: u16 = 0x1001;

/// What does not change while a device stays paired, so it is asked once.
#[derive(Clone)]
struct Known { key: String, name: String, kind: Kind, battery: Option<(u16, u8)> }

struct Memory { known: HashMap<String, Known>, last: HashMap<String, (Device, Instant)> }
static MEMORY: Mutex<Option<Memory>> = Mutex::new(None);

pub fn read() -> Vec<Device> {
    let Ok(api) = HidApi::new() else { return Vec::new() };
    let mut guard = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    let memory = guard.get_or_insert_with(|| Memory { known: HashMap::new(), last: HashMap::new() });
    let mut found = Vec::new();
    for channel in channels(&api) {
        // A direct connection answers at index 0xFF with protocol 2+; a receiver does not, and its devices sit at 1..=6.
        let direct = channel.ping(RECEIVER).is_some_and(|major| major >= 2);
        let (indexes, via): (Vec<u8>, &str) = if direct { (vec![RECEIVER], "Logitech USB") } else { ((1..=6).collect(), "Logitech receiver") };
        for index in indexes {
            let slot = format!("{}#{index}", channel.id);
            if channel.ping(index).is_none() { continue; }
            let known = match memory.known.get(&slot) {
                Some(known) => known.clone(),
                None => {
                    let k = channel.describe(index);
                    // Discovery can time out while a device wakes. Retry next poll instead of caching "unsupported" forever.
                    if k.battery.is_some() { memory.known.insert(slot.clone(), k.clone()); }
                    k
                }
            };
            if let Some(device) = known.battery.and_then(|battery| channel.battery(index, battery, &known, via)) {
                memory.last.insert(device.key.clone(), (device.clone(), Instant::now()));
                found.push(device);
            }
        }
    }
    // Devices that went quiet (a keyboard sleeping) keep their last reading for a while.
    memory.last.retain(|_, (_, at)| at.elapsed() < GRACE);
    for (key, (device, _)) in &memory.last {
        if !found.iter().any(|d| &d.key == key) { found.push(Device { asleep: true, ..device.clone() }); }
    }
    found
}

/// One HID++ endpoint: the long-report collection to talk on, plus the short one where receivers report errors.
struct Channel { id: String, long: HidDevice, short: Option<HidDevice> }

/// Logitech vendor collections, grouped per physical interface (Windows exposes each collection separately).
fn channels(api: &HidApi) -> Vec<Channel> {
    let mut groups: HashMap<String, (Option<HidDevice>, Option<HidDevice>)> = HashMap::new();
    for info in api.device_list().filter(|d| d.vendor_id() == VENDOR && d.usage_page() == 0xFF00 && matches!(d.usage(), 1 | 2)) {
        let path = info.path().to_string_lossy().to_lowercase();
        let Ok(device) = info.open_device(api) else { continue };
        let entry = groups.entry(interface_of(&path)).or_default();
        if info.usage() == 2 { entry.0 = Some(device) } else { entry.1 = Some(device) }
    }
    groups.into_iter().filter_map(|(id, (long, short))| Some(Channel { id, long: long?, short })).collect()
}

impl Channel {
    /// Send a request and wait for its answer; `None` on an error reply or timeout.
    fn call(&self, index: u8, feature: u8, function: u8, params: &[u8]) -> Option<[u8; 16]> {
        let tag = function << 4 | SOFTWARE_ID;
        let mut request = [0u8; 20];
        request[..4].copy_from_slice(&[LONG, index, feature, tag]);
        request[4..4 + params.len().min(16)].copy_from_slice(&params[..params.len().min(16)]);
        // Drop stale input (notifications, answers meant for other software) before asking.
        let mut buffer = [0u8; 64];
        for input in [Some(&self.long), self.short.as_ref()].into_iter().flatten() {
            for _ in 0..64 {
                if !matches!(input.read_timeout(&mut buffer, 0), Ok(n) if n > 0) { break; }
            }
        }
        self.long.write(&request).ok()?;
        let deadline = Instant::now() + REPLY_TIMEOUT;
        while Instant::now() < deadline {
            for (device, wait) in [(Some(&self.long), 15), (self.short.as_ref(), 0)] {
                let Some(device) = device else { continue };
                let Ok(n) = device.read_timeout(&mut buffer, wait) else { continue };
                if n < 7 || buffer[1] != index { continue; }
                match (buffer[0], buffer[2]) {
                    (LONG, f) if f == feature && buffer[3] == tag => {
                        let mut out = [0u8; 16];
                        out[..(n - 4).min(16)].copy_from_slice(&buffer[4..4 + (n - 4).min(16)]);
                        return Some(out);
                    }
                    (LONG | SHORT, 0xFF) if buffer[3] == feature && buffer[4] == tag => return None, // HID++ 2.0 error
                    (SHORT, 0x8F) if buffer[3] == feature && buffer[4] == tag => return None,       // HID++ 1.0 error
                    _ => {}
                }
            }
        }
        None
    }

    /// Protocol major version if something answers at `index`.
    fn ping(&self, index: u8) -> Option<u8> { self.call(index, 0, 1, &[0, 0, 0x5A]).map(|r| r[0]) }

    fn feature(&self, index: u8, id: u16) -> Option<u8> {
        self.call(index, 0, 0, &id.to_be_bytes()).map(|r| r[0]).filter(|&i| i != 0)
    }

    fn describe(&self, index: u8) -> Known {
        let unit = self.feature(index, DEVICE_INFO).and_then(|f| self.call(index, f, 0, &[]))
            .map(|r| r[1..5].iter().map(|b| format!("{b:02X}")).collect::<String>())
            .filter(|u| u != "00000000");
        let (name, kind) = self.feature(index, DEVICE_NAME).map(|f| (self.name(index, f), self.kind(index, f)))
            .unwrap_or_else(|| (format!("Logitech device {index}"), Kind::Other));
        let key = unit.map(|u| format!("logi:unit:{u}")).unwrap_or_else(|| format!("logi:{}#{index}", self.id));
        let battery = [UNIFIED_BATTERY, BATTERY_STATUS, BATTERY_VOLTAGE].into_iter()
            .find_map(|id| self.feature(index, id).map(|f| (id, f)));
        let name = if name.is_empty() { format!("Logitech device {index}") } else { name };
        Known { key, name, kind, battery }
    }

    fn name(&self, index: u8, feature: u8) -> String {
        let length = self.call(index, feature, 0, &[]).map_or(0, |r| r[0] as usize);
        let mut bytes = Vec::new();
        while bytes.len() < length {
            let Some(chunk) = self.call(index, feature, 1, &[bytes.len() as u8]) else { break };
            let take = (length - bytes.len()).min(16);
            if chunk[..take].iter().all(|&b| b == 0) { break; }
            bytes.extend_from_slice(&chunk[..take]);
        }
        String::from_utf8_lossy(&bytes).trim_end_matches('\0').trim().to_string()
    }

    fn kind(&self, index: u8, feature: u8) -> Kind {
        match self.call(index, feature, 2, &[]).map(|r| r[0]) {
            Some(0 | 2) => Kind::Keyboard,
            Some(3..=5) => Kind::Mouse,
            Some(8) => Kind::Headset,
            Some(11 | 12) => Kind::Gamepad,
            _ => Kind::Other,
        }
    }

    fn battery(&self, index: u8, (id, feature): (u16, u8), known: &Known, via: &str) -> Option<Device> {
        let mut device = Device {
            key: known.key.clone(), name: known.name.clone(), via: via.into(), kind: known.kind, percent: -1,
            level: String::new(), detail: String::new(), charging: false, full: false, asleep: false, connected: true,
        };
        match id {
            UNIFIED_BATTERY => {
                let capabilities = self.call(index, feature, 0, &[]);
                let status = self.call(index, feature, 1, &[])?;
                let has_percent = capabilities.is_some_and(|c| c[1] & 0x02 != 0);
                if has_percent && status[0] <= 100 { device.percent = status[0] as i32; }
                device.level = level_name(status[1]).into();
                device.charging = matches!(status[2], 1 | 2);
                device.full = status[2] == 3 || status[1] & 0x08 != 0 && device.charging;
            }
            BATTERY_STATUS => {
                let status = self.call(index, feature, 0, &[])?;
                if (1..=100).contains(&status[0]) { device.percent = status[0] as i32; }
                device.charging = matches!(status[2], 1 | 2 | 4);
                device.full = status[2] == 3;
            }
            _ => {
                let status = self.call(index, feature, 0, &[])?;
                let millivolts = u16::from_be_bytes([status[0], status[1]]);
                device.percent = percent_from_millivolts(millivolts);
                device.charging = status[2] & 0x80 != 0;
                device.detail = format!("{millivolts} mV（按电压估算）");
            }
        }
        Some(device)
    }
}

fn level_name(bits: u8) -> &'static str {
    if bits & 0x08 != 0 { "full" } else if bits & 0x04 != 0 { "good" } else if bits & 0x02 != 0 { "low" } else if bits & 0x01 != 0 { "critical" } else { "" }
}

/// Approximate state of charge of a single lithium cell at rest, interpolated between rounded points of a typical
/// discharge curve. Devices without a percentage report only voltage, so this is an estimate.
fn percent_from_millivolts(mv: u16) -> i32 {
    const CURVE: [(u16, i32); 9] = [(4150, 100), (4050, 90), (3950, 78), (3850, 62), (3780, 48), (3720, 35), (3670, 22), (3600, 10), (3450, 0)];
    if mv == 0 { return -1; }
    if mv >= CURVE[0].0 { return 100; }
    for pair in CURVE.windows(2) {
        let ((high_mv, high), (low_mv, low)) = (pair[0], pair[1]);
        if mv >= low_mv {
            return low + (high - low) * (mv - low_mv) as i32 / (high_mv - low_mv) as i32;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn groups_collections_of_one_interface() {
        let a = interface_of(r"\\?\hid#vid_046d&pid_c53d&mi_02&col01#8&2681849&1&0000#{hid-class}");
        let b = interface_of(r"\\?\hid#vid_046d&pid_c53d&mi_02&col02#8&2681849&1&0001#{hid-class}");
        assert_eq!(a, b);
        assert_eq!(a, "vid_046d&pid_c53d&mi_02#8&2681849&1");
    }
    #[test]
    fn estimates_charge_from_voltage() {
        assert_eq!(percent_from_millivolts(4200), 100);
        assert_eq!(percent_from_millivolts(4050), 90);
        assert_eq!(percent_from_millivolts(3815), 55);
        assert_eq!(percent_from_millivolts(3400), 0);
        assert_eq!(percent_from_millivolts(0), -1);
    }
}
