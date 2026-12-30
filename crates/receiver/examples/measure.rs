//! Measures how well the receiver tells real signals from fake ones, over many
//! made-up recordings with the place, time, movement and attack drawn at random.
//!
//! cargo run --release --example measure -- <recordings of each kind> [first seed]

use receiver::geo::{Place, norm, sub};
use receiver::guard::Verdict;
use receiver::scene::{Generator, Path, Scene, Spoofer, Threat};
use receiver::{Config, Event, RATE, Receiver, sky};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

const SECONDS: f64 = 80.0;
const KINDS: [&str; 6] = [
    "Nothing wrong, open sky",
    "Nothing wrong, city street",
    "Jammer going past",
    "Unrelated fake",
    "Fake from the start",
    "Quiet takeover",
];

struct Dice(u64);

impl Dice {
    fn between(&mut self, low: f64, high: f64) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        low + (high - low) * (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }

    fn one_of(&mut self, options: &[f64]) -> f64 {
        options[self.between(0.0, options.len() as f64) as usize]
    }
}

#[derive(Default)]
struct Outcome {
    /// Meters off, for the position a receiver that trusts everything gives.
    errors: Vec<f64>,
    odd: bool,
    jammed: bool,
    /// When it was first called fake while there was a fake on the air.
    alarm: Option<f64>,
    /// Whether it was called fake with nothing fake there.
    mistaken: bool,
    /// When the fake position started to differ from the real one.
    began: f64,
    /// How far off the position was at the alarm.
    misled: Option<f64>,
    /// Whether it blamed the right position in the end, and how far off the
    /// one it recommends is.
    blamed: Option<bool>,
    recovered: Option<f64>,
}

