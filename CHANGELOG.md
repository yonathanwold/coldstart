# Changelog

## 1.0.0 - January 2, 2027

The first release. `Coldstart.html` is the whole app in one file: download it (318 MB, most of it recordings) and open it with a double click, no internet needed. The other files are the terminal version for Linux, Windows and macOS.

**What it does**

- Finds GPS satellites in a raw recording, reads their messages and works out where the antenna was.
- Notices fake and jammed signals, and shows where the fake leads.
- Comes with three real recordings and two recreated ones, and can simulate more.

**How well it does**

- Caught a real spoofing attack from Norway about 2 seconds after the transmitter came on.
- Caught all 90 simulated fakes and all 30 simulated jammers, with 1 false alarm in 60 clean recordings.
- About 7 m from a surveyed antenna in Finland.

**Known problems**

- Misses the `ds1` attack from Texas, where the real antenna is unplugged and a simulator plugged in.
- Calls a clean recording odd now and then, for 5 to 15 seconds.
- Can't tell a jammer from somebody covering the antenna.
