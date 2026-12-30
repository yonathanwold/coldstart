/** The whole recording in one picture: how strong every signal was, what went wrong, and where we are. */

import { C, font, sheet, tint, veil } from '../canvas';
import type { History } from '../receiver/history';
import { log } from '../receiver/log';
import type { Verdict } from '../receiver/messages';
import { type Strand, strands } from '../receiver/strands';
import type { Moment } from './instrument';

/** Pixels above the lines for headlines, and below them. */
const [TOP, FOOT] = [20, 4];
/** Decibel-hertz at the bottom and the top. */
const [WEAKEST, STRONGEST] = [26, 57];

export class Timeline {
  private strands: { history: History; time: number; list: Strand[] } | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {}

  draw({ time, duration, history, hover, selected }: Moment) {
    const { ctx, width, height } = sheet(this.canvas);
    const x = (at: number) => (at / duration) * width;
    const [top, bottom] = [TOP, height - FOOT];
    const y = (strength: number) => bottom - ((Math.max(WEAKEST, Math.min(STRONGEST, strength)) - WEAKEST) / (STRONGEST - WEAKEST)) * (bottom - top);
    this.trouble(ctx, history, x, top, bottom);

    const now = x(Math.max(0, time));
    ctx.lineJoin = 'round';
    // What is still to come is there already, but dimmer.
    for (const [from, to, alpha] of [[0, now, 1], [now, width, 0.32]] as const) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(from, 0, to - from, height);
      ctx.clip();
      for (const { hue, points } of this.lines(history)) {
        ctx.globalAlpha = alpha;
        this.strand(ctx, points, x, y, hue);
      }
      ctx.restore();
    }
    if (selected) this.pick(ctx, history, selected.prn, x, y);
    this.headlines(ctx, history, x, width);

    if (hover !== null) {
      ctx.fillStyle = C.quiet;
      ctx.fillRect(Math.round(x(hover)), top - 4, 1, bottom - top + 8);
    }
    const at = Math.max(1, Math.min(width - 1, now));
    ctx.fillStyle = C.ink;
    ctx.fillRect(at - 1, top - 6, 2, bottom - top + 10);
  }

  private strand(ctx: CanvasRenderingContext2D, points: Strand['points'], x: (at: number) => number, y: (strength: number) => number, hue: number) {
    ctx.lineWidth = 1.5;
    let fake: boolean | null = null;
    let before: Strand['points'][number] | null = null;
    for (const p of points) {
      const joined = before !== null && p.time - before.time < 1.6;
      if (p.fake !== fake || !joined) {
        if (fake !== null) ctx.stroke();
        fake = p.fake;
        ctx.strokeStyle = fake ? C.warn : tint(hue);
        ctx.beginPath();
        if (joined) ctx.moveTo(x(before!.time), y(before!.strength));
      }
      ctx.lineTo(x(p.time), y(p.strength));
      before = p;
    }
    if (fake !== null) ctx.stroke();
  }

  /** The satellite that was chosen, once more and thicker. */
  private pick(ctx: CanvasRenderingContext2D, history: History, prn: number, x: (at: number) => number, y: (strength: number) => number) {
    ctx.save();
    for (const { hue, points } of this.lines(history).filter((s) => s.hue === history.hues.of(prn))) {
      ctx.shadowColor = tint(hue);
      ctx.shadowBlur = 8;
      this.strand(ctx, points, x, y, hue);
    }
    ctx.restore();
  }

  /** Shades the times when the receiver knew that something was wrong. */
  private trouble(ctx: CanvasRenderingContext2D, { reports }: History, x: (at: number) => number, top: number, bottom: number) {
    const shades: Partial<Record<Verdict, string>> = { odd: veil(C.odd, 0.1), jammed: veil(C.odd, 0.2), fake: veil(C.warn, 0.14) };
    let start = 0;
    reports.forEach(({ time, value }, i) => {
      const next = reports[i + 1];
      if (next?.value.verdict === value.verdict) return;
      const shade = shades[value.verdict];
      const end = next?.time ?? time;
      if (shade) {
        ctx.fillStyle = shade;
        ctx.fillRect(x(start), top - 6, Math.max(1, x(end) - x(start)), bottom - top + 10);
      }
      start = end;
    });
  }

  /** The moments that matter most, as long as their names don't run into each other. */
  private headlines(ctx: CanvasRenderingContext2D, history: History, x: (at: number) => number, width: number) {
    ctx.font = font(12, 'medium');
    ctx.textAlign = 'left';
    let free = 0;
    for (const { time, headline, bad } of log(history)) {
      if (!headline) continue;
      const wide = ctx.measureText(headline).width;
      const at = Math.min(x(time), width - wide);
      if (at < free) continue;
      ctx.fillStyle = bad === 'fake' ? C.warn : bad === 'odd' ? C.odd : C.quiet;
      ctx.fillText(headline, at, 10);
      free = at + wide + 14;
    }
  }

  /** A line for every signal. They only change as more of the recording arrives. */
  private lines(history: History) {
    if (this.strands?.history !== history || this.strands.time !== history.time) {
      this.strands = { history, time: history.time, list: strands(history) };
    }
    return this.strands.list;
  }
}
