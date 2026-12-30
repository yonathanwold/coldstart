//! Deciding whether the signals are what they claim to be.
//!
//! Civilian GPS signals carry no proof of where they come from, so anyone with
//! a transmitter can copy them. What a copy can't do is remove the originals.
//! They are still arriving underneath, and that is what gives most fakes away.
//!
//! The strongest sign is hearing a satellite twice. The idea of following the
//! second signal instead of ignoring it comes from Ranganathan, Ólafsdóttir and
//! Capkun, "SPREE: A Spoofing Resistant GPS Receiver" (2016).

use crate::geo::{Vec3, norm, sub};
use crate::receiver::{Channel, INTERVAL, Id, faintest};
use crate::solve::Fix;
use crate::track::{TAP, TAPS};
use std::collections::VecDeque;

/// Satellites that have to have something wrong with them, where one heard twice
/// counts double unless it could be a reflection. More at once is somebody's work.
const ENOUGH: usize = 3;
/// Chips by which a reflection can be late and still be strong enough to follow.
/// This is about 1.5 km.
const ECHO: f64 = 5.0;
/// Decibel-hertz that a signal needs before its shape means anything. A fake has
/// to be stronger than this to be listened to.
const LEGIBLE: f64 = 37.0;
/// How far the match can stray above a clean triangle, where its peak is 1,
/// before the signal and after it. Reflections have further to travel, so they
/// always come after. Nothing innocent comes before.
const BUMP: [f32; 2] = [0.18, 0.35];
/// Seconds of matches averaged to get the noise out of them.
const AVERAGED: usize = 3;
/// Seconds in a row that it has to stray.
const BENT_FOR: u32 = 2;
/// Rise in dB across the whole band that ordinary radios don't show.
const LOUD: f64 = 3.0;
/// Rise that drowns satellites out.
const DROWNING: f64 = 6.0;
/// Decibel-hertz that a satellite has at most when it can't be heard any more.
const GONE: f64 = 25.0;
/// Seconds for which a satellite that went quiet still counts.
const MISSED: f64 = 600.0;
/// Sudden rise in dB of most satellites at once.
const STRONGER: f64 = 5.0;
/// Degrees by which all carriers can start to wobble together.
const WOBBLE: f64 = 3.5;
/// Seconds between the satellites getting stronger and starting to wobble for the
/// two to have the same cause.
const TOGETHER: f64 = 10.0;
/// Meters that the position or the clock can jump.
const LEAP: f64 = 75.0;
/// Seconds for which a warning stands after the last sign of trouble.
const LINGER: f64 = 5.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Verdict {
    /// Too early to say.
    #[default]
    Unknown,
    /// Nothing out of the ordinary.
    Clear,
    /// Something a fake or a jammer would do, but not enough to be sure.
    Odd,
    /// Noise is drowning the satellites.
    Jammed,
    /// Some of these signals are fake.
    Fake,
}

/// What the checks found at one moment.
#[derive(Clone, Debug, Default)]
pub struct Report {
    pub verdict: Verdict,
    /// Satellites heard twice.
    pub twins: Vec<u8>,
    /// Satellites whose signal has another on top of it.
    pub bent: Vec<u8>,
    /// Decibels that the noise rose: by the power across the band, or by how
    /// far most satellites have sunk, whichever is more.
    pub noise: f64,
    /// Decibels by which the satellites are stronger than a while ago.
    pub louder: f64,
    /// Degrees by which the carriers wobble together, on top of what they always did.
    pub wobble: f64,
    /// Meters the position and clock moved in the last second that the
    /// receiver's own speed doesn't explain.
    pub leap: f64,
    /// Which of the two positions looks made up, if that can be told.
    pub fake: Option<usize>,
}

/// What the checks have to go on.
pub struct Reading<'a> {
    pub time: f64,
    /// Average power of the samples.
    pub power: f64,
    pub channels: &'a [Channel],
    pub shapes: &'a [(Id, [f32; TAPS])],
    pub fixes: [Option<Fix>; 2],
}

