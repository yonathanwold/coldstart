//! Finds where a GPS recording was made, and whether anyone was faking it, from
//! the command line.

use receiver::geo::Place;
use receiver::guard::Verdict;
use receiver::nav::Learned;
use receiver::receiver::Id;
use receiver::samples::Format;
use receiver::{Config, Event, RATES, Receiver, time};
use std::error::Error;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const USAGE: &str = "\
Usage: coldstart <file> <format> <rate> [offset [start [seconds]]]

  format   packed2, int8, uint8, int16 or float32 as I/Q pairs, or real8
  rate     million samples a second, from 2 to 60
  offset   where the GPS carrier sits in the recording, in MHz (default 0)
  start    seconds to skip at the beginning (default 0)
  seconds  how much to listen to after that (default all of it)

Example: coldstart web/public/espoo.iq packed2 2.048";

/// Samples handled at a time. A multiple of two, for the packed format.
const BLOCK: usize = 1 << 18;

struct Options {
    path: String,
    format: Format,
    config: Config,
    start: f64,
    seconds: f64,
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(options) = parse(&args) else {
        eprintln!("{USAGE}");
        std::process::exit(2);
    };
    run(options)
}

fn parse(args: &[String]) -> Option<Options> {
    let [path, format, numbers @ ..] = args else { return None };
    let numbers: Vec<f64> = numbers.iter().map(|n| n.parse().ok()).collect::<Option<_>>()?;
    let (rate, rest) = numbers.split_first()?;
    let (offset, start, seconds) = match *rest {
        [] => (0.0, 0.0, f64::INFINITY),
        [offset] => (offset, 0.0, f64::INFINITY),
        [offset, start] => (offset, start, f64::INFINITY),
        [offset, start, seconds] => (offset, start, seconds),
        _ => return None,
    };
    let config = Config { rate: rate * 1e6, intermediate: offset * 1e6 };
    let format = Format::from_name(format)?;
    let good = RATES.contains(&config.rate) && start >= 0.0 && seconds > 0.0;
    good.then(|| Options { path: path.clone(), format, config, start, seconds })
}

fn run(Options { path, format, config, start, seconds }: Options) -> Result<(), Box<dyn Error>> {
    // Whole bytes of whole samples, and no sample is longer than eight bytes.
    let bytes_in = |seconds: f64| (seconds * config.rate * format.bits() as f64 / 64.0) as u64 * 8;
    let mut file = File::open(&path).map_err(|e| format!("can't open {path}: {e}"))?;
    file.seek(SeekFrom::Start(bytes_in(start)))?;
    let mut file = file.take(bytes_in(seconds));
    let began = Instant::now();
    let mut receiver = Receiver::new(config);
    let mut bytes = Vec::new();
    let mut samples = Vec::new();
    let mut places: [Vec<Place>; 2] = Default::default();
    let mut week = None;
    let mut last = None;
    let mut verdict = Verdict::Unknown;
    let mut worst = Verdict::Unknown;
    let mut fake = None;
    loop {
        bytes.clear();
        let block = (BLOCK * format.bits() / 8) as u64;
        if file.by_ref().take(block).read_to_end(&mut bytes)? == 0 {
            break;
        }
        samples.clear();
        format.decode(&bytes, &mut samples);
        receiver.push(&samples);
        for event in receiver.events() {
            match event {
                Event::Quietened { tones } => {
                    for tone in tones {
                        println!("Removing a steady tone at {:+.1} kHz", tone.frequency / 1000.0);
                    }
                }
                Event::Searched { found, .. } => {
                    println!("Found {} satellites: {}", found.len(), list(&found));
                }
                Event::Joined { time, id: Id { prn, copy: 0 } } => {
                    println!("{time:5.1} s  Found satellite {prn}");
                }
                Event::Joined { time, id } => {
                    println!("{time:5.1} s  Heard satellite {} a second time", id.prn);
                }
                Event::Learned { time, id: Id { prn, copy: 0 }, what: Learned::Orbit(orbit) } => {
                    println!("{time:5.1} s  Orbit of satellite {prn}");
                    week.get_or_insert(orbit.week);
                }
                Event::Lost { time, id: Id { prn, copy: 0 } } => {
                    println!("{time:5.1} s  Lost satellite {prn}");
                }
                Event::Fix { time, story, fix } => {
                    if places[story].is_empty() {
                        let which = ["First position", "Second position"][story];
                        println!("{time:5.1} s  {which}, from {} satellites", fix.satellites.len());
                    }
                    places[story].push(fix.place);
                    if story == 0 {
                        last = Some(fix);
                    }
                }
                Event::Checked { time, report } => {
                    if report.verdict != verdict {
                        println!("{time:5.1} s  {}", say(report.verdict));
                    }
                    verdict = report.verdict;
                    worst = worst.max(verdict);
                    fake = report.fake.or(fake);
                }
                _ => {}
            }
        }
    }

    let took = began.elapsed().as_secs_f64();
    println!("Went through {:.0} s of radio in {took:.1} s", receiver.time());
    let (Some(fix), Some(week)) = (last, week) else {
        println!("Not enough for a position. That takes four satellites and up to 36 seconds.");
        return Ok(());
    };
    println!();
    for (story, places) in places.iter().enumerate().filter(|(_, p)| !p.is_empty()) {
        let name = match fake {
            Some(fake) if fake == story => "Fake position",
            Some(_) => "Real position",
            None => ["Position", "Second position"][story],
        };
        let mean = |get: fn(&Place) -> f64| places.iter().map(get).sum::<f64>() / places.len() as f64;
        println!(
            "{name}: {:.6}, {:.6}, {:.0} m above the WGS 84 ellipsoid (average of {})",
            mean(|p| p.latitude.to_degrees()),
            mean(|p| p.longitude.to_degrees()),
            mean(|p| p.height),
            places.len()
        );
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs_f64();
    println!("{} UTC at the end", time::calendar(time::unix(week, fix.time, now)));
    println!("The ranges in the last position disagree by {:.1} m", fix.disagreement());
    if worst >= Verdict::Jammed {
        println!("Don't trust this recording. {}.", say(worst));
    }
    Ok(())
}

fn say(verdict: Verdict) -> &'static str {
    match verdict {
        Verdict::Unknown => "Too early to trust",
        Verdict::Clear => "Nothing suspicious",
        Verdict::Odd => "Something is off",
        Verdict::Jammed => "Noise is drowning the satellites",
        Verdict::Fake => "Some of these signals are fake",
    }
}

fn list(prns: &[u8]) -> String {
    prns.iter().map(u8::to_string).collect::<Vec<_>>().join(", ")
}
