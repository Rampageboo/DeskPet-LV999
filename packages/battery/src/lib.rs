//! Wireless device battery levels on Windows.
//!
//! Written from public documentation only (Microsoft device-property and Windows.Devices.Bluetooth docs,
//! Logitech's published HID++ 2.0 feature descriptions), plus our own USB captures where nothing is published (ASUS ROG).
//! Each source is one module; add a module and register it
//! in [`read_all`] to support another family of devices.
#![cfg(windows)]

mod bluetooth;
mod logitech;
mod rog;

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Mouse, Headset, Keyboard, Gamepad, Phone, Other }

/// One device, in the shape the desktop UI reads.
#[derive(Debug, Clone, Serialize)]
pub struct Device {
    /// Stable across restarts: used to remember low-battery warnings.
    pub key: String,
    pub name: String,
    /// How it is connected, e.g. "Bluetooth" or "Logitech receiver".
    pub via: String,
    pub kind: Kind,
    /// 0..=100, or -1 when the device reports only a coarse level (see `level`).
    pub percent: i32,
    /// Coarse level when no percentage is available: "full", "good", "low", "critical".
    pub level: String,
    pub detail: String,
    pub charging: bool,
    pub full: bool,
    pub asleep: bool,
    pub connected: bool,
}

/// Read every source. A source that fails is skipped; the others still report.
pub fn read_all() -> Vec<Device> {
    let mut devices = Vec::new();
    devices.extend(logitech::read());
    devices.extend(rog::read());
    devices.extend(bluetooth::read());
    // Enumeration order is unspecified; stable rows keep the taskbar and pet from shuffling on each read.
    devices.sort_by(|a, b| a.key.cmp(&b.key));
    devices.dedup_by(|a, b| a.key == b.key);
    devices
}

/// Best guess from a product name, for sources that do not report a device type.
pub(crate) fn kind_from_name(name: &str) -> Kind {
    let n = name.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    if has(&["controller", "gamepad", "xbox", "dualsense", "dualshock", "joy-con"]) { Kind::Gamepad }
    else if has(&["headset", "headphone", "earbud", "buds", "airpods", "audio", "speaker"]) { Kind::Headset }
    else if has(&["mouse", "trackball", "mx master", "mx anywhere"]) { Kind::Mouse }
    else if has(&["keyboard", "keys"]) { Kind::Keyboard }
    else if has(&["phone", "iphone", "galaxy", "pixel"]) { Kind::Phone }
    else { Kind::Other }
}

/// `\\?\hid#vid_046d&pid_c53d&mi_02&col02#8&2681849&1&0001#{guid}` → `vid_046d&pid_c53d&mi_02#8&2681849&1`.
pub(crate) fn interface_of(path: &str) -> String {
    let parts: Vec<&str> = path.split('#').collect();
    let hardware = parts.get(1).map(|p| p.split("&col").next().unwrap_or(p)).unwrap_or(path);
    let instance = parts.get(2).map(|p| p.rsplit_once('&').map_or(*p, |(head, _)| head)).unwrap_or("");
    format!("{hardware}#{instance}")
}
