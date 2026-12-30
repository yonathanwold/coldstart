//! The whole receiver, fed one block of samples at a time.

use crate::acquire::{ECHO, Found, Search, Searcher};
use crate::code::PRNS;
use crate::guard::{Guard, Reading, Report};
use crate::nav::{Decoder, Learned};
use crate::orbit::{Ephemeris, Ionosphere};
use crate::quiet::{self, Quieter, Tone};
use crate::resample::Tuner;
use crate::solve::{Fix, Observation, agree, solve};
use crate::spectrum::{BINS, Spectrum};
use crate::track::{TAPS, Tracker};
use crate::{C, C32, CHIP_RATE, L1};
use std::ops::RangeInclusive;

/// Samples per second that recordings can have.
pub const RATES: RangeInclusive<f64> = 2e6..=60e6;
/// Samples per second that the receiver works with, if there are that many. This
/// is just over two a chip, and a power of two each millisecond.
pub const RATE: f64 = 2_048_000.0;
/// Seconds between position fixes.
pub const INTERVAL: f64 = 0.1;
/// Seconds of recording handled in one go.
const STEP: f64 = 0.01;
/// Milliseconds of signal used in each search.
const SEARCH: usize = 20;
/// Position fixes between searches, once the first one is over.
const REST: u64 = 2;
/// Hertz a satellite's own motion can move its carrier, with some to spare for
/// a fast-moving receiver.
const REACH: f64 = 6_500.0;
/// Ranges are smoothed over this many fixes, which is ten seconds.
const SMOOTHING: f64 = 100.0;
/// Signals weaker than this for too long are given up on, in dB-Hz.
const WEAKEST: f64 = 27.0;
/// Signals stronger than this can be read almost without errors.
const READABLE: f64 = 31.0;
/// The codes of two satellites are a little alike, so a strong signal leaves
/// faint echoes in everyone else's. They come out at least this many decibels
/// weaker, a few strong ones together included.
const FAINTER: f64 = 15.0;
/// Two signals this many chips apart or less can't be told apart.
const SAME: f64 = 1.1;
/// Meters off that make a signal belong to someone else's story.
const STRANGER: f64 = 150.0;

#[derive(Clone, Copy, Debug)]
pub struct Config {
    /// Samples per second.
    pub rate: f64,
    /// Where the L1 carrier sits in the recording, in hertz.
    pub intermediate: f64,
}

/// One of the signals being followed. There should only ever be one from each
/// satellite, so a second copy is a sign that somebody is making them up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Id {
    pub prn: u8,
    /// 0 for the first one found, 1 for the second.
    pub copy: u8,
}

/// Something that happened, and when, in seconds from the start.
#[derive(Clone, Debug)]
pub enum Event {
    /// These tones are being removed.
    Quietened {
        tones: Vec<Tone>,
    },
    /// The first search is over, and these satellites were in it.
    Searched {
        time: f64,
        found: Vec<u8>,
    },
    /// A signal from a later search proved to be real enough to read.
    Joined {
        time: f64,
        id: Id,
    },
    Learned {
        time: f64,
        id: Id,
        what: Learned,
    },
    Lost {
        time: f64,
        id: Id,
    },
    /// A position. There are two at once when some of the signals are fake:
    /// `story` is 0 for the first one found and 1 for the other.
    Fix {
        time: f64,
        story: usize,
        fix: Box<Fix>,
    },
    /// How cleanly a signal matches its code, once a second.
    Shape {
        time: f64,
        id: Id,
        shape: [f32; TAPS],
    },
    /// Power across the band, in dB, once for each position.
    Spectrum {
        time: f64,
        bins: Box<[f32; BINS]>,
    },
    /// Whether the signals can be trusted, once for each position.
    Checked {
        time: f64,
        report: Report,
    },
}

/// One signal being followed.
pub struct Channel {
    pub id: Id,
    pub tracker: Tracker,
    pub decoder: Decoder,
    /// When tracking began, in seconds from the start of the recording.
    pub began: f64,
    /// Which of the positions this signal is part of.
    pub story: Option<usize>,
    /// Whether anyone has been told about it. Faint echoes of strong signals
    /// turn up in searches too, and they never get as far as readable bits.
    pub announced: bool,
    smoother: Option<Smoother>,
    weak_for: f64,
    /// Carrier turns at the last fix, for measuring speed.
    turns: Option<f64>,
}

