//! Native PNG playback. After the initial idle frame, decode off the input
//! thread. A slow decoder cannot build a queue. Keep the last good frame meanwhile.
use super::{canvas::Frame, scene::choose};
use crate::look::Pack;
use serde_json::Value;
use std::{
    collections::VecDeque,
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::AppHandle;

const CACHE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Default)]
struct Cache {
    images: VecDeque<(String, Arc<Frame>)>,
    bytes: usize,
    detail: u32,
    loading: bool,
    waiting: bool,
    generation: u64,
    failed: bool,
}

impl Cache {
    fn insert(&mut self, url: String, frame: Arc<Frame>) {
        let size = frame.bytes();
        while self.bytes + size > CACHE_BYTES || self.images.len() >= 64 {
            let Some((_, old)) = self.images.pop_front() else { break };
            self.bytes -= old.bytes();
        }
        self.bytes += size;
        self.images.push_back((url, frame));
    }

    /// A sleeping or hidden pet only needs the displayed image for its next repaint.
    fn keep_displayed(&mut self, displayed: &Arc<Frame>) {
        self.generation = self.generation.wrapping_add(1);
        self.images.retain(|(_, frame)| Arc::ptr_eq(frame, displayed));
        self.bytes = self.images.iter().map(|(_, frame)| frame.bytes()).sum();
    }
}

struct Clip {
    state: &'static str,
    name: String,
    start: Instant,
    looping: bool,
    insert: bool,
    index: usize,
}

/// A partial leg keeps both endpoints. A second interruption can retrace
/// the same authored sequence from the displayed pose in either direction.
struct Leg {
    from: &'static str,
    to: &'static str,
    frames: Vec<String>,
    first: usize,
    start: Instant,
    duration: Duration,
}

impl Leg {
    fn sample(&self, now: Instant) -> (usize, Duration) {
        let elapsed = now.saturating_duration_since(self.start).as_secs_f64();
        let duration = self.duration.as_secs_f64();
        let ticks = (duration * 30.).ceil().min((self.frames.len() - self.first) as f64).max(1.);
        let tick = (elapsed / duration * ticks).floor().min(ticks - 1.);
        let index = self.first + (tick * (self.frames.len() - self.first) as f64 / ticks).floor() as usize;
        let remaining = (tick + 1.) * duration / ticks - elapsed;
        (index, Duration::from_secs_f64(remaining.max(0.001)))
    }

    fn edge(view: &Value, from: &'static str, to: &'static str, now: Instant) -> Option<Self> {
        if from == to {
            return None;
        }
        let edges = &view["transitions"];
        let direct = edges.get(format!("{from}>{to}"));
        let spec = direct.or_else(|| edges.get(format!("{to}>{from}")))?;
        let mut frames: Vec<_> =
            spec["frames"].as_array()?.iter().map(|v| v.as_str().unwrap().to_owned()).collect();
        if direct.is_none() {
            frames.reverse();
        }
        let duration = Duration::from_secs_f64(frames.len() as f64 / spec["fps"].as_f64()?);
        Some(Self { from, to, frames, first: 0, start: now, duration })
    }

    fn redirect(mut self, target: &'static str, now: Instant) -> Self {
        let (index, _) = self.sample(now);
        let count = self.frames.len();
        let period = self.duration.as_secs_f64() / (count - self.first) as f64;
        // On an early release, finish the lift before landing. On waking
        // halfway through a nod, unwind only the part already seen.
        let reverse = self.from != self.to
            && self.to != target
            && (self.from == target || (self.from == "idle" && !(self.to == "drag" && target == "land")));
        self.first = if reverse {
            self.frames.reverse();
            std::mem::swap(&mut self.from, &mut self.to);
            count - 1 - index
        } else {
            index
        };
        self.duration = Duration::from_secs_f64((period * (count - self.first) as f64).min(0.45));
        self
    }
}

pub(super) struct Timeline {
    clip: Clip,
    lead: VecDeque<Leg>,
    fidget: Option<Instant>,
}

