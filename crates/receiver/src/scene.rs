//! Making recordings with a known answer.
//!
//! A real recording never comes with the exact truth. A made-up one does. This
//! puts a radio somewhere, works out what every satellite would sound like from
//! there, buries it all in noise, and can add someone trying to spoil it.
//!
//! The samples only ever go to the receiver in this program. Nothing here
//! writes them to a file, because played through a transmitter they could
//! mislead other people's receivers.

use crate::geo::{Place, Vec3, norm, sub};
use crate::message::subframe;
use crate::nav::SUBFRAME;
use crate::orbit::{EARTH_RATE, Ephemeris};
use crate::solve::troposphere;
use crate::{C, C32, CHIP_RATE, CHIPS, L1, code};

/// Seconds over which a satellite's motion is treated as a straight line.
const STRIDE: f64 = 0.01;
/// Satellites lower than this many degrees are behind something.
const HORIZON: f64 = 10.0;

/// A radio, what is above it, and who is interfering.
#[derive(Clone, Debug)]
pub struct Scene {
    pub satellites: Vec<Ephemeris>,
    /// GPS time of week at the first sample.
    pub start: f64,
    /// Samples per second.
    pub rate: f64,
    pub path: Path,
    /// Carrier-to-noise density of a satellite straight overhead, in dB-Hz.
    pub strength: f64,
    /// Size of the reflections off nearby surfaces, compared with the signals
    /// themselves. Open ground gives about 0.1 and a street of tall buildings 0.5.
    pub reflections: f64,
    /// Fraction by which the radio's clock runs fast.
    pub oscillator: f64,
    pub threat: Option<Threat>,
    /// Changes the noise and nothing else.
    pub seed: u64,
}

/// Where something is over time: standing still, or moving at a steady speed
/// in a line or a circle.
#[derive(Clone, Copy, Debug, Default)]
pub struct Path {
    pub start: Place,
    /// Meters a second over the ground.
    pub speed: f64,
    /// Radians clockwise from north at the start.
    pub heading: f64,
    /// Radians a second, clockwise.
    pub turn: f64,
}

#[derive(Clone, Copy, Debug)]
pub enum Threat {
    /// Noise over the whole band, from something that passes by.
    Jammer {
        /// Seconds into the recording at which it is closest.
        closest: f64,
        /// Seconds either side of that at which it is half as loud.
        width: f64,
        /// How far it stands above the ordinary noise at its closest, in dB.
        power: f64,
    },
    /// Signals that copy the satellites, for a place the radio isn't in.
    Spoofer(Spoofer),
}

#[derive(Clone, Copy, Debug)]
pub struct Spoofer {
    /// When it starts sending, in seconds into the recording.
    pub from: f64,
    /// How much louder it is than a satellite straight overhead, in dB.
    pub advantage: f64,
    /// Where it pretends the radio is.
    pub path: Path,
    /// How far out its clock is, in seconds.
    pub delay: f64,
    /// If set, it starts in step with the real signals and eases away from
    /// them between these two moments. Otherwise it doesn't match them at all.
    pub pull: Option<(f64, f64)>,
}

impl Path {
    pub fn still(start: Place) -> Self {
        Self { start, ..Default::default() }
    }

    pub fn at(&self, time: f64) -> Place {
        // Meters north and east since the start.
        let (north, east) = if self.turn.abs() < 1e-9 {
            let (sin, cos) = self.heading.sin_cos();
            (self.speed * time * cos, self.speed * time * sin)
        } else {
            let radius = self.speed / self.turn;
            let (from, to) = (self.heading, self.heading + self.turn * time);
            (radius * (to.sin() - from.sin()), radius * (from.cos() - to.cos()))
        };
        let [e, n, _] = self.start.axes();
        let [x, y, z] = self.start.to_ecef();
        let moved = Place::from_ecef([
            x + e[0] * east + n[0] * north,
            y + e[1] * east + n[1] * north,
            z + e[2] * east + n[2] * north,
        ]);
        // Going straight on would leave the ground, which curves away.
        Place { height: self.start.height, ..moved }
    }
}