#[derive(Default)]
pub struct Guard {
    /// Power, smoothed over a second, and the least it has been.
    power: Option<(f64, f64)>,
    /// The best each satellite has been, its strength now, and when it was last heard.
    best: Vec<Best>,
    /// Each signal's usual strength.
    usual: Vec<(Id, f64)>,
    bent: Vec<Bent>,
    wobble: Wobble,
    /// When most satellites last got stronger at once.
    stronger: Option<f64>,
    /// Whether everything seems to come from one transmitter.
    captured: bool,
    /// Positions from a second ago until now.
    trail: Vec<Step>,
    /// The last verdict that wasn't clear, and when.
    last: Option<(f64, Verdict)>,
    fake: Option<usize>,
}

/// How a satellite's signal has matched its code lately.
#[derive(Default)]
struct Bent {
    prn: u8,
    /// The last few matches, as powers.
    recent: Vec<[f32; TAPS]>,
    /// Seconds in a row for which it has strayed.
    seconds: u32,
}

struct Best {
    prn: u8,
    best: f64,
    now: f64,
    heard: f64,
}

struct Step {
    time: f64,
    position: Vec3,
    /// Meters that the receiver's clock is ahead.
    clock: f64,
    /// Meters a second, in the Earth's axes and for the clock.
    velocity: Vec3,
    drift: f64,
}

impl Guard {
    pub fn check(&mut self, reading: Reading) -> Report {
        let twins = twins(reading.channels);
        let noise = self.noise(reading.power).max(self.fainter(reading.time, reading.channels));
        let mut bent = self.bent(reading.shapes);
        let legible = |c: &Channel| c.id.copy == 0 && c.tracker.strength > LEGIBLE;
        bent.retain(|prn| reading.channels.iter().any(|c| c.id.prn == *prn && legible(c)));
        let louder = self.louder(reading.channels);
        let (wobble, wobbling) = self.wobble.check(reading.channels);
        if louder > STRONGER {
            self.stronger = Some(reading.time);
        }
        let boosted = self.stronger.is_some_and(|at| reading.time - at < TOGETHER);
        self.captured = wobbling && (self.captured || boosted);
        let leap = self.leap(reading.time, reading.fixes[0].as_ref());

        let doubtful =
            twins.iter().map(|&prn| if echo(reading.channels, prn) { 1 } else { 2 }).sum::<usize>()
                + bent.iter().filter(|prn| !twins.contains(prn)).count();
        let two_places = reading.fixes.iter().all(Option::is_some);
        let now = if doubtful >= ENOUGH || two_places || self.captured {
            Verdict::Fake
        } else if noise > DROWNING {
            Verdict::Jammed
        } else if doubtful > 0 || noise > LOUD || louder > STRONGER || wobbling || leap > LEAP {
            Verdict::Odd
        } else {
            Verdict::Clear
        };
        if now > Verdict::Clear
            && self.last.is_none_or(|(at, last)| now >= last || reading.time - at > LINGER)
        {
            self.last = Some((reading.time, now));
        }
        let verdict = match self.last {
            Some((at, last)) if reading.time - at <= LINGER => last,
            _ if reading.time < 2.0 => Verdict::Unknown,
            _ => now,
        };
        if verdict != Verdict::Fake {
            self.fake = None;
        } else if let Some(fake) = suspect(reading.channels) {
            self.fake = Some(fake);
        } else if self.captured {
            // The transmitter took over the signals that were already being followed.
            self.fake = Some(0);
        }
        Report { verdict, twins, bent, noise, louder, wobble, leap, fake: self.fake }
    }

    /// For when the receiver's idea of the time was wrong, and is about to jump.
    pub fn forget_positions(&mut self) {
        self.trail.clear();
    }

