/** The camera: the Earth seen from straight above one place. */

const RADIANS = Math.PI / 180;
/** Average radius of the Earth in meters. */
export const EARTH = 6_371_000;

/** A place on the ground, in degrees. */
export interface Spot {
  latitude: number;
  longitude: number;
}

export interface Camera extends Spot {
  /** Pixels for one Earth radius. */
  scale: number;
  /** Where that place is on the canvas, in pixels right of and below the middle. */
  x: number;
  y: number;
}

export class View {
  private readonly east: Vector;
  private readonly north: Vector;
  private readonly up: Vector;

  constructor(readonly camera: Camera, readonly width: number, readonly height: number) {
    [this.east, this.north, this.up] = axes(camera.latitude, camera.longitude);
  }

  /** Pixels across one meter at the center. */
  get meter() {
    return this.camera.scale / EARTH;
  }

  /** Places a direction from the Earth's center, `radius` Earth radii out. */
  project(direction: Vector, radius = 1): Point {
    const r = this.camera.scale * radius;
    return {
      x: this.width / 2 + this.camera.x + r * dot(direction, this.east),
      y: this.height / 2 + this.camera.y - r * dot(direction, this.north),
      depth: dot(direction, this.up) * radius,
    };
  }

  /** The place at a pixel, or null if that is off the Earth. */
  under(x: number, y: number): Spot | null {
    const { scale } = this.camera;
    const e = (x - this.width / 2 - this.camera.x) / scale;
    const n = (this.height / 2 + this.camera.y - y) / scale;
    const flat = e * e + n * n;
    if (flat >= 1) return null;
    const u = Math.sqrt(1 - flat);
    return spot([0, 1, 2].map((i) => e * this.east[i]! + n * this.north[i]! + u * this.up[i]!) as unknown as Vector);
  }

  /** Whether any of a shape could be on the canvas, or within `margin` pixels of it. */
  sees({ center, radius }: Extent, margin = 0) {
    const { x, y, depth } = this.project(center);
    const reach = radius * this.camera.scale + margin;
    return depth > -radius && x > -reach && x < this.width + reach && y > -reach && y < this.height + reach;
  }

  place({ latitude, longitude }: Spot) {
    return this.project(direction(latitude, longitude));
  }
}

export type Vector = readonly [number, number, number];

/** A ball that holds a shape, to tell quickly that it is out of view. */
export interface Extent {
  center: Vector;
  /** In Earth radii. */
  radius: number;
}

export function extent(points: readonly Vector[]): Extent {
  const center = [0, 1, 2].map((i) => points.reduce((sum, p) => sum + p[i]!, 0) / points.length) as unknown as Vector;
  const radius = Math.max(...points.map((p) => Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2])));
  return { center, radius };
}

export interface Point {
  x: number;
  y: number;
  /** Negative on the far side of the Earth. */
  depth: number;
}

export function direction(latitude: number, longitude: number): Vector {
  const [a, b] = [latitude * RADIANS, longitude * RADIANS];
  return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)];
}

/** The place that a direction from the Earth's center goes through. */
export function spot([x, y, z]: Vector): Spot {
  return { latitude: Math.atan2(z, Math.hypot(x, y)) / RADIANS, longitude: Math.atan2(y, x) / RADIANS };
}

export function dot(a: Vector, b: Vector) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Unit vectors east, north and up at a place. */
function axes(latitude: number, longitude: number): [Vector, Vector, Vector] {
  const [a, b] = [latitude * RADIANS, longitude * RADIANS];
  return [
    [-Math.sin(b), Math.cos(b), 0],
    [-Math.sin(a) * Math.cos(b), -Math.sin(a) * Math.sin(b), Math.cos(a)],
    direction(latitude, longitude),
  ];
}

/** Azimuth from a place towards a direction, in radians. */
export function bearing({ latitude, longitude }: Spot, to: Vector) {
  const [east, north] = axes(latitude, longitude);
  return Math.atan2(dot(to, east), dot(to, north));
}

/** The direction reached by going `angle` radians from a place, towards `azimuth`. */
export function travel({ latitude, longitude }: Spot, azimuth: number, angle: number): Vector {
  const [east, north, up] = axes(latitude, longitude);
  const [s, c] = [Math.sin(angle), Math.cos(angle)];
  const [e, n] = [s * Math.sin(azimuth), s * Math.cos(azimuth)];
  return [0, 1, 2].map((i) => up[i]! * c + east[i]! * e + north[i]! * n) as unknown as Vector;
}

/** Meters between two places along the ground. */
export function distance(a: Spot, b: Spot) {
  // Accurate at any size, unlike taking an arc cosine.
  const [p, q] = [direction(a.latitude, a.longitude), direction(b.latitude, b.longitude)];
  const chord = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  return 2 * EARTH * Math.asin(chord / 2);
}

/** Moves between two cameras. Scale changes by ratio, so zooming feels even. */
export function blend(from: Camera, to: Camera, amount: number): Camera {
  if (amount <= 0) return from;
  if (amount >= 1) return to;
  const scale = from.scale * (to.scale / from.scale) ** amount;
  let turn = to.longitude - from.longitude;
  turn -= 360 * Math.round(turn / 360);
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * amount,
    longitude: from.longitude + turn * amount,
    scale,
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount,
  };
}

export function ease(x: number) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (6 * t - 15) + 10);
}

/** How far `x` has gone from `a` to `b`, from 0 to 1, eased. */
export function ramp(x: number, a: number, b: number) {
  return ease((x - a) / (b - a));
}
