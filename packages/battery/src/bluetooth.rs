//! Bluetooth devices (Low Energy and classic) whose battery Windows already reads.
//!
//! Windows stores the level it last received on the device node as
//! `{104EA319-6EE2-4701-BD47-8DDBF425BBE5},2` (a byte, 0..100); the value stays after the device disconnects, so
//! whether it is current comes from `BluetoothLEDevice` / `BluetoothDevice.ConnectionStatus`, looked up by address.
//! (Enumerating every paired endpoint instead takes tens of seconds while Windows waits on discovery.)
use std::collections::HashMap;
use windows::{Devices::Bluetooth::{BluetoothConnectionStatus, BluetoothDevice, BluetoothLEDevice},
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED}};
use windows_sys::{core::GUID, Win32::Devices::{DeviceAndDriverInstallation::*, Properties::*}, Win32::Foundation::{DEVPROPKEY, INVALID_HANDLE_VALUE}};
use crate::{kind_from_name, Device};

const BATTERY: DEVPROPKEY = DEVPROPKEY { fmtid: GUID::from_u128(0x104EA319_6EE2_4701_BD47_8DDBF425BBE5), pid: 2 };

pub fn read() -> Vec<Device> {
    // Already initialised (in either mode) is fine for these calls.
    let _apartment = Apartment(unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok());
    let mut seen: HashMap<String, (bool, String, u8)> = HashMap::new();
    for (enumerator, low_energy) in [("BTHLE", true), ("BTHENUM", false)] {
        for (instance, name, percent) in nodes_with_battery(enumerator) {
            let Some(address) = address_of(&instance) else { continue };
            seen.entry(address).or_insert((low_energy, name, percent));
        }
    }
    seen.into_iter().map(|(address, (low_energy, node_name, percent))| {
        let primary = status(&address, low_energy);
        // A dual-mode peripheral may expose both nodes while only its other transport is connected.
        let (connected, live_name) = if primary.as_ref().is_some_and(|(connected, _)| *connected) { primary }
            else { status(&address, !low_energy).filter(|(connected, _)| *connected).or(primary) }.unwrap_or((false, None));
        let name = live_name.filter(|n| !n.is_empty()).unwrap_or(node_name);
        Device {
            key: format!("bt:{address}"), kind: kind_from_name(&name), name, via: "Bluetooth".into(),
            percent: percent as i32, level: String::new(), detail: String::new(),
            charging: false, full: percent >= 100, asleep: false, connected,
        }
    }).collect()
}

// Every successful RoInitialize (including S_FALSE) needs a matching uninitialize on this thread.
struct Apartment(bool);
impl Drop for Apartment { fn drop(&mut self) { if self.0 { unsafe { RoUninitialize(); } } } }

/// The last run of exactly twelve hex digits in a Bluetooth device instance ID is the device address.
fn address_of(instance: &str) -> Option<String> {
    instance.split(['\\', '&', '_']).rev()
        .map(|part| part.strip_prefix("DEV").unwrap_or(part))
        .find(|part| part.len() == 12 && part.chars().all(|c| c.is_ascii_hexdigit()))
        .map(|part| part.to_ascii_lowercase())
}

/// Whether the paired device at `address` is connected now, and its current name.
fn status(address: &str, low_energy: bool) -> Option<(bool, Option<String>)> {
    let raw = u64::from_str_radix(address, 16).ok()?;
    if low_energy {
        let device = BluetoothLEDevice::FromBluetoothAddressAsync(raw).ok()?.join().ok()?;
        let result = device.ConnectionStatus().ok().map(|state| (state == BluetoothConnectionStatus::Connected, device.Name().ok().map(|n| n.to_string())));
        let _ = device.Close();
        result
    } else {
        let device = BluetoothDevice::FromBluetoothAddressAsync(raw).ok()?.join().ok()?;
        let result = device.ConnectionStatus().ok().map(|state| (state == BluetoothConnectionStatus::Connected, device.Name().ok().map(|n| n.to_string())));
        let _ = device.Close();
        result
    }
}

/// Present device nodes under `enumerator` that carry a battery level: (instance ID, name, percent).
fn nodes_with_battery(enumerator: &str) -> Vec<(String, String, u8)> {
    let mut out = Vec::new();
    let wide: Vec<u16> = enumerator.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let set = SetupDiGetClassDevsW(std::ptr::null(), wide.as_ptr(), std::ptr::null_mut(), DIGCF_ALLCLASSES | DIGCF_PRESENT);
        if set == 0 || set == INVALID_HANDLE_VALUE as HDEVINFO { return out; }
        let mut index = 0;
        loop {
            let mut info: SP_DEVINFO_DATA = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<SP_DEVINFO_DATA>() as u32;
            if SetupDiEnumDeviceInfo(set, index, &mut info) == 0 { break; }
            index += 1;
            let Some(percent) = property(set, &info, &BATTERY).and_then(|b| b.first().copied()) else { continue };
            if percent > 100 { continue; }
            let name = property(set, &info, &DEVPKEY_Device_FriendlyName).or_else(|| property(set, &info, &DEVPKEY_NAME))
                .map(|b| utf16(&b)).unwrap_or_default();
            let mut id = [0u16; 512];
            let mut size = 0;
            if SetupDiGetDeviceInstanceIdW(set, &info, id.as_mut_ptr(), id.len() as u32, &mut size) == 0 { continue; }
            out.push((utf16_units(&id), name, percent));
        }
        SetupDiDestroyDeviceInfoList(set);
    }
    out
}

unsafe fn property(set: HDEVINFO, info: &SP_DEVINFO_DATA, key: &DEVPROPKEY) -> Option<Vec<u8>> {
    let mut kind = 0;
    let mut size = 0;
    SetupDiGetDevicePropertyW(set, info, key, &mut kind, std::ptr::null_mut(), 0, &mut size, 0);
    if size == 0 { return None; }
    let mut buffer = vec![0u8; size as usize];
    (SetupDiGetDevicePropertyW(set, info, key, &mut kind, buffer.as_mut_ptr(), size, &mut size, 0) != 0).then_some(buffer)
}

fn utf16(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    utf16_units(&units)
}

fn utf16_units(units: &[u16]) -> String {
    let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
    String::from_utf16_lossy(&units[..end])
}

#[cfg(test)]
mod tests {
    use super::address_of;
    #[test]
    fn finds_the_address_in_instance_ids() {
        assert_eq!(address_of(r"BTHLE\DEV_3CFA062B0B02\9&1C053637&0&3CFA062B0B02").as_deref(), Some("3cfa062b0b02"));
        assert_eq!(address_of(r"BTHENUM\{hands-free}_LOCALMFG&0002\7&2B2C0E&0&A0B1C2D3E4F5_C00000000").as_deref(), Some("a0b1c2d3e4f5"));
        assert_eq!(address_of(r"USB\VID_046D&PID_C53D\6&11965FD4&0&2"), None);
    }
}
