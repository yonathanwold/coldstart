/** Everything the receiver has worked out, on the map. */

import { C, font, halo, sheet, tint } from '../canvas';
import { STILL, type History, indexAt, speed } from '../receiver/history';
import type { Fix } from '../receiver/messages';
import { length } from '../format';
import { CUES, SETTLED } from './camera';
import type { Ground } from './ground';
import { drawBeams } from './lights';
import { around, fix as fixMark, label, satellite, triangle } from './marks';
import type { Patch } from './names';
import { type Camera, type Point, type Spot, View, bearing, direction, distance, ramp, spot, travel } from './view';

export interface Landmark extends Spot {
  label: string;
}

/** Things to compare an answer with, for a recording that comes with some. */
export interface Known {
  /** Where the antenna was measured to be. */
  reference: Landmark;
}

/** A satellite's direction from the receiver, which is where its signal comes from. */
export interface Beam {
  from: Point;
  /** Radians from north. */
  azimuth: number;
  hue: number | null;
}

/** What moves on top of the map between one drawing of it and the next. */
export interface Lights {
  beams: Beam[];
  /** How far the beams have faded in, and the rest. */
  bright: number;
  alpha: number;
  /** The line between a real position and a fake one. */
  link: [Point, Point] | null;
  pings: { at: Point; color: string }[];
}

