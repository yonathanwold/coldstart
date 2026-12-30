/**
 * Everything the receiver has reported, arranged by time.
 *
 * The receiver runs ahead of what is on screen. The page only ever asks this
 * for the state at one moment, so it can play, jump and run backwards.
 */

import { unix_milliseconds } from '../wasm/coldstart_web.js';
import { Hues } from './hues';
import type { Candidate, ChannelUpdate, Fix, FromWorker, Message, Orbit, Place, Report, Signal } from './messages';

export const PRNS = 32;
export const GRID_ROWS = 81;
export const GRID_COLUMNS = 256;
/** Points in each spectrum, and seconds between them. */
export const BINS = 256;
export const INTERVAL = 0.1;
/** Meters a second below which a receiver counts as standing still. */
export const STILL = 1.2;

export interface Word {
  subframe: number;
  index: number;
  /** Null when it failed its parity check. */
  data: number | null;
  /** When its first bit arrived and its last one ended. */
  start: number;
  end: number;
}

interface State {
  time: number;
  strength: number;
  carrier: number;
  lock: number;
  story: number;
}

export interface Timed<T> {
  time: number;
  value: T;
}

/** One signal, from when it was found until it was lost. */
export class Track {
  readonly words: Word[] = [];
  readonly states: State[] = [];
  /** How cleanly it matched its code, once a second. */
  readonly shapes: Timed<number[]>[] = [];
  /** I and Q for each millisecond since `began`. */
  signal = new Float32Array(1 << 14);
  /** Milliseconds stored. */
  length = 0;
  /** Typical size of the signal, for drawing. */
  size = 1;
  /** -1 if the receiver locked on upside down. */
  sign = 1;
  orbit: Timed<Orbit> | null = null;
  lost = Infinity;
  /** When the receiver was sure enough of it to say so. */
  announced: number;

  constructor(readonly prn: number, readonly copy: number, readonly began: number) {
    this.announced = began;
  }

  add(signal: Float32Array) {
    const used = this.length * 2;
    if (used + signal.length > this.signal.length) {
      const larger = new Float32Array(Math.max(this.signal.length * 2, used + signal.length));
      larger.set(this.signal.subarray(0, used));
      this.signal = larger;
    }
    this.signal.set(signal, used);
    this.length += signal.length / 2;
    if (this.size === 1 && this.length > 500) {
      let sum = 0;
      for (let i = 300; i < 500; i++) sum += Math.abs(this.signal[2 * i]!);
      this.size = sum / 200;
    }
  }

  /** Index of the millisecond arriving at `time`, which may not exist. */
  at(time: number) {
    return Math.floor((time - this.began) * 1000);
  }

  state(time: number) {
    return last(this.states, time);
  }

  alive(time: number) {
    return this.began <= time && time < this.lost;
  }
}

export class History {
  length = 0;
  /** Samples a second in the recording. */
  rate = 2_048_000;
  /** Hertz that the spectra cover, which is less if the recording has more than the receiver needs. */
  band = 2_048_000;
  /** How far the receiver has got, in seconds. */
  time = 0;
  done = false;
  tones: number[] = [];
  /** Search results so far, in order of satellite number. */
  readonly candidates: Candidate[] = [];
  /** The satellites that the first search ended up with. */
  found: number[] = [];
  searched = false;
  readonly hues = new Hues();
  readonly tracks: Track[] = [];
  /** Positions from the first set of signals, and from the second if there is one. */
  readonly fixes: [Timed<Fix>[], Timed<Fix>[]] = [[], []];
  readonly reports: Timed<Report>[] = [];
  /** Rows of BINS decibels, one for each INTERVAL. */
  spectra = new Float32Array(BINS * 600);
  spectraRows = 0;
  /** Where a made-up recording really was. */
  readonly truth: Timed<Place>[] = [];
  /** When the first satellite gave the time, and the seconds of the week. */
  clock: { time: number; secondsOfWeek: number } | null = null;
  /** When the week number arrived, which gives the date. */
  week: Timed<number> | null = null;

  get firstFix() {
    const [a, b] = [this.fixes[0][0], this.fixes[1][0]];
    return (a && b ? (a.time <= b.time ? a : b) : (a ?? b)) ?? null;
  }

  /** The signal being followed at `time`, or the last one before that. */
  track({ prn, copy }: Signal, time: number): Track | null {
    return this.tracks.findLast((t) => t.prn === prn && t.copy === copy && t.began <= time) ?? null;
  }

  /** Signals being followed at `time`, in order of satellite. */
  alive(time: number) {
    return this.tracks.filter((t) => t.alive(time)).sort((a, b) => a.prn - b.prn || a.copy - b.copy);
  }

  /** The latest fix, unless it is so old that the position has been lost. */
  fix(story: number, time: number) {
    const fix = last(this.fixes[story]!, time);
    return fix && time - fix.time < 1 ? fix : null;
  }

