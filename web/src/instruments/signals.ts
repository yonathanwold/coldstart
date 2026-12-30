/** Each satellite's signal, moving past like paper under a pen. */

import { C, font, sheet, tint } from '../canvas';
import { h, say } from '../dom';
import type { History, Track } from '../receiver/history';
import { wordName } from '../receiver/words';
import { type Actions, type Instrument, type Moment, margins, waiting } from './instrument';

const RULER = 28;
/** Pixels each strip needs before the list scrolls instead. */
const ROW = 22;

export class Signals implements Instrument {
  private readonly canvas = h('canvas', { attrs: { role: 'img', 'aria-label': 'The signal from each satellite as it arrives' } });
  private readonly rows = h('ul', { class: 'rows' });
  private readonly paper = h('div', { class: 'paper' }, this.rows, this.canvas);
  readonly element = h('div', { class: 'fill scrolls' }, this.paper);
  private shown = '';

  constructor(private readonly actions: Actions) {}

  draw({ time, history, selected }: Moment) {
    const width = this.element.clientWidth;
    const { lead, tail } = margins(width);
    // Long enough to read a word, short enough to see single bits.
    const perSecond = Math.max(150, Math.min(340, width / 4));
    const from = time - (width - lead - tail) / perSecond;
    const tracks = visible(history, time, from);
    this.paper.style.minHeight = `${RULER + tracks.length * ROW}px`;
    this.list(tracks, time, history, selected);

    const { ctx, height } = sheet(this.canvas);
    if (tracks.length === 0) return waiting(ctx, 'No satellites can be heard right now', width, height);
    const row = (height - RULER) / tracks.length;
    const pen = width - tail;
    const x = (at: number) => pen - (time - at) * perSecond;

    ctx.save();
    ctx.beginPath();
    ctx.rect(lead, 0, pen - lead, height);
    ctx.clip();
    this.ruler(ctx, history, from, time, x, lead, height);
    tracks.forEach((track, i) => {
      const middle = RULER + (i + 0.5) * row;
      ctx.fillStyle = C.faint;
      ctx.fillRect(lead, Math.round(RULER + (i + 1) * row) - 1, pen - lead, 1);
      const chosen = !selected || (track.prn === selected.prn && track.copy === selected.copy);
      ctx.globalAlpha = chosen ? 1 : 0.4;
      ctx.strokeStyle = colorOf(track, time, history);
      trace(ctx, track, time, from, x, middle, Math.min(24, row * 0.29));
      ctx.globalAlpha = 1;
    });
    ctx.restore();
    ctx.fillStyle = C.ink;
    ctx.fillRect(pen, RULER, 1.5, height - RULER);

    ctx.textAlign = 'left';
    ctx.font = font(13);
    tracks.forEach((track, i) => {
      const y = RULER + (i + 0.5) * row + 4.5;
      const state = track.state(time);
      const text = time >= track.lost ? 'Lost' : state ? `${state.strength.toFixed(0)} dB-Hz` : '';
      ctx.fillStyle = time >= track.lost ? C.warn : C.quiet;
      ctx.fillText(text, pen + 14, y);
    });
  }

  /** One button for each signal, beside its strip. */
  private list(tracks: Track[], time: number, history: History, selected: Moment['selected']) {
    const key = tracks.map((t) => `${t.prn}.${t.copy}.${t.began}`).join();
    if (key !== this.shown) {
      this.shown = key;
      this.rows.replaceChildren(
        ...tracks.map(({ prn, copy }) => h('li', {}, h('button', { type: 'button', onclick: () => this.actions.select({ prn, copy }) }, h('i', { class: 'dot' }), h('span')))),
      );
    }
    tracks.forEach((track, i) => {
      const button = this.rows.children[i]!.firstElementChild as HTMLElement;
      say(button.lastElementChild!, naming(track, time, history));
      button.style.setProperty('--own', colorOf(track, time, history));
      button.setAttribute('aria-pressed', String(track.prn === selected?.prn && track.copy === selected.copy));
    });
  }