pub(super) struct Playback {
    pub pack: Arc<Pack>,
    timeline: Timeline,
    cache: Arc<Mutex<Cache>>,
    sender: mpsc::SyncSender<(String, u32, u64)>,
    last: Arc<Frame>,
}

fn variants<'a>(view: &'a Value, state: &str) -> impl Iterator<Item = &'a String> {
    let prefix = format!("{state}-");
    let exact = state.to_owned();
    view["animations"].as_object().unwrap().keys().filter(move |k| *k == &exact || k.starts_with(&prefix))
}

fn clip(view: &Value, state: &'static str, now: Instant, insert: bool) -> Option<Clip> {
    let variants: Vec<_> = variants(view, state).collect();
    let name = if variants.is_empty() {
        if insert {
            return None;
        }
        "idle".to_owned()
    } else {
        variants[choose(variants.len())].clone()
    };
    let looping = view["animations"][&name]["loop"].as_bool().unwrap_or(!insert);
    Some(Clip { state, start: now, name, insert, index: 0, looping })
}

/// Index is based on elapsed time. Capping repaints must not slow the clip.
fn timing(elapsed: Duration, fps: u32, count: usize, cap: u32) -> (usize, Duration) {
    let seconds = elapsed.as_secs_f64();
    let display = fps.min(cap) as f64;
    let tick = (seconds * display).floor();
    let index = ((tick * fps as f64 / display).floor() as usize).min(count - 1);
    let until = ((tick + 1.) / display).min(count as f64 / fps as f64);
    (index, Duration::from_secs_f64((until - seconds).max(0.001)))
}

fn next_fidget(now: Instant) -> Instant {
    now + Duration::from_secs(8 + choose(13) as u64)
}

impl Timeline {
    pub fn resting(&self) -> bool {
        self.clip.state == "idle" && self.lead.is_empty()
    }

    pub(super) fn new(view: &Value, now: Instant) -> Self {
        Self {
            clip: clip(view, "idle", now, false).unwrap(),
            lead: VecDeque::new(),
            fidget: variants(view, "fidget").next().map(|_| next_fidget(now)),
        }
    }

    fn expire(&mut self, now: Instant) {
        while self.lead.front().is_some_and(|leg| now >= leg.start + leg.duration) {
            self.lead.pop_front();
        }
    }

    /// For packs authored around a rest pose, approach the nearest end of
    /// the current cycle before leaving it. No synthesized pixels or blends.
    fn settle(&self, view: &Value, now: Instant) -> Option<Leg> {
        let clip = &self.clip;
        let spec = &view["animations"][&clip.name];
        let frames = spec["frames"].as_array()?;
        let i = clip.index;
        if i == 0 || i + 1 == frames.len() || (!clip.insert && !clip.looping) {
            return None;
        }
        let urls = if i <= frames.len() / 2 {
            frames[..=i].iter().rev().collect::<Vec<_>>()
        } else {
            frames[i..].iter().collect::<Vec<_>>()
        };
        Some(Leg {
            from: clip.state,
            to: clip.state,
            first: 0,
            start: now,
            duration: Duration::from_secs_f64((urls.len() as f64 / spec["fps"].as_f64()?).min(0.14)),
            frames: urls.iter().map(|s| s.as_str().unwrap().to_owned()).collect(),
        })
    }

    pub(super) fn change(&mut self, view: &Value, state: &'static str, now: Instant, insert: bool) {
        let Some(mut target) = clip(view, state, now, insert) else { return };
        self.expire(now);
        let current = self.lead.pop_front();
        self.lead.clear();
        if view["transitions"].as_object().is_some_and(|v| !v.is_empty()) {
            let mut from = self.clip.state;
            if let Some(leg) = current {
                let leg = leg.redirect(state, now);
                from = leg.to;
                self.lead.push_back(leg);
            } else if let Some(leg) = self.settle(view, now) {
                self.lead.push_back(leg);
            }
            if from != state {
                if let Some(edge) = Leg::edge(view, from, state, now) {
                    self.lead.push_back(edge);
                } else {
                    self.lead.extend(Leg::edge(view, from, "idle", now));
                    self.lead.extend(Leg::edge(view, "idle", state, now));
                }
            }
            let limit = match state {
                "drag" => 0.22,
                "land" => 0.26,
                "poke" | "happy" | "hover" | "petting" => 0.5,
                _ => 8.,
            };
            let total: f64 = self.lead.iter().map(|s| s.duration.as_secs_f64()).sum();
            for leg in &mut self.lead {
                leg.start = target.start;
                if total > limit {
                    leg.duration = leg.duration.mul_f64(limit / total);
                }
                target.start += leg.duration;
            }
        }
        self.clip = target;
        if self.fidget.is_some() {
            self.fidget = Some(next_fidget(self.clip.start));
        }
    }