  report(time: number) {
    return last(this.reports, time)?.value ?? null;
  }

  /**
   * The best position at `time`: the average over the time it has stood still,
   * or the latest fix if it is moving.
   */
  position(story: number, time: number): Place | null {
    const fixes = this.fixes[story]!;
    let end = indexAt(fixes, time);
    if (end < 0) return null;
    const sum = { latitude: 0, longitude: 0, height: 0 };
    let count = 0;
    for (; end >= 0; end--) {
      const { value } = fixes[end]!;
      if (count > 0 && speed(value) > STILL) break;
      sum.latitude += value.latitude;
      sum.longitude += value.longitude;
      sum.height += value.height;
      count++;
      if (speed(value) > STILL) break;
    }
    return { latitude: sum.latitude / count, longitude: sum.longitude / count, height: sum.height / count };
  }

  /** Seconds into the GPS week at a moment in the recording. */
  secondsOfWeek(time: number) {
    const fix = this.firstFix;
    if (fix) return fix.value.timeOfWeek + time - fix.time;
    // Until there is a fix, the best guess is the message's own time.
    return this.clock ? this.clock.secondsOfWeek + time : 0;
  }

  /** The date and time in Unix milliseconds, if the week number has ever arrived. */
  unix(time: number, now = Date.now()) {
    // Week numbers start again every 1024 weeks, so it takes today's date to
    // know which lot this is.
    return this.week ? unix_milliseconds(this.week.value, this.secondsOfWeek(time), now) : null;
  }

  add({ time, messages, channels, spectra, truth }: Extract<FromWorker, { kind: 'progress' }>) {
    this.time = time;
    for (const c of channels) this.update(time, c);
    for (const m of messages) this.message(m);
    if (truth) this.truth.push({ time, value: truth });
    const used = this.spectraRows * BINS;
    if (used + spectra.length > this.spectra.length) {
      const larger = new Float32Array(this.spectra.length * 2);
      larger.set(this.spectra);
      this.spectra = larger;
    }
    this.spectra.set(spectra, used);
    this.spectraRows += spectra.length / BINS;
  }

  private update(time: number, c: ChannelUpdate) {
    let track = this.latest(c);
    if (!track || track.began !== c.began) {
      track = new Track(c.prn, c.copy, c.began);
      this.tracks.push(track);
    }
    track.add(c.signal);
    track.states.push({ time, strength: c.strength, carrier: c.carrier, lock: c.lock, story: c.story });
  }

  private latest({ prn, copy }: Signal) {
    return this.tracks.findLast((t) => t.prn === prn && t.copy === copy);
  }

  private message(m: Message) {
    switch (m.kind) {
      case 'quietened':
        this.tones = m.tones;
        break;
      case 'searched':
        this.searched = true;
        this.found = m.found;
        this.hues.spread(m.found);
        break;
      case 'joined': {
        const track = this.latest(m);
        if (track) track.announced = m.time;
        break;
      }
      case 'clock': {
        const track = this.latest(m);
        if (track) track.sign = m.inverted ? -1 : 1;
        if (m.corrected) {
          // Everything read so far was read from the wrong place.
          track?.words.splice(0);
          this.clock = null;
        }
        // The time given is for the start of the subframe, and it takes the
        // first two words, 1.2 seconds, to read it.
        this.clock ??= { time: m.time, secondsOfWeek: m.secondsOfWeek - (m.time - 1.2) };
        break;
      }
      case 'word': {
        const track = this.latest(m);
        if (!track) break;
        const start = track.began + m.period / 1000;
        const word = { subframe: m.subframe, index: m.index, data: m.data, start, end: start + 0.6 };
        track.words.push(word);
        if (m.subframe === 1 && m.index === 2 && m.data !== null) {
          this.week ??= { time: word.end, value: m.data >>> 14 };
        }
        break;
      }
      case 'orbit': {
        const track = this.latest(m);
        if (track) track.orbit ??= { time: m.time, value: m.orbit };
        break;
      }
      case 'lost': {
        const track = this.latest(m);
        if (track) track.lost = m.time;
        break;
      }
      case 'fix':
        this.fixes[m.story as 0 | 1].push({ time: m.time, value: m.fix });
        break;
      case 'shape':
        this.latest(m)?.shapes.push({ time: m.time, value: m.shape });
        break;
      case 'checked': {
        const { kind: _, time, ...value } = m;
        this.reports.push({ time, value });
        break;
      }
    }
  }
}

/** Meters a second over the ground. */
export function speed({ motion }: Fix) {
  return motion ? Math.hypot(motion[0], motion[1]) : 0;
}

/** Index of the latest entry at or before `time` in a list in time order, or -1. */
export function indexAt(list: readonly { time: number }[], time: number) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle]!.time <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export function last<T extends { time: number }>(list: readonly T[], time: number): T | null {
  return list[indexAt(list, time)] ?? null;
}
