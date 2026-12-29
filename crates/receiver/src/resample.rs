//! Changing a recording's sample rate.

use crate::C32;

/// Samples of whichever rate is lower on each side of the center of the filter.
const REACH: f64 = 8.0;
/// Filter positions worked out between one sample and the next.
const PHASES: usize = 1024;
/// How many times the final rate is still plenty to filter precisely.
const PLENTY: f64 = 3.0;

/// Converts between any two rates with a windowed sinc filter.
pub struct Resampler {
    /// Samples averaged into one first, which saves most of the work when there
    /// are far more than needed.
    group: usize,
    sum: C32,
    summed: usize,
    /// Averages per output sample.
    ratio: f64,
    /// Taps for each phase, one phase after another.
    filter: Vec<f32>,
    taps: usize,
    /// Position of the next output in `held`.
    position: f64,
    held: Vec<C32>,
}

impl Resampler {
    pub fn new(from: f64, to: f64) -> Self {
        let group = (from / to / PLENTY).max(1.0) as usize;
        let ratio = from / group as f64 / to;
        let reach = (REACH * ratio.max(2.0)).ceil() as usize;
        // Cut off just inside the narrower of the two bands.
        let cutoff = 0.94 / ratio.max(1.0);
        let filter = (0..=PHASES)
            .flat_map(|phase| {
                let shift = phase as f64 / PHASES as f64;
                (0..2 * reach).map(move |i| {
                    let x = i as f64 - (reach - 1) as f64 - shift;
                    let sinc = if x == 0.0 {
                        cutoff
                    } else {
                        (std::f64::consts::PI * cutoff * x).sin() / (std::f64::consts::PI * x)
                    };
                    let window = (std::f64::consts::PI * x / (2 * reach) as f64).cos().powi(2);
                    (sinc * window) as f32
                })
            })
            .collect();
        let held = vec![C32::ZERO; reach - 1];
        Self { group, sum: C32::ZERO, summed: 0, ratio, filter, taps: 2 * reach, position: 0.0, held }
    }

    pub fn process(&mut self, samples: &[C32], out: &mut Vec<C32>) {
        if self.group == 1 {
            self.held.extend_from_slice(samples);
        } else {
            self.average(samples);
        }
        while self.position as usize + self.taps <= self.held.len() {
            let whole = self.position as usize;
            let phase = ((self.position - whole as f64) * PHASES as f64).round() as usize;
            let filter = &self.filter[phase * self.taps..][..self.taps];
            // Eight sums side by side, which processors are good at.
            let mut sums = [C32::ZERO; 8];
            for (samples, taps) in self.held[whole..][..self.taps].chunks(8).zip(filter.chunks(8)) {
                for ((sum, &s), &tap) in sums.iter_mut().zip(samples).zip(taps) {
                    sum.re += s.re * tap;
                    sum.im += s.im * tap;
                }
            }
            out.push(sums.into_iter().fold(C32::ZERO, |a, b| a + b));
            self.position += self.ratio;
        }
        let done = self.position as usize;
        self.held.drain(..done.min(self.held.len()));
        self.position -= done as f64;
    }

    fn average(&mut self, samples: &[C32]) {
        let scale = 1.0 / self.group as f32;
        for &s in samples {
            self.sum += s;
            self.summed += 1;
            if self.summed == self.group {
                self.held.push(C32::new(self.sum.re * scale, self.sum.im * scale));
                self.sum = C32::ZERO;
                self.summed = 0;
            }
        }
    }
}

/// Takes a recording that was made faster than it needs to be, or away from the
/// carrier, and turns it into one that is neither.
pub struct Tuner {
    /// Turns of the carrier's offset from one sample to the next, and so far.
    step: f64,
    turns: f64,
    resampler: Resampler,
    centered: Vec<C32>,
}

impl Tuner {
    /// `offset` is where the carrier sits, in hertz.
    pub fn new(from: f64, offset: f64, to: f64) -> Self {
        Self { step: -offset / from, turns: 0.0, resampler: Resampler::new(from, to), centered: Vec::new() }
    }

    pub fn process(&mut self, samples: &[C32], out: &mut Vec<C32>) {
        if self.step == 0.0 {
            return self.resampler.process(samples, out);
        }
        // Few enough at a time for the rounding not to add up.
        const RUN: usize = 64;
        let step = C32::turn(self.step);
        self.centered.clear();
        for run in samples.chunks(RUN) {
            let mut wave = C32::turn(self.turns);
            for &s in run {
                self.centered.push(s * wave);
                wave = wave * step;
            }
            self.turns = (self.turns + self.step * run.len() as f64).fract();
        }
        self.resampler.process(&self.centered, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tone_keeps_its_frequency_size_and_phase() {
        let (from, to) = (4_000_000.0, 2_048_000.0);
        let input: Vec<C32> = (0..40_000).map(|i| C32::turn(300_000.0 * i as f64 / from)).collect();
        let mut resampler = Resampler::new(from, to);
        let mut out = Vec::new();
        for block in input.chunks(777) {
            resampler.process(block, &mut out);
        }
        for (i, &s) in out.iter().enumerate().skip(100) {
            let expected = C32::turn(300_000.0 * i as f64 / to);
            assert!((s - expected).abs() < 0.01, "sample {i}");
        }
    }

    #[test]
    fn a_fast_recording_away_from_the_carrier_comes_out_centered() {
        let (from, to, offset) = (25_000_000.0, 2_048_000.0, 4_000_000.0);
        // One tone near the carrier, and a louder one that would land on top of
        // it if the rest of the band weren't filtered out.
        let input: Vec<C32> = (0..500_000)
            .map(|i| {
                let loud = C32::turn((offset + 200_000.0 + to) * i as f64 / from);
                C32::turn((offset + 200_000.0) * i as f64 / from) + C32::new(4.0 * loud.re, 4.0 * loud.im)
            })
            .collect();
        let mut tuner = Tuner::new(from, offset, to);
        let mut out = Vec::new();
        for block in input.chunks(7_777) {
            tuner.process(block, &mut out);
        }
        assert!((out.len() as f64 - 500_000.0 * to / from).abs() < 20.0, "{} samples", out.len());
        let phase = out[1000] * C32::turn(-200_000.0 * 1000.0 / to);
        for (i, &s) in out.iter().enumerate().skip(1000) {
            let expected = C32::turn(200_000.0 * i as f64 / to) * phase;
            assert!((s - expected).abs() < 0.03 && (s.abs() - 1.0).abs() < 0.03, "sample {i}");
        }
    }
}