    pub(super) fn sample<'a>(
        &'a mut self,
        view: &'a Value,
        base: &'static str,
        now: Instant,
        still: bool,
    ) -> (&'a str, Option<Duration>) {
        self.expire(now);
        let cancel = base == "drag" || (matches!(self.clip.state, "fidget" | "hover") && base != "idle");
        if self.clip.state != base && (!self.clip.insert || cancel) {
            self.change(view, base, now, false);
        }
        if base == "idle"
            && !still
            && !self.clip.insert
            && self.lead.is_empty()
            && self.fidget.is_some_and(|at| now >= at)
        {
            self.change(view, "fidget", now, true);
        }
        loop {
            if still && !self.lead.is_empty() {
                self.lead.clear();
                self.clip.start = now;
            }
            if !self.lead.is_empty() {
                break;
            }
            let spec = &view["animations"][&self.clip.name];
            let count = spec["frames"].as_array().unwrap().len();
            let fps = spec["fps"].as_u64().unwrap() as u32;
            let elapsed = now.saturating_duration_since(self.clip.start);
            let duration = Duration::from_secs_f64(count as f64 / fps as f64);
            let frozen = still || (base == "sleep" && !self.clip.insert);
            let end = if frozen {
                Duration::from_millis(600)
            } else if self.clip.looping {
                Duration::from_secs(10)
            } else {
                duration
            };
            if self.clip.insert && elapsed >= end {
                self.clip.index = 0;
                self.change(view, base, now, false);
                continue;
            }
            let (index, mut delay) = if frozen {
                (0, None)
            } else if !self.clip.looping && elapsed >= duration {
                (count - 1, None)
            } else if count == 1 && variants(view, self.clip.state).count() <= 1 {
                (0, None)
            } else if elapsed >= duration && !self.clip.insert {
                if variants(view, base).nth(1).is_some() && choose(10) >= 7 {
                    let following = clip(view, base, now, false).unwrap();
                    if following.name != self.clip.name {
                        self.clip = following;
                        continue;
                    }
                }
                let remainder = elapsed.as_nanos() % duration.as_nanos();
                self.clip.start = now - Duration::from_nanos(remainder as u64);
                continue;
            } else {
                let phase = if elapsed >= duration {
                    Duration::from_secs_f64(elapsed.as_secs_f64() % duration.as_secs_f64())
                } else {
                    elapsed
                };
                let (index, d) =
                    timing(phase, fps, count, if self.clip.insert || base == "drag" { 30 } else { 24 });
                // Long holds in hand-keyed poses need no intermediate repaint.
                let frames = spec["frames"].as_array().unwrap();
                let hold = frames[index + 1..].iter().take_while(|f| **f == frames[index]).count();
                let delay = if hold > 0 {
                    let until = Duration::from_secs_f64((index + hold + 1) as f64 / fps as f64);
                    d.max(until.saturating_sub(phase))
                } else {
                    d
                };
                (index, Some(delay))
            };
            self.clip.index = index;
            let deadline = if self.clip.insert {
                Some(end - elapsed)
            } else if base == "idle" && !still {
                self.fidget.map(|at| at.saturating_duration_since(now))
            } else {
                None
            };
            if let Some(d) = deadline {
                delay = Some(delay.map_or(d, |other| other.min(d)));
            }
            return (spec["frames"][index].as_str().unwrap(), delay);
        }
        let leg = &self.lead[0];
        let (index, delay) = leg.sample(now);
        (&leg.frames[index], Some(delay))
    }

    /// Predict just the next visible frame. Never change the timeline or
    /// choose a random variant during speculative decoding.
    fn upcoming<'a>(&'a self, view: &'a Value, at: Instant) -> Option<&'a str> {
        if let Some(leg) = self.lead.iter().find(|leg| at < leg.start + leg.duration) {
            return Some(&leg.frames[leg.sample(at).0]);
        }
        let spec = &view["animations"][&self.clip.name];
        let frames = spec["frames"].as_array()?;
        let fps = spec["fps"].as_u64()? as u32;
        let elapsed = at.saturating_duration_since(self.clip.start);
        let duration = Duration::from_secs_f64(frames.len() as f64 / fps as f64);
        if elapsed >= duration && !self.clip.looping {
            return None;
        }
        let phase = Duration::from_nanos((elapsed.as_nanos() % duration.as_nanos()) as u64);
        let cap = if self.clip.insert || self.clip.state == "drag" { 30 } else { 24 };
        frames[timing(phase, fps, frames.len(), cap).0].as_str()
    }
}

