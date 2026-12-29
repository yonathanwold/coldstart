//! Where a satellite was, and what its clock read, from the numbers it sent.
//!
//! The layout and the algorithm come from IS-GPS-200, tables 20-I to 20-IV.

use crate::C;
use crate::nav::{WORDS, field};
use std::f64::consts::PI;

/// Earth's gravitational constant in m³/s², as GPS defines it.
const MU: f64 = 3.986_005e14;
/// Earth's rotation rate in rad/s, as GPS defines it.
pub const EARTH_RATE: f64 = 7.292_115_146_7e-5;
const WEEK: f64 = 604_800.0;

/// A satellite's clock and orbit, good for a couple of hours.
///
/// Angles are in radians, distances in meters, times in seconds.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ephemeris {
    pub prn: u8,
    /// Week number as sent: ten bits, so it wraps every 19.6 years.
    pub week: u32,
    pub health: u32,
    /// Ties together the three subframes of one upload.
    pub issue: u32,
    /// Difference between the group delays of L1 and L2.
    pub group_delay: f64,
    pub clock_time: f64,
    pub clock: [f64; 3],

    pub orbit_time: f64,
    pub root_axis: f64,
    pub eccentricity: f64,
    pub inclination: f64,
    pub inclination_rate: f64,
    pub node: f64,
    pub node_rate: f64,
    pub perigee: f64,
    pub mean_anomaly: f64,
    pub motion_correction: f64,
    /// Cosine and sine corrections to latitude, radius and inclination.
    pub latitude: [f64; 2],
    pub radius: [f64; 2],
    pub tilt: [f64; 2],
}

type Words = [Option<u32>; WORDS];

/// The sign bit is the first bit of the field.
fn signed(value: u32, bits: u32) -> f64 {
    ((value << (32 - bits)) as i32 >> (32 - bits)) as f64
}

fn scale(power: i32) -> f64 {
    2f64.powi(power)
}

impl Ephemeris {
    /// Builds an ephemeris if every word it needs has arrived.
    pub fn from_words(prn: u8, one: &Words, two: &Words, three: &Words) -> Option<Self> {
        // Word numbers here count from 1, as in the specification.
        let a = |word: usize, first, length| Some(field(one[word - 1]?, first, length));
        let b = |word: usize, first, length| Some(field(two[word - 1]?, first, length));
        let c = |word: usize, first, length| Some(field(three[word - 1]?, first, length));
        // Some 32-bit numbers are split: eight bits end one word and the rest
        // fill the next.
        let long = |s: &Words, word: usize| Some(field(s[word - 1]?, 17, 8) << 24 | s[word]?);

        let issue = b(3, 1, 8)?;
        if a(8, 1, 8)? != issue || c(10, 1, 8)? != issue {
            // The satellite switched to a new upload between subframes.
            return None;
        }
        Some(Self {
            prn,
            issue,
            week: a(3, 1, 10)?,
            health: a(3, 17, 6)?,
            group_delay: signed(a(7, 17, 8)?, 8) * scale(-31),
            clock_time: a(8, 9, 16)? as f64 * 16.0,
            clock: [
                signed(a(10, 1, 22)?, 22) * scale(-31),
                signed(a(9, 9, 16)?, 16) * scale(-43),
                signed(a(9, 1, 8)?, 8) * scale(-55),
            ],
            orbit_time: b(10, 1, 16)? as f64 * 16.0,
            root_axis: long(two, 8)? as f64 * scale(-19),
            eccentricity: long(two, 6)? as f64 * scale(-33),
            inclination: signed(long(three, 5)?, 32) * scale(-31) * PI,
            inclination_rate: signed(c(10, 9, 14)?, 14) * scale(-43) * PI,
            node: signed(long(three, 3)?, 32) * scale(-31) * PI,
            node_rate: signed(c(9, 1, 24)?, 24) * scale(-43) * PI,
            perigee: signed(long(three, 7)?, 32) * scale(-31) * PI,
            mean_anomaly: signed(long(two, 4)?, 32) * scale(-31) * PI,
            motion_correction: signed(b(4, 1, 16)?, 16) * scale(-43) * PI,
            latitude: [signed(b(6, 1, 16)?, 16) * scale(-29), signed(b(8, 1, 16)?, 16) * scale(-29)],
            radius: [signed(c(7, 1, 16)?, 16) * scale(-5), signed(b(3, 9, 16)?, 16) * scale(-5)],
            tilt: [signed(c(3, 1, 16)?, 16) * scale(-29), signed(c(5, 1, 16)?, 16) * scale(-29)],
        })
    }

    /// How fast it goes around, in radians a second.
    pub fn motion(&self) -> f64 {
        (MU / self.root_axis.powi(6)).sqrt() + self.motion_correction
    }

    fn eccentric_anomaly(&self, since: f64) -> f64 {
        let mean = self.mean_anomaly + self.motion() * since;
        let mut anomaly = mean;
        for _ in 0..10 {
            let error = anomaly - self.eccentricity * anomaly.sin() - mean;
            anomaly -= error / (1.0 - self.eccentricity * anomaly.cos());
        }
        anomaly
    }

    /// How far ahead of GPS time the satellite's clock is, in seconds, at
    /// `time` seconds into the week.
    pub fn clock_error(&self, time: f64) -> f64 {
        let since = wrap(time - self.clock_time);
        let anomaly = self.eccentric_anomaly(wrap(time - self.orbit_time));
        // The orbit is slightly oval, so the clock's height and speed change
        // and relativity makes it run a little fast, then a little slow.
        let relativity = -2.0 * MU.sqrt() / (C * C) * self.eccentricity * self.root_axis * anomaly.sin();
        self.clock[0] + since * (self.clock[1] + since * self.clock[2]) + relativity - self.group_delay
    }

