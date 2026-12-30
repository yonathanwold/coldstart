# Repeating the tests

Everything in the [README](../README.md) that has a number can be measured again. You need [Rust](https://rustup.rs). Results are the same on every run, and don't depend on how the recording is cut into blocks.

## The tests

```sh
cargo test --release
```

This runs the receiver on simulated recordings and on the three real clips in [web/public](../web/public). Among other things it checks that

- the position on the Finnish roof is within 10 m of the surveyed one
- the attack in Norway is caught within 4 seconds of the transmitter coming on, and stays caught, from four different starting points
- the same recording in blocks of 131,072, 102,400 and 4,099 bytes gives exactly the same results, down to the last digit
- nothing in the Norwegian clip is taken for a second copy of a satellite

`cd web && npm install && npm test` tests the app, and runs the receiver that the browser gets on the attack in Norway. Both run [on GitHub](https://github.com/yonathanwold/coldstart/actions) after every push, the first one on Linux, Windows and macOS.

## The 180 simulated recordings

```sh
cargo run --release --example measure -- 30 1001
```

That is 30 of each kind, with seeds from 1001. It takes about 10 minutes on a fast laptop. The same seeds always give the same recordings.

A fake only counts as noticed if the alarm goes off after the transmitter comes on. An alarm before that is a false alarm, whatever comes later.

## The full-length real recordings

These are too big for the repo, and the ones from Texas may not be passed on, so you have to download them. Together they are 154 GB.

| File | From | Format |
| --- | --- | --- |
| `OSNMA_cleandata_opensky_460s.dat` | [FGI OSNMA datasets](https://doi.org/10.23729/9559efea-22fc-48ac-8de4-c4d1cba367be) | real8, 26 MHz, GPS at +6.39 MHz |
| `OSNMA_jammertest2023_17.1.6_740s.dat` | the same | the same |
| `AWGN_JT26_480s.iq` | [FGI Jammertest datasets](https://doi.org/10.23729/fd-402e85c7-bad7-3ec6-b790-790307a3bab8) | int8, 29 MHz, GPS at +0.419936 MHz |
| `cleanStatic.bin` | [TEXBAT](https://radionavlab.ae.utexas.edu/texbat/) | int16, 25 MHz, GPS in the center |
| `ds1.bin` | the same | the same |

The command line version takes the file, the format, the sample rate and where GPS is in MHz, then how many seconds to skip and how many to listen to:

```sh
cargo build --release -p coldstart

# A roof in Finland, clean
target/release/coldstart OSNMA_cleandata_opensky_460s.dat real8 26 6.39 0 180

# Norway, 2023. The transmitter comes on after about 184 seconds
target/release/coldstart OSNMA_jammertest2023_17.1.6_740s.dat real8 26 6.39 0 300

# Norway, 2026. The jammers come on 50 seconds after the start of this part
target/release/coldstart AWGN_JT26_480s.iq int8 29 0.419936 160 200

# Texas, clean, in three parts
target/release/coldstart cleanStatic.bin int16 25 0 0 160
target/release/coldstart cleanStatic.bin int16 25 0 160 150
target/release/coldstart cleanStatic.bin int16 25 0 310 150

# Texas, attacked. A simulator is plugged in after about 100 seconds
target/release/coldstart ds1.bin int16 25 0 0 160
target/release/coldstart ds1.bin int16 25 0 160 150
target/release/coldstart ds1.bin int16 25 0 310 150
```

What to expect:

| Recording | Verdicts |
| --- | --- |
| Finland | Something is off at 19.0, 96.9, 143.7 and 153.0 s, for 5 to 15 seconds each. Never fake |
| Norway, 2023 | On and off jammed from 7.4 s, with a first position at 30.5 s in spite of it. Fake from 185.9 s to the end |
| Norway, 2026 | Something is off at 50.0 s, jammed from 79.6 s. The first satellite is lost at 111.9 s |
| Texas, clean | Something is off once in the first part and four times in the third, for 5 to 13 seconds each. Never fake |
| Texas, attacked | Something is off at 125.8 and 140.5 s in the first part, 40.0 s in the second and 21.0 s in the third. **Never fake, which is wrong** |

The clips in the app were cut from these with the [pack](../crates/receiver/examples/pack.rs) example, which takes hertz instead of MHz:

```sh
cargo run --release --example pack -- OSNMA_jammertest2023_17.1.6_740s.dat real8 26e6 6.39e6 150 75 andoya.iq
```

## Speed

The command line version says how long it took:

```sh
target/release/coldstart web/public/espoo.iq packed2 2.048
```

On Linux, put `/usr/bin/time -v` in front to see the memory it needed.
