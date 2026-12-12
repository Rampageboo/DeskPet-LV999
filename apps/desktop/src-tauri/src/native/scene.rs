//! Idle poses are sparse and the sleeping pose has no animation timer. Use
//! one next-deadline timer instead of ticking at the desktop's refresh rate.
use super::{
    animation::Playback,
    canvas::{Canvas, Frame},
    meters::{Meter, Meters},
};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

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
struct Poses(HashMap<&'static str, Arc<Frame>>);
impl Poses {
    fn get(&mut self, pose: &'static str) -> Arc<Frame> {
        macro_rules! image {
            ($name:literal) => {
                include_bytes!(concat!("../../../../../assets/companion/", $name, ".png"))
            };
        }
        self.0
            .entry(pose)
            .or_insert_with(|| {
                let bytes: &[u8] = match pose {
                    "blink" => image!("blink"),
                    "swish" => image!("swish"),
                    "stretch" => image!("stretch"),
                    "happy" => image!("happy"),
                    "worried" => image!("worried"),
                    "sleep" => image!("sleepy"),
                    _ => image!("idle"),
                };
                Arc::new(Frame::png(bytes).expect("built-in companion PNG"))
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
    pub press: Option<(i32, i32)>,
    pub dragging: bool,
    pub pending_click: bool,
    poses: Poses,
    touched: Instant,
    next_chat: Instant,
    sleeping: bool,
    chatter: bool,
    reaction: Option<(&'static str, Instant)>,
    speech: Option<Speech>,
    last_line: String,
}

pub(super) struct Display {
    frame: Arc<Frame>,
    width: i32,
    height: i32,
    lift: i32,
    badge: Option<Meter>,
    bubble: Option<String>,
    pub next: Option<Duration>,
}

impl Display {
    pub fn draw(&self, c: &Canvas, light: bool) {
        c.frame(&self.frame, self.width, self.height, self.lift);
        if let Some(d) = &self.badge {
            let right = (c.width + self.width) / 2 + 10;
            d.badge(c, (right - 66).max(2), (c.height - self.height + 13).max(0));
        }
        if let Some(text) = &self.bubble {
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
            press: None,
            dragging: false,
            pending_click: false,
            poses: Poses::default(),
            touched: now,
            next_chat: next_chat(now),
            sleeping: false,
            chatter: true,
            reaction: None,
            speech: None,
            last_line: String::new(),
        }
    }

    pub fn message(&mut self, text: String, seconds: u32) {
        self.speech = Some(Speech { text, expires: Instant::now() + SECOND * seconds, important: true });
    }

    fn speak(&mut self, event: &str, seconds: u32) {
        let now = Instant::now();
        if !self.chatter || self.speech.as_ref().is_some_and(|s| s.important && now < s.expires) {
            return;
        }
        let own =
            self.playback.as_ref().and_then(|p| p.pack.view["lines"][event].as_array()).filter(|v| !v.is_empty());
        let Some(lines) = own.or_else(|| LINES[event].as_array()).filter(|v| !v.is_empty()) else { return };
        let mut i = choose(lines.len());
        if lines.len() > 1 && lines[i] == self.last_line {
            i = (i + 1) % lines.len();
        }
        let text = lines[i].as_str().unwrap_or_default().to_owned();
        self.last_line = text.clone();
        self.speech = Some(Speech { text, expires: now + SECOND * seconds, important: false });
    }

    pub fn configure(&mut self, options: &Value, changed: bool) {
        self.chatter = options["chat"] == true;
        if !self.chatter && self.speech.as_ref().is_some_and(|s| !s.important) {
            self.speech = None;
        }
        if changed {
            self.touch();
            self.speak("greet", 5);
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
        }
    }
    pub fn react(&mut self, mood: &'static str) {
        self.reaction = Some((mood, Instant::now()));
        if mood == "happy" {
            self.play("happy");
        }
    }

    pub fn double_click(&mut self) {
        self.touch();
        self.react("happy");
        self.speak("happy", 4);
    }

    pub fn display(&mut self, options: &Value, reduced: bool, now: Instant) -> Display {
        let mut next: Option<Duration> = None;
        let mut due = |d: Duration| {
            next = Some(next.map_or(d, |other| other.min(d)));
        };
        let quiet = now.saturating_duration_since(self.touched);
        let still = reduced || options["still"] == true;
        let weakest = self.meters.weakest().cloned();
        let low = weakest.as_ref().is_some_and(|d| d.low);
        let after = Duration::from_secs(60 * options["sleep"].as_u64().unwrap_or(5));
        let sleep = !after.is_zero() && quiet >= after && !self.dragging && !low;
        if sleep && !self.sleeping {
            self.speak("sleep", 3);
        }
        self.sleeping = sleep;
        if quiet < after && !low {
            due(after - quiet);
        }
        if self.chatter && !sleep && !low && !self.dragging {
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

        let mut lift = 0;
        let mut pose = if low {
            "worried"
        } else if sleep {
            "sleep"
        } else {
            "idle"
        };
        if let Some((mood, start)) = self.reaction {
            let age = now.saturating_duration_since(start);
            let lifetime = if mood == "happy" { Duration::from_millis(1600) } else { SECOND * 5 };
            if age < lifetime {
                pose = mood;
                due(lifetime - age);
                if mood == "happy" && !still && age < SECOND && self.playback.is_none() {
                    let phase = (age.as_millis() % 500) as f64 / 500.;
                    lift = (10. * (phase * std::f64::consts::PI).sin()).round() as i32;
                    due(Duration::from_millis(50));
                }
            } else {
                self.reaction = None;
            }
        }
        if self.dragging {
            pose = "stretch";
        }
        if pose == "idle" && !still && self.playback.is_none() {
            // The layered window retains each drawing between blinks and tail movements.
            let phase = (quiet.as_millis() % 8400) as u64;
            let (until, frame) = [
                (3880, "idle"),
                (4000, "blink"),
                (7430, "idle"),
                (7590, "stretch"),
                (7840, "swish"),
                (8000, "stretch"),
                (8130, "blink"),
                (8400, "idle"),
            ]
            .into_iter()
            .find(|(deadline, _)| phase < *deadline)
            .unwrap();
            pose = frame;
            due(Duration::from_millis(until - phase));
        }
        if self.playback.as_ref().is_some_and(|p| p.failed()) {
            self.playback = None;
            self.message("角色帧读取失败，暂时使用内置形象。".into(), 6);
        }
        let (frame, (w, h)) = if let Some(player) = self.playback.as_mut() {
            let base = if self.dragging {
                "drag"
            } else if pose == "worried" || low {
                "worried"
            } else if sleep {
                "sleep"
            } else {
                "idle"
            };
            let (frame, delay) = player.frame(base, now, still);
            if let Some(delay) = delay {
                due(delay);
            }
            (frame, (player.pack.width, player.pack.height))
        } else {
            (self.poses.get(pose), crate::look::BUILTIN)
        };
        if self.speech.as_ref().is_some_and(|s| s.expires <= now) {
            self.speech = None;
        }
        let bubble = self.speech.as_ref().map(|s| {
            due(s.expires - now);
            s.text.clone()
        });
        let scale = options["scale"].as_f64().unwrap_or(100.) / 100.;
        Display {
            frame,
            width: (w as f64 * scale).round() as i32,
            height: (h as f64 * scale).round() as i32,
            lift,
            badge: if options["badge"] == true { weakest } else { None },
            bubble,
            next,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sleeping_and_still_pets_have_no_frame_timer() {
        let mut scene = Scene::new();
        let opt = serde_json::json!({"sleep":0,"chat":false,"still":true});
        scene.configure(&opt, false);
        let now = Instant::now();
        assert_eq!(scene.display(&opt, false, now).next, None);
        let opt = serde_json::json!({"sleep":5,"chat":false,"still":false});
        assert!(scene.display(&opt, false, now).next.unwrap() > SECOND * 3);
        assert_eq!(scene.display(&opt, false, now + SECOND * 301).next, None);
        assert!(scene.sleeping);
        scene.touch();
        assert!(!scene.sleeping);
    }
}
