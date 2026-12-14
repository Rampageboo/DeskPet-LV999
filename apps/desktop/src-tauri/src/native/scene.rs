//! Idle poses are sparse and the sleeping pose has no animation timer. Use
//! one next-deadline timer instead of ticking at the desktop's refresh rate.
use super::{
    animation::{Playback, Timeline},
    canvas::{Canvas, Frame},
    interaction::{draw_mark, Mark, Pointer},
    meters::{Meter, Meters},
};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

static MOTION: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../src/pet/builtin-motion.json")).unwrap());
static LINES: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../src/pet/lines.json")).unwrap());
const SECOND: Duration = Duration::from_secs(1);
pub(super) fn choose(n: usize) -> usize {
    (uuid::Uuid::new_v4().as_u128() % n as u128) as usize
}
fn next_chat(now: Instant) -> Instant {
    now + Duration::from_secs(240 + choose(241) as u64)
}

#[derive(Default)]
struct Poses {
    detail: u32,
    pet: &'static str,
    frames: HashMap<&'static str, Arc<Frame>>,
}
impl Poses {
    fn get(&mut self, pose: &'static str, detail: u32) -> Arc<Frame> {
        if self.detail != detail {
            self.frames.clear();
            self.detail = detail;
        }
        macro_rules! image {
            ($name:literal) => {
                match self.pet {
                    "@fox" => include_bytes!(concat!("../../../../../assets/companion/fox/", $name, ".png"))
                        .as_slice(),
                    "@bunny" => {
                        include_bytes!(concat!("../../../../../assets/companion/bunny/", $name, ".png"))
                            .as_slice()
                    }
                    "@penguin" => {
                        include_bytes!(concat!("../../../../../assets/companion/penguin/", $name, ".png"))
                            .as_slice()
                    }
                    "@frog" => {
                        include_bytes!(concat!("../../../../../assets/companion/frog/", $name, ".png"))
                            .as_slice()
                    }
                    "@panda" => {
                        include_bytes!(concat!("../../../../../assets/companion/panda/", $name, ".png"))
                            .as_slice()
                    }
                    _ => {
                        include_bytes!(concat!("../../../../../assets/companion/", $name, ".png")).as_slice()
                    }
                }
            };
        }
        self.frames
            .entry(pose)
            .or_insert_with(|| {
                let bytes: &[u8] = match pose {
                    "peek" => image!("peek"),
                    "press" => image!("press"),
                    "pop" => image!("pop"),
                    "drowsy" => image!("drowsy"),
                    "nod" => image!("nod"),
                    "held" => image!("held"),
                    "blink" => image!("blink"),
                    "swish" => image!("swish"),
                    "stretch" => image!("stretch"),
                    "happy" => image!("happy"),
                    "snuggle" => image!("snuggle"),
                    "nuzzle" => image!("nuzzle"),
                    "worried" => image!("worried"),
                    "sleep" => image!("sleepy"),
                    _ => image!("idle"),
                };
                Arc::new(
                    Frame::png_at(bytes, crate::look::BUILTIN.1 * detail).expect("built-in companion PNG"),
                )
            })
            .clone()
    }
}

struct Speech {
    text: String,
    expires: Instant,
    important: bool,
}

pub(super) struct Scene {
    pub meters: Meters,
    pub playback: Option<Playback>,
    pub waiting: bool,
    pub pointer: Pointer,
    pub dragging: bool,
    mark: Option<Mark>,
    poses: Poses,
    touched: Instant,
    next_chat: Instant,
    sleeping: bool,
    chatter: bool,
    builtin: Timeline,
    concern_until: Option<Instant>,
    speech: Option<Speech>,
    last_line: String,
}