export class Plot {
  known: Known | null = null;
  /** Things that lie on top of the map, which names keep clear of. */
  covers: Patch[] = [];
  /** Where the scale goes, if there is one. */
  corner: { x: number; y: number } | null = null;
  lights: Lights = { beams: [], bright: 0, alpha: 0, link: null, pings: [] };
  /** What the marks covered last time, which names keep clear of. */
  private taken: Patch[] = [];
  /** Whether they have moved since, so that it takes another drawing to get the names right. */
  stale = false;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly ground: Ground) {}

  get size() {
    return { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
  }

  /** With `finished`, skips the way down to the first position and shows the end of it. */
  draw(time: number, history: History, camera: Camera, finished = false) {
    const { ctx, width, height } = sheet(this.canvas);
    const view = new View(camera, width, height);
    const first = history.firstFix;
    const since = !first ? -1 : finished ? SETTLED : time - first.time;
    this.lights = { beams: [], bright: 0, alpha: 0, link: null, pings: [] };
    const before = this.taken;
    this.ground.draw(ctx, view, [...before, ...this.covers], () => {
      this.taken = [...this.covers];
      if (!first || since < 0) return;
      const fix = history.fix(0, time) ?? history.fix(1, time);
      if (fix) {
        const alone = !history.fix(0, time) || !history.fix(1, time);
        if (alone) this.circles(ctx, view, history, fix.value, first.value, since);
        this.satellites(ctx, view, history, fix.value, since);
      }
      this.beams(ctx, view, history, time, since);
      this.trails(ctx, view, history, time);
      this.marks(ctx, view, history, time, since);
      this.ground.streets.near(view)?.drawNames(ctx, view, this.taken);
    }, this.corner);
    this.stale = before.length !== this.taken.length || this.taken.some((t, i) => Math.abs(t.left - before[i]!.left) + Math.abs(t.top - before[i]!.top) > 3);
  }

  /**
   * One circle for each satellite: everywhere on the ground that is the right
   * distance from it. They only cross once the receiver's clock is corrected.
   */
  private circles(ctx: CanvasRenderingContext2D, view: View, history: History, fix: Fix, first: Fix, since: number) {
    const alpha = ramp(since, CUES.circles[0] + 0.6, CUES.circles[1]);
    if (alpha <= 0) return;
    const wrong = first.clock * (1 - ramp(since, ...CUES.clock));
    const fading = 1 - ramp(since, CUES.close[0], CUES.close[1]);
    if (fading <= 0) return;
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = alpha * fading;
    for (const s of fix.satellites) {
      const { angle, radius } = above(fix, s.position, wrong);
      if (!Number.isFinite(radius)) continue;
      const below = spot(travel(fix, s.azimuth, angle));

      // The part of the circle near the receiver, sampled finely enough at any
      // scale. Bearings are measured from the point below the satellite.
      const back = bearing(below, direction(fix.latitude, fix.longitude));
      const reach = Math.min(Math.PI, (3 * view.width) / (view.camera.scale * Math.sin(radius)));
      ctx.strokeStyle = tint(history.hues.of(s.prn));
      ctx.beginPath();
      let pen = false;
      for (let i = -180; i <= 180; i++) {
        const p = view.project(travel(below, back + (reach * i) / 180, radius));
        if (p.depth < 0) pen = false;
        else if (pen) ctx.lineTo(p.x, p.y);
        else {
          ctx.moveTo(p.x, p.y);
          pen = true;
        }
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private satellites(ctx: CanvasRenderingContext2D, view: View, history: History, fix: Fix, since: number) {
    const alpha = ramp(since, 0.8, 1.8) * (1 - ramp(since, CUES.circles[0], CUES.circles[1]));
    if (alpha <= 0) return;
    ctx.globalAlpha = alpha;
    for (const s of fix.satellites) {
      const { angle, height } = above(fix, s.position, 0);
      const below = travel(fix, s.azimuth, angle);
      const [ground, sky] = [view.project(below), view.project(below, height)];
      const hue = history.hues.of(s.prn);
      ctx.strokeStyle = tint(hue, 0.5);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ground.x, ground.y);
      ctx.lineTo(sky.x, sky.y);
      ctx.stroke();
      satellite(ctx, sky, hue);
      ctx.fillStyle = C.ink;
      ctx.font = font(13, 'medium');
      ctx.textAlign = 'left';
      halo(ctx, `G${s.prn}`, sky.x + 13, sky.y + 4.5);
    }
    ctx.globalAlpha = 1;
  }

  /** Where every signal comes from, as a line that leaves the map. */
  private beams(ctx: CanvasRenderingContext2D, view: View, history: History, time: number, since: number) {
    const alpha = ramp(since, CUES.close[0], CUES.close[1]);
    if (alpha <= 0) return;
    const report = history.report(time);
    const fakes = report?.verdict === 'fake' ? report.fake : null;
    // The real set, if it can be told, or else whichever there is.
    const best = fakes === 0 && history.fix(1, time) ? 1 : 0;
    const story = history.fix(best, time) ? best : 1 - best;
    const fix = history.fix(story, time)?.value;
    if (!fix) return;
    const at = view.place(history.position(story, time) ?? fix);
    this.lights.bright = alpha;
    this.lights.beams = fix.satellites.map(({ prn, azimuth }) => ({ from: at, azimuth, hue: fakes === story ? null : history.hues.of(prn) }));
    drawBeams(ctx, this.lights, Math.hypot(view.width, view.height));
  }

  /** Every position so far, once they are far enough apart to see. */
  private trails(ctx: CanvasRenderingContext2D, view: View, history: History, time: number) {
    if (view.camera.scale < 40_000) return;
    for (const story of [0, 1]) {
      const fixes = history.fixes[story]!;
      let report = 0;
      for (let i = 0; i < fixes.length && fixes[i]!.time <= time; i++) {
        const { time: at, value } = fixes[i]!;
        while (history.reports[report + 1] && history.reports[report + 1]!.time <= at) report++;
        const checked = history.reports[report]?.value;
        ctx.fillStyle = ctx.strokeStyle = checked?.verdict === 'fake' && checked.fake === story ? C.warn : C.ink;
        const p = view.place(value);
        const before = fixes[i - 1];
        if (before && at - before.time < 1 && speed(value) > STILL) {
          const from = view.place(before.value);
          ctx.globalAlpha = 0.6;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        } else if (view.camera.scale > 3e6) {
          ctx.globalAlpha = 0.35;
          ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  private marks(ctx: CanvasRenderingContext2D, view: View, history: History, time: number, since: number) {
    const shown = ramp(since, CUES.clock[1] - 0.2, CUES.clock[1] + 0.3);
    if (shown <= 0) return;
    const report = history.report(time);
    const fakes = report?.verdict === 'fake';
    const positions = [0, 1].flatMap((story) => {
      const now = history.fix(story, time);
      const place = history.position(story, time);
      // A second position that has gone is no longer of interest.
      if (!place || (!now && story === 1)) return [];
      return [{ story, place, now, at: view.place(place), fake: fakes && report.fake === story }];
    });
    for (const { at } of positions) this.taken.push(around(at));

    const truth = history.truth[indexAt(history.truth, time)]?.value;
    const settled = ramp(since, SETTLED - 0.8, SETTLED);
    if (truth && settled > 0) {
      const at = view.place(truth);
      ctx.globalAlpha = settled;
      this.truePath(ctx, view, history, time);
      if (positions.every((p) => Math.hypot(p.at.x - at.x, p.at.y - at.y) > 26)) {
        triangle(ctx, at);
        this.taken.push(around(at, 8));
        label(ctx, view, 'Really here', at, this.taken, { gap: 15, minor: true });
      }
      ctx.globalAlpha = 1;
    }

    const main = positions.find((p) => p.story === 0);
    let named = false;
    if (this.known && main) {
      const close = Math.min(settled, ramp(view.meter, 0.6, 1.2));
      if (close > 0) {
        ctx.globalAlpha = close;
        const at = view.place(this.known.reference);
        triangle(ctx, at);
        this.taken.push(around(at, 8));
        label(ctx, view, this.known.reference.label, at, this.taken, { gap: 15, minor: true });
        label(ctx, view, 'This receiver', main.at, this.taken);
        named = true;
      }
    }

    const [a, b] = positions;
    const apart = a?.now && b?.now ? distance(a.place, b.place) : 0;
    if (a && b && fakes) this.lights.link = [a.at, b.at];
    ctx.globalAlpha = shown;
    for (const { story, at, now, fake } of positions) {
      if (!now) ctx.globalAlpha = 0.5 * shown;
      if (now) this.lights.pings.push({ at, color: fake ? C.warn : C.ink });
      fixMark(ctx, at, !fake);
      ctx.globalAlpha = shown;
      const name = !now ? 'Last known position'
        : fake ? 'Fake position'
        : !fakes || positions.length < 2 ? (named || settled === 0 ? null : 'Receiver')
        : report.fake !== null ? 'Real position'
        : story === 0 ? 'One position' : 'Another position';
      const note = apart > 0 && (fake || (report?.fake === null && story === 1)) ? `${length(apart)} away` : undefined;
      if (name) label(ctx, view, name, at, this.taken, { color: fake ? C.warn : C.ink, note });
    }
    this.lights.alpha = shown;
    ctx.globalAlpha = 1;
  }

  /** The way a made-up receiver really went. */
  private truePath(ctx: CanvasRenderingContext2D, view: View, history: History, time: number) {
    const path = history.truth;
    const end = indexAt(path, time);
    if (end < 1 || distance(path[0]!.value, path[end]!.value) * view.meter < 4) return;
    ctx.strokeStyle = C.quiet;
    ctx.lineWidth = 1;
    ctx.setLineDash([1.5, 3.5]);
    ctx.beginPath();
    for (let i = 0; i <= end; i++) {
      const p = view.place(path[i]!.value);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

/**
 * Where a satellite stands over a spherical Earth, as seen from the fix: the
 * angle around the Earth to the point below it, and its height in Earth radii.
 * `radius` is that angle again with `error` meters added to its range.
 */
function above(fix: Fix, position: readonly [number, number, number], error: number) {
  const [x, y, z] = ecef(fix);
  const here = Math.hypot(x, y, z);
  const there = Math.hypot(...position);
  const range = Math.hypot(position[0] - x, position[1] - y, position[2] - z);
  const angle = (range: number) => Math.acos((here * here + there * there - range ** 2) / (2 * here * there));
  return { angle: angle(range), radius: angle(range + error), height: there / here };
}

function ecef({ latitude, longitude, height }: Fix): [number, number, number] {
  const [a, e2] = [6_378_137, 0.006_694_379_990_14];
  const [lat, lon] = [(latitude * Math.PI) / 180, (longitude * Math.PI) / 180];
  const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  return [
    (n + height) * Math.cos(lat) * Math.cos(lon),
    (n + height) * Math.cos(lat) * Math.sin(lon),
    (n * (1 - e2) + height) * Math.sin(lat),
  ];
}
