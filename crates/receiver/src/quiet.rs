//! Removing steady tones before the search.
//!
//! Electronics near an antenna, and the radio itself, leak pure tones. Every
//! C/A code repeats each millisecond, so its spectrum is a comb with teeth one
//! kilohertz apart, and a tone lines up with a tooth of every code at once. The
//! search then fills with satellites that are not there.

use crate::C32;
use crate::fft::Fft;

const POINTS: usize = 4096;
/// Transforms averaged together before looking for tones.
const AVERAGES: usize = 16;
/// Milliseconds of samples needed to find the tones.
pub const NEEDS: f64 = 21.0;

#[derive(Clone, Copy, Debug)]
pub struct Tone {
    /// Hertz from the center of the recording.
    pub frequency: f64,
    /// How far the tone stands above its surroundings in the spectrum, in dB.
    pub excess: f64,
    /// The tone's size and phase, followed as it drifts.
    level: C32,
}

/// Finds tones once, then takes them out of everything that follows.
pub struct Quieter {
    rate: f64,
    tones: Vec<Tone>,
    /// Samples processed, which sets the phase of each tone.
    count: u64,
}

impl Quieter {
    /// Looks for tones in the start of a recording.
    pub fn new(samples: &[C32], rate: f64) -> Self {
        let fft = Fft::new(POINTS);
        let mut spectrum = vec![0.0f32; POINTS];
        for block in samples.as_chunks::<POINTS>().0.iter().take(AVERAGES) {
            let mut x: Vec<C32> = block
                .iter()
                .enumerate()
                .map(|(i, &s)| {
                    // A Hann window stops a strong tone smearing across bins.
                    let w = 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / POINTS as f64).cos();
                    s * C32::new(w as f32, 0.0)
                })
                .collect();
            fft.forward(&mut x);
            for (sum, v) in spectrum.iter_mut().zip(&x) {
                *sum += v.power();
            }
        }

        let mut tones = Vec::new();
        // The center always gets one, because most radios have an offset there.
        tones.push(Tone { frequency: 0.0, excess: 0.0, level: C32::ZERO });
        for bin in 0..POINTS {
            let at = |offset: i32| spectrum[(bin as i32 + offset).rem_euclid(POINTS as i32) as usize];
            let mut around: Vec<f32> = (-24..=24).filter(|o| i32::abs(*o) > 3).map(at).collect();
            around.sort_by(f32::total_cmp);
            let excess = at(0) / around[around.len() / 2];
            let peak = (-3..=3).all(|o| at(o) <= at(0));
            if excess > 8.0 && peak && bin > 2 && bin < POINTS - 2 {
                let signed = if bin < POINTS / 2 { bin as f64 } else { bin as f64 - POINTS as f64 };
                tones.push(Tone {
                    frequency: refine(samples, signed * rate / POINTS as f64, rate),
                    excess: 10.0 * (excess as f64).log10(),
                    level: C32::ZERO,
                });
            }
        }
        Self { rate, tones, count: 0 }
    }

    /// The tones being removed, without the one at the center.
    pub fn tones(&self) -> &[Tone] {
        &self.tones[1..]
    }

    /// Copies `samples` to `out` without the tones.
    pub fn process(&mut self, samples: &[C32], out: &mut Vec<C32>) {
        let block = (self.rate / 1000.0) as usize;
        for samples in samples.chunks(block) {
            let start = out.len();
            out.extend_from_slice(samples);
            let clean = &mut out[start..];
            for tone in &mut self.tones {
                let step = tone.frequency / self.rate;
                let phase = (self.count as f64 * step).fract();
                // Turning the tone to a standstill makes it an average.
                let advance = C32::turn(step);
                let mut wave = C32::turn(phase);
                let mut sum = C32::ZERO;
                for s in clean.iter() {
                    sum += *s * wave.conj();
                    wave = wave * advance;
                }
                let share = C32::new(1.0 / clean.len() as f32, 0.0);
                // Follow slowly, so that little of the satellites goes too.
                let pace = if self.count == 0 { 1.0 } else { 0.1 };
                tone.level += (sum * share - tone.level) * C32::new(pace, 0.0);
                let mut wave = C32::turn(phase) * tone.level;
                for s in clean.iter_mut() {
                    *s = *s - wave;
                    wave = wave * advance;
                }
            }
            self.count += samples.len() as u64;
        }
    }
}

/// Measures a tone's frequency from how its phase moves between milliseconds.
fn refine(samples: &[C32], coarse: f64, rate: f64) -> f64 {
    // Shorter steps first: they cannot be fooled by whole extra turns.
    [0.000_25, 0.001, 0.004].iter().fold(coarse, |frequency, &seconds| {
        let block = (rate * seconds) as usize;
        let levels: Vec<C32> = samples
            .chunks_exact(block)
            .take(80)
            .enumerate()
            .map(|(k, chunk)| {
                let mut sum = C32::ZERO;
                for (i, &s) in chunk.iter().enumerate() {
                    sum += s * C32::turn(-frequency * (k * block + i) as f64 / rate);
                }
                sum
            })
            .collect();
        let mut turning = C32::ZERO;
        for pair in levels.windows(2) {
            turning += pair[1] * pair[0].conj();
        }
        let turns = turning.im.atan2(turning.re) as f64 / std::f64::consts::TAU;
        frequency + turns * rate / block as f64
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tone_is_found_and_removed() {
        let rate = 2_048_000.0;
        let noise = |i: usize, salt: usize| ((i * 7919 + salt * 104_729) % 1009) as f32 / 504.5 - 1.0;
        let samples: Vec<C32> = (0..100_000)
            .map(|i| {
                let tone = C32::turn(123_456.0 * i as f64 / rate) * C32::new(0.3, 0.0);
                C32::new(noise(i * i % 100_003, 1), noise(i * i % 100_019, 2)) + tone
            })
            .collect();
        let mut quieter = Quieter::new(&samples, rate);
        let tone = quieter.tones().iter().find(|t| (t.frequency - 123_456.0).abs() < 5.0);
        assert!(tone.is_some(), "{:?}", quieter.tones());

        let mut clean = Vec::new();
        quieter.process(&samples, &mut clean);
        let level = |x: &[C32]| {
            let mut sum = C32::ZERO;
            for (i, &s) in x.iter().enumerate() {
                sum += s * C32::turn(-123_456.0 * i as f64 / rate);
            }
            sum.abs() / x.len() as f32
        };
        assert!(level(&samples) > 0.29);
        assert!(level(&clean) < 0.01, "{}", level(&clean));
    }
}