/// From 0 to 1 with no sudden starts or stops.
fn ease(x: f64) -> f64 {
    let x = x.clamp(0.0, 1.0);
    x * x * x * (x * (6.0 * x - 15.0) + 10.0)
}

fn ratio(db: f64) -> f64 {
    10f64.powf(db / 10.0)
}

/// Whose version of events a signal follows.
#[derive(Clone, Copy)]
enum Sender {
    Satellite,
    /// The satellite again, off something nearby.
    Reflection {
        /// Meters further that it travels, and how fast that changes.
        extra: f64,
        gaining: f64,
        size: f64,
    },
    Spoofer(Spoofer),
}

impl Scene {
    /// Satellites above the horizon at some place when the recording starts.
    pub fn visible(&self, from: Place) -> impl Iterator<Item = &Ephemeris> {
        self.satellites.iter().filter(move |e| from.look_at(e.position(self.start)).1.to_degrees() > HORIZON)
    }

    /// Where a sender's signals say the radio is, `time` seconds in, and by
    /// how many seconds they are late.
    fn story(&self, sender: Sender, time: f64) -> (Vec3, f64, f64) {
        let real = self.path.at(time);
        let spoofer = match sender {
            Sender::Satellite => return (real.to_ecef(), real.height, 0.0),
            Sender::Reflection { extra, gaining, .. } => {
                return (real.to_ecef(), real.height, (extra + gaining * time) / C);
            }
            Sender::Spoofer(spoofer) => spoofer,
        };
        let fake = spoofer.path.at(time);
        let Some((from, to)) = spoofer.pull else {
            return (fake.to_ecef(), fake.height, spoofer.delay);
        };
        let share = ease((time - from) / (to - from));
        let (a, b) = (real.to_ecef(), fake.to_ecef());
        let between = std::array::from_fn(|i| a[i] + share * (b[i] - a[i]));
        (between, real.height + share * (fake.height - real.height), share * spoofer.delay)
    }

    /// Meters to a satellite for a signal arriving `time` seconds in, and the
    /// satellite's clock when it left.
    fn range(&self, e: &Ephemeris, sender: Sender, time: f64) -> (f64, f64) {
        let (receiver, height, late) = self.story(sender, time);
        let place = Place::from_ecef(receiver);
        let arrives = self.start + time;
        let mut travel = 0.07;
        for _ in 0..5 {
            let [x, y, z] = e.position(arrives - travel);
            let (sin, cos) = (EARTH_RATE * travel).sin_cos();
            let satellite = [x * cos + y * sin, y * cos - x * sin, z];
            let (_, elevation) = place.look_at(satellite);
            let air = troposphere(elevation, height);
            travel = (norm(sub(satellite, receiver)) + air) / C + late;
        }
        (travel * C, arrives - travel + e.clock_error(arrives - travel))
    }

    /// Size of a signal compared with the noise in one hertz.
    fn amplitude(&self, e: &Ephemeris, sender: Sender, time: f64) -> f32 {
        let direct = || {
            // Antennas hear least near the horizon.
            let up = self.path.start.look_at(e.position(self.start + time)).1.sin();
            ratio(self.strength - 7.0 * (1.0 - up)).sqrt()
        };
        match sender {
            Sender::Satellite => direct() as f32,
            Sender::Reflection { size, .. } => (size * direct()) as f32,
            // They all come out of one antenna, so they are all as loud.
            Sender::Spoofer(s) if time >= s.from => {
                let fade = if s.pull.is_some() { ease((time - s.from) / 4.0) } else { 1.0 };
                (fade * ratio(self.strength + s.advantage).sqrt()) as f32
            }
            Sender::Spoofer(_) => 0.0,
        }
    }

    /// Times the ordinary noise power.
    fn noise(&self, time: f64) -> f64 {
        match self.threat {
            Some(Threat::Jammer { closest, width, power }) => {
                1.0 + ratio(power) / (1.0 + ((time - closest) / width).powi(2))
            }
            _ => 1.0,
        }
    }
}

