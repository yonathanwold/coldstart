/** The part of the map that never stops moving: signals coming in, and rings around positions. */

import { C, calm, sheet, tint } from '../canvas';
import type { Lights } from './plot';

/** Pixels between one pulse and the next, pixels a second, and how long each one is. */
const [APART, SPEED, LONG] = [300, 190, 22];
/** Pixels from the middle of a position at which pulses end. */
const NEAR = 18;
/** Seconds that a ring takes to spread, and how far it gets. */
const [SPREAD, FAR] = [2.6, 58];

/** Draws lines towards the satellites, which belongs on the map itself. */
export function drawBeams(ctx: CanvasRenderingContext2D, { beams, bright }: Lights, reach: number) {
  ctx.lineWidth = 1.5;
  ctx.globalAlpha = 0.46 * bright;
  for (const { from, azimuth, hue } of beams) {
    ctx.strokeStyle = hue === null ? C.warn : tint(hue);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(from.x + reach * Math.sin(azimuth), from.y - reach * Math.cos(azimuth));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** Draws what moves, `beat` seconds after some fixed moment. */
export function drawLights(canvas: HTMLCanvasElement, { beams, bright, link, pings, alpha }: Lights, beat: number) {
  const { ctx, width, height } = sheet(canvas);
  if (alpha <= 0) return;
  ctx.lineCap = 'round';
  if (link) {
    const [a, b] = link;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = C.warn;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 6]);
    ctx.lineDashOffset = calm() ? 0 : -beat * 12;
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const [ux, uy] = [(b.x - a.x) / long, (b.y - a.y) / long];
    if (long > 40) {
      ctx.beginPath();
      ctx.moveTo(a.x + ux * 16, a.y + uy * 16);
      ctx.lineTo(b.x - ux * 16, b.y - uy * 16);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (calm()) return;

  ctx.lineWidth = 3;
  const reach = Math.hypot(width, height);
  beams.forEach(({ from, azimuth, hue }, i) => {
    const [ux, uy] = [Math.sin(azimuth), -Math.cos(azimuth)];
    ctx.strokeStyle = hue === null ? C.warn : tint(hue);
    // Out of step with each other, as they really are.
    const first = APART - ((beat * SPEED + i * 0.382 * APART) % APART);
    for (let away = first + NEAR; away < reach; away += APART) {
      const [x, y] = [from.x + ux * away, from.y + uy * away];
      if (x < -LONG || x > width + LONG || y < -LONG || y > height + LONG) break;
      ctx.globalAlpha = bright * Math.min(1, (away - NEAR) / 40);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + ux * LONG, y + uy * LONG);
      ctx.stroke();
    }
  });

  ctx.lineWidth = 1.5;
  for (const { at, color } of pings) {
    for (const late of [0, 0.5]) {
      const part = (beat / SPREAD + late) % 1;
      ctx.globalAlpha = alpha * (color === C.warn ? 0.8 : 0.35) * (1 - part) ** 1.5;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(at.x, at.y, 14 + (FAR - 14) * part, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
