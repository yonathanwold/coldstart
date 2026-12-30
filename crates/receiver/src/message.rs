//! Writing the message that a satellite sends, for making recordings.
//!
//! The reverse of [`nav`](crate::nav), which reads it.

use crate::nav::{SUBFRAME, WORDS, parity};
use crate::orbit::Ephemeris;
use std::f64::consts::PI;

impl Ephemeris {
    /// The orbit after a trip through the message, which has room for only so
    /// many digits. A receiver can't know it any better than this.
    pub fn rounded(&self) -> Self {
        let [one, two, three] = words(self).map(|s| s.map(Some));
        Self::from_words(self.prn, &one, &two, &three).expect("every word is there")
    }
}

/// Data bits of subframes 1 to 3. The first two words are filled in later,
/// because they depend on the time.
fn words(e: &Ephemeris) -> [[u32; WORDS]; 3] {
    // `value` over `2^power`, as `bits` bits.
    let int = |value: f64, power: i32, bits: u32| {
        (value / 2f64.powi(power)).round() as i64 as u32 & (u32::MAX >> (32 - bits))
    };
    let turns = |radians: f64, power, bits| int(radians / PI, power, bits);
    let mut one = [0; WORDS];
    one[2] = e.week << 14 | e.health << 2;
    one[6] = int(e.group_delay, -31, 8);
    one[7] = e.issue << 16 | int(e.clock_time, 4, 16);
    one[8] = int(e.clock[2], -55, 8) << 16 | int(e.clock[1], -43, 16);
    one[9] = int(e.clock[0], -31, 22) << 2;

    let mut two = [0; WORDS];
    let mean = turns(e.mean_anomaly, -31, 32);
    let eccentricity = int(e.eccentricity, -33, 32);
    let axis = int(e.root_axis, -19, 32);
    two[2] = e.issue << 16 | int(e.radius[1], -5, 16);
    two[3] = turns(e.motion_correction, -43, 16) << 8 | mean >> 24;
    two[4] = mean & 0xff_ffff;
    two[5] = int(e.latitude[0], -29, 16) << 8 | eccentricity >> 24;
    two[6] = eccentricity & 0xff_ffff;
    two[7] = int(e.latitude[1], -29, 16) << 8 | axis >> 24;
    two[8] = axis & 0xff_ffff;
    two[9] = int(e.orbit_time, 4, 16) << 8;

    let mut three = [0; WORDS];
    let node = turns(e.node, -31, 32);
    let inclination = turns(e.inclination, -31, 32);
    let perigee = turns(e.perigee, -31, 32);
    three[2] = int(e.tilt[0], -29, 16) << 8 | node >> 24;
    three[3] = node & 0xff_ffff;
    three[4] = int(e.tilt[1], -29, 16) << 8 | inclination >> 24;
    three[5] = inclination & 0xff_ffff;
    three[6] = int(e.radius[0], -5, 16) << 8 | perigee >> 24;
    three[7] = perigee & 0xff_ffff;
    three[8] = turns(e.node_rate, -43, 24);
    three[9] = e.issue << 16 | turns(e.inclination_rate, -43, 14) << 2;
    [one, two, three]
}

/// The 300 bits of the subframe sent at `time`, as +1 and -1.
pub fn subframe(e: &Ephemeris, time: f64) -> Vec<f32> {
    let count = (time / SUBFRAME).round() as u32;
    let id = count % 5 + 1;
    let mut data = match id {
        1..=3 => words(e)[id as usize - 1],
        // Almanac pages, which the receiver ignores. Alternating bits keep the
        // signal lively.
        _ => [0xaa_aaaa; WORDS],
    };
    data[0] = 0x8b << 16;
    data[1] = ((count + 1) % 100_800) << 7 | id << 2;
    encode(&data)
}

/// The bits of ten words, with their parity.
pub(crate) fn encode(data: &[u32; WORDS]) -> Vec<f32> {
    let mut bits = Vec::with_capacity(300);
    let (mut d29, mut d30) = (0, 0);
    for (index, &plain) in data.iter().enumerate() {
        let mut data = plain;
        if index == 1 || index == 9 {
            // The last two data bits of these words are chosen to make the
            // parity end in two zeros.
            data = (0..4)
                .map(|tail| plain & !3 | tail)
                .find(|&data| parity(data, d29, d30) & 3 == 0)
                .expect("one of the four always works");
        }
        let check = parity(data, d29, d30);
        let sent = if d30 == 1 { !data & 0xff_ffff } else { data } << 6 | check;
        bits.extend((0..30).rev().map(|i| 1.0 - 2.0 * (sent >> i & 1) as f32));
        (d29, d30) = (check >> 1 & 1, check & 1);
    }
    bits
}

#[cfg(test)]
mod tests {
    use crate::sky::satellites;

    #[test]
    fn an_orbit_survives_the_message() {
        for e in satellites(2190, 561_600.0) {
            assert_eq!(e.rounded(), e);
        }
    }
}