pub(super) struct Display {
    frame: Arc<Frame>,
    width: i32,
    height: i32,
    lift: i32,
    local: bool,
    mark: Option<(&'static Frame, f32, f32)>,
    badge: Option<Meter>,
    bubble: Option<String>,
    pub ready: bool,
    pub next: Option<Duration>,
}

impl Display {
    pub fn draw(&self, c: &Canvas) {
        c.frame(&self.frame, self.width, self.height, self.lift);
        if let Some(mark) = self.mark {
            draw_mark(c, self.width, self.height, self.local, mark);
        }
        if let Some(d) = &self.badge {
            let right = (c.width + self.width) / 2 + 10;
            d.badge(c, (right - 66).max(2), (c.height - self.height + 13).max(0));
        }
        if let Some(text) = &self.bubble {
            let light = crate::taskbar::taskbar_theme();
            let units = text.chars().map(|ch| if ch.is_ascii() { 8 } else { 14 }).sum::<i32>();
            let w = (units + 38).clamp(98, 226);
            let lines = text.lines().count().max(((units + 199) / 200) as usize).clamp(1, 3) as i32;
            let h = 20 * lines + 14;
            let x = (c.width - w) / 2;
            let y = (c.height - self.height - h - 7).max(2);
            c.pill([x, y + 2, w, h], 14, 0x30000000);
            c.pill([x, y, w, h], 14, if light { 0xfaffffff } else { 0xfc302b43 });
            c.text(text, [x + 8, y, w - 16, h], 13., if light { 0xff2a2440 } else { 0xfff8f6ff }, false);
        }
    }
}

impl Scene {
    pub fn new() -> Self {
        let now = Instant::now();
        Self {
            meters: Meters::default(),
            playback: None,
            waiting: false,
            pointer: Pointer::default(),
            dragging: false,
            mark: None,
            poses: Poses::default(),
            touched: now,
            next_chat: next_chat(now),
            sleeping: false,
            chatter: true,
            builtin: Timeline::new(&MOTION, now),
            concern_until: None,
            speech: None,
            last_line: String::new(),
        }
    }

    pub fn message(&mut self, text: String, seconds: u32) {
        self.speech = Some(Speech { text, expires: Instant::now() + SECOND * seconds, important: true });
    }

    pub fn low_battery(&mut self, text: String) {
        self.message(text, 12);
        self.concern_until = Some(Instant::now() + SECOND * 12);
    }

    fn speak(&mut self, event: &str, seconds: u32) {
        let now = Instant::now();
        if !self.chatter || self.speech.as_ref().is_some_and(|s| s.important && now < s.expires) {
            return;
        }
        let own = self
            .playback
            .as_ref()
            .and_then(|p| p.pack.view["lines"][event].as_array())
            .filter(|v| !v.is_empty());
        let Some(lines) = own.or_else(|| LINES[event].as_array()).filter(|v| !v.is_empty()) else { return };
        let mut i = choose(lines.len());
        if lines.len() > 1 && lines[i] == self.last_line {
            i = (i + 1) % lines.len();
        }
        let text = lines[i].as_str().unwrap_or_default().to_owned();
        self.last_line = text.clone();
        self.speech = Some(Speech { text, expires: now + SECOND * seconds, important: false });
    }

    pub fn select_builtin(&mut self, id: &'static str) {
        if self.poses.pet != id {
            self.poses = Poses { pet: id, ..Default::default() };
            self.concern_until = None;
        }
    }

    pub fn configure(&mut self, options: &Value, changed: bool) {
        self.chatter = options["chat"] == true;
        if !self.chatter && self.speech.as_ref().is_some_and(|s| !s.important) {
            self.speech = None;
        }
        if changed {
            self.pointer = Pointer::default();
            self.mark = None;
            self.dragging = false;
            self.builtin = Timeline::new(&MOTION, Instant::now());
            self.concern_until = None;
            self.touch();
            self.speak("greet", 5);
        }
    }

    pub fn pause(&mut self) {
        self.pointer = Pointer::default();
        self.mark = None;
        self.poses.frames.clear();
        if let Some(player) = &self.playback {
            player.pause();
        }
    }

    pub fn touch(&mut self) {
        self.touched = Instant::now();
        self.next_chat = next_chat(self.touched);
        if self.sleeping {
            self.sleeping = false;
            self.speak("wake", 3);
        }
    }

    pub fn drag(&mut self, moving: bool) {
        self.pointer.cancel_press();
        self.mark = None;
        self.touch();
        self.dragging = moving;
        if !moving {
            self.play("land");
        }
        self.speak(if moving { "drag" } else { "land" }, 2);
    }

