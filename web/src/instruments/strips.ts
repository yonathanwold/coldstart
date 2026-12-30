/** Readings over the whole recording, one line under another. */

import { C, font, sheet, veil } from '../canvas';
import { h } from '../dom';
import type { History } from '../receiver/history';
import { type Actions, Axis, type Instrument, type Moment, cursors, fitted, margins, pointing, ticks } from './instrument';

export interface Point {
  time: number;
  value: number;
  /** A bad reading. */
  bad?: boolean;
}

export interface Strip {
  name: string;
  /** Said under the name when there is room. */
  note: string;
  /** From the receiver's reports, in order of time. */
  points: (history: History) => Point[];
  /** Turns a reading into words. */
  say: (value: number) => string;
  /** The least the top of the scale can stand for. */
  least: number;
  /** For things such as height, where zero has no meaning. */
  floating?: boolean;
  /** Readings above this are bad. */
  limit?: number;
  /** The reading to give beside the latest one: the highest unless this says otherwise. */
  extreme?: { name: string; of: (...values: number[]) => number } | null;
  /** Hidden if this says so. */
  when?: (history: History) => boolean;
}

/** Seconds between two readings that belong together. */
const JOINED = 1.6;

export class Strips implements Instrument {
  readonly element: HTMLElement;
  private readonly canvas = h('canvas', { attrs: { role: 'img' } });
  private axis: Axis | null = null;
  private known: { history: History; key: string; points: Point[][] } | null = null;

  constructor(name: string, private readonly strips: Strip[], actions: Actions) {
    this.canvas.setAttribute('aria-label', name);
    this.element = h('div', { class: 'fill' }, this.canvas);
    pointing(this.canvas, () => this.axis, actions);
  }

  draw(now: Moment) {
    const { ctx, width, height } = sheet(this.canvas);
    const { history } = now;
    const strips = this.strips.filter((s) => s.when?.(history) ?? true);
    const all = this.points(history, strips);
    this.axis = new Axis(width, now.duration);
    const { lead, tail } = margins(width);
    const bottom = height - 26;
    const row = bottom / strips.length;
    const at = now.hover ?? now.time;

    strips.forEach((strip, i) => {
      const [top, tall] = [i * row, row - 5];
      const points = all[i]!.filter((p) => p.time <= now.time);
      ctx.fillStyle = C.faint;
      ctx.fillRect(lead, Math.round(top + tall) + 2, width - lead - tail, 1);

      const reading = nearest(points, at);
      const extreme = strip.extreme === undefined ? { name: 'Most', of: Math.max } : strip.extreme;
      ctx.textAlign = 'left';
      ctx.fillStyle = C.ink;
      const wide = width > 760;
      const size = wide ? 14 : 13;
      const noted = row > 44 && wide;
      ctx.font = font(size);
      ctx.fillText(fitted(ctx, strip.name, lead - 12), 0, top + tall / 2 + (noted ? -3 : 5));
      if (noted) {
        ctx.fillStyle = C.quiet;
        ctx.font = font(12);
        ctx.fillText(fitted(ctx, strip.note, lead - 12), 0, top + tall / 2 + 13);
      }
      ctx.fillStyle = reading?.bad ? C.warn : C.ink;
      ctx.font = font(size, reading?.bad ? 'bold' : '');
      ctx.fillText(reading ? fitted(ctx, strip.say(reading.value), tail - (wide ? 14 : 10)) : '', width - tail + (wide ? 14 : 10), top + tall / 2 + (noted && extreme ? -3 : 5));
      if (noted && extreme && points.length > 0) {
        ctx.fillStyle = C.quiet;
        ctx.font = font(12);
        ctx.fillText(fitted(ctx, `${extreme.name} ${lower(strip.say(extreme.of(...points.map((p) => p.value))))}`, tail - 14), width - tail + 14, top + tall / 2 + 13);
      }
      if (points.length > 0) this.line(ctx, strip, points, all[i]!, top, tall);
    });
    cursors(ctx, this.axis, now, 0, bottom);
    ticks(ctx, (time) => this.axis!.x(time), now.duration, height - 6);
  }

  private line(ctx: CanvasRenderingContext2D, strip: Strip, points: Point[], all: Point[], top: number, tall: number) {
    // The scale is from all the readings, so that it doesn't jump about.
    const values = all.map((p) => p.value);
    let [low, high] = [strip.floating ? Math.min(...values) : 0, Math.max(...values)];
    if (strip.floating) {
      const spare = Math.max(0, strip.least - (high - low)) / 2 + (high - low) * 0.1;
      [low, high] = [low - spare, high + spare];
    } else high = Math.max(high * 1.1, strip.least);
    const [x, y] = [
      (time: number) => this.axis!.x(time),
      (value: number) => top + tall - 4 - ((value - low) / (high - low)) * (tall - 8),
    ];

    ctx.fillStyle = veil(C.warn, 0.16);
    let start: number | null = null;
    points.forEach((p, i) => {
      if (p.bad) start ??= p.time;
      const next = points[i + 1];
      if (start !== null && (!next?.bad || next.time - p.time > JOINED)) {
        ctx.fillRect(x(start), top, Math.max(2, x(next && next.time - p.time < JOINED ? next.time : p.time) - x(start)), tall);
        start = null;
      }
    });
    if (strip.limit !== undefined && strip.limit < high) {
      ctx.strokeStyle = C.quiet;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(this.axis!.left, Math.round(y(strip.limit)) + 0.5);
      ctx.lineTo(this.axis!.right, Math.round(y(strip.limit)) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = C.ink;
    ctx.beginPath();
    points.forEach((p, i) => {
      const before = points[i - 1];
      if (!before || p.time - before.time > JOINED) ctx.moveTo(x(p.time), y(p.value));
      else ctx.lineTo(x(p.time), y(p.value));
    });
    ctx.stroke();
  }

  private points(history: History, strips: Strip[]) {
    const key = `${history.time} ${strips.length}`;
    if (this.known?.history !== history || this.known.key !== key) {
      this.known = { history, key, points: strips.map((s) => s.points(history)) };
    }
    return this.known.points;
  }
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** The last reading before a moment, unless it is out of date. */
function nearest(points: Point[], time: number) {
  const point = points.findLast((p) => p.time <= time + 0.05);
  return point && time - point.time < JOINED ? point : null;
}
