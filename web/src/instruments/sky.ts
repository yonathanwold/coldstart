/** Where the satellites are in the sky, each in its own color. */

import { C, calm, font, sheet, tint } from '../canvas';
import { h } from '../dom';
import type { Actions, Moment } from './instrument';

export interface Dot {
  prn: number;
  azimuth: number;
  elevation: number;
}

/** Seconds that a ring takes to spread from a satellite. */
const SPREAD = 3.2;

export class Sky {
  readonly canvas = h('canvas', { attrs: { role: 'img', 'aria-label': 'The sky from above, with each satellite in its place' } });
  /** What a click at some place chooses. */
  private targets: { x: number; y: number; prn: number }[] = [];

  constructor(actions: Actions) {
    const under = (e: MouseEvent) => {
      const box = this.canvas.getBoundingClientRect();
      const [x, y] = [e.clientX - box.left, e.clientY - box.top];
      const near = this.targets.map((t) => ({ prn: t.prn, away: Math.hypot(t.x - x, t.y - y) })).filter(({ away }) => away < 18);
      return near.sort((a, b) => a.away - b.away)[0]?.prn ?? null;
    };
    this.canvas.addEventListener('pointermove', (e) => (this.canvas.style.cursor = under(e) === null ? '' : 'pointer'));
    this.canvas.addEventListener('click', (e) => {
      const prn = under(e);
      if (prn !== null) actions.select({ prn, copy: 0 });
    });
  }

  draw({ time, history }: Pick<Moment, 'time' | 'history'>, beat: number) {
    const { ctx, width, height } = sheet(this.canvas);
    this.targets = [];
    const [cx, cy, radius] = [width / 2, height / 2, Math.min(width, height) / 2 - 20];
    if (radius < 20) return;
    dome(ctx, cx, cy, radius);
    const report = history.report(time);
    const story = report?.verdict === 'fake' && report.fake === 0 && history.fix(1, time) ? 1 : 0;
    const fix = (history.fix(story, time) ?? history.fix(1 - story, time))?.value;
    if (!fix) {
      ctx.fillStyle = C.quiet;
      ctx.font = font(13);
      ctx.textAlign = 'center';
      ctx.fillText('Position lost', cx, cy + 4);
      return;
    }
    fix.satellites.forEach((s, i) => {
      const { x, y } = onDome(s, cx, cy, radius);
      const hue = history.hues.of(s.prn);
      if (!calm()) ring(ctx, x, y, hue, (beat / SPREAD + i * 0.382) % 1);
      dot(ctx, x, y, hue);
      this.targets.push({ x, y, prn: s.prn });
    });
  }
}

function ring(ctx: CanvasRenderingContext2D, x: number, y: number, hue: number, part: number) {
  ctx.strokeStyle = tint(hue, 0.9 * (1 - part) ** 1.6);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, 6 + 13 * part, 0, 2 * Math.PI);
  ctx.stroke();
}

export function dot(ctx: CanvasRenderingContext2D, x: number, y: number, hue: number) {
  ctx.fillStyle = tint(hue);
  ctx.beginPath();
  ctx.arc(x, y, 5.5, 0, 2 * Math.PI);
  ctx.fill();
}

/** Straight up is in the middle and the horizon is the rim. */
export function dome(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number) {
  ctx.strokeStyle = C.faint;
  ctx.lineWidth = 1;
  for (const part of [1 / 3, 2 / 3, 1]) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius * part, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.fillStyle = C.quiet;
  ctx.font = font(12);
  ctx.textAlign = 'center';
  ctx.fillText('N', cx, cy - radius - 6);
  ctx.fillText('S', cx, cy + radius + 15);
  ctx.fillText('E', cx + radius + 12, cy + 4);
  ctx.fillText('W', cx - radius - 13, cy + 4);
}

/** East is on the right, as on a map, though not as you see it lying on your back. */
export function onDome({ azimuth, elevation }: Dot, cx: number, cy: number, radius: number) {
  const out = radius * (1 - elevation / (Math.PI / 2));
  return { x: cx + out * Math.sin(azimuth), y: cy - out * Math.cos(azimuth) };
}
