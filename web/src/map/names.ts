/** Names on the map, and the lights of the towns that have them. */

import { C, font, halo } from '../canvas';
import { type Spot, type Vector, type View, direction, ramp } from './view';

export interface Town extends Spot {
  name: string;
  country: string;
  /** 0 for the largest cities, up to 8. */
  rank: number;
}

interface Sea {
  name: string;
  /** The middle of it, and how far that is from land in Earth radii. */
  at: Vector;
  room: number;
  /** Longitudes and latitudes in turn, near enough to tell one sea from the next. */
  outline: number[];
}

/** A part of the canvas that a name covers. */
export interface Patch {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Pixels per Earth radius at which towns of each rank appear. */
const APPEAR = [900, 1300, 2000, 3200, 5000, 8000, 12_000, 20_000, 45_000];
/** Past this the map is of a neighborhood, and the town is all around. */
const INSIDE = 2_500_000;
const MOST = 45;
/** Past this the middle of a sea is often out of view. */
const CLOSE = 4000;
/** Where else its name could go, as parts of the map's width and height. */
const PLACES = [[0.3, 0.7], [0.7, 0.72], [0.3, 0.45], [0.7, 0.3], [0.5, 0.85], [0.16, 0.6], [0.85, 0.55]] as const;

export class Names {
  towns: (Town & { at: Vector })[] = [];
  private seas: Sea[] = [];

  async load(changed: () => void) {
    const [towns, seas] = await Promise.all([import('./names/towns.json'), import('./names/seas.json')]);
    this.towns = (towns.default as [string, string, number, number, number][]).map(([name, country, latitude, longitude, rank]) => ({
      name, country, latitude, longitude, rank, at: direction(latitude, longitude),
    }));
    this.seas = (seas.default as [string, number, number, number, number[]][]).map(([name, latitude, longitude, room, outline]) => ({
      name, at: direction(latitude, longitude), room: (room * Math.PI) / 180, outline,
    }));
    changed();
  }

  /** A dot of light for every town, larger for the larger ones. */
  lights(ctx: CanvasRenderingContext2D, view: View, alpha: number) {
    const { scale } = view.camera;
    const size = Math.min(1.6, 0.5 + scale / 700);
    ctx.fillStyle = 'rgb(255 236 208)';
    // Filling them one by one takes most of the time, so those that look alike go together.
    const groups = new Map<number, Path2D>();
    for (const { at, rank } of this.towns) {
      if (rank > 7) break;
      const p = view.project(at);
      if (p.depth < 0.08 || p.x < 0 || p.x > view.width || p.y < 0 || p.y > view.height) continue;
      const own = size * (1.25 - rank * 0.09);
      const bright = Math.round((0.72 - rank * 0.07) * Math.min(1, p.depth * 2.2) * 12) / 12;
      let group = groups.get(bright);
      if (!group) groups.set(bright, (group = new Path2D()));
      group.rect(p.x - own / 2, p.y - own / 2, own, own);
    }
    for (const [bright, group] of groups) {
      ctx.globalAlpha = alpha * bright;
      ctx.fill(group);
    }
    ctx.globalAlpha = 1;
  }