    /// Satellites whose signal has another on top of it.
    fn bent(&mut self, shapes: &[(Id, [f32; TAPS])]) -> Vec<u8> {
        if !shapes.is_empty() {
            let mut before = std::mem::take(&mut self.bent);
            for (id, shape) in shapes.iter().filter(|(id, _)| id.copy == 0) {
                let known = before.iter().position(|b| b.prn == id.prn);
                let mut bent = known.map(|i| before.swap_remove(i)).unwrap_or_default();
                bent.prn = id.prn;
                bent.recent.push(shape.map(|height| height * height));
                if bent.recent.len() > AVERAGED {
                    bent.recent.remove(0);
                }
                let count = bent.recent.len();
                let average = std::array::from_fn(|tap| {
                    (bent.recent.iter().map(|power| power[tap]).sum::<f32>() / count as f32).sqrt()
                });
                let [early, late] = stray(&average);
                let strays = count == AVERAGED && (early > BUMP[0] || late > BUMP[1]);
                bent.seconds = if strays { bent.seconds + 1 } else { 0 };
                self.bent.push(bent);
            }
        }
        self.bent.iter().filter(|b| b.seconds >= BENT_FOR).map(|b| b.prn).collect()
    }

    fn noise(&mut self, power: f64) -> f64 {
        let (smooth, least) = self.power.get_or_insert((power, power));
        *smooth += INTERVAL * (power - *smooth);
        *least = least.min(*smooth);
        10.0 * (*smooth / *least).log10()
    }

    /// How much fainter most satellites are than at their best. Many radios turn
    /// themselves down when it gets loud, which hides a jammer from [`Self::noise`].
    /// The satellites sink into it all the same. So they do when somebody covers
    /// the antenna, and the signals alone can't tell those two apart.
    fn fainter(&mut self, time: f64, channels: &[Channel]) -> f64 {
        for c in channels.iter().filter(settled) {
            let strength = c.tracker.strength;
            match self.best.iter_mut().find(|b| b.prn == c.id.prn) {
                Some(b) => {
                    b.now += INTERVAL * (strength - b.now);
                    b.best = b.best.max(b.now);
                    b.heard = time;
                }
                None => self.best.push(Best { prn: c.id.prn, best: strength, now: strength, heard: time }),
            }
        }
        self.best.retain(|b| time - b.heard < MISSED);
        if self.best.len() < 4 {
            return 0.0;
        }
        let gone = |b: &Best| if time - b.heard > 1.0 { b.now.min(GONE) } else { b.now };
        middle(self.best.iter().map(|b| b.best - gone(b)).collect())
    }

    fn louder(&mut self, channels: &[Channel]) -> f64 {
        /// Seconds over which a signal's usual strength is averaged.
        const USUAL: f64 = 15.0;
        self.usual.retain(|(id, _)| channels.iter().any(|c| c.id == *id));
        let mut changes = Vec::new();
        for c in channels.iter().filter(settled) {
            let strength = c.tracker.strength;
            match self.usual.iter_mut().find(|(id, _)| *id == c.id) {
                Some((_, usual)) => {
                    changes.push(strength - *usual);
                    *usual += INTERVAL / USUAL * (strength - *usual);
                }
                None => self.usual.push((c.id, strength)),
            }
        }
        if changes.len() < 4 { 0.0 } else { middle(changes) }
    }

    fn leap(&mut self, time: f64, fix: Option<&Fix>) -> f64 {
        let Some(fix) = fix else { return 0.0 };
        let Some(motion) = fix.motion else { return 0.0 };
        let [east, north, up] = fix.place.axes();
        let velocity =
            std::array::from_fn(|i| motion.east * east[i] + motion.north * north[i] + motion.up * up[i]);
        let step = Step { time, position: fix.position, clock: fix.clock, velocity, drift: motion.drift };
        // Compare with a second ago, or with the last one before a gap.
        while self.trail.get(1).is_some_and(|s| s.time < time - 1.0 + INTERVAL / 2.0) {
            self.trail.remove(0);
        }
        let leap = self.trail.first().map_or(0.0, |from| {
            let passed = time - from.time;
            let average = |a: f64, b: f64| (a + b) / 2.0 * passed;
            let expected = std::array::from_fn(|i| from.position[i] + average(from.velocity[i], velocity[i]));
            let clock = step.clock - from.clock - average(from.drift, motion.drift);
            // After a gap, nobody knows what the receiver did in between.
            norm(sub(step.position, expected)).max(clock.abs()) / passed.max(1.0).powi(2)
        });
        self.trail.push(step);
        leap
    }
}