    pub fn play(&mut self, state: &'static str) {
        if let Some(clip) = &mut self.playback {
            clip.insert(state, Instant::now());
        } else {
            self.builtin.change(&MOTION, state, Instant::now(), true);
        }
    }
    pub fn react(&mut self, mood: &'static str) {
        if mood == "worried" {
            self.concern_until = Some(Instant::now() + SECOND * 5);
        } else if mood == "happy" && !self.dragging {
            self.play("happy");
        }
    }

    pub fn leave(&mut self) -> bool {
        let mut changed = self.pointer.leave();
        if self.mark.is_some_and(|m| m.kind == "hover") {
            self.mark = None;
            changed = true;
        }
        changed
    }

    pub fn interact(&mut self, kind: &'static str) {
        self.pointer.cancel_hover();
        self.touch();
        self.mark = Some(Mark { kind, start: Instant::now() });
        self.play(kind);
        if matches!(kind, "happy" | "petting") {
            self.speak(kind, 3);
        }
    }

    pub fn menu(&mut self) {
        self.pointer.cancel_press();
        self.mark = None;
        self.touch();
    }

    pub fn display(&mut self, options: &Value, reduced: bool, now: Instant, dpi: f64) -> Display {
        let mut next: Option<Duration> = None;
        let mut due = |d: Duration| {
            next = Some(next.map_or(d, |other| other.min(d)));
        };
        let quiet = now.saturating_duration_since(self.touched);
        let still = reduced || options["still"] == true;
        let weakest = self.meters.weakest().cloned();
        // The last reading can be hours old in manual mode. Only a new
        // warning temporarily changes posture or postpones the sleep pose.
        let worried = self.concern_until.is_some_and(|until| now < until);
        if let Some(until) = self.concern_until {
            if now < until {
                due(until - now);
            } else {
                self.concern_until = None;
            }
        }
        let after = Duration::from_secs(60 * options["sleep"].as_u64().unwrap_or(5));
        let sleep = !after.is_zero() && quiet >= after && !self.dragging && !worried;
        if sleep && !self.sleeping {
            self.speak("sleep", 3);
        }
        self.sleeping = sleep;
        if quiet < after && !worried {
            due(after - quiet);
        }
        if self.chatter && !sleep && !worried && !self.dragging {
            if now >= self.next_chat {
                let mut local = windows_sys::Win32::Foundation::SYSTEMTIME::default();
                unsafe {
                    windows_sys::Win32::System::SystemInformation::GetLocalTime(&mut local);
                }
                let hour = local.wHour;
                self.speak(if !(5..23).contains(&hour) { "night" } else { "chat" }, 5);
                self.next_chat = next_chat(now);
            }
            due(self.next_chat - now);
        }

        if self.playback.as_ref().is_some_and(|p| p.failed()) {
            self.playback = None;
            self.message("角色帧读取失败，暂时使用内置形象。".into(), 6);
        }
        let base = if self.dragging {
            "drag"
        } else if worried {
            "worried"
        } else if sleep {
            "sleep"
        } else {
            "idle"
        };
        // An unhurried visit is attention, not an instruction to wake up.
        let (notice, preview) = self.pointer.hover(now, options["badge"] == true, &mut due);
        if notice && !sleep && !self.dragging && self.pointer.press.is_none() {
            self.mark = Some(Mark { kind: "hover", start: now });
            if base == "idle" {
                if let Some(player) = &mut self.playback {
                    if player.resting() {
                        player.insert("hover", now);
                    }
                } else if self.builtin.resting() {
                    self.builtin.change(&MOTION, "hover", now, true);
                }
            }
        }
        let mark = self.mark.and_then(|m| m.sample(now, still, &mut due));
        if mark.is_none() {
            self.mark = None;
        }
        let scale = options["scale"].as_f64().unwrap_or(100.) / 100.;
        let density = scale * dpi;
        let detail = if density <= 1.0 {
            1
        } else if density <= 2.0 {
            2
        } else {
            4
        };
        let (frame, (w, h), lift, ready) = if let Some(player) = self.playback.as_mut() {
            let (frame, delay, ready) = player.frame(base, now, still, detail);
            if let Some(delay) = delay {
                due(delay);
            }
            (frame, (player.pack.width, player.pack.height), 0, ready)
        } else {
            let (mut pose, delay) = self.builtin.sample(&MOTION, base, now, still);
            if let Some(delay) = delay {
                due(delay);
            }
            if pose == "idle" && !still && base == "idle" {
                let phase = (quiet.as_millis() % 4200) as u64;
                if phase >= 4080 {
                    pose = "blink";
                }
                due(Duration::from_millis(if phase < 4080 { 4080 - phase } else { 4200 - phase }));
            }
            let (name, data) = MOTION["poses"].as_object().unwrap().get_key_value(pose).unwrap();
            let image = data["image"].as_str().unwrap_or(name);
            if still || pose == "sleep" {
                self.poses.frames.retain(|&key, _| key == image);
            }
            let lift = (data["lift"].as_f64().unwrap_or(0.) * scale).round() as i32;
            (self.poses.get(image, detail), crate::look::BUILTIN, lift, true)
        };
        if self.speech.as_ref().is_some_and(|s| s.expires <= now) {
            self.speech = None;
        }
        let bubble = self.speech.as_ref().map(|s| {
            due(s.expires - now);
            s.text.clone()
        });
        let width = (w as f64 * scale).round() as i32;
        let height = (h as f64 * scale).round() as i32;
        self.pointer.size = width.min(height);
        self.pointer.dpi = dpi;
        Display {
            frame,
            width,
            height,
            lift,
            local: self.playback.is_some(),
            mark,
            badge: if preview { weakest } else { None },
            bubble,
            ready,
            next,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_library_entry_has_distinct_native_art_and_releases_the_previous_frames() {
        let mut scene = Scene::new();
        let mut images = std::collections::HashSet::new();
        for item in crate::look::BUILTINS.iter() {
            let id = item["id"].as_str().unwrap();
            scene.select_builtin(id);
            assert!(scene.poses.frames.is_empty());
            for (pose, data) in MOTION["poses"].as_object().unwrap() {
                let pose = data["image"].as_str().unwrap_or(pose);
                let frame = scene.poses.get(pose, 1);
                if pose == "idle" {
                    assert!(images.insert(frame.fingerprint()));
                }
            }
        }
    }
    #[test]
    fn charge_is_shown_only_during_a_visit_and_sleep_is_not_disturbed() {
        let mut scene = Scene::new();
        let opt = serde_json::json!({"badge":true,"sleep":5,"chat":false,"still":true});
        scene.configure(&opt, false);
        scene.meters.update(&[lv999_battery::Device {
            key: "test".into(),
            name: "Test".into(),
            kind: lv999_battery::Kind::Mouse,
            percent: 43,
            via: String::new(),
            detail: String::new(),
            level: String::new(),
            charging: false,
            full: false,
            asleep: false,
            connected: true,
        }]);
        let now = Instant::now() + SECOND * 301;
        assert!(scene.display(&opt, false, now, 1.).badge.is_none());
        scene.pointer.moved((20, 20), now);
        assert!(scene.display(&opt, false, now + Duration::from_millis(550), 1.).mark.is_none());
        assert!(scene.display(&opt, false, now + SECOND * 2, 1.).badge.is_some());
        let finished = scene.display(&opt, false, now + SECOND * 4, 1.);
        assert!(finished.badge.is_none() && scene.sleeping && finished.next.is_none());
        scene.leave();
        scene.pointer.moved((20, 20), now + SECOND * 5);
        scene.leave();
        assert!(scene.display(&opt, false, now + SECOND * 7, 1.).badge.is_none());
    }

    #[test]
    fn sleeping_and_still_pets_have_no_frame_timer() {
        let mut scene = Scene::new();
        let opt = serde_json::json!({"sleep":0,"chat":false,"still":true});
        scene.configure(&opt, false);
        let now = Instant::now();
        assert_eq!(scene.display(&opt, false, now, 1.).next, None);
        let opt = serde_json::json!({"sleep":5,"chat":false,"still":false});
        assert!(scene.display(&opt, false, now, 1.).next.unwrap() > SECOND * 3);
        assert!(scene.display(&opt, false, now + SECOND * 301, 1.).next.unwrap() < SECOND);
        assert_eq!(scene.display(&opt, false, now + SECOND * 303, 1.).next, None);
        assert!(scene.sleeping);
        scene.touch();
        assert!(!scene.sleeping);
    }
}
