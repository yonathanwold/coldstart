//! How much power there is at each frequency.

use crate::C32;
use crate::fft::Fft;

/// Points across the band.
pub const BINS: usize = 256;
/// Transforms averaged into each reading.
const AVERAGES: usize = 40;

pub struct Spectrum {
    fft: Fft,
    window: Vec<f32>,
    sum: [f32; BINS],
    count: usize,
}

impl Spectrum {
    pub fn new() -> Self {
        // A Hann window, so that a strong tone stays in its own place.
        let window =
            (0..BINS).map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / BINS as f32).cos()).collect();
        Self { fft: Fft::new(BINS), window, sum: [0.0; BINS], count: 0 }
    }

    /// Listens to a few stretches spread through `samples`.
    pub fn add(&mut self, samples: &[C32]) {
        let blocks = samples.as_chunks::<BINS>().0;
        for block in blocks.iter().step_by((blocks.len() / AVERAGES).max(1)) {
            let mut x: [C32; BINS] = std::array::from_fn(|i| block[i] * C32::new(self.window[i], 0.0));
            self.fft.forward(&mut x);
            for (sum, v) in self.sum.iter_mut().zip(&x) {
                *sum += v.power();
            }
            self.count += 1;
        }
    }

    /// The average since the last call in dB, from the lowest frequency to the
    /// highest.
    pub fn take(&mut self) -> Option<[f32; BINS]> {
        let count = std::mem::take(&mut self.count);
        let sum = std::mem::replace(&mut self.sum, [0.0; BINS]);
        (count > 0).then(|| {
            // Transforms put the negative frequencies second.
            std::array::from_fn(|i| 10.0 * (sum[(i + BINS / 2) % BINS] / count as f32).max(1e-12).log10())
        })
    }
}

impl Default for Spectrum {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tone_shows_up_where_it_is() {
        let mut spectrum = Spectrum::new();
        assert!(spectrum.take().is_none());
        // A quarter of the way down from the middle to the bottom.
        let samples: Vec<C32> = (0..20_000).map(|i| C32::turn(-0.125 * i as f64)).collect();
        spectrum.add(&samples);
        let bins = spectrum.take().unwrap();
        let highest = (0..BINS).max_by(|&a, &b| bins[a].total_cmp(&bins[b]));
        assert_eq!(highest, Some(BINS / 2 - BINS / 8));
    }
}
