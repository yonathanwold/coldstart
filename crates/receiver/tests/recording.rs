//! The real recordings that come with the app.

use receiver::geo::{Place, norm, sub};
use receiver::guard::Verdict;
use receiver::samples::Format;
use receiver::{Config, Event, Receiver};

const RATE: f64 = 2_048_000.0;
/// Bytes in a second, with two samples to a byte.
const BYTES: f64 = RATE / 2.0;

fn bytes(name: &str) -> Vec<u8> {
    let path = format!("{}/../../web/public/{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read(path).expect("a recording from the app")
}

/// Everything that happens in a recording that arrives in blocks of this many bytes.
fn events(bytes: &[u8], block: usize) -> Vec<Event> {
    let mut receiver = Receiver::new(Config { rate: RATE, intermediate: 0.0 });
    let (mut samples, mut events) = (Vec::new(), Vec::new());
    for block in bytes.chunks(block) {
        samples.clear();
        Format::Packed2.decode(block, &mut samples);
        receiver.push(&samples);
        events.append(&mut receiver.events());
    }
    events
}

/// Every position from the first signals found, when the receiver first gave
/// this verdict, and its last verdict.
fn listen(bytes: &[u8], verdict: Verdict) -> (Vec<Place>, Option<f64>, Verdict) {
    let (mut places, mut first, mut last) = (Vec::new(), None, Verdict::Unknown);
    for event in events(bytes, 1 << 17) {
        match event {
            Event::Fix { story: 0, fix, .. } => places.push(fix.place),
            Event::Checked { time, report } => {
                last = report.verdict;
                if last == verdict {
                    first.get_or_insert(time);
                }
            }
            _ => {}
        }
    }
    (places, first, last)
}

#[test]
fn finds_a_surveyed_antenna() {
    let (places, caught, _) = listen(&bytes("espoo.iq"), Verdict::Fake);
    assert_eq!(caught, None);
    assert!(places.len() > 250, "only {} positions", places.len());
    let mean = |get: fn(&Place) -> f64| places.iter().map(get).sum::<f64>() / places.len() as f64;
    let ours = Place { latitude: mean(|p| p.latitude), longitude: mean(|p| p.longitude), height: 47.248 };
    // Measured with a geodetic receiver, according to the dataset's notes.
    let surveyed = Place::degrees(60.182_26, 24.828_44, 47.248);
    let apart = norm(sub(ours.to_ecef(), surveyed.to_ecef()));
    assert!(apart < 10.0, "{apart:.1} m away");
}

#[test]
fn catches_a_real_attack() {
    let recording = bytes("andoya.iq");
    // The transmitter came on at 14:40:03 UTC, about 34 seconds into the clip.
    // Where the recording starts changes every number in the receiver a little,
    // and it has to catch this every time.
    std::thread::scope(|scope| {
        for skipped in [0.0, 4.7, 9.1, 14.6] {
            let recording = &recording[(skipped * BYTES) as usize..];
            scope.spawn(move || {
                let (places, caught, last) = listen(recording, Verdict::Fake);
                let caught = caught.expect("the attack") + skipped;
                assert!((34.0..38.0).contains(&caught), "called fake at {caught:.1} s");
                assert_eq!(last, Verdict::Fake);
                assert!(places.len() > 100, "only {} positions", places.len());
            });
        }
    });
}

#[test]
fn notices_real_jammers() {
    let (places, caught, _) = listen(&bytes("jammed.iq"), Verdict::Jammed);
    // They came on 28 seconds into the clip and got stronger after 58.
    let caught = caught.expect("the jammers");
    assert!((28.0..62.0).contains(&caught), "called jammed at {caught:.1} s");
    assert!(places.len() > 400, "only {} positions", places.len());
}

#[test]
fn block_size_makes_no_difference() {
    let recording = &bytes("andoya.iq")[..(40.0 * BYTES) as usize];
    let story = |block| events(recording, block).iter().map(|e| format!("{e:?}")).collect::<Vec<_>>();
    let expected = story(1 << 17);
    for block in [102_400, 4_099] {
        assert!(story(block) == expected, "blocks of {block} bytes give something else");
    }
}

#[test]
fn echoes_of_strong_satellites_are_not_satellites() {
    // The transmitter plays along with the real sky, so nothing in here is far
    // enough from anything else to be heard twice.
    for event in events(&bytes("andoya.iq"), 1 << 17) {
        if let Event::Joined { time, id } = event {
            assert_eq!(id.copy, 0, "heard satellite {} a second time at {time:.1} s", id.prn);
        }
    }
}
