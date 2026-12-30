/** How well each satellite's code matches as it slides past the signal. */

import { C, font, sheet, tint, veil } from '../canvas';
import { h } from '../dom';
import { last } from '../receiver/history';
import { type Actions, type Instrument, type Moment, waiting } from './instrument';
import { dot } from './sky';

/** Points in a shape, and how many of them there are to a chip of the code. */
export const TAPS = 49;
export const PER_CHIP = 8;
/** Meters that light goes in the time of one chip. */
export const CHIP = 299_792_458 / 1_023_000;
/** Width of a plot over its height, when there is a choice. */
const SHAPE = 1.7;

const GAP = 26;

export class Match implements Instrument {
  private readonly canvas = h('canvas', { attrs: { role: 'img', 'aria-label': 'One small plot for each satellite, each with a peak where its code lines up' } });
  readonly element = h('div', { class: 'fill' }, this.canvas);
  private cells: { left: number; top: number; right: number; bottom: number; prn: number }[] = [];

  constructor(actions: Actions) {
    this.canvas.addEventListener('click', (e) => {
      const box = this.canvas.getBoundingClientRect();
      const [x, y] = [e.clientX - box.left, e.clientY - box.top];
      const cell = this.cells.find((c) => x > c.left && x < c.right && y > c.top && y < c.bottom);
      if (cell) actions.select({ prn: cell.prn, copy: 0 });
    });
  }

  draw({ time, history, selected }: Moment) {
    const { ctx, width, height } = sheet(this.canvas);
    this.cells = [];
    const report = history.report(time);
    const shown = history
      .alive(time)
      .filter((t) => t.copy === 0)
      .map((track) => ({ track, shape: last(track.shapes, time) }))
      .filter(({ shape }) => shape && time - shape.time < 2.5);
    if (shown.length === 0) return waiting(ctx, 'It takes a second of signal to see its shape', width, height);

    const room = (columns: number) => Math.min(width / columns / SHAPE, height / Math.ceil(shown.length / columns));
    const columns = shown.reduce((best, _, i) => (room(i + 1) > room(best) ? i + 1 : best), 1);
    const rows = Math.ceil(shown.length / columns);
    const [w, tall] = [(width + GAP) / columns, (height + GAP) / rows];
    shown.forEach(({ track, shape }, i) => {
      const [left, top] = [(i % columns) * w, Math.floor(i / columns) * tall];
      const cell = { left, top, right: left + w - GAP, bottom: top + tall - GAP, prn: track.prn };
      this.cells.push(cell);
      const twice = report?.twins.includes(track.prn) ?? false;
      const bent = twice || (report?.bent.includes(track.prn) ?? false);
      ctx.globalAlpha = !selected || selected.prn === track.prn ? 1 : 0.4;
      const hue = history.hues.of(track.prn);
      dot(ctx, left + 6, top + 9.5, hue);
      ctx.font = font(14, 'medium');
      ctx.fillStyle = C.ink;
      ctx.textAlign = 'left';
      ctx.fillText(`G${track.prn}`, left + 20, top + 14.5);
      if (bent) {
        ctx.fillStyle = C.warn;
        ctx.textAlign = 'right';
        ctx.font = font(13);
        ctx.fillText(twice ? 'Heard twice' : 'Bent', cell.right, top + 14);
      }
      drawShape(ctx, shape!.value, { ...cell, top: top + 26, bottom: cell.bottom - 18 }, hue, i === 0);
      ctx.globalAlpha = 1;
    });
  }
}

/** How well one signal on its own matches. */
const clean = (tap: number) => Math.max(0, 1 - Math.abs(tap - (TAPS - 1) / 2) / PER_CHIP);

interface Frame {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The match against how far the code has slid, over the clean triangle that one signal gives. */
export function drawShape(ctx: CanvasRenderingContext2D, shape: ArrayLike<number>, { left, top, right, bottom }: Frame, hue: number, labeled: boolean) {
  const most = Math.max(1.12, ...Array.from(shape));
  const x = (tap: number) => left + (tap / (TAPS - 1)) * (right - left);
  const y = (match: number) => bottom - 3 - (match / most) * (bottom - top - 8);
  const taps = Array.from({ length: TAPS }, (_, tap) => tap);

  // Whatever sticks out of the triangle came from something else.
  ctx.beginPath();
  taps.forEach((tap) => ctx.lineTo(x(tap), y(Math.max(shape[tap]!, clean(tap)))));
  taps.toReversed().forEach((tap) => ctx.lineTo(x(tap), y(clean(tap))));
  ctx.fillStyle = veil(C.warn, 0.4);
  ctx.fill();
  ctx.beginPath();
  taps.forEach((tap) => ctx.lineTo(x(tap), y(Math.min(shape[tap]!, clean(tap)))));
  ctx.lineTo(right, y(0));
  ctx.lineTo(left, y(0));
  ctx.fillStyle = tint(hue, 0.16);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = C.quiet;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  taps.forEach((tap) => ctx.lineTo(x(tap), y(clean(tap))));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = C.faint;
  ctx.fillRect(left, y(0), right - left, 1);
  ctx.strokeStyle = tint(hue);
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  taps.forEach((tap) => ctx.lineTo(x(tap), y(shape[tap]!)));
  ctx.stroke();

  ctx.fillStyle = C.quiet;
  ctx.font = font(12);
  ctx.textAlign = 'left';
  if (labeled) {
    ctx.fillText('Early', left, bottom + 14);
    ctx.textAlign = 'right';
    ctx.fillText('900 m late', right, bottom + 14);
  }
}
