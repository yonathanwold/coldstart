/** A line of a round length, to judge distances by. */

import { C, font } from '../canvas';
import { type Point, type View, ramp } from './view';

const LONGEST = 130;

/** Draws it with its left end at a corner, once the map is flat enough for one scale to hold. */
export function drawScale(ctx: CanvasRenderingContext2D, view: View, { x, y }: Pick<Point, 'x' | 'y'>) {
  const alpha = ramp(view.camera.scale, 2800, 4200);
  if (alpha <= 0) return;
  const meters = round(LONGEST / view.meter);
  const length = meters * view.meter;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = C.quiet;
  ctx.fillRect(x, y - 1, length, 1.5);
  ctx.font = font(12);
  ctx.textAlign = 'left';
  ctx.fillText(meters >= 1000 ? `${meters / 1000} km` : `${meters} m`, x, y - 7);
  ctx.restore();
}

/** The longest of 1, 2 and 5 times a power of ten that is no more than `most`. */
export function round(most: number) {
  const power = 10 ** Math.floor(Math.log10(most));
  return [5, 2, 1].find((n) => n * power <= most)! * power;
}

/** Where it goes, so that names keep off it. */
export const scalePatch = ({ x, y }: Pick<Point, 'x' | 'y'>) => ({ left: x - 6, right: x + LONGEST + 6, top: y - 24, bottom: y + 8 });
