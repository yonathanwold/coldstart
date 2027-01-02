//! Radio in, position out, with the right answer known in advance.

use receiver::geo::{Place, norm, sub};
use receiver::guard::{Report, Verdict};
use receiver::scene::{Generator, Path, Scene, Spoofer, Threat};
use receiver::solve::Fix;
use receiver::{Config, Event, Id, Receiver, sky};

const RATE: f64 = 2_048_000.0;
/// Six o'clock on a Tuesday evening, just before a frame of the message starts.
const START: f64 = 2.0 * 86_400.0 + 18.0 * 3600.0 - 1.5;

/// Everything the tests want to know about a run.
#[derive(Default)]
struct Run {
    found: Vec<u8>,
    /// Time, which of the two stories, and the position.
    fixes: Vec<(f64, usize, Fix)>,
    lost: Vec<(f64, Id)>,
    reports: Vec<(f64, Report)>,
}

fn scene(path: Path) -> Scene {
    Scene {
        satellites: sky::satellites(2400, START),
        start: START,
        rate: RATE,
        path,
        strength: 48.0,
        reflections: 0.0,
        oscillator: 2.5e-6,
        threat: None,
        seed: 1,
    }
}

fn run(scene: Scene, seconds: f64) -> Run {
    let mut receiver = Receiver::new(Config { rate: RATE, intermediate: 0.0 });
    let mut generator = Generator::new(scene);
    let mut samples = Vec::new();
    let mut run = Run::default();
    while generator.time() < seconds {
        samples.clear();
        generator.step(&mut samples);
        receiver.push(&samples);
        for event in receiver.events() {
            match event {
                Event::Searched { found, .. } => run.found = found,
                Event::Fix { time, story, fix } => run.fixes.push((time, story, *fix)),
                Event::Lost { time, id } => run.lost.push((time, id)),
                Event::Checked { time, report } => run.reports.push((time, report)),
                _ => {}
            }
        }
    }
    run
}

impl Run {
    /// The last position that one of the stories gave.
    fn last(&self, story: usize) -> &Fix {
        &self.fixes.iter().rfind(|f| f.1 == story).expect("a position").2
    }

    fn worst(&self) -> Verdict {
        self.reports.iter().map(|r| r.1.verdict).max().expect("a report")
    }
}

fn apart(fix: &Fix, place: Place) -> f64 {
    norm(sub(fix.position, place.to_ecef()))
}

/// Places in different hemispheres, so a wrong sign anywhere shows up, with an
/// oscillator as poor as a real one.
#[test]
fn finds_where_it_is_from_nothing() {
    let places = [("Tokyo", 35.6586, 139.7454, 60.0), ("Ushuaia", -54.8019, -68.3030, 20.0)];
    std::thread::scope(|scope| {
        for (name, latitude, longitude, height) in places {
            scope.spawn(move || {
                let place = Place::degrees(latitude, longitude, height);
                let scene = scene(Path::still(place));
                let visible: Vec<u8> = scene.visible(place).map(|e| e.prn).collect();
                let run = run(scene, 24.0);
                assert_eq!(run.found, visible, "{name}: satellites found");
                assert_eq!(run.worst(), Verdict::Clear, "{name}");

                // Subframes 1 to 3 finish 19.5 seconds in, plus travel time.
                let first = run.fixes.first().expect("a fix").0;
                assert!((19.5..20.0).contains(&first), "{name}: first fix at {first}");
                let (time, _, last) = run.fixes.last().unwrap();
                let error = apart(last, place);
                assert!(error < 5.0, "{name}: {error:.2} m out");
                // Recorded time runs fast by the oscillator's error.
                let clock = last.time - (START + time / (1.0 + 2.5e-6));
                assert!(clock.abs() < 5e-8, "{name}: clock {clock:e} s out");
            });
        }
    });
}

