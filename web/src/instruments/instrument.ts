/** What every instrument has in common. */

import { C, font } from '../canvas';
import type { History } from '../receiver/history';
import type { Signal } from '../receiver/messages';

/** What to show. */
export interface Moment {
  time: number;
  duration: number;
  history: History;
  selected: Signal | null;
  /** The moment being pointed at, on any of the time lines. */
  hover: number | null;
}

/** What people can do with an instrument. */
export interface Actions {
  select(signal: Signal | null): void;
  seek(time: number): void;
  hover(time: number | null): void;
}

export interface Instrument {
  readonly element: HTMLElement;
  draw(now: Moment): void;
}

/** Space beside the time lines for names and readings. */
export function margins(width: number) {
  return width > 760 ? { lead: 150, tail: 124 } : { lead: 100, tail: 88 };
}

/** Turns seconds into pixels, the same on every time line. */
export class Axis {
  readonly left: number;
  readonly right: number;

  constructor(width: number, readonly duration: number) {
    const { lead, tail } = margins(width);
    this.left = lead;
    this.right = width - tail;
  }

  x(time: number) {
    return this.left + (Math.min(this.duration, Math.max(0, time)) / this.duration) * (this.right - this.left);
  }

  time(x: number) {
    return Math.min(this.duration, Math.max(0, ((x - this.left) / (this.right - this.left)) * this.duration));
  }

  within(x: number) {
    return x >= this.left - 2 && x <= this.right + 2;
  }
}

/** Pointing at a time line reads it off there, and clicking goes there. */
export function pointing(canvas: HTMLCanvasElement, axis: () => Axis | null, { seek, hover }: Pick<Actions, 'seek' | 'hover'>) {
  const time = (e: PointerEvent | MouseEvent) => {
    const x = e.clientX - canvas.getBoundingClientRect().left;
    return axis()?.within(x) ? axis()!.time(x) : null;
  };
  canvas.addEventListener('pointermove', (e) => {
    const at = time(e);
    canvas.style.cursor = at === null ? '' : 'crosshair';
    hover(at);
  });
  canvas.addEventListener('pointerleave', () => hover(null));
  canvas.addEventListener('click', (e) => {
    const at = time(e);
    if (at !== null) seek(at);
  });
}

/** Lines at the moment being shown and the one being pointed at. */
export function cursors(ctx: CanvasRenderingContext2D, axis: Axis, { time, hover }: Moment, top: number, bottom: number) {
  if (hover !== null) {
    ctx.fillStyle = C.quiet;
    ctx.fillRect(Math.round(axis.x(hover)), top, 1, bottom - top);
  }
  ctx.fillStyle = C.ink;
  ctx.fillRect(axis.x(time) - 0.75, top, 1.5, bottom - top);
}

/** Times under a time line, as often as there is room for. */
export function ticks(ctx: CanvasRenderingContext2D, x: (time: number) => number, duration: number, y: number) {
  const step = [5, 10, 20, 30, 60, 120, 300].find((s) => x(s) - x(0) > 74) ?? 600;
  ctx.font = font(12);
  ctx.fillStyle = C.quiet;
  for (let time = 0; time <= duration; time += step) {
    // The first and last ones stay inside.
    ctx.textAlign = time === 0 ? 'left' : x(duration) - x(time) < 14 ? 'right' : 'center';
    ctx.fillText(`${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`, x(time), y);
  }
}

/** Text that is cut short with an ellipsis if there is no room. */
export function fitted(ctx: CanvasRenderingContext2D, text: string, room: number) {
  if (ctx.measureText(text).width <= room) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > room) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** A line of text in the middle of an instrument with nothing to show yet. */
export function waiting(ctx: CanvasRenderingContext2D, text: string, width: number, height: number) {
  ctx.fillStyle = C.quiet;
  ctx.font = font(14);
  ctx.textAlign = 'center';
  ctx.fillText(text, width / 2, height / 2 + 5);
}
