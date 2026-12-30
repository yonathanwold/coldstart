/** Streets and buildings around a few places, from OpenStreetMap. */

import { C, font, halo } from '../canvas';
import type { Patch } from './names';
import { type Extent, type Spot, type Vector, type View, direction, distance, extent, ramp } from './view';

/** Longitudes and latitudes in turn, as steps of 1e-6 degrees from `origin`. */
interface Data {
  origin: [longitude: number, latitude: number];
  buildings: number[][];
  /** Runways and taxiways. */
  runways: { width: number; points: number[] }[];
  aprons: number[][];
  roads: { width: number; points: number[] }[];
  paths: number[][];
  green: number[][];
  names: { text: string; at: [number, number] }[];
}

interface Shape extends Extent {
  points: Vector[];
  /** Meters across, for a road. */
  width: number;
}

class Neighborhood {
  private readonly buildings: Shape[];
  private readonly runways: Shape[];
  private readonly aprons: Shape[];
  private readonly green: Shape[];
  private readonly paths: Shape[];
  private readonly roads: Shape[];
  private readonly names: { text: string; at: Vector }[];

  constructor(data: Data) {
    const trace = (steps: number[]) => {
      const points: Vector[] = [];
      for (let i = 0; i < steps.length; i += 2) {
        points.push(direction(data.origin[1] + steps[i + 1]! / 1e6, data.origin[0] + steps[i]! / 1e6));
      }
      return points;
    };
    const shape = (steps: number[], width = 0): Shape => {
      const points = trace(steps);
      return { points, width, ...extent(points) };
    };
    this.buildings = data.buildings.map((steps) => shape(steps));
    this.runways = data.runways.map(({ width, points }) => shape(points, width));
    this.aprons = data.aprons.map((steps) => shape(steps));
    this.green = data.green.map((steps) => shape(steps));
    this.paths = data.paths.map((steps) => shape(steps));
    this.roads = data.roads.map(({ width, points }) => shape(points, width));
    this.names = data.names.map(({ text, at }) => ({ text, at: trace(at)[0]! }));
  }

  draw(ctx: CanvasRenderingContext2D, view: View) {
    const alpha = ramp(view.camera.scale, 300_000, 1_200_000);
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const visible = (shapes: Shape[]) => shapes.filter((s) => view.sees(s, 20));
    const outline = (shapes: Shape[], close: boolean) => {
      ctx.beginPath();
      for (const { points } of visible(shapes)) trail(ctx, view, points, close);
    };

    ctx.fillStyle = C.street;
    ctx.globalAlpha = 0.3 * alpha;
    outline(this.green, true);
    ctx.fill();
    ctx.globalAlpha = 0.5 * alpha;
    outline(this.aprons, true);
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'butt';
    for (const { width, points } of visible(this.runways)) {
      const runway = width >= RUNWAY;
      ctx.beginPath();
      trail(ctx, view, points, false);
      ctx.lineWidth = Math.max(runway ? 2.5 : 0.8, width * view.meter);
      ctx.strokeStyle = runway ? C.wall : C.street;
      ctx.stroke();
      if (!runway || view.meter < 0.12) continue;
      ctx.lineWidth = 1;
      ctx.strokeStyle = C.quiet;
      ctx.setLineDash([30 * view.meter, 20 * view.meter]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.lineCap = 'round';

    // Side streets wait until there is room for them.
    ctx.strokeStyle = C.street;
    for (const { width, points } of visible(this.roads).filter((r) => r.width * view.meter > 0.35)) {
      ctx.beginPath();
      trail(ctx, view, points, false);
      ctx.lineWidth = Math.max(0.7, width * view.meter);
      ctx.stroke();
    }
    const close = ramp(view.camera.scale, 4_000_000, 9_000_000);
    if (close > 0) {
      ctx.globalAlpha = alpha * close;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = C.wall;
      outline(this.paths, false);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = alpha;
    }
    outline(this.buildings, true);
    ctx.fillStyle = C.building;
    ctx.fill();
    ctx.strokeStyle = C.wall;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
  }

  /** Names of buildings, apart from the rest so that nothing is drawn over them. */
  drawNames(ctx: CanvasRenderingContext2D, view: View, taken: Patch[]) {
    const alpha = ramp(view.camera.scale, 6_000_000, 12_000_000);
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = C.quiet;
    ctx.font = font(12);
    ctx.textAlign = 'center';
    for (const { text, at } of this.names) {
      const p = view.project(at);
      const half = ctx.measureText(text).width / 2;
      const patch = { left: p.x - half, right: p.x + half, top: p.y - 13, bottom: p.y + 4 };
      if (patch.left < 0 || patch.right > view.width || patch.top < 0 || patch.bottom > view.height) continue;
      if (taken.some((t) => t.left < patch.right && t.right > patch.left && t.top < patch.bottom && t.bottom > patch.top)) continue;
      halo(ctx, text, p.x, p.y);
    }
    ctx.restore();
  }
}

/** Meters across, from which a paved strip counts as a runway. */
const RUNWAY = 40;

const PLACES: (Spot & { load: () => Promise<{ default: unknown }>; map?: Neighborhood; asked?: boolean })[] = [
  { latitude: 60.1823, longitude: 24.8284, load: () => import('./streets/otaniemi.json') },
  { latitude: 69.2755, longitude: 15.969, load: () => import('./streets/andoya.json') },
  { latitude: 69.2225, longitude: 15.933, load: () => import('./streets/jammertest.json') },
  { latitude: 44.5825, longitude: 38.016, load: () => import('./streets/gelendzhik.json') },
];
/** Meters from one of those places at which its map is fetched. */
const NEAR = 8000;

export class Streets {
  constructor(private readonly changed: () => void) {}

  /** The map for this view, if there is one. */
  near(view: View): Neighborhood | null {
    if (view.camera.scale < 250_000) return null;
    // Two of them are on the same island, so take the closest.
    const away = (p: Spot) => distance(p, view.camera);
    const place = PLACES.reduce((a, b) => (away(b) < away(a) ? b : a));
    if (away(place) > NEAR) return null;
    if (!place.asked) {
      place.asked = true;
      void place.load().then(({ default: data }) => {
        place.map = new Neighborhood(data as Data);
        this.changed();
      });
    }
    return place.map ?? null;
  }
}

function trail(ctx: CanvasRenderingContext2D, view: View, points: Vector[], close: boolean) {
  points.forEach((v, i) => {
    const p = view.project(v);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  if (close) ctx.closePath();
}