  /** Draws every name that fits, important ones first, without covering `taken`. */
  draw(ctx: CanvasRenderingContext2D, view: View, taken: Patch[], land: (x: number, y: number) => boolean) {
    const patches = [...taken];
    const fits = (patch: Patch) =>
      patch.left > 0 && patch.right < view.width && patch.top > 0 && patch.bottom < view.height &&
      !patches.some((p) => p.left < patch.right && p.right > patch.left && p.top < patch.bottom && p.bottom > patch.top);

    ctx.fillStyle = C.water;
    ctx.textAlign = 'center';
    let named = false;
    for (const { name, at, room } of this.seas) {
      const p = view.project(at);
      const pixels = room * view.camera.scale * p.depth;
      if (p.depth < 0.62 || p.x < 0 || p.x > view.width || p.y < 0 || p.y > view.height) continue;
      const size = Math.min(16, 11 + pixels / 60);
      ctx.font = font(size);
      ctx.letterSpacing = `${(size * 0.03).toFixed(1)}px`;
      const half = ctx.measureText(name).width / 2 + 4;
      // The point is the middle of the water, so it has this much to each side.
      if (half > pixels * 1.25) continue;
      const patch = { left: p.x - half, right: p.x + half, top: p.y - size, bottom: p.y + 5 };
      if (!fits(patch)) continue;
      patches.push(patch);
      ctx.fillText(name, p.x, p.y);
      named = true;
    }
    if (!named && view.camera.scale > CLOSE) this.water(ctx, view, patches, fits, land);
    ctx.letterSpacing = '0px';

    const { scale } = view.camera;
    const inside = 1 - ramp(scale, INSIDE / 2, INSIDE);
    let count = 0;
    ctx.font = font(12);
    for (const { name, at, rank } of this.towns) {
      const alpha = inside * ramp(scale, APPEAR[rank]!, APPEAR[rank]! * 1.35);
      if (alpha <= 0 || count >= MOST) break;
      const p = view.project(at);
      if (p.depth < 0.4 || p.x < 0 || p.x > view.width || p.y < 0 || p.y > view.height) continue;
      const width = ctx.measureText(name).width;
      const right = { left: p.x - 4, right: p.x + width + 10, top: p.y - 17, bottom: p.y + 4 };
      const left = { ...right, left: p.x - width - 10, right: p.x + 4 };
      const under = { top: p.y - 4, bottom: p.y + 17 };
      const patch = [right, left, { ...right, ...under }, { ...left, ...under }].find(fits);
      if (!patch) continue;
      patches.push(patch);
      count++;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = C.quiet;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2, 0, 2 * Math.PI);
      ctx.fill();
      const side = patch.left === right.left ? 1 : -1;
      ctx.textAlign = side === 1 ? 'left' : 'right';
      halo(ctx, name, p.x + 7 * side, patch.top + 12);
      ctx.globalAlpha = 1;
    }
  }

  /** Names the water wherever there is room, for when the middle of the sea is somewhere else. */
  private water(ctx: CanvasRenderingContext2D, view: View, patches: Patch[], fits: (patch: Patch) => boolean, land: (x: number, y: number) => boolean) {
    for (const [across, down] of PLACES) {
      const [x, y] = [view.width * across, view.height * down];
      const under = view.under(x, y);
      const sea = under && this.seas.filter((s) => holds(s.outline, under)).sort((a, b) => a.room - b.room)[0];
      if (!sea) continue;
      ctx.font = font(16);
      ctx.letterSpacing = '0.5px';
      const half = ctx.measureText(sea.name).width / 2 + 8;
      const patch = { left: x - half, right: x + half, top: y - 20, bottom: y + 9 };
      if (!fits(patch) || [-half, 0, half].some((dx) => land(x + dx, patch.top) || land(x + dx, patch.bottom))) continue;
      patches.push(patch);
      ctx.fillText(sea.name, x, y);
      return;
    }
  }

  /** Towns whose name starts with, or else contains, what was typed. */
  search(typed: string, most = 6): Town[] {
    const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const wanted = plain(typed.trim());
    if (!wanted) return [];
    // Already in order of importance.
    const matches = this.towns.filter((t) => plain(t.name).includes(wanted));
    const starts = matches.filter((t) => plain(t.name).startsWith(wanted));
    return [...starts, ...matches.filter((t) => !starts.includes(t))].slice(0, most);
  }
}

/** Whether a place is inside an outline. */
export function holds(outline: number[], { latitude, longitude }: Spot) {
  let odd = false;
  for (let i = 0; i < outline.length; i += 2) {
    const j = (i + outline.length - 2) % outline.length;
    const [x0, y0, x1, y1] = [outline[j]!, outline[j + 1]!, outline[i]!, outline[i + 1]!];
    if (y0 > latitude !== y1 > latitude && longitude < ((x1 - x0) * (latitude - y0)) / (y1 - y0) + x0) odd = !odd;
  }
  return odd;
}
