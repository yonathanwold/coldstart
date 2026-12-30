//! Lets the web page run the receiver.
//!
//! Small, irregular things cross over as JSON. Anything there is a lot of
//! crosses as arrays of numbers.

use receiver::geo::Place;
use receiver::guard::Verdict;
use receiver::nav::Learned;
use receiver::samples::Format;
use receiver::scene::{Generator, Path, Scene, Spoofer, Threat};
use receiver::{Config, Event, Id, RATE, RATES, Receiver, sky, time};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Message {
    /// Steady tones being removed, in hertz from the center of the recording.
    Quietened {
        tones: Vec<f64>,
    },
    Searched {
        found: Vec<u8>,
    },
    Joined {
        time: f64,
        prn: u8,
        copy: u8,
    },
    /// The satellite's message gives the time.
    Clock {
        time: f64,
        prn: u8,
        copy: u8,
        seconds_of_week: f64,
        inverted: bool,
        corrected: bool,
    },
    Word {
        time: f64,
        prn: u8,
        copy: u8,
        subframe: u8,
        index: usize,
        data: Option<u32>,
        period: usize,
    },
    Orbit {
        time: f64,
        prn: u8,
        copy: u8,
        orbit: Orbit,
    },
    Lost {
        time: f64,
        prn: u8,
        copy: u8,
    },
    /// `story` is 0 or 1: there are two positions when some signals are fake.
    Fix {
        time: f64,
        story: usize,
        fix: Fix,
    },
    Shape {
        time: f64,
        prn: u8,
        copy: u8,
        shape: Vec<f32>,
    },
    Checked {
        time: f64,
        verdict: &'static str,
        twins: Vec<u8>,
        bent: Vec<u8>,
        noise: f64,
        louder: f64,
        wobble: f64,
        leap: f64,
        fake: Option<usize>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Orbit {
    week: u32,
    healthy: bool,
    clock_offset: f64,
    clock_drift: f64,
    orbit_time: f64,
    /// Half the long axis of the orbit in meters.
    axis: f64,
    eccentricity: f64,
    inclination: f64,
    node: f64,
    perigee: f64,
    mean_anomaly: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Fix {
    latitude: f64,
    longitude: f64,
    height: f64,
    time_of_week: f64,
    /// Meters the receiver's clock was ahead by.
    clock: f64,
    disagreement: f64,
    horizontal_dilution: f64,
    vertical_dilution: f64,
    /// Meters a second east, north and up, and how fast the clock gains.
    motion: Option<[f64; 4]>,
    satellites: Vec<Satellite>,
}

#[derive(Serialize)]
struct Satellite {
    prn: u8,
    position: [f64; 3],
    azimuth: f64,
    elevation: f64,
    range: f64,
    residual: f64,
}

#[wasm_bindgen]
extern "C" {
    /// Hears about each satellite's search as it finishes.
    pub type Watcher;

    /// `offset` is in hertz from the carrier, and NaN if nothing was found.
    #[wasm_bindgen(method)]
    fn searched(this: &Watcher, prn: u8, offset: f64, grid: Vec<f32>);
}

/// A recording to make up. Angles are in degrees and times in seconds.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Scenario {
    #[serde(flatten)]
    place: Position,
    /// Unix time at the start.
    unix: f64,
    speed: f64,
    heading: f64,
    turn: f64,
    strength: f64,
    reflections: f64,
    seed: u64,
    threat: Option<Trouble>,
}

#[derive(Deserialize)]
struct Position {
    latitude: f64,
    longitude: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Trouble {
    Jammer {
        closest: f64,
        width: f64,
        power: f64,
    },
    Spoofer {
        from: f64,
        advantage: f64,
        #[serde(flatten)]
        place: Position,
        /// Whether the made-up position moves as the real one does.
        moves: bool,
        delay: f64,
        pull: Option<(f64, f64)>,
    },
}

impl Position {
    fn place(&self) -> Place {
        Place::degrees(self.latitude, self.longitude, self.height)
    }
}

impl Scenario {
    fn scene(&self) -> Scene {
        let (week, start) = time::gps(self.unix);
        let path = Path {
            start: self.place.place(),
            speed: self.speed,
            heading: self.heading.to_radians(),
            turn: self.turn.to_radians(),
        };
        let threat = self.threat.as_ref().map(|threat| match threat {
            Trouble::Jammer { closest, width, power } => {
                Threat::Jammer { closest: *closest, width: *width, power: *power }
            }
            Trouble::Spoofer { from, advantage, place, moves, delay, pull } => {
                let start = place.place();
                let path = if *moves { Path { start, ..path } } else { Path::still(start) };
                Threat::Spoofer(Spoofer {
                    from: *from,
                    advantage: *advantage,
                    path,
                    delay: *delay,
                    pull: *pull,
                })
            }
        });
        Scene {
            satellites: sky::satellites(week, start),
            start,
            rate: RATE,
            path,
            strength: self.strength,
            reflections: self.reflections,
            // A typical cheap crystal, a bit different each time.
            oscillator: 1e-6 + 1e-7 * (self.seed % 13) as f64,
            threat,
            seed: self.seed,
        }
    }
}

/// Where the samples come from.
enum Source {
    Recording(Format),
    Scene { path: Path, generator: Box<Generator> },
}

#[wasm_bindgen]
pub struct Engine {
    receiver: Receiver,
    source: Source,
    samples: Vec<receiver::C32>,
    /// Prompt values already handed over, for each signal.
    taken: Vec<(Id, f64, usize)>,
    /// Spectra not yet handed over, one after another.
    spectra: Vec<f32>,
}

#[wasm_bindgen]
impl Engine {
    /// A receiver for a recording in one of the known formats.
    #[wasm_bindgen(constructor)]
    pub fn new(format: &str, rate: f64, intermediate: f64) -> Result<Engine, JsError> {
        let format = Format::from_name(format).ok_or_else(|| JsError::new("unknown sample format"))?;
        if !RATES.contains(&rate) {
            return Err(JsError::new("the sample rate must be between 2 and 60 million a second"));
        }
        Ok(Self::with(Config { rate, intermediate }, Source::Recording(format)))
    }

    /// A receiver for a recording that it makes up as it goes. `scenario` is
    /// JSON. The receiver is told nothing about it.
    pub fn simulate(scenario: &str) -> Result<Engine, JsError> {
        let scene = serde_json::from_str::<Scenario>(scenario)?.scene();
        let path = scene.path;
        let generator = Box::new(Generator::new(scene));
        Ok(Self::with(Config { rate: RATE, intermediate: 0.0 }, Source::Scene { path, generator }))
    }

    /// Processes some of the recording and returns what happened, as JSON.
    pub fn push(&mut self, bytes: &[u8], watcher: &Watcher) -> String {
        self.samples.clear();
        if let Source::Recording(format) = self.source {
            format.decode(bytes, &mut self.samples);
        }
        self.process(watcher)
    }

    /// Makes the next `seconds` of a scenario and does the same.
    pub fn make(&mut self, seconds: f64, watcher: &Watcher) -> String {
        self.samples.clear();
        if let Source::Scene { generator, .. } = &mut self.source {
            let end = generator.time() + seconds;
            while generator.time() < end - 1e-6 {
                generator.step(&mut self.samples);
            }
        }
        self.process(watcher)
    }

    /// Where a made-up recording really was at some moment: latitude and
    /// longitude in degrees, and height. Empty for a real one.
    pub fn truth(&self, time: f64) -> Vec<f64> {
        match &self.source {
            Source::Recording(_) => Vec::new(),
            Source::Scene { path, .. } => {
                let place = path.at(time);
                vec![place.latitude.to_degrees(), place.longitude.to_degrees(), place.height]
            }
        }
    }

    /// Width in hertz of the spectra.
    #[wasm_bindgen(getter)]
    pub fn band(&self) -> f64 {
        self.receiver.rate()
    }

    /// Seconds of recording processed so far.
    #[wasm_bindgen(getter)]
    pub fn time(&self) -> f64 {
        self.receiver.time()
    }

    /// The signals being followed now: satellite number and copy, in turn.
    pub fn tracked(&self) -> Vec<u8> {
        let known = self.receiver.channels().iter().filter(|c| c.announced);
        known.flat_map(|c| [c.id.prn, c.id.copy]).collect()
    }

    /// When tracking began, strength in dB-Hz, carrier offset in hertz, how
    /// well the carrier is locked, and which position the signal is part of
    /// (-1 for neither).
    pub fn state(&self, prn: u8, copy: u8) -> Vec<f64> {
        self.channel(Id { prn, copy })
            .map(|c| {
                let story = c.story.map_or(-1.0, |s| s as f64);
                vec![c.began, c.tracker.strength, c.tracker.carrier, c.tracker.lock, story]
            })
            .unwrap_or_default()
    }

    /// The signal each millisecond since the last call, as I and Q in turn.
    pub fn signal(&mut self, prn: u8, copy: u8) -> Vec<f32> {
        let id = Id { prn, copy };
        let Some(channel) = self.receiver.channels().iter().find(|c| c.id == id) else {
            return Vec::new();
        };
        let prompts = &channel.tracker.prompts;
        // A satellite that comes back is a new signal, and starts afresh.
        let known = self.taken.iter().position(|t| t.0 == id && t.1 == channel.began);
        let index = known.unwrap_or_else(|| {
            self.taken.retain(|t| t.0 != id);
            self.taken.push((id, channel.began, 0));
            self.taken.len() - 1
        });
        let from = std::mem::replace(&mut self.taken[index].2, prompts.len());
        prompts[from..].iter().flat_map(|p| [p.re, p.im]).collect()
    }

    /// Power across the band since the last call: 256 values in dB, from the
    /// lowest frequency to the highest, for each tenth of a second.
    pub fn spectra(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.spectra)
    }
}

impl Engine {
    fn with(config: Config, source: Source) -> Self {
        Self {
            receiver: Receiver::new(config),
            source,
            samples: Vec::new(),
            taken: Vec::new(),
            spectra: Vec::new(),
        }
    }

    fn channel(&self, id: Id) -> Option<&receiver::receiver::Channel> {
        self.receiver.channels().iter().find(|c| c.id == id)
    }

    fn process(&mut self, watcher: &Watcher) -> String {
        self.receiver.push_watched(&self.samples, |search| {
            let offset = search.found.map_or(f64::NAN, |f| f.offset);
            watcher.searched(search.prn, offset, search.grid);
        });
        let messages: Vec<Message> =
            self.receiver.events().into_iter().filter_map(|e| self.message(e)).collect();
        serde_json::to_string(&messages).expect("messages are plain data")
    }

    fn message(&mut self, event: Event) -> Option<Message> {
        Some(match event {
            Event::Quietened { tones } => {
                Message::Quietened { tones: tones.iter().map(|t| t.frequency).collect() }
            }
            Event::Searched { found, .. } => Message::Searched { found },
            Event::Joined { time, id } => Message::Joined { time, prn: id.prn, copy: id.copy },
            Event::Learned { time, id: id @ Id { prn, copy }, what } => match what {
                Learned::Time { seconds_of_week, corrected } => {
                    let inverted = self.channel(id).is_some_and(|c| c.decoder.bits().2);
                    Message::Clock { time, prn, copy, seconds_of_week, inverted, corrected }
                }
                Learned::Word { subframe, index, data, period } => {
                    Message::Word { time, prn, copy, subframe, index, data, period }
                }
                Learned::Orbit(e) => Message::Orbit {
                    time,
                    prn,
                    copy,
                    orbit: Orbit {
                        week: e.week,
                        healthy: e.health == 0,
                        clock_offset: e.clock[0],
                        clock_drift: e.clock[1],
                        orbit_time: e.orbit_time,
                        axis: e.root_axis * e.root_axis,
                        eccentricity: e.eccentricity,
                        inclination: e.inclination,
                        node: e.node,
                        perigee: e.perigee,
                        mean_anomaly: e.mean_anomaly,
                    },
                },
                Learned::Bits | Learned::Ionosphere(_) => return None,
            },
            Event::Lost { time, id } => Message::Lost { time, prn: id.prn, copy: id.copy },
            Event::Fix { time, story, fix } => Message::Fix {
                time,
                story,
                fix: Fix {
                    latitude: fix.place.latitude.to_degrees(),
                    longitude: fix.place.longitude.to_degrees(),
                    height: fix.place.height,
                    time_of_week: fix.time,
                    clock: fix.clock,
                    disagreement: fix.disagreement(),
                    horizontal_dilution: fix.horizontal_dilution,
                    vertical_dilution: fix.vertical_dilution,
                    motion: fix.motion.map(|m| [m.east, m.north, m.up, m.drift]),
                    satellites: fix
                        .satellites
                        .iter()
                        .map(|s| Satellite {
                            prn: s.prn,
                            position: s.position,
                            azimuth: s.azimuth,
                            elevation: s.elevation,
                            range: s.range,
                            residual: s.residual,
                        })
                        .collect(),
                },
            },
            Event::Shape { time, id, shape } => {
                Message::Shape { time, prn: id.prn, copy: id.copy, shape: shape.to_vec() }
            }
            Event::Spectrum { bins, .. } => {
                self.spectra.extend(bins);
                return None;
            }
            Event::Checked { time, report } => Message::Checked {
                time,
                verdict: match report.verdict {
                    Verdict::Unknown => "unknown",
                    Verdict::Clear => "clear",
                    Verdict::Odd => "odd",
                    Verdict::Jammed => "jammed",
                    Verdict::Fake => "fake",
                },
                twins: report.twins,
                bent: report.bent,
                noise: report.noise,
                louder: report.louder,
                wobble: report.wobble,
                leap: report.leap,
                fake: report.fake,
            },
        })
    }
}

/// Turns a week number and time of week into milliseconds since 1970.
#[wasm_bindgen]
pub fn unix_milliseconds(week: u32, seconds_of_week: f64, now: f64) -> f64 {
    time::unix(week, seconds_of_week, now / 1000.0) * 1000.0
}

/// Which satellites are above a place at some moment: number, and azimuth and
/// height above the horizon in radians, in turn.
#[wasm_bindgen]
pub fn satellites_above(latitude: f64, longitude: f64, unix: f64) -> Vec<f64> {
    let (week, start) = time::gps(unix);
    let place = Place::degrees(latitude, longitude, 0.0);
    sky::satellites(week, start)
        .iter()
        .flat_map(|e| {
            let (azimuth, elevation) = place.look_at(e.position(start));
            [e.prn as f64, azimuth, elevation]
        })
        .collect::<Vec<f64>>()
        .chunks(3)
        .filter(|s| s[2] > 0.0)
        .flatten()
        .copied()
        .collect()
}