/// A scene, when its transmitter comes on, and when its position starts to differ.
fn draw(kind: usize, seed: u64) -> (Scene, f64, f64) {
    let mut dice = Dice(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    let place =
        Place::degrees(dice.between(-65.0, 65.0), dice.between(-180.0, 180.0), dice.between(0.0, 300.0));
    let start = dice.between(0.0, 600_000.0);
    let turn = |heading: f64| heading.to_radians();
    let path = Path {
        start: place,
        speed: dice.one_of(&[0.0, 0.0, 1.4, 14.0, 30.0]),
        heading: turn(dice.between(0.0, 360.0)),
        turn: dice.one_of(&[0.0, 0.0, 0.03]),
    };
    let away = |dice: &mut Dice, near: f64, far: f64| {
        let line = Path {
            start: place,
            speed: dice.between(near, far),
            heading: turn(dice.between(0.0, 360.0)),
            turn: 0.0,
        };
        Path { start: line.at(1.0), ..path }
    };
    let delay = dice.between(-9e-5, 9e-5);
    let advantage = dice.between(3.0, 10.0);
    let spoofer = match kind {
        3 => {
            let from = dice.between(5.0, 45.0);
            Some(Spoofer { from, advantage, path: away(&mut dice, 1e3, 6e4), delay, pull: None })
        }
        4 => Some(Spoofer { from: 0.0, advantage, path: away(&mut dice, 1e3, 6e4), delay, pull: None }),
        5 => {
            let from = dice.between(5.0, 25.0);
            let pull = Some((from + 6.0, from + 6.0 + dice.between(30.0, 45.0)));
            Some(Spoofer { from, advantage, path: away(&mut dice, 500.0, 1500.0), delay: delay / 90.0, pull })
        }
        _ => None,
    };
    let jammer = (kind == 2).then(|| Threat::Jammer {
        closest: dice.between(35.0, 50.0),
        width: dice.between(0.4, 5.0),
        power: dice.between(20.0, 34.0),
    });
    let scene = Scene {
        satellites: sky::satellites(2300 + (seed % 200) as u32, start),
        start,
        rate: RATE,
        path,
        strength: dice.between(44.0, 50.0),
        reflections: if kind == 1 { 0.6 } else { 0.15 },
        oscillator: dice.between(-3e-6, 3e-6),
        threat: jammer.or(spoofer.map(Threat::Spoofer)),
        seed,
    };
    let on = spoofer.map_or(f64::INFINITY, |s| s.from);
    let began = spoofer.map_or(0.0, |s| s.pull.map_or(s.from, |p| p.0));
    (scene, on, began)
}

fn run(kind: usize, seed: u64) -> Outcome {
    let (scene, on, began) = draw(kind, seed);
    let truth = scene.path;
    let mut generator = Generator::new(scene);
    let mut receiver = Receiver::new(Config { rate: RATE, intermediate: 0.0 });
    let mut samples = Vec::new();
    let mut outcome = Outcome { began, ..Default::default() };
    let mut last = [None; 2];
    let mut fake = None;
    let mut before = Verdict::Unknown;
    while generator.time() < SECONDS {
        samples.clear();
        generator.step(&mut samples);
        receiver.push(&samples);
        for event in receiver.events() {
            match event {
                Event::Fix { time, story, fix } => {
                    let error = norm(sub(fix.position, truth.at(time).to_ecef()));
                    last[story] = Some(error);
                    if story == 0 {
                        outcome.errors.push(error);
                    }
                }
                Event::Checked { time, report } => {
                    outcome.odd |= report.verdict == Verdict::Odd;
                    // An alarm that was already ringing when the transmitter came
                    // on has nothing to do with it.
                    if report.verdict == Verdict::Fake && before != Verdict::Fake {
                        if time < on {
                            outcome.mistaken = true;
                        } else if outcome.alarm.is_none() {
                            outcome.alarm = Some(time);
                            outcome.misled = last[0];
                        }
                    }
                    before = report.verdict;
                    outcome.jammed |= report.verdict == Verdict::Jammed;
                    fake = report.fake;
                }
                _ => {}
            }
        }
    }
    if let (Some(fake), [Some(a), Some(b)]) = (fake, last) {
        outcome.blamed = Some((fake == 0) == (a > b));
        outcome.recovered = Some([b, a][fake]);
    }
    outcome
}

fn quantile(values: &mut [f64], share: f64) -> f64 {
    values.sort_by(f64::total_cmp);
    values.get(((values.len() as f64 - 1.0) * share).round() as usize).copied().unwrap_or(f64::NAN)
}

fn main() {
    let number = |i, otherwise| std::env::args().nth(i).and_then(|n| n.parse().ok()).unwrap_or(otherwise);
    let (count, first) = (number(1, 20), number(2, 1));
    let next = AtomicUsize::new(0);
    let outcomes: Mutex<Vec<(usize, u64, Outcome)>> = Mutex::default();
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(4, usize::from) {
            scope.spawn(|| {
                loop {
                    let job = next.fetch_add(1, Ordering::Relaxed);
                    if job >= count * KINDS.len() {
                        return;
                    }
                    let (kind, seed) = (job % KINDS.len(), (first + job) as u64);
                    let outcome = run(kind, seed);
                    let mut outcomes = outcomes.lock().unwrap();
                    outcomes.push((kind, seed, outcome));
                    eprint!("\r{} of {}", outcomes.len(), count * KINDS.len());
                }
            });
        }
    });
    let outcomes = outcomes.into_inner().unwrap();
    for (kind, name) in KINDS.iter().enumerate() {
        let all: Vec<_> = outcomes.iter().filter(|o| o.0 == kind).collect();
        let of = |get: &dyn Fn(&Outcome) -> Option<f64>| {
            all.iter().filter_map(|o| get(&o.2)).collect::<Vec<f64>>()
        };
        println!("\n{name}, {} recordings of {SECONDS:.0} s", all.len());
        let alarms = all.iter().filter(|o| o.2.alarm.is_some()).count();
        let mistaken: Vec<u64> = all.iter().filter(|o| o.2.mistaken).map(|o| o.1).collect();
        println!("  fakes noticed     {alarms}");
        println!("  false alarms      {}, seeds {mistaken:?}", mistaken.len());
        println!("  called jammed     {}", all.iter().filter(|o| o.2.jammed).count());
        println!("  odd at some point {}", all.iter().filter(|o| o.2.odd).count());
        if kind < 3 {
            let mut errors: Vec<f64> = all.iter().flat_map(|o| o.2.errors.iter().copied()).collect();
            println!(
                "  meters off        {:.1} typical, {:.1} for 95%",
                quantile(&mut errors, 0.5),
                quantile(&mut errors, 0.95)
            );
            let wrong: Vec<u64> = all.iter().filter(|o| o.2.mistaken || o.2.odd).map(|o| o.1).collect();
            println!("  seeds not clear   {wrong:?}");
        } else {
            let mut delay = of(&|o| Some(o.alarm? - o.began));
            println!(
                "  seconds to notice {:.1} typical, {:.1} at worst",
                quantile(&mut delay, 0.5),
                quantile(&mut delay, 1.0)
            );
            println!("  noticed early     {}", delay.iter().filter(|d| **d < 0.0).count());
            let mut misled = of(&|o| o.misled);
            println!(
                "  meters off by then {:.0} typical, {:.0} for 95%, {:.0} at worst",
                quantile(&mut misled, 0.5),
                quantile(&mut misled, 0.95),
                quantile(&mut misled, 1.0)
            );
            let both = all.iter().filter(|o| o.2.blamed.is_some()).count();
            println!(
                "  found both places {both}, blamed the right one {}",
                all.iter().filter(|o| o.2.blamed == Some(true)).count()
            );
            let mut recovered = of(&|o| o.recovered);
            println!(
                "  real place within {:.1} m typical, {:.1} m for 95%",
                quantile(&mut recovered, 0.5),
                quantile(&mut recovered, 0.95)
            );
            let missed: Vec<u64> = all.iter().filter(|o| o.2.alarm.is_none()).map(|o| o.1).collect();
            let wrong: Vec<u64> = all.iter().filter(|o| o.2.blamed == Some(false)).map(|o| o.1).collect();
            println!("  seeds missed      {missed:?}, blamed wrongly {wrong:?}");
        }
    }
}
