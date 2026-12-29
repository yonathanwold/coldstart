//! Following one satellite.
//!
//! Two loops run side by side. The carrier loop keeps a local wave in step with
//! the signal's, and the code loop keeps a local copy of the code lined up with
//! the received one. Each millisecond they compare, correct and carry on.

use crate::code;
use crate::{C32, CHIP_RATE, CHIPS, L1};

/// Chips between the prompt copy of the code and the early and late ones.
const SPACING: f64 = 0.25;
/// One code period in seconds.
const PERIOD: f64 = 0.001;
/// Milliseconds spent pulling in with wide, forgiving loops.
const PULL_IN: usize = 300;
/// Milliseconds over which signal strength is measured.
const STRENGTH_WINDOW: usize = 20;
const TABLE: usize = 2048;
/// Chips repeated at the front of the table.
const MARGIN: usize = 4;

/// Places at which the shape of the match is measured.
pub const TAPS: usize = 49;
/// Chips between them.
pub const TAP: f64 = 0.125;
/// The shape uses one millisecond in this many. Spreading them out averages
/// over the slow beat between two signals that overlap.
const SAMPLED: usize = 25;

/// Loop gains for a second-order loop of the given noise bandwidth in hertz.
/// The damping of 0.707 settles quickly without ringing.
fn gains(bandwidth: f64) -> (f64, f64) {
    let zeta = std::f64::consts::FRAC_1_SQRT_2;
    let natural = bandwidth * 8.0 * zeta / (4.0 * zeta * zeta + 1.0);
    (2.0 * zeta * natural, natural * natural)
}

pub struct Tracker {
    pub prn: u8,
    /// The code with a few chips repeated at each end, so shifted copies never
    /// have to wrap. The rest of the table is never reached: it
    /// makes the length a power of two, which keeps indexing cheap.
    chips: [f32; TABLE],
    rate: f64,
    intermediate: f64,

    /// Sample at which the current code period starts, with its fraction.
    /// Counted from the start of the recording.
    pub start: f64,
    /// Chips per second, as received.
    pub code_rate: f64,
    /// Carrier offset in hertz, without the intermediate frequency.
    pub carrier: f64,
    carrier_integral: f64,
    /// Carrier phase in turns at `start`.
    carrier_phase: f64,
    /// Total turns of carrier offset since tracking began, for smoothing.
    pub carrier_turns: f64,

    /// Prompt value of every period so far.
    pub prompts: Vec<C32>,
    /// Carrier-to-noise density in dB-Hz.
    pub strength: f64,
    /// Near 1 when the carrier is locked and all the signal is in I.
    pub lock: f64,
    window: StrengthWindow,
    /// Power at each tap, and how many milliseconds went into it.
    shape: ([f32; TAPS], usize),
    /// Scratch space for the samples with the carrier removed.
    wiped: Vec<C32>,
}

#[derive(Default)]
struct StrengthWindow {
    count: usize,
    wide: f64,
    narrow: [f64; 2],
    in_phase: f64,
    quadrature: f64,
    ratio: Option<f64>,
}

impl Tracker {
    pub fn new(prn: u8, rate: f64, intermediate: f64, start: f64, carrier: f64) -> Self {
        let period = code::chips(prn);
        let chips = std::array::from_fn(|i| period[(i + CHIPS - MARGIN) % CHIPS] as f32);
        Self {
            prn,
            chips,
            rate,
            intermediate,
            start,
            code_rate: CHIP_RATE * (1.0 + carrier / L1),
            carrier,
            carrier_integral: carrier,
            carrier_phase: 0.0,
            carrier_turns: 0.0,
            prompts: Vec::new(),
            strength: 0.0,
            lock: 0.0,
            window: StrengthWindow::default(),
            shape: ([0.0; TAPS], 0),
            wiped: Vec::new(),
        }
    }

    /// Samples needed before the next period can be processed, counted from
    /// the start of the recording.
    pub fn needs(&self) -> u64 {
        (self.start + CHIPS as f64 / self.code_rate * self.rate).ceil() as u64 + 1
    }

