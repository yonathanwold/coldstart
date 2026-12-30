/** The search: one small plot for each of the 32 codes. */

import { C, font, sheet, tint } from '../canvas';
import { h } from '../dom';
import { GRID_COLUMNS, PRNS } from '../receiver/history';
import type { Candidate } from '../receiver/messages';
import type { Instrument, Moment } from './instrument';

/** Matches this many times stronger than average reach the top of a plot. */
const TOP = 90;
const GAP = 22;

/** The best match at each code position, whatever the carrier offset. */
export function profile({ grid }: Candidate): Float32Array {
  const best = new Float32Array(GRID_COLUMNS);
  grid.forEach((value, i) => {
    const column = i % GRID_COLUMNS;
    best[column] = Math.max(best[column]!, value);
  });
  return best;
}

/** Height in a plot from 0 to 1. Logarithmic, so the noise shows beside a strong satellite. */
const level = (match: number) => Math.min(1, Math.max(0, Math.log(match) / Math.log(TOP)));

export class Search implements Instrument {
  private readonly profiles = new WeakMap<Candidate, Float32Array>();
  private readonly canvas = h('canvas', { attrs: { role: 'img', 'aria-label': 'How well each of the 32 satellite codes matches the recording' } });
  readonly element = h('div', { class: 'fill' }, this.canvas);

  draw({ history }: Moment) {
    const { ctx, width, height } = sheet(this.canvas);
    const columns = width > 620 ? 8 : 4;
    const [w, tall] = [(width + GAP) / columns, (height + GAP * 0.6) / (PRNS / columns)];
    ctx.lineJoin = 'round';
    for (let i = 0; i < PRNS; i++) {
      const candidate = history.candidates[i];
      const [left, top] = [(i % columns) * w, Math.floor(i / columns) * tall];
      const [plot, base] = [w - GAP, top + tall - GAP * 0.6 - 4];
      const found = candidate !== undefined && candidate.offset !== null;
      const color = found ? tint(history.hues.of(i + 1)) : C.quiet;
      ctx.textAlign = 'left';
      ctx.font = font(13, found ? 'medium' : '');
      ctx.fillStyle = found ? C.ink : C.quiet;
      ctx.fillText(`G${i + 1}`, left, top + 13);
      ctx.fillStyle = C.faint;
      ctx.fillRect(left, base, plot, 1);
      if (!candidate) continue;
      const line = this.profile(candidate);
      // The plots may be narrower than the profile, so each point is the best of a few.
      const points = Math.min(GRID_COLUMNS, Math.floor(plot));
      ctx.beginPath();
      for (let p = 0; p < points; p++) {
        const [from, to] = [p, p + 1].map((n) => Math.floor((n * GRID_COLUMNS) / points));
        ctx.lineTo(left + (p / (points - 1)) * plot, base - level(Math.max(...line.subarray(from, to))) * (base - top - 18));
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = found ? 1 : 0.6;
      ctx.lineWidth = found ? 1.6 : 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  private profile(candidate: Candidate) {
    let known = this.profiles.get(candidate);
    if (!known) this.profiles.set(candidate, (known = profile(candidate)));
    return known;
  }
}