/// Averages the noisy code range by leaning on the carrier, which is a hundred
/// times smoother but only knows how the range has changed.
struct Smoother {
    count: f64,
    range: f64,
    turns: f64,
}

pub struct Receiver {
    /// Samples handled in one go, and the ones still waiting to make that many.
    step: usize,
    waiting: Vec<C32>,
    /// What the receiver works with, once the tuner is done.
    config: Config,
    tuner: Option<Tuner>,
    searcher: Searcher,
    spectrum: Spectrum,
    guard: Guard,
    channels: Vec<Channel>,
    /// The last orbit heard from each satellite.
    orbits: Vec<Ephemeris>,
    ionosphere: Option<Ionosphere>,
    /// Takes steady tones out of the samples, once it has heard enough of them.
    quieter: Option<Quieter>,
    /// Samples not yet finished with. The first is sample number `base`.
    buffer: Vec<C32>,
    base: u64,
    /// Fixes attempted so far.
    epoch: u64,
    /// Adding this to the recording's time gives GPS time of week, roughly.
    clock: Option<f64>,
    /// Hertz by which the radio's own clock moves every carrier.
    pitch: f64,
    /// Satellites to search for next, in order.
    queue: Vec<u8>,
    events: Vec<Event>,
}

impl Receiver {
    pub fn new(config: Config) -> Self {
        assert!(RATES.contains(&config.rate), "{} samples a second", config.rate);
        let step = (STEP * config.rate) as usize;
        // The code only fills 2 MHz. More than that is more work for no gain.
        let excess = config.rate > 1.25 * RATE;
        let tuner = excess.then(|| Tuner::new(config.rate, config.intermediate, RATE));
        let config = if excess { Config { rate: RATE, intermediate: 0.0 } } else { config };
        Self {
            searcher: Searcher::new(config.rate, config.intermediate),
            spectrum: Spectrum::new(),
            guard: Guard::default(),
            step,
            waiting: Vec::with_capacity(step),
            config,
            tuner,
            channels: Vec::new(),
            orbits: Vec::new(),
            ionosphere: None,
            quieter: None,
            buffer: Vec::new(),
            base: 0,
            epoch: 0,
            clock: None,
            pitch: 0.0,
            queue: Vec::new(),
            events: Vec::new(),
        }
    }

    pub fn channels(&self) -> &[Channel] {
        &self.channels
    }

    /// Samples a second that it works with, and the width in hertz of the spectra.
    pub fn rate(&self) -> f64 {
        self.config.rate
    }

    /// Seconds of recording processed.
    pub fn time(&self) -> f64 {
        self.epoch as f64 * INTERVAL
    }

