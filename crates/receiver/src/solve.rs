//! Finding the place and time that fit the ranges.
//!
//! The receiver's clock is wrong by an unknown amount, so there are four
//! unknowns: three for position and one for the clock. Four satellites are
//! enough, and any more show how well the answer holds together.

use crate::geo::{Place, Vec3, dot, norm, sub};
use crate::orbit::{EARTH_RATE, Ephemeris, Ionosphere};
use crate::{C, L1};

/// What the receiver knows about one signal at one moment.
#[derive(Clone, Copy)]
pub struct Observation<'a> {
    pub ephemeris: &'a Ephemeris,
    /// The satellite's clock when the signal arriving now was sent.
    pub sent: f64,
    /// Carrier offset in hertz.
    pub carrier: f64,
    /// Carrier-to-noise density in dB-Hz.
    pub strength: f64,
}

#[derive(Clone, Debug)]
pub struct Fix {
    pub position: Vec3,
    pub place: Place,
    /// GPS time of the fix, in seconds into the week.
    pub time: f64,
    /// Meters the receiver's clock was ahead by.
    pub clock: f64,
    pub satellites: Vec<Used>,
    /// How much the satellites' arrangement in the sky multiplies the ranging
    /// error, across the ground and in height.
    pub horizontal_dilution: f64,
    pub vertical_dilution: f64,
    pub motion: Option<Motion>,
}

/// How a receiver moves, from the pitch of the signals rather than from how
/// its position changes.
#[derive(Clone, Copy, Debug)]
pub struct Motion {
    /// Meters a second.
    pub east: f64,
    pub north: f64,
    pub up: f64,
    /// How fast the receiver's clock gains, in meters a second.
    pub drift: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Used {
    pub prn: u8,
    /// Where it was when it sent the signal, in the Earth's axes on arrival.
    pub position: Vec3,
    pub azimuth: f64,
    pub elevation: f64,
    /// Range in meters after every correction.
    pub range: f64,
    /// Meters between that range and what the fix predicts.
    pub residual: f64,
}

/// Meters of disagreement that ordinary noise does not explain.
const LIMIT: f64 = 40.0;

/// Solves for position. `received` is the receiver's own idea of the time, in
/// seconds into the week. It only has to be roughly right.
///
/// If the ranges disagree badly and there are satellites to spare, the one
/// whose removal helps most is dropped.
pub fn solve(all: &[Observation], received: f64, ionosphere: Option<&Ionosphere>) -> Option<Fix> {
    let fix = least_squares(all, received, ionosphere)?;
    if fix.disagreement() < LIMIT {
        return Some(fix);
    }
    if all.len() < 6 {
        return None;
    }
    (0..all.len())
        .filter_map(|out| {
            let rest: Vec<_> = (0..all.len()).filter(|&i| i != out).map(|i| all[i]).collect();
            least_squares(&rest, received, ionosphere)
        })
        .min_by(|a, b| a.disagreement().total_cmp(&b.disagreement()))
        .filter(|fix| fix.disagreement() < LIMIT)
}

/// Finds the largest set of signals that agree with each other, as positions in
/// `all`. When some of the signals are fake there are two such sets, and mixing
/// them gives nonsense.
///
/// Any four signals fit some place perfectly, so it takes a fifth to agree
/// before a set means anything.
pub fn agree(all: &[Observation], received: f64, ionosphere: Option<&Ionosphere>) -> Option<Vec<usize>> {
    /// Meters off that still count as agreeing, before the set is refined.
    const NEAR: f64 = 100.0;
    let mut best: Option<(usize, f64, Vec<usize>)> = None;
    let n = all.len();
    for a in 0..n {
        for b in a + 1..n {
            for c in b + 1..n {
                for d in c + 1..n {
                    let four = [a, b, c, d];
                    // Four is enough of a sample if it is spread out, and a
                    // set found once doesn't need finding again.
                    if best.as_ref().is_some_and(|(_, _, set)| four.iter().all(|i| set.contains(i))) {
                        continue;
                    }
                    let some = four.map(|i| all[i]);
                    if repeats(&some) {
                        continue;
                    }
                    let Some(fix) = least_squares(&some, received, ionosphere) else { continue };
                    let mut set: Vec<usize> = Vec::new();
                    let mut order: Vec<(f64, usize)> =
                        (0..n).map(|i| (fix.miss(&all[i], received, ionosphere).abs(), i)).collect();
                    order.sort_by(|p, q| p.0.total_cmp(&q.0));
                    for (miss, i) in order {
                        let new = set.iter().all(|&j| all[j].ephemeris.prn != all[i].ephemeris.prn);
                        if miss < NEAR && new {
                            set.push(i);
                        }
                    }
                    if set.len() < 5 {
                        continue;
                    }
                    let members: Vec<_> = set.iter().map(|&i| all[i]).collect();
                    let Some(fix) = least_squares(&members, received, ionosphere) else { continue };
                    let off = fix.disagreement();
                    let better = best
                        .as_ref()
                        .is_none_or(|(size, by, _)| set.len() > *size || set.len() == *size && off < *by);
                    if off < LIMIT && better {
                        set.sort();
                        best = Some((set.len(), off, set));
                    }
                }
            }
        }
    }
    best.map(|(_, _, set)| set)
}

/// Whether any satellite is in the list twice.
fn repeats(all: &[Observation]) -> bool {
    all.iter().enumerate().any(|(i, a)| all[..i].iter().any(|b| a.ephemeris.prn == b.ephemeris.prn))
}

impl Fix {
    /// Meters by which a signal misses the range this fix predicts for it.
    pub fn miss(&self, o: &Observation, received: f64, ionosphere: Option<&Ionosphere>) -> f64 {
        let time = o.sent - o.ephemeris.clock_error(o.sent);
        let (satellite, distance) = seen_from(o.ephemeris, time, self.position);
        let (azimuth, elevation) = self.place.look_at(satellite);
        let mut range = (received - time) * C - troposphere(elevation, self.place.height);
        if let Some(model) = ionosphere {
            let Place { latitude, longitude, .. } = self.place;
            range -= model.delay(latitude, longitude, azimuth, elevation, received);
        }
        range - distance - self.clock
    }