/// How much the carriers of all satellites wobble together.
///
/// Every satellite keeps time with an atomic clock of its own, so the only
/// thing that can move all of their carriers at once is the receiver's
/// oscillator, and that one doesn't change from one moment to the next. A
/// transmitter that plays all the satellites has an oscillator too. When it
/// takes over, they all start to wobble in step.
#[derive(Default)]
struct Wobble {
    /// The last few readings, newest last.
    recent: VecDeque<Shared>,
    /// Everything before that, with the old fading out.
    usual: Shared,
    wobbling: bool,
}

/// What the errors of the carrier loops have in common, in square radians, as a
/// weighted sum. The weights are chosen so that their total is also one over the
/// square of how far off the average is likely to be.
#[derive(Clone, Copy, Default)]
struct Shared {
    sum: f64,
    weight: f64,
}

impl Wobble {
    /// Readings that say how it is now, which is two seconds.
    const NOW: usize = 20;
    /// Readings before those that are left out, because it may just be starting.
    const GAP: usize = 30;
    /// Share of the past that is kept from one reading to the next: a minute's worth.
    const KEPT: f64 = 1.0 - INTERVAL / 60.0;
    /// How many times the likely error something has to stand out.
    const SURE: f64 = 5.0;

    /// How many degrees more than usual, and whether that is too much.
    fn check(&mut self, channels: &[Channel]) -> (f64, bool) {
        self.recent.push_back(Shared::of(channels));
        if self.recent.len() > Self::NOW + Self::GAP {
            let old = self.recent.pop_front().expect("there are more than a few");
            // Once it has started, what came before is all there is to go by.
            if !self.wobbling {
                self.usual.sum = self.usual.sum * Self::KEPT + old.sum;
                self.usual.weight = self.usual.weight * Self::KEPT + old.weight;
            }
        }
        let now = self
            .recent
            .iter()
            .rev()
            .take(Self::NOW)
            .fold(Shared::default(), |a, b| Shared { sum: a.sum + b.sum, weight: a.weight + b.weight });
        if now.weight == 0.0 || self.usual.weight == 0.0 {
            return (0.0, self.wobbling);
        }
        let more = now.sum / now.weight - self.usual.sum / self.usual.weight;
        let likely = (1.0 / now.weight + 1.0 / self.usual.weight).sqrt();
        self.wobbling = more > WOBBLE.to_radians().powi(2) + Self::SURE * likely;
        (more.max(0.0).sqrt().to_degrees(), self.wobbling)
    }
}

impl Shared {
    /// Compares the last tenth of a second of every pair of satellites.
    fn of(channels: &[Channel]) -> Self {
        const LENGTH: usize = (INTERVAL * 1000.0) as usize;
        let steady = |c: &&Channel| settled(c) && c.tracker.lock > 0.8;
        // For each millisecond: errors, weights, and both squared.
        let mut sums = [[0.0f64; 4]; LENGTH];
        let mut count = 0;
        for c in channels.iter().filter(steady) {
            let last = &c.tracker.prompts[c.tracker.prompts.len() - LENGTH..];
            let errors: [f64; LENGTH] =
                std::array::from_fn(|i| (last[i].im as f64 / last[i].re as f64).atan());
            let mean = errors.iter().sum::<f64>() / LENGTH as f64;
            // Signal to noise in a millisecond, and from that how far noise turns it.
            let ratio = 10f64.powf(c.tracker.strength / 10.0) / 1000.0;
            let weight = 4.0 * ratio * ratio / (2.0 * ratio + 1.0);
            if errors.iter().all(|e| e.is_finite()) {
                count += 1;
                for (sum, error) in sums.iter_mut().zip(errors) {
                    let e = weight * (error - mean);
                    *sum = [sum[0] + e, sum[1] + weight, sum[2] + e * e, sum[3] + weight * weight];
                }
            }
        }
        if count < 4 {
            return Self::default();
        }
        // The square of a sum, without the squares, is what the pairs add up to.
        sums.iter().fold(Self::default(), |total, [e, w, ee, ww]| Self {
            sum: total.sum + (e * e - ee) / 2.0,
            weight: total.weight + (w * w - ww) / 2.0,
        })
    }
}