    /// Processes one code period. `samples[0]` is sample number `base` of the
    /// recording.
    pub fn step(&mut self, samples: &[C32], base: u64) {
        let chips_per_sample = self.code_rate / self.rate;
        let end = self.start + CHIPS as f64 / chips_per_sample;
        let first = self.start.ceil();
        let count = (end.ceil() - first) as usize;
        let from = (first as u64 - base) as usize;
        let samples = &samples[from..from + count];

        let turns_per_sample = (self.intermediate + self.carrier) / self.rate;
        let lead = first - self.start;
        remove_carrier(
            samples,
            self.carrier_phase + lead * turns_per_sample,
            turns_per_sample,
            &mut self.wiped,
        );
        let (early, prompt, late) = self.correlate(lead * chips_per_sample, chips_per_sample);
        if self.prompts.len().is_multiple_of(SAMPLED) {
            self.measure_shape(lead * chips_per_sample, chips_per_sample);
        }

        let length = end - self.start;
        self.carrier_phase = (self.carrier_phase + length * turns_per_sample).fract();
        self.carrier_turns += length * self.carrier / self.rate;
        self.start = end;

        self.steer(early.abs() as f64, prompt, late.abs() as f64);
        self.measure(prompt);
        self.prompts.push(prompt);
    }

    /// The start of the next code period, as samples after sample `from` and
    /// less than one period.
    pub fn delay(&self, from: u64) -> f64 {
        let period = CHIPS as f64 / self.code_rate * self.rate;
        (self.start - from as f64).rem_euclid(period)
    }

    /// Chips by which this signal arrives after another from the same satellite.
    /// Codes repeat, so it is never more than half of one either way.
    pub fn behind(&self, other: &Tracker) -> f64 {
        let periods = (self.start - other.start) / (CHIPS as f64 / self.code_rate * self.rate);
        (periods - periods.round()) * CHIPS as f64
    }

    /// How well the code matches as it slides past the signal, from three chips
    /// before it to three chips after, where 1 is a perfect match. Covers the
    /// time since the last call.
    ///
    /// One signal gives a single neat triangle two chips wide. Anything else
    /// means something is arriving on top of it.
    pub fn shape(&mut self) -> Option<[f32; TAPS]> {
        let (power, count) = std::mem::replace(&mut self.shape, ([0.0; TAPS], 0));
        let ratio = (10f64.powf(self.strength / 10.0) * PERIOD) as f32;
        if count == 0 || ratio < 0.5 {
            return None;
        }
        // The middle holds the signal and the noise, in a known ratio.
        let noise = power[TAPS / 2] / (1.0 + ratio);
        let signal = power[TAPS / 2] - noise;
        // Only count what stands clear of the noise, which wobbles.
        let clear = noise * (1.0 + 3.0 / (count as f32).sqrt());
        Some(power.map(|p| ((p - clear).max(0.0) / signal).sqrt()))
    }

    fn measure_shape(&mut self, first_chip: f64, chips_per_sample: f64) {
        // Every tap is a whole number of chips and some eighths away. So the
        // samples are first sorted by which eighth of a chip they fall in, and
        // each lot is matched at whole chips only.
        const EIGHTHS: usize = (1.0 / TAP) as usize;
        const WHOLE: usize = TAPS / EIGHTHS + 2;
        let mut lots = [[[0.0f32; WHOLE]; 2]; EIGHTHS];
        let mut chip = first_chip + (MARGIN - WHOLE / 2) as f64;
        for s in &self.wiped {
            let whole = chip as usize;
            let lot = &mut lots[((chip - whole as f64) * EIGHTHS as f64) as usize & (EIGHTHS - 1)];
            let chips: &[f32; WHOLE] = self.chips[whole..].first_chunk().expect("the table is long enough");
            for (at, c) in chips.iter().enumerate() {
                lot[0][at] += s.re * c;
                lot[1][at] += s.im * c;
            }
            chip += chips_per_sample;
        }
        for (tap, power) in self.shape.0.iter_mut().enumerate() {
            // Eighths of a chip from the first of the whole ones. A copy of the
            // code that runs ahead matches what arrived early.
            let shift = TAPS / 2 + EIGHTHS * (WHOLE / 2) - tap;
            let mut sum = C32::ZERO;
            for (eighth, [re, im]) in lots.iter().enumerate() {
                let at = (shift + eighth) / EIGHTHS;
                sum += C32::new(re[at], im[at]);
            }
            *power += sum.power();
        }
        self.shape.1 += 1;
    }