    /// Works out how the receiver is moving and how fast its clock gains. The
    /// signals must be the ones this fix used, in the same order.
    pub fn moving(&self, all: &[Observation]) -> Option<Motion> {
        let [east, north, up] = self.place.axes();
        let mut normal = [[0.0; 4]; 4];
        let mut right = [0.0; 4];
        for o in all {
            let Some(used) = self.satellites.iter().find(|s| s.prn == o.ephemeris.prn) else { continue };
            let time = o.sent - o.ephemeris.clock_error(o.sent);
            // How fast the distance would change for a receiver standing still.
            let [before, after] = [-0.5, 0.5].map(|t| seen_from(o.ephemeris, time + t, self.position).1);
            let gaining = o.ephemeris.clock[1] * C;
            let measured = -o.carrier * C / L1 + gaining - (after - before);
            let away = sub(used.position, self.position);
            let distance = norm(away);
            let toward = |axis: Vec3| -dot(axis, away) / distance;
            let row = [toward(east), toward(north), toward(up), 1.0];
            let weight = used.elevation.sin().max(0.1).powi(2);
            for i in 0..4 {
                right[i] += weight * row[i] * measured;
                for j in 0..4 {
                    normal[i][j] += weight * row[i] * row[j];
                }
            }
        }
        let inverse = invert(normal)?;
        let [east, north, up, drift] =
            std::array::from_fn(|i| (0..4).map(|j| inverse[i][j] * right[j]).sum::<f64>());
        Some(Motion { east, north, up, drift })
    }