/// One signal being made.
struct Source {
    ephemeris: Ephemeris,
    sender: Sender,
    /// The code repeated twice and a bit, so that a period can start anywhere.
    chips: Vec<f32>,
    /// Which subframe `bits` holds.
    count: i64,
    bits: Vec<f32>,
    phase: f64,
}

/// Makes a scene's samples, a hundredth of a second at a time.
pub struct Generator {
    scene: Scene,
    sources: Vec<Source>,
    random: Random,
    /// Blocks made so far.
    index: u64,
}

impl Generator {
    pub fn new(scene: Scene) -> Self {
        let source = |e: &Ephemeris, sender: Sender| {
            let chips = code::chips(e.prn);
            let turned = match sender {
                Sender::Satellite => 0.37,
                Sender::Reflection { .. } => 0.83,
                Sender::Spoofer(_) => 0.61,
            };
            Source {
                ephemeris: e.clone(),
                sender,
                chips: chips.iter().cycle().take(2 * CHIPS).map(|&c| c as f32).collect(),
                count: -1,
                bits: Vec::new(),
                phase: (e.prn as f64 * turned).fract(),
            }
        };
        let mut random = Random(0x9e37_79b9_7f4a_7c15 ^ scene.seed.wrapping_mul(0xd134_2543_de82_ef95));
        let mut sources: Vec<Source> =
            scene.visible(scene.path.start).map(|e| source(e, Sender::Satellite)).collect();
        if scene.reflections > 0.0 {
            for e in scene.visible(scene.path.start) {
                // Most reflections come from close by, and a few from far off.
                let extra = 8.0 + 350.0 * random.fraction().powi(3);
                let gaining = 0.1 * (random.fraction() - 0.5);
                let size = scene.reflections * random.fraction();
                sources.push(source(e, Sender::Reflection { extra, gaining, size }));
            }
        }
        if let Some(Threat::Spoofer(spoofer)) = scene.threat {
            // Easing away from the real signals only works with the same satellites.
            let from = if spoofer.pull.is_some() { scene.path.start } else { spoofer.path.start };
            sources.extend(scene.visible(from).map(|e| source(e, Sender::Spoofer(spoofer))));
        }
        Self { scene, sources, random, index: 0 }
    }

    /// Seconds made so far, by the radio's clock.
    pub fn time(&self) -> f64 {
        (self.index * self.block() as u64) as f64 / self.scene.rate
    }

    fn block(&self) -> usize {
        (STRIDE * self.scene.rate) as usize
    }

    /// Adds the next hundredth of a second to `out`.
    pub fn step(&mut self, out: &mut Vec<C32>) {
        let block = self.block();
        // A fast clock squeezes more samples into each true second.
        let rate = self.scene.rate * (1.0 + self.scene.oscillator);
        let from = (self.index * block as u64) as f64 / rate;
        let to = ((self.index + 1) * block as u64) as f64 / rate;
        self.index += 1;

        let start = out.len();
        // With this much in each component, the noise in one hertz is one.
        let sigma = (self.scene.rate / 2.0 * self.scene.noise(from)).sqrt() as f32;
        out.extend((0..block).map(|_| C32::new(self.random.next() * sigma, self.random.next() * sigma)));
        for source in &mut self.sources {
            let amplitude = self.scene.amplitude(&source.ephemeris, source.sender, from);
            let (range, sent) = self.scene.range(&source.ephemeris, source.sender, from);
            let (next_range, next_sent) = self.scene.range(&source.ephemeris, source.sender, to);
            // Closing on the satellite raises the carrier. A fast clock makes
            // everything look lower.
            let hertz = -(next_range - range) / (to - from) * L1 / C;
            let turns = (hertz - self.scene.oscillator * L1) / rate;
            source.add(&mut out[start..], sent, (next_sent - sent) / block as f64, turns, amplitude);
        }
    }
}