/// Signals that are known to be real satellites, or good copies of them, and
/// have been followed for long enough to know how strong they are.
fn settled(c: &&Channel) -> bool {
    c.id.copy == 0 && c.announced && c.tracker.prompts.len() > 2000
}

/// Satellites with two signals, both good enough to read.
fn twins(channels: &[Channel]) -> Vec<u8> {
    let enough = faintest(channels).max(30.0);
    let good = |c: &&Channel| c.decoder.has_bits() && c.tracker.lock > 0.5 && c.tracker.strength > enough;
    let first = channels.iter().filter(good).filter(|c| c.id.copy == 0);
    first
        .filter(|a| channels.iter().filter(good).any(|b| b.id == Id { copy: 1, ..a.id }))
        .map(|c| c.id.prn)
        .collect()
}

/// Whether the second signal could be a reflection of the first: weaker, and a
/// little later.
fn echo(channels: &[Channel], prn: u8) -> bool {
    let find = |copy| channels.iter().find(|c| c.id == Id { prn, copy }).map(|c| &c.tracker);
    let (Some(a), Some(b)) = (find(0), find(1)) else { return false };
    let (strong, weak) = if a.strength > b.strength { (a, b) } else { (b, a) };
    (0.0..ECHO).contains(&weak.behind(strong))
}

/// How far a match strays above the clean triangle it should be, before the
/// signal and after it.
fn stray(shape: &[f32; TAPS]) -> [f32; 2] {
    let mut most = [0.0f32; 2];
    for (tap, &height) in shape.iter().enumerate() {
        let chips = (tap as f64 - (TAPS / 2) as f64) * TAP;
        // The radio's filters round off the tip, so leave that out.
        if chips.abs() >= 0.5 {
            let side = &mut most[(chips > 0.0) as usize];
            *side = side.max(height - (1.0 - chips.abs()).max(0.0) as f32);
        }
    }
    most
}

/// Which story the fakes are telling. To be listened to, a fake has to be
/// louder than the real thing, so of each pair the louder one gets the blame.
fn suspect(channels: &[Channel]) -> Option<usize> {
    let mut votes = [0; 2];
    for a in channels.iter().filter(|c| c.id.copy == 0) {
        let Some(b) = channels.iter().find(|b| b.id == Id { copy: 1, ..a.id }) else { continue };
        let (loud, quiet) = if a.tracker.strength > b.tracker.strength { (a, b) } else { (b, a) };
        if loud.tracker.strength - quiet.tracker.strength < 1.5 {
            continue;
        }
        match (loud.story, quiet.story) {
            (Some(story), _) => votes[story] += 1,
            (None, Some(story)) => votes[1 - story] += 1,
            (None, None) => {}
        }
    }
    let [a, b] = votes;
    (a.max(b) >= 2 && a != b).then_some((b > a) as usize)
}

fn middle(mut values: Vec<f64>) -> f64 {
    values.sort_by(f64::total_cmp);
    values[values.len() / 2]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The match for one signal, with another `chips` later and `size` as big.
    fn match_with(chips: f64, size: f32) -> [f32; TAPS] {
        std::array::from_fn(|tap| {
            let at = (tap as f64 - (TAPS / 2) as f64) * TAP;
            let triangle = |center: f64| (1.0 - (at - center).abs()).max(0.0) as f32;
            triangle(0.0) + size * triangle(chips)
        })
    }

    #[test]
    fn only_a_second_signal_bends_the_match() {
        let bent = |chips, size| {
            let [early, late] = stray(&match_with(chips, size));
            early > BUMP[0] || late > BUMP[1]
        };
        assert!(!bent(0.0, 0.0));
        assert!(bent(0.9, 0.6));
        assert!(bent(-0.7, 0.3));
        assert!(bent(-2.0, 0.3));
        // A reflection comes after the signal and is weaker.
        assert!(!bent(0.4, 0.3));
    }
}
