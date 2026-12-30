/** The marks that go on a map, and their labels. */

import { C, font, halo, tint } from '../canvas';
import type { Patch } from './names';
import type { Point, View } from './view';

/** A position: a dot in a ring. One that can't be trusted gets a broken ring. */
export function fix(ctx: CanvasRenderingContext2D, { x, y }: Point, trusted = true, size = 12) {
  ctx.fillStyle = C.ground;
  ctx.beginPath();
  ctx.arc(x, y, size, 0, 2 * Math.PI);
  ctx.fill();
  ctx.strokeStyle = ctx.fillStyle = trusted ? C.ink : C.warn;
  ctx.lineWidth = 2;
  if (!trusted) ctx.setLineDash([size * 0.4, size * 0.3]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(x, y, size * 0.34, 0, 2 * Math.PI);
  ctx.fill();
}

/** Somewhere known by other means. */
export function triangle(ctx: CanvasRenderingContext2D, { x, y }: Point) {
  ctx.fillStyle = C.ground;
  ctx.strokeStyle = C.quiet;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y - 7);
  ctx.lineTo(x + 6.5, y + 5);
  ctx.lineTo(x - 6.5, y + 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

interface LabelStyle {
  color?: string;
  /** Said under the name, more quietly. */
  note?: string;
  /** Pixels between the mark and its label. */
  gap?: number;
  /** For something that isn't the point of the map. */
  minor?: boolean;
}

/**
 * Writes a label beside a mark, on whichever side has room and is free of
 * `taken`, and adds the space it covers to `taken`.
 */
export function label(
  ctx: CanvasRenderingContext2D,
  view: View,
  name: string,
  { x, y }: Point,
  taken: Patch[],
  { color = C.ink, note, gap = 21, minor = false }: LabelStyle = {},
) {
  const [first, second] = [font(minor ? 13 : 15, minor ? '' : 'bold'), font(13)];
  const measure = (text: string, style: string) => {
    ctx.font = style;
    return ctx.measureText(text).width;
  };
  const width = Math.max(measure(name, first), note ? measure(note, second) : 0);
  const tall = note ? 37 : 18;
  const place = (left: number, top: number): Patch => ({ left, right: left + width, top, bottom: top + tall });
  const options: [Patch, CanvasTextAlign][] = [
    [place(x + gap, y - tall / 2), 'left'],
    [place(x - gap - width, y - tall / 2), 'right'],
    [place(x - width / 2, y + gap - 2), 'center'],
    [place(x - width / 2, y - gap + 2 - tall), 'center'],
  ];
  const free = ([p]: (typeof options)[number]) =>
    p.left > 8 && p.right < view.width - 8 && p.top > 8 && p.bottom < view.height - 8 &&
    !taken.some((t) => t.left < p.right && t.right > p.left && t.top < p.bottom && t.bottom > p.top);
  const [patch, align] = options.find(free) ?? options[0]!;
  taken.push(patch);
  ctx.textAlign = align;
  const at = align === 'left' ? patch.left : align === 'right' ? patch.right : (patch.left + patch.right) / 2;
  ctx.font = first;
  ctx.fillStyle = minor ? C.quiet : color;
  halo(ctx, name, at, patch.top + 14);
  if (!note) return;
  ctx.font = second;
  ctx.fillStyle = C.quiet;
  halo(ctx, note, at, patch.top + 33);
}

/** The space a mark covers. */
export const around = ({ x, y }: Point, size = 13): Patch => ({ left: x - size, right: x + size, top: y - size, bottom: y + size });

/** Something in orbit, in its own color. */
export function satellite(ctx: CanvasRenderingContext2D, { x, y }: Point, hue: number) {
  ctx.fillStyle = tint(hue, 0.2);
  ctx.beginPath();
  ctx.arc(x, y, 11, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = tint(hue);
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, 2 * Math.PI);
  ctx.fill();
}
