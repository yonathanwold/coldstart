/** What the receiver reports. These mirror the types in crates/web. */

export interface Orbit {
  week: number;
  healthy: boolean;
  clockOffset: number;
  clockDrift: number;
  orbitTime: number;
  axis: number;
  eccentricity: number;
  inclination: number;
  node: number;
  perigee: number;
  meanAnomaly: number;
}

export interface FixSatellite {
  prn: number;
  position: [number, number, number];
  azimuth: number;
  elevation: number;
  range: number;
  residual: number;
}

export interface Fix {
  latitude: number;
  longitude: number;
  height: number;
  timeOfWeek: number;
  /** Meters the receiver's clock was ahead by. */
  clock: number;
  disagreement: number;
  horizontalDilution: number;
  verticalDilution: number;
  /** Meters a second east, north and up, and how fast the clock gains. */
  motion: [east: number, north: number, up: number, drift: number] | null;
  satellites: FixSatellite[];
}

export type Verdict = 'unknown' | 'clear' | 'odd' | 'jammed' | 'fake';

export interface Report {
  verdict: Verdict;
  /** Satellites heard twice. */
  twins: number[];
  /** Satellites whose signal has another on top of it. */
  bent: number[];
  /** Decibels that the noise rose, by its power or by how far the satellites sank. */
  noise: number;
  /** Decibels by which the satellites got stronger lately. */
  louder: number;
  /** Degrees by which the carriers wobble together, on top of what they always did. */
  wobble: number;
  /** Meters the position or clock jumped in the last second. */
  leap: number;
  /** Which of the two positions looks made up, if that can be told. */
  fake: number | null;
}

/** What came of searching for one satellite. */
export interface Candidate {
  prn: number;
  /** Hertz from the carrier, or null if it wasn't found. */
  offset: number | null;
  /** How well its code matched, as a multiple of the average, by carrier offset and code position. */
  grid: Float32Array;
}

/** One satellite can have two signals, if somebody is copying it. */
export interface Signal {
  prn: number;
  /** 0 for the first one found, 1 for the second. */
  copy: number;
}

export type Message =
  | { kind: 'quietened'; tones: number[] }
  | { kind: 'searched'; found: number[] }
  | ({ kind: 'joined'; time: number } & Signal)
  | ({ kind: 'clock'; time: number; secondsOfWeek: number; inverted: boolean; corrected: boolean } & Signal)
  | ({ kind: 'word'; time: number; subframe: number; index: number; data: number | null; period: number } & Signal)
  | ({ kind: 'orbit'; time: number; orbit: Orbit } & Signal)
  | ({ kind: 'lost'; time: number } & Signal)
  | { kind: 'fix'; time: number; story: number; fix: Fix }
  | ({ kind: 'shape'; time: number; shape: number[] } & Signal)
  | ({ kind: 'checked'; time: number } & Report);

export type Format = 'packed2' | 'int8' | 'uint8' | 'real8' | 'int16' | 'float32';

/** A recording in a file, and how it was made. */
export interface Samples {
  source: string | Blob;
  format: Format;
  /** Samples per second. */
  rate: number;
  /** Where the L1 carrier sits in the recording, in hertz. */
  intermediate: number;
}

export interface Place {
  latitude: number;
  longitude: number;
  /** Meters above the ellipsoid. */
  height: number;
}

/** Someone spoiling a made-up recording. Times are seconds into it. */
export type Threat =
  | {
      kind: 'jammer';
      closest: number;
      /** Seconds either side of that at which it is half as loud. */
      width: number;
      /** Decibels above the ordinary noise at its closest. */
      power: number;
    }
  | ({
      kind: 'spoofer';
      from: number;
      /** Decibels louder than a satellite straight overhead. */
      advantage: number;
      /** Whether the made-up position moves as the real one does. */
      moves: boolean;
      /** Seconds that its clock is out by. */
      delay: number;
      /** Eases away from the real signals between these times, or null to not match them at all. */
      pull: [number, number] | null;
    } & Place);

/** A recording to make up. */
export interface Scenario extends Place {
  /** Unix time at the start, in seconds. */
  unix: number;
  /** Meters a second, degrees from north, and degrees a second. */
  speed: number;
  heading: number;
  turn: number;
  /** Decibels, for a satellite straight overhead. */
  strength: number;
  /** Size of the reflections, from 0 to 1. */
  reflections: number;
  seed: number;
  seconds: number;
  threat: Threat | null;
}

export type Job = { samples: Samples } | { scenario: Scenario };

export interface ChannelUpdate extends Signal {
  began: number;
  strength: number;
  carrier: number;
  lock: number;
  /** Which of the two positions this signal is part of, or -1. */
  story: number;
  /** I and Q for each new millisecond. */
  signal: Float32Array;
}

export type FromWorker =
  | { kind: 'length'; seconds: number; band: number }
  | { kind: 'candidate'; candidate: Candidate }
  | {
      kind: 'progress';
      time: number;
      messages: Message[];
      channels: ChannelUpdate[];
      /** Rows of BINS values. */
      spectra: Float32Array;
      /** Where a made-up recording really is now. */
      truth: Place | null;
    }
  | { kind: 'done' }
  | { kind: 'failed'; reason: string };

export const BITS_PER_SAMPLE: Record<Format, number> = {
  packed2: 4,
  int8: 16,
  uint8: 16,
  real8: 8,
  int16: 32,
  float32: 64,
};