    /// Takes everything that has happened since the last call.
    pub fn events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }

    /// Processes more of the recording. Blocks can be any length, and how the
    /// recording is cut into them makes no difference to what comes out.
    pub fn push(&mut self, samples: &[C32]) {
        self.push_watched(samples, |_| {});
    }

    /// The same, but hands over each satellite's search as it finishes. The
    /// first search is most of the wait, so this gives people something to look at.
    pub fn push_watched(&mut self, mut samples: &[C32], mut watch: impl FnMut(Search)) {
        while !samples.is_empty() {
            let (some, rest) = samples.split_at(samples.len().min(self.step - self.waiting.len()));
            self.waiting.extend_from_slice(some);
            samples = rest;
            if self.waiting.len() == self.step {
                let mut step = std::mem::take(&mut self.waiting);
                self.advance(&step, &mut watch);
                step.clear();
                self.waiting = step;
            }
        }
    }

    /// Processes one step.
    fn advance(&mut self, samples: &[C32], watch: impl FnMut(Search)) {
        let mut tuned = Vec::new();
        let samples = match &mut self.tuner {
            Some(tuner) => {
                tuner.process(samples, &mut tuned);
                &tuned
            }
            None => samples,
        };
        // Before the steady tones are taken out, so that they show.
        self.spectrum.add(samples);
        match &mut self.quieter {
            Some(quieter) => quieter.process(samples, &mut self.buffer),
            None => {
                self.buffer.extend_from_slice(samples);
                if (self.buffer.len() as f64)
                    < quiet::NEEDS.max(SEARCH as f64 + 1.0) * self.config.rate / 1000.0
                {
                    return;
                }
                let raw = std::mem::take(&mut self.buffer);
                let mut quieter = Quieter::new(&raw, self.config.rate);
                quieter.process(&raw, &mut self.buffer);
                self.events.push(Event::Quietened { tones: quieter.tones().to_vec() });
                self.quieter = Some(quieter);
                self.first_search(watch);
            }
        }
        loop {
            let next = ((self.epoch + 1) as f64 * INTERVAL * self.config.rate) as u64;
            // One extra sample, for a period that ends exactly on the epoch.
            if self.base + (self.buffer.len() as u64) < next + 2 {
                break;
            }
            self.epoch += 1;
            let power = self.power(next);
            self.track_until(next);
            self.tidy();
            if self.epoch.is_multiple_of(REST) {
                self.search_again(next);
            }
            let fixes = self.fix(next);
            self.check(power, fixes);
            if let Some(bins) = self.spectrum.take() {
                self.events.push(Event::Spectrum { time: self.time(), bins: Box::new(bins) });
            }
        }
        self.forget();
    }

    fn first_search(&mut self, mut watch: impl FnMut(Search)) {
        let prns: Vec<u8> = PRNS.collect();
        let mut found = Vec::new();
        for result in self.searcher.search(&self.buffer, SEARCH, &prns) {
            found.extend(result.found.map(|f| (result.prn, f, result.strength - 1.0)));
            watch(result);
        }
        // A strong signal leaves faint echoes in the search for every other
        // satellite. They can be told by how much weaker they are.
        let strongest = found.iter().map(|f| f.2).fold(0.0, f32::max);
        found.retain(|f| f.2 > strongest / ECHO);
        // Half the satellites are coming and half going, so what their
        // carriers have in common is the radio's own clock.
        let mut offsets: Vec<f64> = found.iter().map(|f| f.1.offset).collect();
        offsets.sort_by(f64::total_cmp);
        self.pitch = offsets.get(offsets.len() / 2).copied().unwrap_or(0.0);
        for (prn, found, _) in found {
            self.follow(prn, found, 0);
        }
        for channel in &mut self.channels {
            channel.announced = true;
        }
        let found = self.channels.iter().map(|c| c.id.prn).collect();
        self.events.push(Event::Searched { time: SEARCH as f64 * 0.001, found });
    }

    /// Starts tracking a signal found in a search that began at sample `from`.
    fn follow(&mut self, prn: u8, found: Found, from: u64) {
        let copy = self.channels.iter().any(|c| c.id == Id { prn, copy: 0 }) as u8;
        let start = from as f64 + found.delay;
        let Config { rate, intermediate } = self.config;
        let id = Id { prn, copy };
        self.channels.push(Channel {
            id,
            tracker: Tracker::new(prn, rate, intermediate, start, found.offset),
            decoder: Decoder::new(prn),
            began: start / rate,
            story: None,
            announced: false,
            smoother: None,
            weak_for: 0.0,
            turns: None,
        });
    }

    /// Looks for one more satellite, or for a second copy of one it has.
    fn search_again(&mut self, sample: u64) {
        if self.queue.is_empty() {
            // The ones already being followed come up twice as often as the
            // rest, because a second copy of one of those matters more.
            let (known, others): (Vec<u8>, Vec<u8>) =
                PRNS.partition(|&prn| self.channels.iter().any(|c| c.id.prn == prn));
            let half = others.len() / 2;
            let (late, early) = others.split_at(half);
            self.queue = [early, &known, late, &known].concat();
        }
        let Some(prn) = self.queue.pop() else { return };
        let mine: Vec<&Channel> = self.channels.iter().filter(|c| c.id.prn == prn).collect();
        // Give a new signal time to settle before taking its word for anything.
        if mine.len() > 1 || mine.iter().any(|c| c.began > self.time() - 1.0) {
            return;
        }
        let from = sample - (SEARCH as f64 * self.config.rate / 1000.0) as u64;
        let known: Vec<f64> = mine.iter().map(|c| c.tracker.delay(from)).collect();
        let samples = &self.buffer[(from - self.base) as usize..];
        let copy = !mine.is_empty();
        let Some(found) = self.searcher.look(samples, SEARCH, prn, (self.pitch, REACH), &known) else {
            return;
        };
        self.follow(prn, found, from);
        if copy {
            // Where there is one second copy there are usually more.
            let single =
                |c: &&Channel| self.channels.iter().filter(|other| other.id.prn == c.id.prn).count() == 1;
            let mut next: Vec<u8> = self.channels.iter().filter(single).map(|c| c.id.prn).collect();
            self.queue.retain(|prn| !next.contains(prn));
            self.queue.append(&mut next);
        }
    }

    fn track_until(&mut self, sample: u64) {
        let time = self.time();
        let faintest = faintest(&self.channels);
        for channel in &mut self.channels {
            let id = channel.id;
            if !channel.announced
                && channel.decoder.has_bits()
                && channel.tracker.strength > READABLE.max(faintest)
            {
                channel.announced = true;
                self.events.push(Event::Joined { time, id });
            }
            while channel.tracker.needs() <= sample + 1 {
                channel.tracker.step(&self.buffer, self.base);
                if channel.tracker.prompts.len().is_multiple_of(20) {
                    for what in channel.decoder.read(&channel.tracker.prompts) {
                        match &what {
                            Learned::Time { corrected: true, .. } => self.clock = None,
                            Learned::Ionosphere(model) => self.ionosphere = Some(*model),
                            Learned::Orbit(orbit) => {
                                self.orbits.retain(|e| e.prn != id.prn);
                                self.orbits.push(*orbit.clone());
                            }
                            _ => {}
                        }
                        self.events.push(Event::Learned { time, id, what });
                    }
                }
            }
            let weak = channel.tracker.strength < WEAKEST || channel.tracker.lock < 0.2;
            channel.weak_for = if weak { channel.weak_for + INTERVAL } else { 0.0 };
        }
    }

    /// Lets go of signals that have gone, never made sense, or turned out to
    /// be one that is already being followed.
    fn tidy(&mut self) {
        let time = self.time();
        let rate = self.config.rate;
        let faintest = faintest(&self.channels);
        let end = self.base + self.buffer.len() as u64;
        let phases: Vec<(Id, f64)> =
            self.channels.iter().map(|c| (c.id, c.tracker.delay(end) * c.tracker.code_rate / rate)).collect();
        let twin = |id: Id| {
            let phase = |copy| phases.iter().find(|p| p.0 == Id { copy, ..id }).map(|p| p.1);
            let (Some(a), Some(b)) = (phase(0), phase(1)) else { return false };
            let apart = (a - b).abs();
            id.copy == 1 && apart.min(crate::CHIPS as f64 - apart) < SAME
        };
        let lost: Vec<(Id, bool)> = self
            .channels
            .iter()
            .filter(|c| {
                let patience = if c.announced { 3.0 } else { 1.5 };
                let nonsense = time - c.began > 8.0 && !c.decoder.has_bits()
                    || time - c.began > 25.0 && c.decoder.sent(0).is_none()
                    || time - c.began > 3.0 && !c.announced && c.tracker.strength < faintest;
                c.weak_for > patience || nonsense || twin(c.id)
            })
            .map(|c| (c.id, c.announced))
            .collect();
        self.channels.retain(|c| !lost.iter().any(|(id, _)| *id == c.id));
        let told = lost.into_iter().filter(|(_, announced)| *announced);
        self.events.extend(told.map(|(id, _)| Event::Lost { time, id }));
    }

    /// Works out where the signals say the receiver is: one position, or two
    /// if they fall into two sets that contradict each other.
    fn fix(&mut self, sample: u64) -> [Option<Fix>; 2] {
        // The first signal to arrive has been traveling for about 70 ms. Any
        // error in that guess comes out in the solution as clock error.
        const TRAVEL: f64 = 0.07;
        let rate = self.config.rate;
        let recorded = sample as f64 / rate;
        if self.clock.is_none() {
            self.clock = self
                .channels
                .iter()
                .filter_map(|c| c.sent(sample, rate))
                .reduce(f64::max)
                .map(|latest| latest + TRAVEL - recorded);
            // Nothing measured by an old clock means anything by the new one.
            self.guard.forget_positions();
            for channel in &mut self.channels {
                channel.smoother = None;
            }
        }
        let Some(clock) = self.clock else { return [None, None] };
        let received = clock + recorded;

        let mut ready = Vec::new();
        for (index, channel) in self.channels.iter_mut().enumerate() {
            let turns = channel.turns(sample, rate);
            let before = channel.turns.replace(turns);
            let Some(sent) = channel.sent(sample, rate) else { continue };
            if channel.weak_for > 0.0 {
                channel.smoother = None;
                continue;
            }
            let range = channel.smooth((received - sent) * C, turns);
            // Another signal from the same satellite may have said where it is.
            if channel.decoder.ephemeris.is_none() {
                channel.decoder.ephemeris = self.orbits.iter().find(|e| e.prn == channel.id.prn).cloned();
            }
            if channel.decoder.ephemeris.as_ref().is_some_and(|e| e.health == 0) {
                let carrier = before.map_or(channel.tracker.carrier, |b| (turns - b) / INTERVAL);
                ready.push((index, received - range / C, carrier));
            }
        }
        let channels = &self.channels;
        let observations: Vec<Observation> = ready
            .iter()
            .map(|&(index, sent, carrier)| {
                let channel = &channels[index];
                let ephemeris = channel.decoder.ephemeris.as_ref().expect("checked above");
                Observation { ephemeris, sent, carrier, strength: channel.tracker.strength }
            })
            .collect();
        let mut roles: Vec<Role> = ready
            .iter()
            .map(|&(i, ..)| Role { first: channels[i].id.copy == 0, story: channels[i].story })
            .collect();
        let fixes = tell_apart(&observations, &mut roles, received, self.ionosphere.as_ref(), self.epoch);
        for (&(index, ..), role) in ready.iter().zip(roles) {
            self.channels[index].story = role.story;
        }

        if let Some(motion) = fixes.iter().flatten().find_map(|f| f.motion) {
            self.pitch = -motion.drift * L1 / C;
        }
        for (story, fix) in fixes.iter().enumerate() {
            if let Some(fix) = fix {
                self.events.push(Event::Fix { time: self.time(), story, fix: Box::new(fix.clone()) });
            }
        }
        fixes
    }

    /// Average power of the samples since the last fix.
    fn power(&self, until: u64) -> f64 {
        let from = until.saturating_sub((INTERVAL * self.config.rate) as u64).max(self.base);
        let samples = &self.buffer[(from - self.base) as usize..(until - self.base) as usize];
        // One in four is plenty, and saves going through them all again.
        let (sum, count) =
            samples.iter().step_by(4).fold((0.0f64, 0.0), |(sum, n), s| (sum + s.power() as f64, n + 1.0));
        sum / count
    }

    /// Looks over the signals for anything a real sky wouldn't do.
    fn check(&mut self, power: f64, fixes: [Option<Fix>; 2]) {
        let time = self.time();
        let mut shapes = Vec::new();
        if self.epoch.is_multiple_of((1.0 / INTERVAL) as u64) {
            for channel in self.channels.iter_mut().filter(|c| c.announced) {
                if let Some(shape) = channel.tracker.shape().filter(|_| time - channel.began > 1.5) {
                    shapes.push((channel.id, shape));
                    self.events.push(Event::Shape { time, id: channel.id, shape });
                }
            }
        }
        let report =
            self.guard.check(Reading { time, power, channels: &self.channels, shapes: &shapes, fixes });
        if !shapes.is_empty() {
            // A bent signal may be about to split in two, so look there next.
            self.queue.extend(&report.bent);
        }
        self.events.push(Event::Checked { time, report });
    }

    /// Drops samples every channel has finished with, but keeps enough for the
    /// next search.
    fn forget(&mut self) {
        let end = self.base + self.buffer.len() as u64;
        let searchable = end.saturating_sub(((SEARCH + 2) as f64 * self.config.rate / 1000.0) as u64);
        let keep = self.channels.iter().map(|c| c.tracker.start as u64).fold(searchable, u64::min);
        let keep = keep.max(self.base);
        self.buffer.drain(..(keep - self.base) as usize);
        self.base = keep;
    }
}

