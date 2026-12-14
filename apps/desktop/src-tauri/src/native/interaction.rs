//! Pointer input lives on the window message loop. Only first entry,
//! leaving or a completed gesture schedules a redraw.
use super::canvas::{Canvas, Frame};
use std::{
    sync::LazyLock,
    time::{Duration, Instant},
};

static TIMING: LazyLock<serde_json::Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../src/pet/interaction.json")).unwrap());
fn delay(field: &str) -> Duration {
    Duration::from_millis(TIMING[field].as_u64().unwrap())
}

#[derive(Default)]
pub(super) struct Pointer {
    inside: bool,
    entered: Option<Instant>,
    noticed: bool,
    stroke: Option<Stroke>,
    next_stroke: Option<Instant>,
    last_tap: Option<(Instant, (i32, i32))>,
    pub press: Option<(i32, i32)>,
    pub dpi: f64,
    pub size: i32,
}

struct Stroke {
    extreme: (i32, i32),
    at: Instant,
    horizontal: bool,
    direction: i32,
    turns: u8,
}

#[derive(Debug, PartialEq)]
pub(super) enum Movement {
    Enter,
    Pet,
    None,
}

impl Pointer {
    pub fn leave(&mut self) -> bool {
        self.inside = false;
        self.stroke = None;
        self.entered.take().is_some()
    }

    // A stationary pointer after a click must not start a second hover.
    pub fn cancel_hover(&mut self) {
        self.entered = None;
        self.stroke = None;
    }

    pub fn cancel_press(&mut self) {
        self.press = None;
        self.last_tap = None;
        self.cancel_hover();
    }

    pub fn moved(&mut self, (x, y): (i32, i32), now: Instant) -> Movement {
        let entering = !self.inside;
        if entering {
            self.inside = true;
            self.entered = Some(now);
            self.noticed = false;
        }
        if self.next_stroke.is_none_or(|until| now >= until) {
            if self.stroke.as_ref().is_none_or(|p| now.duration_since(p.at) > delay("strokeGapMs")) {
                self.stroke =
                    Some(Stroke { extreme: (x, y), at: now, horizontal: false, direction: 0, turns: 0 });
            } else if let Some(p) = &mut self.stroke {
                let dx = x - p.extreme.0;
                let dy = y - p.extreme.1;
                if p.direction == 0 {
                    p.horizontal = dx.abs() >= dy.abs();
                }
                let delta = if p.horizontal { dx } else { dy };
                let distance = (self.size as f64 / 8.).clamp(9., 32.) * self.dpi;
                if delta * p.direction > 0 || delta.abs() as f64 >= distance {
                    if delta * p.direction < 0 {
                        p.turns += 1;
                    }
                    p.extreme = (x, y);
                    p.at = now;
                    p.direction = delta.signum();
                    if p.turns >= 2 {
                        self.cancel_hover();
                        self.next_stroke = Some(now + delay("repeatMs"));
                        return Movement::Pet;
                    }
                }
            }
        }
        if entering {
            Movement::Enter
        } else {
            Movement::None
        }
    }

    /// The cursor may remain here all day. After the preview there is no
    /// further deadline until the pointer actually leaves and comes back.
    pub fn hover(&mut self, now: Instant, badge: bool, due: &mut impl FnMut(Duration)) -> (bool, bool) {
        let Some(start) = self.entered else { return (false, false) };
        let elapsed = now.saturating_duration_since(start);
        let first = delay("hoverMs");
        if elapsed < first {
            due(first - elapsed);
            return (false, false);
        }
        let show = delay("batteryDelayMs");
        let end = show + delay("batteryShowMs");
        let greet = !self.noticed && elapsed < show;
        self.noticed = true;
        if badge && elapsed < end {
            due(if elapsed < show { show } else { end } - elapsed);
        } else {
            self.entered = None;
        }
        (greet, badge && (show..end).contains(&elapsed))
    }

    pub fn tap(&mut self, point: (i32, i32), now: Instant, interval: Duration) -> bool {
        let double = self.last_tap.take().is_some_and(|(then, (x, y))| {
            now.duration_since(then) <= interval
                && (x - point.0).abs().max((y - point.1).abs()) as f64 <= 5. * self.dpi
        });
        if !double {
            self.last_tap = Some((now, point));
        }
        double
    }
}