  /** What is being said, over the strips. All the satellites say the same kind of thing at once. */
  private ruler(ctx: CanvasRenderingContext2D, history: History, from: number, time: number, x: (at: number) => number, left: number, height: number) {
    ctx.font = font(12);
    ctx.textAlign = 'left';
    for (const { name, start, end, useful } of spans(history, from, time)) {
      const [a, b] = [x(start), x(Math.min(end, time))];
      ctx.fillStyle = C.faint;
      ctx.fillRect(Math.round(a), 6, 1, height - 6);
      ctx.save();
      ctx.beginPath();
      ctx.rect(a, 0, b - a - 4, RULER);
      ctx.clip();
      ctx.fillStyle = useful ? C.ink : C.quiet;
      // The label stays in view for as long as its word does.
      const room = b - ctx.measureText(name).width - 8;
      ctx.fillText(name, Math.max(a + 8, Math.min(left, room)), 17);
      ctx.restore();
    }
  }
}

/** The signals on their own, with nothing to read, for a small space. */
export function drawTraces(canvas: HTMLCanvasElement, { time, history }: Pick<Moment, 'time' | 'history'>) {
  const { ctx, width, height } = sheet(canvas);
  const perSecond = 150;
  const from = time - width / perSecond;
  const tracks = visible(history, time, from);
  const row = height / Math.max(8, tracks.length);
  tracks.forEach((track, i) => {
    ctx.strokeStyle = colorOf(track, time, history);
    trace(ctx, track, time, from, (at) => width - (time - at) * perSecond, (i + 0.5) * row, row * 0.27);
  });
  // Older signal fades away on the left.
  const fade = ctx.createLinearGradient(0, 0, width * 0.3, 0);
  fade.addColorStop(0, '#000');
  fade.addColorStop(1, '#0000');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, width * 0.3, height);
  ctx.globalCompositeOperation = 'source-over';
}

const visible = (history: History, time: number, from: number) =>
  history.tracks
    .filter((t) => t.announced <= time && t.lost > from)
    .sort((a, b) => a.prn - b.prn || a.copy - b.copy || a.began - b.began);

/** Whether a signal has been caught lying by this time. */
export function made(track: Track, time: number, history: History) {
  const report = history.report(time);
  return report?.verdict === 'fake' && report.fake !== null && track.state(time)?.story === report.fake;
}

/** The satellite's own color, or red for a signal that only claims to be from it. */
export const colorOf = (track: Track, time: number, history: History, alpha = 1) =>
  made(track, time, history) ? C.warn : tint(history.hues.of(track.prn), alpha);

/** The satellite's number, and which of its signals this is if there are two. */
export function naming(track: Track, time: number, history: History) {
  const report = history.report(time);
  const name = `G${track.prn}`;
  if (made(track, time, history)) return `${name}, fake`;
  // Once one set of signals gets the blame, the other is cleared.
  if (report?.verdict === 'fake' && report.fake !== null && track.state(time)?.story === 1 - report.fake) return `${name}, real`;
  return `${name}${track.copy === 1 ? ', again' : ''}`;
}

/** Words between two times. Those with the same name in a row share one label. */
function spans(history: History, from: number, to: number) {
  const all: { name: string; start: number; end: number; useful: boolean }[] = [];
  const track = history.tracks.findLast((t) => t.words.some((w) => w.start <= to) && t.lost > from) ?? null;
  for (const { subframe, index, start, end } of track?.words ?? []) {
    if (end < from - 5 || start > to) continue;
    const name = wordName(subframe, index);
    const before = all.at(-1);
    if (before?.name === name && start - before.end < 0.1) before.end = end;
    else all.push({ name, start, end, useful: subframe <= 3 && index > 1 });
  }
  return all;
}

function trace(ctx: CanvasRenderingContext2D, track: Track, time: number, from: number, x: (at: number) => number, middle: number, tall: number) {
  if (time < 0) return;
  const start = Math.max(0, track.at(from));
  const end = Math.min(track.length, track.at(Math.min(time, track.lost)) + 1);
  if (end <= start) return;
  ctx.lineWidth = 1.3;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  // A few milliseconds to a point keeps the noise but not a point per pixel.
  const group = 4;
  // As tall as its neighbors, however strong it is, unless there is nothing left of it.
  let total = 0;
  for (let k = start; k < end; k += 5) total += Math.abs(track.signal[2 * k]!);
  const size = Math.max(track.size * 0.4, total / Math.ceil((end - start) / 5));
  for (let k = start - (start % group); k < end; k += group) {
    let sum = 0;
    let n = 0;
    for (let j = k; j < Math.min(end, k + group); j++, n++) sum += track.signal[2 * j]!;
    const level = Math.max(-1.7, Math.min(1.7, (track.sign * sum) / n / size));
    ctx.lineTo(x(track.began + (k + n / 2) / 1000), middle - level * tall);
  }
  ctx.stroke();
}
