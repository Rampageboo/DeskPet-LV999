//! Compact representation shared by the two native surfaces. Keep coarse levels
//! distinct from percentages, including in the taskbar and in notifications.
use super::canvas::Canvas;
use lv999_battery::{Device, Kind};
use std::collections::HashSet;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Meter {
    key: String,
    pub name: String,
    icon: &'static str,
    level: String,
    kind: Kind,
    percent: Option<i32>,
    rank: i32,
    pub low: bool,
    charging: bool,
    resting: bool,
    active: bool,
    show: bool,
}

impl Meter {
    fn from(d: &Device, warned: &mut HashSet<String>, messages: &mut Vec<String>) -> Self {
        let percent = (0..=100).contains(&d.percent).then_some(d.percent);
        let (label, rank) = match d.level.trim().to_ascii_lowercase().as_str() {
            "critical" => ("极低", 0),
            "low" => ("偏低", 15),
            "good" => ("充足", 70),
            "full" => ("满电", 100),
            _ => ("未知", 101),
        };
        let active = d.connected && !d.asleep;
        let charging = d.charging || d.full;
        let low = active && !charging && percent.unwrap_or(rank) <= 15;
        let level = percent.map(|p| format!("{p}%")).unwrap_or_else(|| label.to_string());
        if low && warned.insert(d.key.clone()) {
            messages.push(format!("{} 电量低（{}）", d.name, level));
        }
        if active && (charging || percent.map_or(matches!(rank, 70 | 100), |p| p > 20)) {
            warned.remove(&d.key);
        }
        let icon = match d.kind {
            Kind::Mouse => "🖱",
            Kind::Keyboard => "⌨",
            Kind::Headset => "🎧",
            Kind::Gamepad => "🎮",
            Kind::Phone => "📱",
            Kind::Other => "🔋",
        };
        Self {
            key: d.key.clone(),
            kind: d.kind,
            name: d.name.clone(),
            icon,
            level,
            percent,
            rank: percent.unwrap_or(rank),
            low,
            charging,
            resting: d.asleep,
            active,
            show: d.connected && (percent.is_some() || rank <= 100),
        }
    }

    pub fn tray_level(&self) -> String {
        let kind = match self.kind {
            Kind::Mouse => "鼠标",
            Kind::Keyboard => "键盘",
            Kind::Headset => "耳机",
            Kind::Gamepad => "手柄",
            Kind::Phone => "手机",
            Kind::Other => "设备",
        };
        format!("{kind}  {}", self.level)
    }

    pub fn label(&self) -> String {
        let value = if self.active {
            self.level.as_str()
        } else if self.resting && self.show {
            "休眠"
        } else {
            "未连接"
        };
        format!(
            "{}  {}  {}{}",
            self.icon,
            self.name.replace('&', "&&"),
            value,
            if self.charging && self.active { " ⚡" } else { "" }
        )
    }

    pub fn badge(&self, c: &Canvas, x: i32, y: i32) {
        let ink = if self.low {
            0xffa92d27
        } else if self.charging {
            0xff17693a
        } else {
            0xff302452
        };
        c.pill([x, y + 1, 66, 23], 12, 0x32000000);
        c.pill([x, y, 66, 22], 11, if self.low { 0xffffe3df } else { 0xfaffffff });
        c.text(if self.charging { "⚡" } else { self.icon }, [x + 3, y, 21, 22], 13., ink, true);
        c.text(&self.level, [x + 20, y, 43, 22], 11.5, ink, false);
    }
}

#[derive(Default)]
pub(super) struct Meters {
    pub devices: Vec<Meter>,
    warned: HashSet<String>,
}

const CELL: i32 = 66;

impl Meters {
    pub fn update(&mut self, devices: &[Device]) -> (bool, Vec<String>) {
        let mut warnings = Vec::new();
        let mut next = devices.iter().map(|d| Meter::from(d, &mut self.warned, &mut warnings)).collect::<Vec<_>>();
        next.sort_by_key(|d| (!d.low, !d.active, d.charging, d.rank));
        let changed = self.devices != next;
        self.devices = next;
        (changed, warnings)
    }

    pub fn weakest(&self) -> Option<&Meter> {
        self.devices.iter().find(|d| d.active && d.show)
    }
    pub fn width(&self) -> i32 {
        self.devices.iter().filter(|d| d.show).count().min(60) as i32 * CELL
    }

    pub fn draw(&self, c: &Canvas, light: bool) {
        for (i, d) in self.devices.iter().filter(|d| d.show).take(60).enumerate() {
            let x = i as i32 * CELL;
            let y = c.height / 2;
            let ink = match (d.low, light, d.resting) {
                (true, true, _) => 0xffb42320,
                (true, false, _) => 0xffff7369,
                (_, true, true) => 0x99000000,
                (_, false, true) => 0x99ffffff,
                (_, true, false) => 0xff181818,
                _ => 0xfffafafa,
            };
            // A nearly transparent backing keeps the gaps between glyphs clickable.
            c.pill([x, y - 17, CELL, 34], 4, 0x01000000);
            c.text(d.icon, [x + 2, y - 14, 23, 28], 15., ink, true);
            c.text(&d.level, [x + 22, y - 15, 43, 20], 12., ink, false);
            if let Some(percent) = d.percent {
                c.pill([x + 27, y + 7, 33, 4], 2, if light { 0x30000000 } else { 0x40ffffff });
                c.pill(
                    [x + 27, y + 7, (33 * percent + 50) / 100, 4],
                    2,
                    if d.charging { 0xff3fb950 } else { ink },
                );
            } else {
                c.text("等级", [x + 22, y + 4, 43, 14], 9., ink, false);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn mouse(p: i32) -> Device {
        Device {
            key: "mouse".into(),
            name: "Test".into(),
            kind: Kind::Mouse,
            via: String::new(),
            detail: String::new(),
            percent: p,
            level: String::new(),
            charging: false,
            full: false,
            asleep: false,
            connected: true,
        }
    }
    #[test]
    fn a_sleeping_or_missing_device_cannot_rearm_a_warning() {
        let mut m = Meters::default();
        assert_eq!(m.update(&[mouse(15)]).1.len(), 1);
        assert!(!m.update(&[mouse(15)]).0);
        m.update(&[Device { asleep: true, ..mouse(80) }]);
        assert!(m.weakest().is_none());
        m.update(&[]);
        assert!(m.update(&[mouse(14)]).1.is_empty());
        m.update(&[mouse(21)]);
        assert_eq!(m.update(&[mouse(10)]).1.len(), 1);
    }
    #[test]
    fn no_fake_percentages_in_native_surfaces() {
        let mut m = Meters::default();
        m.update(&[mouse(-1)]);
        assert_eq!(m.width(), 0);
        m.update(&[Device { level: "critical".into(), ..mouse(-1) }]);
        let d = m.weakest().unwrap();
        assert!(d.low && d.label().contains("极低") && !d.label().contains('%'));
    }
}