/// An old recording from Spain came from a radio whose clock ran this fast. It
/// moved every satellite by 7 kHz, and two of them out of the search.
#[test]
fn a_fast_clock_hides_no_satellites() {
    let place = Place::degrees(41.275, 1.987, 30.0);
    let scene = Scene { oscillator: 5e-6, ..scene(Path::still(place)) };
    let visible: Vec<u8> = scene.visible(place).map(|e| e.prn).collect();
    assert_eq!(run(scene, 2.0).found, visible);
}

#[test]
fn follows_a_moving_receiver() {
    // An airliner in a wide turn to the right.
    let start = Place::degrees(51.4, -0.5, 9_000.0);
    let path = Path { start, speed: 230.0, heading: 1.0, turn: 0.02 };
    let run = run(scene(path), 26.0);
    let (time, _, fix) = run.fixes.last().unwrap();
    let error = apart(fix, path.at(*time));
    assert!(error < 12.0, "{error:.1} m out");
    let motion = fix.motion.expect("a speed");
    let heading = 1.0 + 0.02 * time;
    let expected = [230.0 * heading.sin(), 230.0 * heading.cos(), 0.0];
    let found = [motion.east, motion.north, motion.up];
    assert!(norm(sub(found, expected)) < 1.0, "{found:?} instead of {expected:?}");
    // The clock gains 2.5 parts in a million on the speed of light.
    assert!((motion.drift - 749.5).abs() < 1.0, "{}", motion.drift);
}

#[test]
fn tells_a_fake_position_from_the_real_one() {
    let (here, there) = (Place::degrees(44.26, 37.55, 10.0), Place::degrees(44.59, 38.02, 30.0));
    let spoofer = Spoofer { from: 6.0, advantage: 8.0, path: Path::still(there), delay: 4e-5, pull: None };
    let scene = Scene { threat: Some(Threat::Spoofer(spoofer)), ..scene(Path::still(here)) };
    let run = run(scene, 27.0);
    let caught = run.reports.iter().find(|r| r.1.verdict == Verdict::Fake).expect("caught").0;
    assert!((6.0..12.0).contains(&caught), "caught at {caught}");
    assert!(apart(run.last(0), here) < 5.0);
    assert!(apart(run.last(1), there) < 5.0);
    assert_eq!(run.reports.last().unwrap().1.fake, Some(1));
}

#[test]
fn notices_being_led_away_and_finds_the_way_back() {
    let here = Place::degrees(38.0, 18.5, 5.0);
    let away = Path { start: here, speed: 1500.0, heading: 2.0, turn: 0.0 }.at(1.0);
    let pull = Some((20.0, 60.0));
    let spoofer = Spoofer { from: 12.0, advantage: 4.0, path: Path::still(away), delay: 1e-6, pull };
    let scene = Scene { threat: Some(Threat::Spoofer(spoofer)), ..scene(Path::still(here)) };
    let run = run(scene, 62.0);
    // The receiver follows the fake, because it takes over so smoothly.
    assert!(apart(run.last(0), away) < 10.0);
    let caught = run.reports.iter().find(|r| r.1.verdict == Verdict::Fake).expect("caught").0;
    let (_, _, at) = run.fixes.iter().find(|f| f.0 >= caught).unwrap();
    assert!(apart(at, here) < 600.0, "{:.0} m away when caught", apart(at, here));
    // Then it finds the real signals underneath.
    assert!(apart(run.last(1), here) < 20.0, "{:.1} m out", apart(run.last(1), here));
    assert_eq!(run.reports.last().unwrap().1.fake, Some(0));
}

#[test]
fn recovers_from_a_jammer_going_past() {
    let place = Place::degrees(40.69, -74.17, 5.0);
    let threat = Some(Threat::Jammer { closest: 26.0, width: 0.4, power: 34.0 });
    let run = run(Scene { threat, ..scene(Path::still(place)) }, 52.0);
    assert_eq!(run.worst(), Verdict::Jammed);
    assert!(run.lost.len() >= 6, "only lost {}", run.lost.len());
    let (time, _, last) = run.fixes.last().unwrap();
    assert!(*time > 51.0, "no position after {time}");
    assert!(apart(last, place) < 8.0, "{:.1} m out", apart(last, place));
}