    /// Multiplies by three copies of the code and adds each up.
    fn correlate(&self, first_chip: f64, chips_per_sample: f64) -> (C32, C32, C32) {
        // Chip positions in fixed point, 21 bits of fraction.
        const FRACTION: u32 = 21;
        const ONE: f64 = (1u32 << FRACTION) as f64;
        let position = |shift: f64| ((first_chip + shift + MARGIN as f64) * ONE) as u32;
        let step = (chips_per_sample * ONE).round() as u32;
        let mut at = [position(SPACING), position(0.0), position(-SPACING)];
        let mut sums = [C32::ZERO; 3];
        for s in &self.wiped {
            for (sum, at) in sums.iter_mut().zip(&mut at) {
                let chip = self.chips[(*at >> FRACTION) as usize & (TABLE - 1)];
                sum.re += s.re * chip;
                sum.im += s.im * chip;
                *at += step;
            }
        }
        (sums[0], sums[1], sums[2])
    }

    fn steer(&mut self, early: f64, prompt: C32, late: f64) {
        let age = self.prompts.len();
        let pulling_in = age < PULL_IN;

        // A data bit can flip the signal at any time, so the angle is measured
        // to the nearest half turn.
        let error = (prompt.im as f64 / prompt.re as f64).atan() / std::f64::consts::TAU;
        if error.is_finite() {
            let (proportional, integral) = gains(if pulling_in { 25.0 } else { 15.0 });
            if pulling_in && let Some(&previous) = self.prompts.last() {
                // How fast the angle is turning gives the frequency error
                // directly, which reaches further than the phase does.
                let turn = prompt * previous.conj();
                let hertz = (turn.im as f64 / turn.re as f64).atan() / std::f64::consts::TAU / PERIOD;
                if hertz.is_finite() {
                    self.carrier_integral += 0.04 * hertz;
                }
            }
            self.carrier_integral += integral * PERIOD * error;
            self.carrier = self.carrier_integral + proportional * error;
        }

        // The carrier and the code come from the same clock on the satellite,
        // so the carrier loop already knows the code rate. The code loop only
        // has to remove what is left.
        if early + late > 0.0 {
            let chips = (1.0 - SPACING) * (early - late) / (early + late);
            let bandwidth = if pulling_in { 4.0 } else { 1.0 };
            self.code_rate = CHIP_RATE * (1.0 + self.carrier_integral / L1) + 4.0 * bandwidth * chips;
        }
    }

    /// Compares power added before and after squaring. Signal adds up in step
    /// and noise does not, so the ratio gives the strength.
    fn measure(&mut self, prompt: C32) {
        let w = &mut self.window;
        let (i, q) = (prompt.re as f64, prompt.im as f64);
        w.wide += i * i + q * q;
        w.narrow[0] += i.abs();
        w.narrow[1] += if i < 0.0 { -q } else { q };
        w.in_phase += i * i;
        w.quadrature += q * q;
        w.count += 1;
        if w.count < STRENGTH_WINDOW {
            return;
        }
        let n = STRENGTH_WINDOW as f64;
        let ratio = (w.narrow[0].powi(2) + w.narrow[1].powi(2)) / w.wide;
        let ratio = w.ratio.map_or(ratio, |old| old + 0.1 * (ratio - old));
        let lock = (w.in_phase - w.quadrature) / (w.in_phase + w.quadrature);
        self.lock += 0.2 * (lock - self.lock);
        self.strength = 10.0 * ((ratio - 1.0).max(1e-3) / (n - ratio).max(1e-3) / PERIOD).log10();
        *w = StrengthWindow { ratio: Some(ratio), ..Default::default() };
    }
}

/// Multiplies `samples` by a wave turning the other way. Eight samples at a
/// time share one rotation, which lets the compiler use vector instructions.
fn remove_carrier(samples: &[C32], phase: f64, step: f64, out: &mut Vec<C32>) {
    const LANES: usize = 8;
    out.clear();
    out.reserve(samples.len());
    let mut wave: [C32; LANES] = std::array::from_fn(|i| C32::turn(-(phase + i as f64 * step)));
    let advance = C32::turn(-(step * LANES as f64));
    let (chunks, rest) = samples.as_chunks::<LANES>();
    for chunk in chunks {
        let mut block = [C32::ZERO; LANES];
        for i in 0..LANES {
            block[i] = chunk[i] * wave[i];
            wave[i] = wave[i] * advance;
        }
        out.extend_from_slice(&block);
    }
    out.extend(rest.iter().zip(&wave).map(|(&s, &w)| s * w));
}
