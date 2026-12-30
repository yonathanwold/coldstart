/** Where the map looks when nobody is moving it. */

import { calm } from '../canvas';
import { type History, indexAt } from '../receiver/history';
import { type Camera, EARTH, type Spot, blend, distance, ramp } from './view';

/** Seconds after the first position at which each part of the way down starts and ends. */
export const CUES = {
  satellites: [0, 1.6],
  circles: [3.4, 4.8],
  clock: [5.4, 7.4],
  region: [8, 9.8],
  close: [10.8, 14.2],
} as const;

/** When the way down is over. */
export const SETTLED = CUES.close[1];

/** Enough of the coast to tell where in the world it is, whatever the map's shape. */
const REGION = { width: 440_000, height: 290_000 };
/** Seconds that the map takes to swing round to something new. */
const SWING = 0.55;

/** The part of the map with nothing on top of it. */
export interface Area {
  width: number;
  height: number;
  /** Its middle, in pixels right of and below the middle of the map. */
  x: number;
  y: number;
}

export interface Frame extends Area {
  /** Meters across the map once it is all the way down. */
  span: number;
}

/** The map at one moment, before and during the way down to the first position. */
export function cameraAt(time: number, fix: { time: number; value: Spot } | null, { span, width, height, x, y }: Frame): Camera {
  const size = Math.min(width, height);
  // Nothing is known yet, so no side of the Earth is favored.
  const idle = (t: number): Camera => ({ latitude: 16, longitude: -38 + (calm() ? 0 : 3.2 * t), scale: 0.46 * size, x, y });
  if (!fix || time < fix.time) return idle(time);

  const since = time - fix.time;
  const { latitude, longitude } = fix.value;
  const stops: [readonly [number, number], Camera][] = [
    // From off to one side, so the satellites stand out from the Earth. They
    // end up above it and to the right, so it moves down and left to make room.
    [CUES.satellites, { latitude: latitude - 34, longitude: longitude - 42, scale: 0.175 * size, x: x - 0.26 * size, y: y + 0.19 * size }],
    [CUES.circles, { latitude, longitude, scale: 0.46 * size, x, y }],
    [CUES.region, { latitude, longitude, scale: EARTH * Math.min(width / REGION.width, height / REGION.height), x, y }],
    [CUES.close, { latitude, longitude, scale: (width / span) * EARTH, x, y }],
  ];
  return stops.reduce((from, [[start, end], to]) => {
    const amount = calm() ? Number(since >= (start + end) / 2) : ramp(since, start, end);
    return blend(from, to, amount);
  }, idle(fix.time));
}

/**
 * What the map should show once it is down: every position there is at the
 * moment, and where a made-up recording really was if that is somewhere else.
 */
export function framing(time: number, history: History, { span, width, height, x, y }: Frame): Camera | null {
  const spots: Spot[] = [0, 1].flatMap((story) => {
    const index = indexAt(history.fixes[story]!, time);
    const fix = history.fixes[story]![index];
    // The first position stays in view when it is lost. The second one goes.
    return fix && (story === 0 || time - fix.time < 3) ? [fix.value] : [];
  });
  const [first, second] = spots;
  if (!first) return null;
  const truth = history.truth[indexAt(history.truth, time)]?.value;
  if (truth && (second || distance(first, truth) > 60)) spots.push(truth);

  const middle = (of: number[]) => (Math.min(...of) + Math.max(...of)) / 2;
  // Counted from the first one, in case the date line runs between them.
  const longitudes = spots.map((s) => s.longitude - 360 * Math.round((s.longitude - first.longitude) / 360));
  const center = { latitude: middle(spots.map((s) => s.latitude)), longitude: middle(longitudes) };
  const across = Math.max(0, ...longitudes.map((longitude) => 2 * distance({ ...center, longitude }, center)));
  const down = Math.max(0, ...spots.map((s) => 2 * distance({ ...center, latitude: s.latitude }, center)));
  const apart = Math.max(across, down);
  if (apart < span / 30 && !second) return { ...spotOf(first), scale: (width / span) * EARTH, x, y };
  // Room on every side for the labels, and for what is around them.
  const fits = Math.min((width * 0.42) / Math.max(across, 1), (height * 0.42) / Math.max(down, 1));
  return { ...center, scale: EARTH * Math.min(fits, width / 400), x, y };
}

const spotOf = ({ latitude, longitude }: Spot): Spot => ({ latitude, longitude });

/** Swings the map round to what it should show, instead of jumping. */
export class Follow {
  private shown: Camera | null = null;
  moving = false;

  /** The camera `step` seconds later. */
  towards(target: Camera, step: number, jump: boolean): Camera {
    const from = this.shown;
    if (!from || jump || calm()) {
      this.moving = false;
      return (this.shown = target);
    }
    const next = blend(from, target, 1 - Math.exp(-step / SWING));
    const pixels = (distance(next, target) / EARTH) * target.scale + 300 * Math.abs(Math.log(next.scale / target.scale));
    this.moving = pixels > 0.4;
    return (this.shown = this.moving ? next : target);
  }
}

/** The shortest and longest flight, in seconds. */
const [HOP, FLIGHT] = [0.7, 2.6];

/** How high to fly over a long way: how much of it comes into view. */
const RISE = Math.SQRT2;

/**
 * Flies to somewhere else the way that looks shortest: up until both places are nearly in view,
 * across, and down again. After "Smooth and efficient zooming and panning" by van Wijk and Nuij.
 */
export class Flight {
  private to: Camera | null = null;
  private shown: Camera | null = null;
  private part = 1;
  private seconds = 1;
  private at: (part: number) => Camera = () => this.to!;

  get moving() {
    return this.part < 1;
  }

  /** Starts the next flight from here. */
  take(camera: Camera) {
    this.shown = { ...camera };
  }

  /** The camera `step` seconds later, on a map this many pixels across. */
  towards(target: Camera, step: number, width: number): Camera {
    if (!this.shown || calm()) {
      this.part = 1;
      return (this.shown = this.to = target);
    }
    if (target !== this.to) this.plan(this.shown, target, width);
    if (!this.moving) return this.shown;
    this.part = Math.min(1, this.part + step / this.seconds);
    return (this.shown = this.moving ? this.at(ramp(this.part, 0, 1)) : target);
  }

  private plan(from: Camera, to: Camera, width: number) {
    [this.to, this.part] = [to, 0];
    const far = distance(from, to);
    const [start, end] = [from, to].map(({ scale }) => (width / scale) * EARTH) as [number, number];
    let length: number;
    if (far < start / 1000) {
      length = Math.abs(Math.log(end / start)) / RISE;
      this.at = (part) => blend(from, to, part);
    } else {
      const lean = (across: number, sign: number) =>
        -Math.asinh((end ** 2 - start ** 2 + sign * RISE ** 4 * far ** 2) / (2 * across * RISE ** 2 * far));
      const [first, last] = [lean(start, 1), lean(end, -1)];
      length = (last - first) / RISE;
      this.at = (part) => {
        const now = first + (last - first) * part;
        const along = (start / (RISE ** 2 * far)) * (Math.cosh(first) * Math.tanh(now) - Math.sinh(first));
        return { ...blend(from, to, along), scale: (from.scale * Math.cosh(now)) / Math.cosh(first) };
      };
    }
    this.seconds = Math.min(FLIGHT, Math.max(HOP, 0.3 * length));
  }
}
