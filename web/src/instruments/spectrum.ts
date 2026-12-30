/** Everything on the GPS frequency over the whole recording, loud or not. */

import { C, font, sheet } from '../canvas';
import { h } from '../dom';
import { BINS, type History, INTERVAL } from '../receiver/history';
import { type Actions, Axis, type Instrument, type Moment, cursors, margins, pointing, ticks } from './instrument';

/** From quiet to loud, in one hue. */
const RAMP = [[14, 15, 17], [23, 58, 104], [62, 142, 214], [176, 220, 255], [255, 255, 255]] as const;
/** Decibels above the usual level that reach the end of the ramp. */
const LOUDEST = 26;

export class Spectrum implements Instrument {
  private readonly canvas = h('canvas', { attrs: { role: 'img', 'aria-label': 'How loud each frequency is, from the start of the recording to the end' } });
  readonly element = h('div', { class: 'fill' }, this.canvas);
  private axis: Axis | null = null;
  /** The picture so far, one column for each tenth of a second. */
  private readonly picture = document.createElement('canvas');
  private drawn: { history: History; columns: number; usual: number } | null = null;
  /** Height of the pointer, for reading off a frequency. */
  private pointer: number | null = null;

  constructor(actions: Actions) {
    pointing(this.canvas, () => this.axis, actions);
    this.canvas.addEventListener('pointermove', (e) => (this.pointer = e.clientY - this.canvas.getBoundingClientRect().top));
    this.canvas.addEventListener('pointerleave', () => (this.pointer = null));
  }

  draw(now: Moment) {
    const { ctx, width, height } = sheet(this.canvas);
    const { history } = now;
    this.axis = new Axis(width, now.duration);
    const { left, right } = this.axis;
    const { tail } = margins(width);
    const bottom = height - 26;
    ctx.fillStyle = C.paper;
    ctx.fillRect(left, 0, right - left, bottom);
    this.extend(history, now.duration);
    const usual = this.drawn!.usual;
    const reached = Math.min(history.spectraRows, Math.ceil(Math.max(0, now.time) / INTERVAL));
    if (reached > 0) {
      ctx.imageSmoothingEnabled = this.picture.width > right - left;
      ctx.drawImage(this.picture, 0, 0, reached, BINS, left, 0, this.axis.x(reached * INTERVAL) - left, bottom);
    }

    // Frequencies, from the highest at the top.
    const half = history.band / 2e6;
    const y = (megahertz: number) => bottom / 2 - (megahertz / half) * (bottom / 2);
    ctx.font = font(12);
    ctx.textAlign = 'right';
    const step = half > 4 ? 2 : half > 1.5 ? 1 : 0.5;
    for (let f = -Math.floor(half / step) * step; f <= half; f += step) {
      if (y(f) < 12 || y(f) > bottom - 8) continue;
      ctx.fillStyle = f === 0 ? C.ink : C.quiet;
      ctx.fillText(f === 0 ? '1575.42 MHz' : `${f > 0 ? '+' : '−'}${Math.abs(f)}`, left - 12, y(f) + 4);
      ctx.fillStyle = C.quiet;
      ctx.fillRect(left - 7, Math.round(y(f)), 5, 1);
    }
    cursors(ctx, this.axis, now, 0, bottom);
    ticks(ctx, (time) => this.axis!.x(time), now.duration, height - 6);

    // One moment on its own, lying on its side.
    const row = Math.min(history.spectraRows - 1, Math.floor(Math.max(0, now.hover ?? now.time) / INTERVAL));
    if (row < 0) return;
    const level = (bin: number) => history.spectra[row * BINS + bin]! - usual;
    const reach = tail - 26;
    ctx.beginPath();
    ctx.moveTo(right + 12, bottom);
    for (let bin = 0; bin < BINS; bin++) {
      const amount = Math.max(0, Math.min(1, (level(bin) + 6) / (LOUDEST + 6)));
      ctx.lineTo(right + 12 + amount * reach, bottom - ((bin + 0.5) / BINS) * bottom);
    }
    ctx.lineTo(right + 12, 0);
    ctx.closePath();
    ctx.fillStyle = 'rgb(62 142 214 / 0.3)';
    ctx.fill();
    ctx.strokeStyle = 'rgb(140 200 250)';
    ctx.lineWidth = 1;
    ctx.stroke();
    if (now.hover !== null && this.pointer !== null) {
      const bin = Math.max(0, Math.min(BINS - 1, Math.floor((1 - this.pointer / bottom) * BINS)));
      const offset = ((bin + 0.5) / BINS - 0.5) * 2 * half;
      const text = `${(1575.42 + offset).toFixed(2)} MHz, ${level(bin) >= 0 ? '+' : '−'}${Math.abs(level(bin)).toFixed(0)} dB`;
      const wide = ctx.measureText(text).width + 14;
      const x = Math.min(right - wide, this.axis.x(now.hover) + 8);
      const top = Math.max(2, Math.min(bottom - 26, this.pointer - 30));
      ctx.fillStyle = C.faint;
      ctx.beginPath();
      ctx.roundRect(x, top, wide, 24, 6);
      ctx.fill();
      ctx.fillStyle = C.ink;
      ctx.textAlign = 'left';
      ctx.fillText(text, x + 7, top + 16);
    }
  }

  /** Adds the columns that have arrived since last time. */
  private extend(history: History, duration: number) {
    const columns = Math.ceil(duration / INTERVAL) + 20;
    const again = this.drawn?.history !== history || this.picture.width < history.spectraRows;
    if (again) {
      this.picture.width = Math.max(columns, history.spectraRows + 200);
      this.picture.height = BINS;
      this.drawn = { history, columns: 0, usual: usual(history) };
    }
    const { columns: from } = this.drawn!;
    // The usual level is known better after the first second.
    if (from > 0 && from < 10 && history.spectraRows >= 10) this.drawn = { history, columns: 0, usual: usual(history) };
    const start = this.drawn!.columns;
    const count = history.spectraRows - start;
    if (count <= 0) return;
    const image = new ImageData(count, BINS);
    for (let column = 0; column < count; column++) {
      for (let bin = 0; bin < BINS; bin++) {
        const level = history.spectra[(start + column) * BINS + bin]! - this.drawn!.usual;
        const at = 4 * ((BINS - 1 - bin) * count + column);
        shade(image.data, at, (level + 2) / (LOUDEST + 2));
      }
    }
    this.picture.getContext('2d')!.putImageData(image, start, 0);
    this.drawn!.columns = history.spectraRows;
  }
}

/** The middle level of the first second or so. */
function usual(history: History) {
  const levels = history.spectra.slice(0, BINS * Math.min(12, Math.max(1, history.spectraRows))).sort();
  return levels[levels.length >> 1]!;
}

function shade(data: Uint8ClampedArray, at: number, amount: number) {
  const place = Math.max(0, Math.min(0.9999, amount)) * (RAMP.length - 1);
  const [from, to] = [RAMP[Math.floor(place)]!, RAMP[Math.floor(place) + 1]!];
  const part = place % 1;
  for (let i = 0; i < 3; i++) data[at + i] = from[i]! + (to[i]! - from[i]!) * part;
  data[at + 3] = 255;
}