#[derive(Clone, Copy)]
pub(super) struct Mark {
    pub kind: &'static str,
    pub start: Instant,
}
impl Mark {
    pub fn sample(
        self,
        now: Instant,
        still: bool,
        due: &mut impl FnMut(Duration),
    ) -> Option<(&'static Frame, f32, f32)> {
        let end = self.start + delay("markMs");
        if now >= end {
            return None;
        }
        macro_rules! glyph {
            ($name:literal) => {{
                static IMAGE: LazyLock<Frame> = LazyLock::new(|| {
                    Frame::png(include_bytes!(concat!(
                        "../../../../../assets/companion/mark-",
                        $name,
                        ".png"
                    )))
                    .expect("built-in interaction icon")
                });
                &*IMAGE
            }};
        }
        let image = match self.kind {
            "hover" => glyph!("hover"),
            "poke" => glyph!("poke"),
            _ => glyph!("happy"),
        };
        let t = now.saturating_duration_since(self.start).as_secs_f32() / delay("markMs").as_secs_f32();
        // Short overshoot, a readable hold, then drift up. Reuse the scene's
        // deadline timer; reduced motion needs only the expiry.
        let (scale, lift) = if still {
            (1., 0.)
        } else if t < 0.18 {
            (0.56 + 3. * t, 0.32 - 1.8 * t)
        } else if t < 0.34 {
            (1.1 - 0.625 * (t - 0.18), 0.)
        } else if t < 0.65 {
            (1., 0.)
        } else {
            let u = (t - 0.65) / 0.35;
            (1. - 0.65 * u, -0.4 * u)
        };
        let rest = end - now;
        due(if still {
            rest
        } else if (0.34..0.65).contains(&t) {
            rest.min(delay("markMs").mul_f32(0.65 - t))
        } else {
            rest.min(Duration::from_millis(50))
        });
        Some((image, scale, lift))
    }
}

pub(super) fn draw_mark(
    c: &Canvas,
    width: i32,
    height: i32,
    local: bool,
    (image, scale, lift): (&Frame, f32, f32),
) {
    let original = (width as f32 * 0.21).clamp(22., 54.);
    let d = (original * scale).round() as i32;
    let (left, top) = if local { (0.17, 0.22) } else { (0.08, 0.17) };
    let x = (c.width - width) / 2 + (width as f32 * left).round() as i32 - d / 2;
    let y = c.height - height + (height as f32 * top + original * lift).round() as i32 - d / 2;
    c.image(image, [x.max(0), y.max(0), d, d]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_visit_has_one_short_preview_and_two_strokes_ignore_jitter() {
        let mut p = Pointer { dpi: 1.5, size: 160, ..Default::default() };
        let now = Instant::now();
        let at = |ms| now + Duration::from_millis(ms);
        assert_eq!(p.moved((0, 20), now), Movement::Enter);
        assert_eq!(p.hover(at(410), true, &mut |_| {}), (false, false));
        assert_eq!(p.hover(at(430), true, &mut |_| {}), (true, false));
        assert_eq!(p.hover(at(1400), true, &mut |_| {}), (false, true));
        assert_eq!(p.hover(at(4000), true, &mut |_| panic!("still polling")), (false, false));
        for x in [20, 40, 60, 63, 61, 62, 64, 45, 34] {
            assert_eq!(p.moved((x, 20), at(4200)), Movement::None);
        }
        assert_eq!(p.moved((30, 20), at(4250)), Movement::None);
        assert_eq!(p.moved((65, 20), at(4330)), Movement::Pet);
        for x in [2, 80, 2, 80] {
            assert_eq!(p.moved((x, 20), at(4420)), Movement::None);
        }
        assert_eq!(p.hover(at(4500), true, &mut |_| panic!("preview after petting")), (false, false));
        p.leave();
        p.moved((55, 20), at(6500));
        p.leave();
        assert_eq!(p.hover(at(7000), true, &mut |_| panic!("off the pet")), (false, false));
    }

    #[test]
    fn tap_is_immediate_and_only_paired_with_a_nearby_click() {
        let mut p = Pointer { dpi: 1., ..Default::default() };
        let now = Instant::now();
        let interval = Duration::from_millis(500);
        assert!(!p.tap((0, 0), now, interval));
        assert!(!p.tap((30, 0), now, interval));
        assert!(p.tap((33, 0), now, interval));
        assert!(!p.tap((33, 0), now, interval));
        p.cancel_press();
        assert!(!p.tap((33, 0), now, interval));
        assert!(!p.tap((33, 0), now + interval * 2, interval));
    }
}