impl Playback {
    pub fn new(app: &AppHandle, pack: Arc<Pack>) -> Option<Self> {
        if !pack.png_only() {
            return None;
        }
        let first = pack.view["animations"]["idle"]["frames"][0].as_str()?;
        let last = Arc::new(Frame::png_at(&pack.png_bytes(first)?, pack.height)?);
        let cache = Arc::new(Mutex::new(Cache { detail: 1, ..Default::default() }));
        cache.lock().unwrap().insert(first.to_string(), last.clone());
        let (sender, requests) = mpsc::sync_channel::<(String, u32, u64)>(1);
        let (app, source, loaded) = (app.clone(), pack.clone(), cache.clone());
        std::thread::Builder::new()
            .name("pet-png".into())
            .spawn(move || {
                while let Ok((url, detail, generation)) = requests.recv() {
                    let image = source
                        .png_bytes(&url)
                        .and_then(|bytes| Frame::png_at(&bytes, source.height * detail));
                    let mut data = loaded.lock().unwrap();
                    // Never repopulate a paused cache or publish a stale zoom.
                    let waiting = std::mem::take(&mut data.waiting);
                    if data.detail == detail && generation == data.generation {
                        if let Some(image) = image {
                            data.insert(url, Arc::new(image));
                        } else if waiting {
                            data.failed = true;
                        }
                    }
                    data.loading = false;
                    drop(data);
                    // A ready prefetch is consumed by the next normal deadline.
                    if waiting {
                        super::wake(&app);
                    }
                }
            })
            .ok()?;
        let now = Instant::now();
        Some(Self { timeline: Timeline::new(&pack.view, now), pack, last, cache, sender })
    }

    pub fn insert(&mut self, state: &'static str, now: Instant) {
        let state = if state == "petting" && variants(&self.pack.view, state).next().is_none() {
            "happy"
        } else {
            state
        };
        self.timeline.change(&self.pack.view, state, now, true);
    }

    pub fn resting(&self) -> bool {
        self.timeline.resting()
    }

    pub fn failed(&self) -> bool {
        self.cache.lock().unwrap().failed
    }

    pub fn pause(&self) {
        self.cache.lock().unwrap().keep_displayed(&self.last);
    }

    fn image(&mut self, url: &str, ahead: Option<&str>, hold: bool, detail: u32) -> bool {
        let mut cache = self.cache.lock().unwrap();
        if cache.detail != detail {
            cache.detail = detail;
            cache.images.clear();
            cache.bytes = 0;
        }
        let ready = if let Some(i) = cache.images.iter().position(|(key, _)| key == url) {
            let entry = cache.images.remove(i).unwrap();
            self.last = entry.1.clone();
            cache.images.push_back(entry);
            if hold {
                cache.keep_displayed(&self.last);
                return true;
            }
            true
        } else {
            cache.waiting = true;
            false
        };
        let wanted = if ready {
            ahead.filter(|next| !cache.images.iter().any(|(key, _)| key == next))
        } else {
            Some(url)
        };
        if let Some(key) = wanted {
            if !cache.failed && !cache.loading {
                cache.loading = self.sender.try_send((key.to_owned(), detail, cache.generation)).is_ok();
            }
        }
        ready
    }

