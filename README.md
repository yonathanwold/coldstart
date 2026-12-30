# Coldstart

A GPS receiver, written from scratch, that shows you what it's doing and notices when somebody is lying to it.

Give it raw radio. It finds the satellites in the noise, reads their messages, works out where the antenna was, and keeps checking whether the signals are really from space.

It's going up in small pieces. The receiver is done, and the app comes next.

## How the receiver works

1. **Search.** Each satellite repeats its own code of 1,023 bits every millisecond, far below the noise. The receiver tries all 32 codes at every starting point and 81 frequencies, using FFTs, and never stops searching. ([acquire.rs](crates/receiver/src/acquire.rs))
2. **Track.** One loop holds on to the carrier and another to the code, a thousand times a second. ([track.rs](crates/receiver/src/track.rs))
3. **Read.** The signal flips fifty times a second. Those bits hold the time and the satellite's orbit, with a parity check on every word. ([nav.rs](crates/receiver/src/nav.rs))
4. **Solve.** Each delay gives a distance to a known point in space. Least squares finds the one place and clock error that fit them all. ([orbit.rs](crates/receiver/src/orbit.rs), [solve.rs](crates/receiver/src/solve.rs))
5. **Doubt.** See below. ([guard.rs](crates/receiver/src/guard.rs))

The receiver is Rust with no dependencies, FFT included.

## How it spots a fake

Civilian GPS signals aren't signed, so anyone with a transmitter can copy them. What a copy can't do is remove the originals. They are still arriving underneath.

So the receiver keeps looking for satellites it already has. When it hears one twice, it follows both, and works out where each set of signals leads. That is how it can show you the fake position and the real one. The idea comes from [SPREE](https://arxiv.org/abs/1603.05462), by Ranganathan, Ólafsdóttir and Capkun.

A careful attacker starts with a copy that lines up with the real signal and slides it away slowly, so there is never a clear second one. While the two overlap, though, the match between signal and code stops being a clean peak, and that shows. The receiver also watches for noise, for every satellite getting louder at once, and for jumps in position.

### How often it's right

180 simulated recordings of 80 seconds, 30 of each kind:

| What happens | Called fake | In detail |
| --- | --- | --- |
| Nothing, under an open sky | 0 of 30 | |
| Nothing, among tall buildings | 1 of 30 | A false alarm. Another 14 looked odd for a while |
| A jammer goes past | 0 of 30 | All 30 called jammed |
| A fake position appears | 30 of 30 | Typically 2 seconds after it starts, 4 at worst. Told the real position from the fake one in all 30 |
| Fake from the start | 30 of 30 | Typically 3 seconds in, 9 at worst. Told them apart in all 30 |
| A quiet takeover | 30 of 30 | Typically 19 seconds after it starts to slide, 28 at worst, and about 530 m off by then. Recovered the real position in 24, and never mixed the two up |

These are attacks this project made for itself, with the place, time, movement, loudness and method drawn at random. Real ones will have quirks that these don't. An attacker close enough to cancel the real signals, or who drowns them in noise first, would leave no second copy to find.

### On real recordings

Two come from the [University of Texas](https://radionavlab.ae.utexas.edu/texbat/), which staged its attacks in a lab. The other two are from the [Finnish Geospatial Research Institute](https://doi.org/10.23729/9559efea-22fc-48ac-8de4-c4d1cba367be), one of them a field test in Norway with a real transmitter.

| Recording | What happens | Result |
| --- | --- | --- |
| `cleanStatic`, 460 seconds | Nothing | Found the position, never called it fake. It looked odd for a few seconds five times |
| `ds1`, 460 seconds | The antenna is unplugged and a simulator plugged in at about 100 seconds | **Missed.** The real signals are gone, so there is no second copy to find |
| Roof in Finland, first 180 seconds | Nothing | About 7 m from the surveyed position. Never called fake, but odd for a few seconds four times |
| Jammertest 2023, 300 seconds | A transmitter copies the satellites in step with the real ones | **Caught**, about 25 seconds after it was switched on |

To measure it again: `cargo run --release --example measure -- 30 1001`

## What it can't do

- Only GPS, and only its oldest civil signal (L1 C/A). No Galileo, GLONASS or BeiDou.
- The satellites in simulated recordings follow real orbits from January 1, 2022, moved to the date you choose. The sky is realistic but not the exact one of that day.
- It won't save simulated recordings as radio samples. Played through a transmitter they could mislead somebody's receiver, which is dangerous, and illegal almost everywhere.
- The message repeats its week number every 19.6 years. For a recording it assumes the latest date that fits.
- It isn't for navigation.

## Tests

```sh
cargo test --release
```

## Other receivers

[GNSS-SDR](https://gnss-sdr.org) is the serious one. [GNSScope](https://github.com/Sereinme/GNSScope) and [gnss-rcv](https://github.com/mx4/gnss-rcv) are desktop receivers in Rust.

## How it's made

Coldstart is a project by [Yonathan](https://github.com/yonathanwold), who chose the problem, set the direction and made the design decisions. The code was written with an AI assistant.

The code is under the [MIT license](LICENSE).
