//! Finding satellites with no idea where or when we are.
//!
//! A satellite's code could start at any point in its millisecond, and its
//! carrier could be thousands of hertz off because the satellite is moving and
//! the receiver's oscillator is imperfect. So every code is tried at every
//! start and every offset. An FFT tests all 2,048 starts at once.

use crate::code::{self, PRNS};
use crate::fft::Fft;
use crate::{C32, CHIPS};

/// Points in one code period. Two per chip is enough to land within the reach
/// of the tracking loops.
const POINTS: usize = 2048;
/// The search covers this many hertz either side of the expected carrier. The
/// satellites' own motion accounts for 5 kHz. The rest is for the receiver's
/// oscillator, and allows for one that is ten parts in a million out.
const SPAN: i32 = 20_000;
/// Hertz between offsets tried. A millisecond of signal loses 0.9 dB at half
/// of this.
const STEP: i32 = 500;
/// Points either side of a known signal that belong to it, at two to a chip. So
/// another signal shows up once it is a chip and a half away, or 440 meters.
/// Reflections off buildings and the ground arrive within that.
const NEAR: usize = 2;
/// How many times weaker than a known signal another can be and still count.
pub const ECHO: f32 = 60.0;
/// Rows in the search grid, one for each offset.
pub const ROWS: usize = (2 * SPAN / STEP + 1) as usize;
/// Columns kept in the grid that is returned for drawing.
pub const COLUMNS: usize = 256;

/// The result of searching for one satellite.
#[derive(Clone, Debug)]
pub struct Search {
    pub prn: u8,
    /// Best cell in the grid, as a multiple of the average cell.
    pub strength: f32,
    pub found: Option<Found>,
    /// `ROWS` by `COLUMNS` cells, each the largest of the points it covers, as
    /// a multiple of the average.
    pub grid: Vec<f32>,
}

#[derive(Clone, Copy, Debug)]
pub struct Found {
    /// Carrier offset in hertz from the expected frequency.
    pub offset: f64,
    /// Samples from the start of the search to the start of a code period.
    pub delay: f64,
}

/// Which cells to try.
struct Area<'a> {
    /// Carrier offsets either side of the middle.
    steps: i32,
    /// Points around which known signals are.
    ignore: &'a [usize],
}

/// The strongest cell, with powers as multiples of the average.
struct Peak {
    strength: f32,
    /// The strongest of the ones that were ignored.
    ignored: f32,
    mean: f32,
    offset: f64,
    point: usize,
}

pub struct Searcher {
    fft: Fft,
    /// Conjugate spectrum of each satellite's code.
    codes: Vec<Vec<C32>>,
    rate: f64,
    intermediate: f64,
}

impl Searcher {
    pub fn new(rate: f64, intermediate: f64) -> Self {
        let fft = Fft::new(POINTS);
        let codes = PRNS
            .map(|prn| {
                let chips = code::chips(prn);
                let mut x: Vec<C32> =
                    (0..POINTS).map(|i| C32::new(chips[i * CHIPS / POINTS] as f32, 0.0)).collect();
                fft.forward(&mut x);
                x.iter().map(|v| v.conj()).collect()
            })
            .collect();
        Self { fft, codes, rate, intermediate }
    }

    /// Searches the first `milliseconds` of `samples` for each satellite in
    /// `prns`. Power is added up over the milliseconds, so data bits flipping
    /// the sign of the signal do no harm.
    pub fn search(&self, samples: &[C32], milliseconds: usize, prns: &[u8]) -> impl Iterator<Item = Search> {
        let spectra = self.spectra(samples, milliseconds, 0.0);
        prns.iter().map(move |&prn| {
            let mut grid = vec![0.0f32; ROWS * COLUMNS];
            let everything = Area { steps: SPAN / STEP, ignore: &[] };
            let peak = self.scan(&spectra, prn, &everything, |row, point, power| {
                let cell = &mut grid[row * COLUMNS + point * COLUMNS / POINTS];
                *cell = cell.max(power);
            });
            for cell in &mut grid {
                *cell /= peak.mean;
            }
            let found = (peak.strength > threshold(milliseconds))
                .then(|| self.pin_down(samples, milliseconds, prn, &peak, 0.0));
            Search { prn, strength: peak.strength, found, grid }
        })
    }

    /// Looks for one satellite within `reach` hertz of `center`, paying no
    /// attention to signals already known. Each of those is given as the
    /// samples from the start of the search to the start of its code.
    pub fn look(
        &self,
        samples: &[C32],
        milliseconds: usize,
        prn: u8,
        (center, reach): (f64, f64),
        known: &[f64],
    ) -> Option<Found> {
        let per_point = self.rate / (POINTS as f64 * 1000.0);
        let ignore: Vec<usize> =
            known.iter().map(|delay| (delay / per_point).round() as usize % POINTS).collect();
        let area = Area { steps: (reach / STEP as f64).ceil() as i32, ignore: &ignore };
        let spectra = self.spectra(samples, milliseconds, center);
        let peak = self.scan(&spectra, prn, &area, |_, _, _| {});
        // One satellite's code never quite cancels against itself, so a strong
        // signal has faint echoes about 24 dB down that aren't really there.
        let enough = threshold(milliseconds).max(1.0 + (peak.ignored - 1.0) / ECHO);
        (peak.strength > enough).then(|| self.pin_down(samples, milliseconds, prn, &peak, center))
    }