    /// Root mean square of the residuals in meters.
    pub fn disagreement(&self) -> f64 {
        let sum: f64 = self.satellites.iter().map(|s| s.residual * s.residual).sum();
        (sum / self.satellites.len() as f64).sqrt()
    }
}

fn least_squares(all: &[Observation], received: f64, ionosphere: Option<&Ionosphere>) -> Option<Fix> {
    if all.len() < 4 {
        return None;
    }
    // Every range is measured by the satellite's clock, so correct that first.
    let sent: Vec<(Vec3, f64)> = all
        .iter()
        .map(|o| {
            let time = o.sent - o.ephemeris.clock_error(o.sent);
            (o.ephemeris.position(time), (received - time) * C)
        })
        .collect();

    // Start from the center of the Earth. The equations are close enough to
    // straight lines that it converges from there in about six steps.
    let mut position = [0.0; 3];
    let mut clock = 0.0;
    let mut used = Vec::new();
    for step in 0..12 {
        let settled = step >= 5;
        let place = Place::from_ecef(position);
        let mut normal = [[0.0; 4]; 4];
        let mut right = [0.0; 4];
        used.clear();
        for (o, &(satellite, measured)) in all.iter().zip(&sent) {
            let satellite = turned(satellite, position);
            let away = sub(satellite, position);
            let distance = norm(away);

            let (mut azimuth, mut elevation, mut range) = (0.0, 0.0, measured);
            let mut weight = 1.0;
            if settled {
                (azimuth, elevation) = place.look_at(satellite);
                range -= troposphere(elevation, place.height);
                if let Some(model) = ionosphere {
                    range -= model.delay(place.latitude, place.longitude, azimuth, elevation, received);
                }
                // Low satellites come through more air, weak ones are noisier.
                let sine = elevation.sin().max(0.1);
                weight = sine * sine * 10f64.powf((o.strength.min(45.0) - 45.0) / 10.0);
            }

            let residual = range - distance - clock;
            let row = [-away[0] / distance, -away[1] / distance, -away[2] / distance, 1.0];
            for i in 0..4 {
                right[i] += weight * row[i] * residual;
                for j in 0..4 {
                    normal[i][j] += weight * row[i] * row[j];
                }
            }
            used.push(Used {
                prn: o.ephemeris.prn,
                position: satellite,
                azimuth,
                elevation,
                range: range - clock,
                residual,
            });
        }
        let inverse = invert(normal)?;
        let change: [f64; 4] = std::array::from_fn(|i| (0..4).map(|j| inverse[i][j] * right[j]).sum());
        for i in 0..3 {
            position[i] += change[i];
        }
        clock += change[3];
        if step > 6 && change.iter().all(|c| c.abs() < 1e-4) {
            break;
        }
    }

    let place = Place::from_ecef(position);
    // Anything this far from the ground is a wrong answer, not a high one.
    if !(-1_000.0..50_000.0).contains(&place.height) {
        return None;
    }
    let (horizontal_dilution, vertical_dilution) = dilution(&used)?;
    Some(Fix {
        position,
        place,
        time: received - clock / C,
        clock,
        satellites: used,
        horizontal_dilution,
        vertical_dilution,
        motion: None,
    })
}

/// Where a satellite was at `time`, in the Earth's axes when its signal gets to
/// `position`, and how far away that is.
fn seen_from(e: &Ephemeris, time: f64, position: Vec3) -> (Vec3, f64) {
    let satellite = turned(e.position(time), position);
    (satellite, norm(sub(satellite, position)))
}

/// Allows for how far the Earth turned while a signal was on its way.
fn turned(satellite: Vec3, position: Vec3) -> Vec3 {
    turn(satellite, EARTH_RATE * norm(sub(satellite, position)) / C)
}

/// Dilution of precision, which depends only on where the satellites are.
fn dilution(used: &[Used]) -> Option<(f64, f64)> {
    let mut normal = [[0.0; 4]; 4];
    for s in used {
        let (sin_el, cos_el) = s.elevation.sin_cos();
        let (sin_az, cos_az) = s.azimuth.sin_cos();
        let row = [cos_el * sin_az, cos_el * cos_az, sin_el, 1.0];
        for i in 0..4 {
            for j in 0..4 {
                normal[i][j] += row[i] * row[j];
            }
        }
    }
    let inverse = invert(normal)?;
    Some(((inverse[0][0] + inverse[1][1]).sqrt(), inverse[2][2].sqrt()))
}

/// Meters the lower atmosphere adds to a range, assuming ordinary weather.
pub fn troposphere(elevation: f64, height: f64) -> f64 {
    let thinner = (-1.33e-4 * height.clamp(-500.0, 9_000.0)).exp();
    2.47 / (elevation.sin().max(0.05) + 0.0121) * thinner
}

fn turn([x, y, z]: Vec3, angle: f64) -> Vec3 {
    let (sin, cos) = angle.sin_cos();
    [x * cos + y * sin, y * cos - x * sin, z]
}

/// Inverts by Gauss-Jordan elimination, or gives up if there is no answer.
fn invert(mut a: [[f64; 4]; 4]) -> Option<[[f64; 4]; 4]> {
    let mut inverse: [[f64; 4]; 4] = std::array::from_fn(|i| std::array::from_fn(|j| (i == j) as u8 as f64));
    for column in 0..4 {
        let pivot = (column..4).max_by(|&i, &j| a[i][column].abs().total_cmp(&a[j][column].abs()))?;
        if a[pivot][column].abs() < 1e-9 {
            return None;
        }
        a.swap(column, pivot);
        inverse.swap(column, pivot);
        let scale = 1.0 / a[column][column];
        for j in 0..4 {
            a[column][j] *= scale;
            inverse[column][j] *= scale;
        }
        for i in (0..4).filter(|&i| i != column) {
            let factor = a[i][column];
            for j in 0..4 {
                a[i][j] -= factor * a[column][j];
                inverse[i][j] -= factor * inverse[column][j];
            }
        }
    }
    Some(inverse)
}
