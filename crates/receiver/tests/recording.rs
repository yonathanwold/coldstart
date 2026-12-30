//! The real recordings that come with the app.

use receiver::geo::{Place, norm, sub};
use receiver::guard::Verdict;
use receiver::samples::Format;
use receiver::{Config, Event, Receiver};

/// Every position from the real signals, and when the receiver first gave this verdict.
fn listen(name: &str, verdict: Verdict) -> (Vec<Place>, Option<f64>) {
    let path = format!("{}/../../web/public/{name}", env!("CARGO_MANIFEST_DIR"));
    let bytes = std::fs::read(path).expect("a recording from the app");
    let mut receiver = Receiver::new(Config { rate: 2_048_000.0, intermediate: 0.0 });
    let (mut samples, mut places, mut caught) = (Vec::new(), Vec::new(), None);
    for block in bytes.chunks(1 << 17) {
        samples.clear();
        Format::Packed2.decode(block, &mut samples);
        receiver.push(&samples);
        for event in receiver.events() {
            match event {
                Event::Fix { story: 0, fix, .. } => places.push(fix.place),
                Event::Checked { time, report } if report.verdict == verdict => {
                    caught.get_or_insert(time);
                }
                _ => {}
            }
        }
    }
    (places, caught)
}

#[test]
fn finds_a_surveyed_antenna() {
    let (places, caught) = listen("espoo.iq", Verdict::Fake);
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
    let (places, caught) = listen("andoya.iq", Verdict::Fake);
    // The transmitter came on at 14:40:03 UTC, about 34 seconds into the clip.
    let caught = caught.expect("the attack");
    assert!((34.0..70.0).contains(&caught), "called fake at {caught:.1} s");
    assert!(places.len() > 100, "only {} positions", places.len());
}

#[test]
fn notices_real_jammers() {
    let (places, caught) = listen("jammed.iq", Verdict::Jammed);
    // They came on 28 seconds into the clip and got stronger after 58.
    let caught = caught.expect("the jammers");
    assert!((28.0..62.0).contains(&caught), "called jammed at {caught:.1} s");
    assert!(places.len() > 400, "only {} positions", places.len());
}