impl Source {
    /// Adds this signal to `out`. `sent` is the satellite's clock for the first
    /// sample and `step` how much it moves for each one after.
    fn add(&mut self, out: &mut [C32], sent: f64, step: f64, turns: f64, amplitude: f32) {
        const FRACTION: u32 = 20;
        const ONE: f64 = (1u32 << FRACTION) as f64;
        const LANES: usize = 8;
        let first_phase = self.phase;
        self.phase = (self.phase + turns * out.len() as f64).fract();
        if amplitude == 0.0 {
            return;
        }
        // One code period at a time, because the data can only change between.
        let mut at = 0;
        while at < out.len() {
            let time = sent + step * at as f64;
            let period = (time * 1000.0 + 1e-9).floor();
            let into = (time - period / 1000.0).max(0.0);
            let end = (at + ((0.001 - into) / step).ceil().max(1.0) as usize).min(out.len());
            let sign = amplitude * self.bit(period as i64);

            let mut chip = (into * CHIP_RATE * ONE) as u32;
            let advance = (step * CHIP_RATE * ONE).round() as u32;
            let phase = first_phase + turns * at as f64;
            let mut wave: [C32; LANES] =
                std::array::from_fn(|i| C32::turn(phase + turns * i as f64) * C32::new(sign, 0.0));
            let ahead = C32::turn(turns * LANES as f64);
            for samples in out[at..end].chunks_mut(LANES) {
                for (s, w) in samples.iter_mut().zip(&mut wave) {
                    let c = self.chips[(chip >> FRACTION) as usize];
                    s.re += w.re * c;
                    s.im += w.im * c;
                    *w = *w * ahead;
                    chip += advance;
                }
            }
            at = end;
        }
    }

    /// The data bit being sent in some millisecond of the week.
    fn bit(&mut self, period: i64) -> f32 {
        let count = period.div_euclid((SUBFRAME * 1000.0) as i64);
        if count != self.count {
            self.count = count;
            self.bits = subframe(&self.ephemeris, count as f64 * SUBFRAME);
        }
        self.bits[(period.rem_euclid((SUBFRAME * 1000.0) as i64) / 20) as usize]
    }
}

/// Normally distributed random numbers that are the same on every run.
struct Random(u64);

impl Random {
    /// A number from 0 to 1, with none more likely than another.
    fn fraction(&mut self) -> f64 {
        self.next();
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }

    fn next(&mut self) -> f32 {
        // The sum of a few uniform numbers is close enough to a bell curve,
        // and much faster than an exact one.
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        let bits = self.0;
        let sum: u32 = (0..4).map(|i| (bits >> (16 * i) & 0xffff) as u32).sum();
        // Four uniforms on 0..65536 have variance 4 * 65536² / 12.
        (sum as f32 - 131_070.0) / 37_837.2
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn noise_has_unit_variance_and_no_offset() {
        let mut random = Random(1);
        let n = 100_000;
        let values: Vec<f32> = (0..n).map(|_| random.next()).collect();
        let mean = values.iter().sum::<f32>() / n as f32;
        let variance = values.iter().map(|v| v * v).sum::<f32>() / n as f32;
        assert!(mean.abs() < 0.02 && (variance - 1.0).abs() < 0.02, "{mean} {variance}");
    }

    #[test]
    fn paths_cover_the_right_ground() {
        let start = Place::degrees(40.0, -74.0, 10.0);
        let line = Path { start, speed: 25.0, heading: 0.5, turn: 0.0 };
        let gone = norm(sub(line.at(60.0).to_ecef(), start.to_ecef()));
        assert!((gone - 1500.0).abs() < 1.0, "{gone}");
        // A full circle ends where it began, and is widest half way.
        let circle = Path { turn: std::f64::consts::TAU / 60.0, ..line };
        assert!(norm(sub(circle.at(60.0).to_ecef(), start.to_ecef())) < 0.1);
        let across = norm(sub(circle.at(30.0).to_ecef(), start.to_ecef()));
        assert!((across - 1500.0 / std::f64::consts::PI).abs() < 1.0, "{across}");
    }
}