    pub fn frame(
        &mut self,
        base: &'static str,
        now: Instant,
        still: bool,
        detail: u32,
    ) -> (Arc<Frame>, Option<Duration>, bool) {
        let (url, next) = self.timeline.sample(&self.pack.view, base, now, still);
        let url = url.to_owned();
        let hold = still || (base == "sleep" && next.is_none());
        let ahead = next
            .filter(|_| !hold)
            .and_then(|d| self.timeline.upcoming(&self.pack.view, now + d + Duration::from_micros(100)))
            .filter(|key| *key != url)
            .map(str::to_owned);
        let ready = self.image(&url, ahead.as_deref(), hold, detail);
        (self.last.clone(), next, ready)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn motion() -> Value {
        serde_json::json!({
            "animations": {
                "idle":{"fps":10,"frames":["home"]}, "sleep":{"fps":10,"frames":["asleep"]},
                "happy":{"fps":10,"frames":["smile","cheer"]}, "worried":{"fps":10,"frames":["low"]},
                "drag":{"fps":10,"frames":["held"]}, "land":{"fps":10,"frames":["bounce"]},
                "poke":{"fps":10,"frames":["tap"]}},
            "transitions":{
                "idle>sleep":{"fps":10,"frames":["down1","down2","down3","down4"]},
                "sleep>idle":{"fps":10,"frames":["up1","up2"]},
                "idle>worried":{"fps":10,"frames":["brow1","brow2"]},
                "idle>drag":{"fps":20,"frames":["lift1","lift2"]},
                "drag>land":{"fps":20,"frames":["fall1","fall2"]}}
        })
    }

    #[test]
    fn sleep_can_be_interrupted_mid_pose_then_a_tap_can_finish_after_waking() {
        let view = motion();
        let start = Instant::now();
        let when = |ms| start + Duration::from_millis(ms);
        let mut t = Timeline::new(&view, start);
        assert_eq!(t.sample(&view, "sleep", start, false).0, "down1");
        assert_eq!(t.sample(&view, "sleep", when(115), false).0, "down2");
        assert_eq!(t.sample(&view, "idle", when(120), false).0, "down2");
        assert_eq!(t.sample(&view, "idle", when(225), false).0, "down1");
        assert_eq!(t.sample(&view, "idle", when(320), false), ("home", None));
        t.sample(&view, "sleep", when(400), false);
        assert_eq!(t.sample(&view, "sleep", when(810), false), ("asleep", None));
        assert_eq!(t.sample(&view, "idle", when(900), false).0, "up1");
        t.change(&view, "poke", when(1010), true);
        assert_eq!(t.sample(&view, "idle", when(1010), false).0, "up2");
        assert_eq!(t.sample(&view, "idle", when(1111), false).0, "tap");
        assert_eq!(t.sample(&view, "idle", when(1220), false), ("home", None));
    }

    #[test]
    fn reverse_edges_one_shots_and_drag_return_to_the_live_base() {
        let v = motion();
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut t = Timeline::new(&v, start);
        assert_eq!(t.sample(&v, "worried", start, false).0, "brow1");
        assert_eq!(t.sample(&v, "worried", at(210), false).0, "low");
        t.change(&v, "happy", at(250), true);
        assert_eq!(t.sample(&v, "worried", at(250), false).0, "brow2");
        assert_eq!(t.sample(&v, "worried", at(455), false).0, "smile");
        assert_eq!(t.sample(&v, "drag", at(500), false).0, "lift1");
        t.change(&v, "land", at(555), true);
        assert_eq!(t.sample(&v, "worried", at(555), false).0, "lift2");
        assert_eq!(t.sample(&v, "worried", at(610), false).0, "fall1");
        assert_eq!(t.sample(&v, "worried", at(710), false).0, "bounce");
        assert_eq!(t.sample(&v, "worried", at(810), false).0, "brow1");
        assert_eq!(t.sample(&v, "worried", at(1010), false), ("low", None));
        assert_eq!(t.sample(&v, "sleep", at(1100), false).0, "brow2");
        assert_eq!(t.sample(&v, "sleep", at(1300), false).0, "down1");
        assert_eq!(t.sample(&v, "sleep", at(1350), true), ("asleep", None));
        assert_eq!(t.sample(&v, "sleep", at(1400), false), ("asleep", None));
    }

    #[test]
    fn an_old_pack_can_hold_idle_and_looping_inserts_have_a_deadline() {
        let mut v = motion();
        v["animations"]["happy"]["loop"] = true.into();
        v.as_object_mut().unwrap().remove("transitions");
        let start = Instant::now();
        let mut t = Timeline::new(&v, start);
        t.change(&v, "happy", start, true);
        for ms in [0, 200, 9_900] {
            assert!(t.sample(&v, "idle", start + Duration::from_millis(ms), false).1.is_some());
        }
        assert_eq!(t.sample(&v, "idle", start + Duration::from_secs(10), false), ("home", None));
    }

    #[test]
    fn a_smooth_loop_prefetches_across_the_seam_without_a_late_restart() {
        let mut v = motion();
        let frames: Vec<_> = (0..24).map(|i| format!("f{i}")).collect();
        v["animations"]["idle"] = serde_json::json!({"fps":24,"frames":frames});
        let start = Instant::now();
        let mut t = Timeline::new(&v, start);
        let at = |n| start + Duration::from_millis(n);
        assert_eq!(t.sample(&v, "idle", at(43), false).0, "f1");
        assert_eq!(t.upcoming(&v, at(1001)), Some("f0"));
        assert_eq!(t.sample(&v, "idle", at(1015), false).0, "f0");
        assert_eq!(t.sample(&v, "idle", at(1045), false).0, "f1");
        t.change(&v, "sleep", at(1100), false);
        assert_eq!(t.upcoming(&v, at(1700)), Some("asleep"));
    }

    #[test]
    fn capped_playback_skips_frames_without_stretching_the_action() {
        assert_eq!(timing(Duration::from_millis(500), 60, 60, 12).0, 30);
        assert_eq!(timing(Duration::from_millis(500), 8, 10, 12).0, 4);
        let (i, d) = timing(Duration::from_millis(950), 60, 60, 12);
        assert_eq!(i, 55);
        assert!(d <= Duration::from_millis(51));
    }
    #[test]
    fn pausing_releases_the_decoded_sequence_but_keeps_the_current_pose() {
        let png = include_bytes!("../../../../../assets/companion/idle.png");
        let mut cache = Cache::default();
        let displayed = Arc::new(Frame::png(png).unwrap());
        cache.insert("awake".into(), Arc::new(Frame::png(png).unwrap()));
        cache.insert("sleep".into(), displayed.clone());
        cache.insert("late".into(), Arc::new(Frame::png(png).unwrap()));
        cache.keep_displayed(&displayed);
        assert_eq!(cache.bytes, displayed.bytes());
        assert_eq!(cache.images.len(), 1);
        assert_eq!(cache.images[0].0, "sleep");
    }

    #[test]
    fn decoded_cache_evicts_oldest_and_refuses_huge_images() {
        let mut png = include_bytes!("../../../../../assets/companion/idle.png").to_vec();
        let f = Arc::new(Frame::png(&png).unwrap());
        let mut cache = Cache::default();
        for i in 0..200 {
            cache.insert(format!("frame-{i}"), f.clone());
        }
        assert!(cache.bytes <= CACHE_BYTES && cache.images.len() <= 64);
        assert_eq!(cache.images.back().unwrap().0, "frame-199");
        png[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(Frame::png(&png).is_none());
    }
}
