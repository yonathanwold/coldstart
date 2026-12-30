//! A GPS L1 C/A receiver written from scratch, with no dependencies.
//!
//! Samples go in at one end and a position comes out at the other:
//!
//! 1. [`acquire`] searches the noise for each satellite's code.
//! 2. [`track`] locks onto a code and carrier and follows them.
//! 3. [`nav`] turns the tracked signal into the satellite's data message.
//! 4. [`orbit`] works out where each satellite was when it transmitted.
//! 5. [`solve`] finds the one place and time that fits all the ranges.
//!
//! [`Receiver`] runs all five over a stream of samples, and [`guard`] decides
//! whether to believe the answer.
//!
//! For trying it out, [`scene`] makes recordings of places that were never
//! recorded, including ones where somebody is sending fake signals.

pub mod acquire;
pub mod code;
pub mod complex;
pub mod fft;
pub mod geo;
pub mod guard;
pub mod message;
pub mod nav;
pub mod orbit;
pub mod quiet;
pub mod receiver;
pub mod resample;
pub mod samples;
pub mod scene;
pub mod sky;
pub mod solve;
pub mod spectrum;
pub mod time;
pub mod track;

pub use complex::C32;
pub use receiver::{Config, Event, Id, RATE, RATES, Receiver};

/// Speed of light in m/s, as fixed by the GPS interface specification.
pub const C: f64 = 299_792_458.0;
/// The L1 carrier in Hz.
pub const L1: f64 = 1_575_420_000.0;
/// Chips per second in the C/A code.
pub const CHIP_RATE: f64 = 1_023_000.0;
/// Chips in one repeat of the C/A code, which lasts one millisecond.
pub const CHIPS: usize = 1023;