/// Anything weaker than this, in dB-Hz, could be an echo of the strongest signal
/// in another satellite's code.
pub fn faintest(channels: &[Channel]) -> f64 {
    channels.iter().map(|c| c.tracker.strength).fold(0.0, f64::max) - FAINTER
}

/// A signal's place among the others.
struct Role {
    /// Whether it was the first one found from its satellite.
    first: bool,
    story: Option<usize>,
}

/// Sorts signals into the ones that tell one story about where the receiver is
/// and the ones that tell another, and solves both. `roles` holds how they were
/// sorted last time and gets the new answer.
fn tell_apart(
    all: &[Observation],
    roles: &mut [Role],
    received: f64,
    ionosphere: Option<&Ionosphere>,
    epoch: u64,
) -> [Option<Fix>; 2] {
    let members = |roles: &[Role], story: usize| -> Vec<Observation> {
        all.iter().zip(roles).filter(|(_, r)| r.story == Some(story)).map(|(o, _)| *o).collect()
    };
    let mut fixes = [0, 1].map(|story| solve(&members(roles, story), received, ionosphere));
    // See where the newcomers fit, and whether anyone has changed sides.
    for (o, role) in all.iter().zip(roles.iter_mut()) {
        let miss = |story: usize| {
            let fix = fixes[story].as_ref()?;
            Some(fix.miss(o, received, ionosphere).abs()).filter(|m| *m < STRANGER)
        };
        if role.story.is_none_or(|mine| miss(mine).is_none()) {
            let fits = (0..2).filter_map(|story| Some((story, miss(story)?)));
            role.story = fits.min_by(|a, b| a.1.total_cmp(&b.1)).map(|(story, _)| story);
        }
    }
    if let Some(story) = fixes.iter().position(Option::is_none) {
        let loose: Vec<usize> = (0..all.len()).filter(|&i| roles[i].story.is_none()).collect();
        // Usually the first signals found all agree, and that's that.
        let first: Vec<usize> = loose.iter().copied().filter(|&i| roles[i].first).collect();
        let pick = |set: &[usize]| set.iter().map(|&i| all[i]).collect::<Vec<_>>();
        let set = if story == 0 && fixes[1].is_none() && solve(&pick(&first), received, ionosphere).is_some()
        {
            first
        } else if loose.len() >= 5 && epoch.is_multiple_of(5) {
            // Trying every combination is slow, so only do it now and then.
            let set = agree(&pick(&loose), received, ionosphere).unwrap_or_default();
            set.into_iter().map(|i| loose[i]).collect()
        } else {
            Vec::new()
        };
        for i in set {
            roles[i].story = Some(story);
        }
    }
    for (story, fix) in fixes.iter_mut().enumerate() {
        let members = members(roles, story);
        *fix = solve(&members, received, ionosphere).map(|fix| Fix { motion: fix.moving(&members), ..fix });
    }
    fixes
}

impl Channel {
    /// The satellite's clock when the signal arriving at `sample` was sent.
    fn sent(&self, sample: u64, rate: f64) -> Option<f64> {
        let start = self.decoder.sent(self.tracker.prompts.len())?;
        let chips = (sample as f64 - self.tracker.start) * self.tracker.code_rate / rate;
        Some(start + chips / CHIP_RATE)
    }

    fn turns(&self, sample: u64, rate: f64) -> f64 {
        self.tracker.carrier_turns + (sample as f64 - self.tracker.start) * self.tracker.carrier / rate
    }

    fn smooth(&mut self, range: f64, turns: f64) -> f64 {
        let smoothed = match &self.smoother {
            None => Smoother { count: 1.0, range, turns },
            Some(last) => {
                let count = (last.count + 1.0).min(SMOOTHING);
                // A rising carrier means a satellite coming closer.
                let expected = last.range - (turns - last.turns) * C / L1;
                Smoother { count, range: expected + (range - expected) / count, turns }
            }
        };
        self.smoother.insert(smoothed).range
    }
}
