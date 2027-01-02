# Coldstart

[![Tests](https://github.com/yonathanwold/coldstart/actions/workflows/tests.yml/badge.svg)](https://github.com/yonathanwold/coldstart/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-555)](LICENSE)

A GPS receiver, written from scratch, that shows you what it's doing and notices when somebody is lying to it.

Give it raw radio. It finds the satellites in the noise, reads their messages, works out where the antenna was, and keeps checking whether the signals are really from space. Everything runs in the browser.

**[Try it here](https://yonathanwold.github.io/coldstart/).** Nothing to install, and nothing you open leaves your computer.

![A recording of a real attack in Norway. Coldstart finds six satellites, works out the position, and everything turns red two seconds after the attack begins.](docs/demo.gif)

*A real spoofing test on Andøya, Norway, played at 4x. The receiver isn't told that anything is wrong.*

## Results in short

| | |
| --- | --- |
| Real spoofing attack, Norway 2023 | Caught about 2 seconds after the transmitter came on |
| Simulated attacks | Caught 90 of 90 fakes and 30 of 30 jammers |
| False alarms | 1 in 60 clean recordings, next to tall buildings |
| Position | About 7 m from a surveyed antenna in Finland |
| Speed | 60 seconds of radio take 8 seconds in the browser |
| Known miss | The Texas `ds1` attack, where the antenna was swapped for a simulator. [Here is why](#on-real-recordings) |

Every number can be measured again. [Repeating the tests](docs/testing.md) has the commands, and the test behind each claim.

## What's in it

**Real recordings to start with.** One is from a roof in Finland whose position is known, and Coldstart lands about 7 m from it. The other two are from a yearly test in Norway: in one somebody fakes GPS, and in the other three jammers drown it out. Coldstart notices both. Two more recreate things that happened, with simulated signals:

- ships in the Black Sea whose GPS put them at an airport (2017)
- a yacht that researchers steered off course without the crew noticing (2013)

**Simulate your own.** Choose a place, a time and some trouble, and it works out what an antenna there would have heard. The receiver isn't told any of it.

**Open your own.** Any I/Q recording near 1575.42 MHz, from a HackRF or an RTL-SDR with an active GPS antenna for example. From 2 to 60 million samples a second, for at least 36 seconds. The file stays on your computer.

**Look inside.** Every satellite has a color, and keeps it from the map to the raw signal. While it listens you can watch the signals, the sky, the match between signal and code, the spectrum, every word of the messages, the position, the six checks for fakes, and a log. Results come out as a printable report, a GPX track or CSV.

![A dark map of the Black Sea with colored lines coming in from ten satellites. The receiver has found two positions, 51 km apart, and marked one of them fake in red. The panels list the satellites, each heard twice, and what gave the fake away.](docs/coldstart.png)

![The signals of the same recording, one line for each satellite. Ten of them have a second line in red, marked fake.](docs/signals.png)

## Run it

The [live version](https://yonathanwold.github.io/coldstart/) is the easiest. To run it yourself, with Node 22 or newer:

```sh
cd web
npm install
npm run dev     # prints an address to open
npm run page    # or packs it all into Coldstart.html, which works offline with a double click
```

The receiver is already compiled, so you only need Rust to change it. It also runs in a terminal:

```sh
cargo run --release -p coldstart -- web/public/espoo.iq packed2 2.048
```

## How the receiver works

```mermaid
flowchart TB
    file["A recording<br/>8 or 16 bits, floats, or 2 bits packed"] --> tune
    scene["A simulated scene<br/>scene.rs"] --> tune

    subgraph receiver["The receiver, in Rust"]
        tune["Tune and resample to 2.048 MHz<br/>resample.rs"] --> quiet["Remove steady tones<br/>quiet.rs"]
        quiet --> search["Search for satellites<br/>acquire.rs"]
        quiet --> track["Track each signal<br/>track.rs"]
        search -- "a new signal, or a second copy" --> track
        track --> read["Read its message<br/>nav.rs"]
        read -- "time and orbits" --> solve["Solve for the position,<br/>once for each set of signals<br/>solve.rs"]
        track -- "delays" --> solve
        track -- "strength, shape and wobble" --> guard["Doubt it<br/>guard.rs"]
        solve -- "one position or two" --> guard
    end

    guard --> app["The app<br/>TypeScript and canvas"]
    guard --> cli["The command line"]
```

1. **Search.** Each satellite repeats its own code of 1,023 bits every millisecond, far below the noise. The receiver tries all 32 codes at every starting point and 81 frequencies, using FFTs, and never stops searching. ([acquire.rs](crates/receiver/src/acquire.rs))
2. **Track.** One loop holds on to the carrier and another to the code, a thousand times a second. ([track.rs](crates/receiver/src/track.rs))
3. **Read.** The signal flips fifty times a second. Those bits hold the time and the satellite's orbit, with a parity check on every word. ([nav.rs](crates/receiver/src/nav.rs))
4. **Solve.** Each delay gives a distance to a known point in space. Least squares finds the one place and clock error that fit them all. ([orbit.rs](crates/receiver/src/orbit.rs), [solve.rs](crates/receiver/src/solve.rs))
5. **Doubt.** See below. ([guard.rs](crates/receiver/src/guard.rs))

The codes, messages and orbits follow the public GPS specification, [IS-GPS-200](https://www.gps.gov/technical/icwg/IS-GPS-200N.pdf). The receiver is Rust with no dependencies, FFT included, and runs in the browser as WebAssembly. [lib.rs](crates/receiver/src/lib.rs) shows how to use it in other code. The app is TypeScript and canvas, with no framework.

## How it spots a fake

Civilian GPS signals aren't signed, so anyone with a transmitter can copy them. What a copy can't do is remove the originals. They are still arriving underneath.

So the receiver keeps looking for satellites it already has. When it hears one twice, it follows both, and works out where each set of signals leads. That is how it can show you the fake position and the real one. The idea comes from [SPREE](https://arxiv.org/abs/1603.05462), by Ranganathan, Ólafsdóttir and Capkun.

A careful attacker starts with a copy that lines up with the real signal and slides it away slowly, so there is never a clear second one. While the two overlap, though, the match between signal and code stops being a clean peak, and that shows. The receiver also watches for noise, for every satellite getting louder at once, and for jumps in position.

And some copies line up so well that no second one ever appears. The attack in the Norwegian recording is like that. What gives it away is timing. Every satellite carries its own atomic clock, but the copies all come from one transmitter, so when its clock wobbles they all wobble together, by a few degrees of the carrier wave. The receiver's own clock does the same, so it first learns how much is normal. If all satellites suddenly get stronger and then wobble together more than before, they are coming from one place.

### How often it's right

180 simulated recordings of 80 seconds, 30 of each kind:

| What happens | Called fake | In detail |
| --- | --- | --- |
| Nothing, under an open sky | 0 of 30 | |
| Nothing, among tall buildings | 1 of 30 | A false alarm. Another 18 looked odd for a while |
| A jammer goes past | 0 of 30 | All 30 called jammed |
| A fake position appears | 30 of 30 | Typically 2 seconds after it starts, 5 at worst. Told the real position from the fake one in all 30 |
| Fake from the start | 30 of 30 | Typically 3 seconds in, 12 at worst. Told them apart in all 30 |
| A quiet takeover | 30 of 30 | Typically 19 seconds after it starts to slide, 28 at worst, and about 540 m off by then. Recovered the real position in 24, and never mixed the two up |

These are attacks this project made for itself, with the place, time, movement, loudness and method drawn at random. Real ones will have quirks that these don't. An alarm that goes off before the transmitter comes on counts as a false one. An attacker close enough to cancel the real signals, or who drowns them in noise first, would leave no second copy to find.

### On real recordings

Two come from the [University of Texas](https://radionavlab.ae.utexas.edu/texbat/), which staged its attacks in a lab. The others are from the Finnish Geospatial Research Institute ([one](https://doi.org/10.23729/9559efea-22fc-48ac-8de4-c4d1cba367be), [two](https://doi.org/10.23729/fd-402e85c7-bad7-3ec6-b790-790307a3bab8)). Two of those are field tests in Norway with real transmitters.

| Recording | What happens | Result |
| --- | --- | --- |
| `cleanStatic`, 460 seconds | Nothing | Found the position, never called it fake. It looked odd five times, for 5 to 13 seconds |
| `ds1`, 460 seconds | The antenna is unplugged and a simulator plugged in at about 100 seconds | **Missed.** The real signals are gone, so there is no second copy to find, and the simulator's clock is too steady to give it away. Only odd now and then |
| Roof in Finland, first 180 seconds | Nothing | About 7 m from the surveyed position. Never called fake, but odd four times, for 5 to 15 seconds |
| Jammertest 2023, 300 seconds | A transmitter copies the satellites in step with the real ones | **Caught**, about 2 seconds after it was switched on |
| Jammertest 2026, 200 seconds | Three jammers send noise and get stronger in steps | **Caught.** Odd as soon as they came on, called jammed 30 seconds later, half a minute before the satellites were lost |

[Repeating the tests](docs/testing.md) has the files and commands for all of these.

## How close it gets

| Recording | Compared with | Result |
| --- | --- | --- |
| Simulated, open sky | The position it was made for | Typically about 1 m off, and within 5 m 95% of the time |
| The Finnish roof, 60 seconds | Its position, measured with a geodetic receiver | About 7 m off |
| The Norwegian jamming test, before the satellites were lost | The position its publishers give | About 1.5 m off |

Simulated signals are kinder than real ones, because the upper atmosphere doesn't delay them.

## How fast it is

| Recording | 60 seconds take | Memory |
| --- | --- | --- |
| A clip from the app, 2 million samples a second | 4.9 seconds | 13 MB |
| The same, as WebAssembly | 8 seconds | 15 MB |
| The original from the Finnish roof, 26 million samples a second | 16 seconds | 18 MB |

Measured on one core of a laptop with an Intel Core Ultra 9 285H, in a Linux virtual machine. The WebAssembly ran in Node, which has the same engine as Chrome. Memory grows by about 6 MB with every minute, because the receiver keeps what it heard from each satellite.

## Bugs worth knowing about

Each one has a test now, so it can't come back quietly.

**It found 32 satellites.** This came from [an older recording from Spain](https://gnss-sdr.org/my-first-fix/), which has a steady tone 580 kHz above the GPS frequency. A code that repeats every millisecond has a spectrum like a comb, and the tone lined up with a tooth of all 32 at once. [quiet.rs](crates/receiver/src/quiet.rs) now finds steady tones and subtracts them. Test: [`a_tone_is_found_and_removed`](crates/receiver/src/quiet.rs).

**Then it found five, and there were seven.** The position looked right, so nothing seemed wrong. But that radio's clock runs about five parts in a million fast, which moves every satellite 7 kHz up, and the search stopped at 10 kHz. Two satellites were just past the end. Test: [`a_fast_clock_hides_no_satellites`](crates/receiver/tests/end_to_end.rs).

**It accused the innocent.** In a round of 150 recordings it called two honest ones fake. One had a jammer nearby, and noise makes a weak signal's peak look bent. The other was on a street of tall buildings, where a reflection was strong enough to pass for a second satellite. Now it only trusts the shape of a strong signal, and a weaker copy that arrives just after the first counts as a possible reflection. That helped, but the table above, from a new set of recordings, still has one false alarm. Test: [`only_a_second_signal_bends_the_match`](crates/receiver/src/guard.rs).

**It caught the attack by luck.** The first version that caught the real attack in Norway did it by hearing two satellites twice. But the second copies weren't the attacker's. They were faint echoes of the two strongest satellites, because every satellite's code is a little like every other's. A review found that the same recording in blocks of a different size could make the receiver miss the attack altogether. Now the size of the blocks makes no difference at all, it ignores whatever is faint enough to be an echo, and it catches the attack by the wobble instead: from 18 altered versions of the clip, with different starting points and noise, it caught all 18. Tests: [`block_size_makes_no_difference`, `echoes_of_strong_satellites_are_not_satellites`](crates/receiver/tests/recording.rs).

**It read the time from the wrong place.** Every six seconds a satellite's message starts again with the same eight bits. On one page they also turn up in the middle, upside down, and all satellites send that page at the same moment. A recording that started just before it had 12 good satellites and never got a position. Now the receiver checks that the same bits come back six seconds later, and starts over if they don't. Test: [`a_preamble_in_the_wrong_place_is_found_out`](crates/receiver/src/nav.rs).

**It slept through a jammer.** The first real jamming recording took away all ten satellites, and the app still said nothing was suspicious. It was watching for the recording to get louder, but that radio turns itself down when it gets loud. Now it also watches for most satellites fading at once. [guard.rs](crates/receiver/src/guard.rs) has the details. Test: [`notices_real_jammers`](crates/receiver/tests/recording.rs).

## What it can't do

- It can't tell a jammer from somebody covering the antenna. Every satellite fades either way.
- It has to hear a few seconds of real signals to know how much wobble is normal. If the attack is already running when the recording starts, it needs a second copy to notice.
- Only GPS, and only its oldest civil signal (L1 C/A). No Galileo, GLONASS or BeiDou.
- The satellites in simulated recordings follow real orbits from January 1, 2022, moved to the date you choose. The sky is realistic but not the exact one of that day.
- It won't save simulated recordings as radio samples. Played through a transmitter they could mislead somebody's receiver, which is dangerous, and illegal almost everywhere.
- The message repeats its week number every 19.6 years. For a recording it assumes the latest date that fits.
- It isn't for navigation.

## Tests

```sh
cargo test --release    # the receiver, on simulated and real recordings
cd web && npm test      # the app
```

GitHub runs them after every push, the receiver's on Linux, Windows and macOS.

[CONTRIBUTING](CONTRIBUTING.md) says how to change something, and what I'd like to do next.

## Other receivers

[GNSS-SDR](https://gnss-sdr.org) is the serious one. [GNSScope](https://github.com/Sereinme/GNSScope) and [gnss-rcv](https://github.com/mx4/gnss-rcv) are desktop receivers in Rust.

## Credits

Built by [Yonathan Woldemedhin](https://yonathanwold.com), a computer science student at George Mason University.

The real recordings are from the [FGI OSNMA datasets](https://doi.org/10.23729/9559efea-22fc-48ac-8de4-c4d1cba367be) and the [FGI Jammertest datasets](https://doi.org/10.23729/fd-402e85c7-bad7-3ec6-b790-790307a3bab8) by the Finnish Geospatial Research Institute, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). They were cut to between 60 and 92 seconds and packed down to two bits a sample. The recreated ones are based on [US Maritime Administration alert 2017-005A](https://www.maritime.dot.gov/msci/2017-005a-black-sea-gps-interference), [The Maritime Executive](https://www.maritime-executive.com/editorials/mass-gps-spoofing-attack-in-black-sea) and [UT News](https://news.utexas.edu/2013/07/30/spoofing-a-superyacht-at-sea/).

Orbits come from the International GNSS Service. Coastlines and names are from [Natural Earth](https://www.naturalearthdata.com). Streets and buildings are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the Open Database License. The typeface is [Geist](https://vercel.com/font) (Open Font License).

The code is under the [MIT license](LICENSE).