    /// Position in meters at `time` seconds into the week, in axes that turn
    /// with the Earth.
    pub fn position(&self, time: f64) -> [f64; 3] {
        let since = wrap(time - self.orbit_time);
        let anomaly = self.eccentric_anomaly(since);
        let e = self.eccentricity;
        let true_anomaly = ((1.0 - e * e).sqrt() * anomaly.sin()).atan2(anomaly.cos() - e);

        // Small corrections that repeat twice an orbit, from Earth's bulge.
        let argument = true_anomaly + self.perigee;
        let (sin2, cos2) = (2.0 * argument).sin_cos();
        let correct = |[cos, sin]: [f64; 2]| cos * cos2 + sin * sin2;
        let argument = argument + correct(self.latitude);
        let axis = self.root_axis * self.root_axis;
        let radius = axis * (1.0 - e * anomaly.cos()) + correct(self.radius);
        let inclination = self.inclination + correct(self.tilt) + self.inclination_rate * since;

        let (y, x) = argument.sin_cos();
        let (x, y) = (radius * x, radius * y);
        let node = self.node + (self.node_rate - EARTH_RATE) * since - EARTH_RATE * self.orbit_time;
        let (sin_node, cos_node) = node.sin_cos();
        let (sin_tilt, cos_tilt) = inclination.sin_cos();
        [x * cos_node - y * cos_tilt * sin_node, x * sin_node + y * cos_tilt * cos_node, y * sin_tilt]
    }
}

/// Brings a time difference into half a week either way.
fn wrap(seconds: f64) -> f64 {
    (seconds + WEEK / 2.0).rem_euclid(WEEK) - WEEK / 2.0
}

/// A rough model of how much the ionosphere slows the signal, sent once every
/// 12.5 minutes in subframe 4.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ionosphere {
    alpha: [f64; 4],
    beta: [f64; 4],
}

impl Ionosphere {
    pub fn from_words(four: &Words) -> Option<Self> {
        // Page 18 carries the number 56.
        let get = |word: usize, first| Some(signed(field(four[word - 1]?, first, 8), 8));
        if field(four[2]?, 3, 6) != 56 {
            return None;
        }
        Some(Self {
            alpha: [
                get(3, 9)? * scale(-30),
                get(3, 17)? * scale(-27),
                get(4, 1)? * scale(-24),
                get(4, 9)? * scale(-24),
            ],
            beta: [
                get(4, 17)? * scale(11),
                get(5, 1)? * scale(14),
                get(5, 9)? * scale(16),
                get(5, 17)? * scale(16),
            ],
        })
    }

    /// Delay in meters (IS-GPS-200, figure 20-4). Angles are in radians and
    /// `time` is seconds into the week.
    pub fn delay(&self, latitude: f64, longitude: f64, azimuth: f64, elevation: f64, time: f64) -> f64 {
        // The model works in half turns.
        let (latitude, longitude, elevation) = (latitude / PI, longitude / PI, elevation / PI);
        let angle = 0.0137 / (elevation + 0.11) - 0.022;
        let pierce_latitude = (latitude + angle * azimuth.cos()).clamp(-0.416, 0.416);
        let pierce_longitude = longitude + angle * azimuth.sin() / (pierce_latitude * PI).cos();
        let magnetic = pierce_latitude + 0.064 * ((pierce_longitude - 1.617) * PI).cos();
        let local = (43_200.0 * pierce_longitude + time).rem_euclid(86_400.0);
        let series = |k: &[f64; 4]| k[0] + magnetic * (k[1] + magnetic * (k[2] + magnetic * k[3]));
        let amplitude = series(&self.alpha).max(0.0);
        let period = series(&self.beta).max(72_000.0);
        let phase = 2.0 * PI * (local - 50_400.0) / period;
        let slant = 1.0 + 16.0 * (0.53 - elevation).powi(3);
        let bump = if phase.abs() < 1.57 {
            amplitude * (1.0 - phase.powi(2) / 2.0 + phase.powi(4) / 24.0)
        } else {
            0.0
        };
        C * slant * (5e-9 + bump)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_fields_extend_their_sign() {
        assert_eq!(signed(0xff, 8), -1.0);
        assert_eq!(signed(0x7f, 8), 127.0);
        assert_eq!(signed(0x8000_0000, 32), -2147483648.0);
    }

    #[test]
    fn a_circular_orbit_keeps_its_height_and_speed() {
        let orbit = Ephemeris { root_axis: 5153.6, inclination: 0.96, ..Default::default() };
        let radius = |p: [f64; 3]| p.iter().map(|v| v * v).sum::<f64>().sqrt();
        let axis = 5153.6f64.powi(2);
        for time in [0.0, 1000.0, 5000.0] {
            assert!((radius(orbit.position(time)) - axis).abs() < 1e-3);
        }
        // Undo Earth's rotation, then compare with the speed of a circular orbit.
        let still = |time: f64| {
            let [x, y, z] = orbit.position(time);
            let (sin, cos) = (EARTH_RATE * time).sin_cos();
            [x * cos - y * sin, x * sin + y * cos, z]
        };
        let (a, b) = (still(100.0), still(100.1));
        let speed = radius([b[0] - a[0], b[1] - a[1], b[2] - a[2]]) / 0.1;
        assert!((speed - (MU / axis).sqrt()).abs() < 0.01);
    }
}
