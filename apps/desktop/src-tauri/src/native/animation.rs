//! Native PNG playback. After the initial idle frame, decode off the input
//! thread. A slow decoder cannot build a queue. Keep the last good frame meanwhile.
use super::{canvas::Frame, scene::choose};
use crate::look::Pack;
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
    loading: bool,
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
}

struct Clip {
    state: &'static str,
    name: String,
    start: Instant,
    looping: bool,
    insert: bool,
}

pub(super) struct Playback {
    pub pack: Arc<Pack>,
    clip: Clip,
    fidget: Option<Instant>,
    cache: Arc<Mutex<Cache>>,
    sender: mpsc::SyncSender<String>,
    last: Arc<Frame>,
}

fn variants<'a>(pack: &'a Pack, state: &str) -> impl Iterator<Item = &'a String> {
    let prefix = format!("{state}-");
    let exact = state.to_owned();
    pack.view["animations"].as_object().unwrap().keys().filter(move |k| *k == &exact || k.starts_with(&prefix))
}

fn clip(pack: &Pack, state: &'static str, now: Instant, insert: bool) -> Option<Clip> {
    let variants: Vec<_> = variants(pack, state).collect();
    let name = if variants.is_empty() {
        if insert {
            return None;
        }
        "idle".to_owned()
    } else {
        variants[choose(variants.len())].clone()
    };
    Some(Clip {
        state,
        start: now,
        looping: pack.view["animations"][&name]["loop"].as_bool().unwrap_or(!insert),
        name,
        insert,
    })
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

impl Playback {
    pub fn new(app: &AppHandle, pack: Arc<Pack>) -> Option<Self> {
        if !pack.png_only() {
            return None;
        }
        let first = pack.view["animations"]["idle"]["frames"][0].as_str()?;
        let last = Arc::new(Frame::png(&pack.png_bytes(first)?)?);
        let cache = Arc::new(Mutex::new(Cache::default()));
        cache.lock().unwrap().insert(first.to_string(), last.clone());
        let (sender, requests) = mpsc::sync_channel::<String>(1);
        let (app, source, loaded) = (app.clone(), pack.clone(), cache.clone());
        std::thread::Builder::new()
            .name("pet-png".into())
            .spawn(move || {
                while let Ok(url) = requests.recv() {
                    let image = source.png_bytes(&url).and_then(|bytes| Frame::png(&bytes));
                    let mut data = loaded.lock().unwrap();
                    if let Some(image) = image {
                        data.insert(url, Arc::new(image));
                    } else {
                        data.failed = true;
                    }
                    data.loading = false;
                    drop(data);
                    super::wake(&app);
                }
            })
            .ok()?;
        let now = Instant::now();
        let fidget = variants(&pack, "fidget").next().map(|_| next_fidget(now));
        Some(Self { clip: clip(&pack, "idle", now, false)?, fidget, pack, last, cache, sender })
    }

    pub fn insert(&mut self, state: &'static str, now: Instant) {
        if let Some(shot) = clip(&self.pack, state, now, true) {
            self.clip = shot;
        }
    }

    pub fn failed(&self) -> bool {
        self.cache.lock().unwrap().failed
    }

    fn image(&mut self, url: &str) {
        let mut cache = self.cache.lock().unwrap();
        if let Some(i) = cache.images.iter().position(|(key, _)| key == url) {
            let entry = cache.images.remove(i).unwrap();
            self.last = entry.1.clone();
            cache.images.push_back(entry);
        } else if !cache.failed && !cache.loading && self.sender.try_send(url.to_string()).is_ok() {
            cache.loading = true;
        }
    }

    pub fn frame(&mut self, base: &'static str, now: Instant, still: bool) -> (Arc<Frame>, Option<Duration>) {
        if self.clip.state != base && (base == "drag" || !self.clip.insert) {
            self.clip = clip(&self.pack, base, now, false).unwrap();
        }
        if let Some(at) = self.fidget {
            if base != "idle" || still {
                self.fidget = Some(next_fidget(now));
            } else if now >= at && !self.clip.insert {
                self.insert("fidget", now);
                self.fidget = Some(next_fidget(now));
            }
        }
        let mut next = None;
        for _ in 0..2 {
            let spec = &self.pack.view["animations"][&self.clip.name];
            let frames = spec["frames"].as_array().unwrap();
            let fps = spec["fps"].as_u64().unwrap() as u32;
            let elapsed = now.saturating_duration_since(self.clip.start);
            let duration = Duration::from_secs_f64(frames.len() as f64 / fps as f64);
            let frozen = still || (base == "sleep" && !self.clip.insert);
            let end = if frozen {
                Duration::from_millis(600)
            } else if self.clip.looping {
                Duration::from_secs(10)
            } else {
                duration
            };
            if self.clip.insert && elapsed >= end {
                self.clip = clip(&self.pack, base, now, false).unwrap();
                continue;
            }
            let (index, delay) = if frozen {
                (0, None)
            } else if !self.clip.looping && elapsed >= duration {
                (frames.len() - 1, None)
            } else if frames.len() == 1 && !self.clip.insert && variants(&self.pack, self.clip.state).count() <= 1
            {
                (0, None)
            } else if elapsed >= duration {
                if !self.clip.insert && choose(10) >= 7 {
                    self.clip = clip(&self.pack, base, now, false).unwrap();
                } else {
                    self.clip.start = now;
                }
                continue;
            } else {
                let (i, delay) =
                    timing(elapsed, fps, frames.len(), if self.clip.insert || base == "drag" { 30 } else { 12 });
                (i, Some(delay))
            };
            next = delay;
            if self.clip.insert {
                next = Some(next.unwrap_or(end - elapsed).min(end - elapsed));
            }
            let url = frames[index].as_str().unwrap().to_string();
            self.image(&url);
            break;
        }
        if base == "idle" && !still && !self.clip.insert {
            if let Some(fidget) = self.fidget {
                let remaining = fidget.saturating_duration_since(now);
                next = Some(next.map_or(remaining, |d| d.min(remaining)));
            }
        }
        (self.last.clone(), next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capped_playback_skips_frames_without_stretching_the_action() {
        assert_eq!(timing(Duration::from_millis(500), 60, 60, 12).0, 30);
        assert_eq!(timing(Duration::from_millis(500), 8, 10, 12).0, 4);
        let (i, d) = timing(Duration::from_millis(950), 60, 60, 12);
        assert_eq!(i, 55);
        assert!(d <= Duration::from_millis(51));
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