    fn pin_down(&self, samples: &[C32], milliseconds: usize, prn: u8, peak: &Peak, center: f64) -> Found {
        let delay = peak.point as f64 * self.rate / (POINTS as f64 * 1000.0);
        let offset = self.refine(samples, milliseconds, prn, delay, center + peak.offset);
        Found { offset, delay }
    }

    /// The first `milliseconds` with `center` hertz moved to zero, and again
    /// half a step further on.
    fn spectra(&self, samples: &[C32], milliseconds: usize, center: f64) -> [Vec<Vec<C32>>; 2] {
        [0, STEP].map(|half| {
            let shift = self.intermediate + center + half as f64;
            (0..milliseconds).map(|ms| self.spectrum(samples, ms, shift)).collect()
        })
    }

    /// One millisecond, averaged down to `POINTS` and transformed, with
    /// `shift` hertz moved to zero.
    fn spectrum(&self, samples: &[C32], ms: usize, shift: f64) -> Vec<C32> {
        let start = (ms as f64 * self.rate / 1000.0).round() as usize;
        let end = ((ms + 1) as f64 * self.rate / 1000.0).round() as usize;
        let points_per_sample = POINTS as f64 * 1000.0 / self.rate;
        let mut x = vec![C32::ZERO; POINTS];
        for (i, &s) in samples[start..end].iter().enumerate() {
            let turns = -shift * (start + i) as f64 / self.rate;
            let point = (i as f64 * points_per_sample) as usize;
            x[point.min(POINTS - 1)] += s * C32::turn(turns);
        }
        self.fft.forward(&mut x);
        x
    }

    /// Tries one code at every start and every carrier offset in `area`, and
    /// hands the power in each cell to `each`.
    fn scan(
        &self,
        spectra: &[Vec<Vec<C32>>; 2],
        prn: u8,
        area: &Area,
        mut each: impl FnMut(usize, usize, f32),
    ) -> Peak {
        let code = &self.codes[prn as usize - 1];
        let mut product = vec![C32::ZERO; POINTS];
        let mut power = vec![0.0f32; POINTS];
        let mut total = 0.0f64;
        let mut best = (0.0f32, 0, 0);
        let mut ignored = 0.0f32;

        for row in 0..=2 * area.steps {
            let hertz = (row - area.steps) * STEP;
            // Moving a spectrum by a whole bin (1 kHz) is just an index shift,
            // so only the half step needs its own set of transforms.
            let half = hertz.rem_euclid(1000) / STEP;
            let bins = hertz.div_euclid(1000);
            power.fill(0.0);
            for spectrum in &spectra[half as usize] {
                for (k, p) in product.iter_mut().enumerate() {
                    let from = (k as i32 + bins).rem_euclid(POINTS as i32) as usize;
                    *p = spectrum[from] * code[k];
                }
                self.fft.inverse_unscaled(&mut product);
                for (sum, p) in power.iter_mut().zip(&product) {
                    *sum += p.power();
                }
            }
            for &middle in area.ignore {
                for point in middle + POINTS - NEAR..=middle + POINTS + NEAR {
                    let cell = &mut power[point % POINTS];
                    ignored = ignored.max(std::mem::take(cell));
                }
            }
            for (point, &p) in power.iter().enumerate() {
                total += p as f64;
                each(row as usize, point, p);
                if p > best.0 {
                    best = (p, hertz, point);
                }
            }
        }
        let cells = (2 * area.steps + 1) as usize * (POINTS - area.ignore.len() * (2 * NEAR + 1));
        let mean = (total / cells as f64) as f32;
        let (power, hertz, point) = best;
        Peak { strength: power / mean, ignored: ignored / mean, mean, offset: hertz as f64, point }
    }

    /// Sharpens the carrier offset from how far the phase turns between one
    /// millisecond and the next.
    fn refine(&self, samples: &[C32], milliseconds: usize, prn: u8, delay: f64, coarse: f64) -> f64 {
        let chips = code::chips(prn);
        let period = self.rate / 1000.0;
        let mut previous = None;
        let mut turning = C32::ZERO;
        for ms in 0..milliseconds - 1 {
            let start = delay + ms as f64 * period;
            let first = start.ceil() as usize;
            let mut sum = C32::ZERO;
            for i in 0..period as usize {
                let n = first + i;
                let chip = (n as f64 - start) * CHIPS as f64 / period;
                let turns = -(self.intermediate + coarse) * n as f64 / self.rate;
                let sign = chips[(chip as usize).min(CHIPS - 1)] as f32;
                sum += samples[n] * C32::turn(turns) * C32::new(sign, 0.0);
            }
            if let Some(previous) = previous {
                turning += sum * C32::conj(previous);
            }
            previous = Some(sum);
        }
        let turns = turning.im.atan2(turning.re) as f64 / std::f64::consts::TAU;
        coarse + turns * 1000.0
    }
}

/// How far above average the best cell must be to count as a satellite.
///
/// Each cell of noise is a sum of `n` exponentials, so its spread falls as
/// 1/sqrt(n). Pure noise would peak around five spreads up. Strong satellites
/// leak into the other codes and push that to ten, so the line sits above both.
fn threshold(n: usize) -> f32 {
    1.0 + 12.0 / (n as f32).sqrt()
}
