/** Everything known about one satellite, or about one of two signals that claim to be it. */

import { C, sheet, tint } from '../canvas';
import { h, icon, say } from '../dom';
import { GRID_COLUMNS, GRID_ROWS, type History, type Track, last } from '../receiver/history';
import type { Candidate } from '../receiver/messages';
import type { Actions } from './instrument';
import { drawShape } from './match';
import { colorOf, made } from './signals';

/** Rows of the search that go into one line of the landscape. */
const ROWS_PER_LINE = 3;

export class SatelliteDetail {
  private readonly heading = h('h1');
  private readonly mark = h('i', { class: 'dot' });
  private readonly about = h('p');
  private readonly copies = h('div', { class: 'choice', attrs: { role: 'group', 'aria-label': 'Which signal' } });
  private readonly shape = h('canvas', { attrs: { role: 'img', 'aria-label': 'How well its code matches as it slides past the signal' } });
  private readonly peak = h('canvas', { attrs: { role: 'img', 'aria-label': 'A flat landscape with one sharp peak' } });
  private readonly dots = h('canvas', { attrs: { role: 'img', 'aria-label': 'Two clusters of dots, one for zeros and one for ones' } });
  private readonly match = h('figure', { class: 'wide' }, this.shape, h('figcaption', {}, 'How cleanly its code matches right now'));
  private readonly search = h('figure', {}, this.peak, h('figcaption', {}, 'When it was found'));
  private readonly facts = h('dl', { class: 'facts' });
  readonly element: HTMLElement;
  private shown = '';
  private listed = '';

  constructor(private readonly actions: Actions) {
    this.element = h(
      'div',
      { class: 'detail' },
      h('button', { type: 'button', class: 'back', onclick: () => actions.select(null) }, icon('M12.5 4 6.5 10l6 6 1.4-1.4L9.3 10l4.6-4.6z'), 'Back'),
      h('div', { class: 'title' }, this.mark, this.heading),
      this.about,
      this.copies,
      h('div', { class: 'plots' }, this.match, this.search, h('figure', {}, this.dots, h('figcaption', {}, 'Zeros and ones, last second'))),
      this.facts,
    );
  }

  draw(time: number, history: History, track: Track) {
    say(this.heading, `Satellite ${track.prn}`);
    const fake = made(track, time, history);
    this.mark.style.setProperty('--own', colorOf(track, time, history));
    const both = [0, 1].map((copy) => history.track({ prn: track.prn, copy }, time)).filter((t) => t?.alive(time) && t.announced <= time) as Track[];
    const twice = both.length === 2;
    say(this.about, time >= track.lost ? 'This signal has gone.'
      : twice ? `Two signals claim to be this one. ${fake ? 'This is the fake.' : both.some((t) => made(t, time, history)) ? 'This is the real one.' : 'There is only one satellite.'}`
      : fake ? 'This signal is fake.' : 'One signal, as there should be.');
    this.choose(both, twice, track, time, history);

    // Only the first search covered everything, so only that one makes a picture.
    const candidate = track.copy === 0 ? history.candidates.find((c) => c.prn === track.prn && c.offset !== null) : undefined;
    const shape = last(track.shapes, time);
    const hue = history.hues.of(track.prn);
    this.match.hidden = !shape;
    this.search.hidden = !candidate;
    if (shape) {
      const { ctx, width, height } = sheet(this.shape);
      drawShape(ctx, shape.value, { left: 0, top: 0, right: width, bottom: height - 18 }, hue, true);
    }
    if (candidate) this.drawPeak(candidate, hue);
    this.drawDots(time, track, colorOf(track, time, history));

    const rows = facts(time, history, track);
    const key = rows.join('\n');
    if (key === this.shown) return;
    this.shown = key;
    this.facts.replaceChildren(...rows.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))));
  }

  /** Lets people switch between the two signals, if there are two. */
  private choose(both: Track[], twice: boolean, track: Track, time: number, history: History) {
    this.copies.hidden = !twice;
    if (!twice) return;
    const names = both.map((t) => (made(t, time, history) ? 'Fake' : both.some((o) => made(o, time, history)) ? 'Real' : `Signal ${t.copy + 1}`));
    const key = `${track.prn} ${names.join()}`;
    if (key !== this.listed) {
      this.listed = key;
      this.copies.replaceChildren(...both.map(({ prn, copy }, i) => h('button', { type: 'button', onclick: () => this.actions.select({ prn, copy }) }, names[i]!)));
    }
    both.forEach((t, i) => this.copies.children[i]!.setAttribute('aria-pressed', String(t.copy === track.copy)));
  }

  /** The search as a landscape: code position across, carrier offset from back to front. */
  private drawPeak(candidate: Candidate, hue: number) {
    const { ctx, width, height } = sheet(this.peak);
    const { grid } = candidate;
    const lines = Math.ceil(GRID_ROWS / ROWS_PER_LINE);
    const points = Math.floor(width / 2);
    const tall = height * 0.62;
    const spacing = (height - tall - 8) / (lines - 1);
    const most = grid.reduce((a, b) => Math.max(a, b), 0);
    const summit = grid.indexOf(most);
    const highest = Math.floor(summit / GRID_COLUMNS / ROWS_PER_LINE);
    // Bent a little, so the noise shows at the foot of a strong satellite.
    const rise = (match: number) => (Math.max(0, match - 1) / (most - 1)) ** 0.7 * tall;
    ctx.lineJoin = 'round';
    for (let line = 0; line < lines; line++) {
      const base = tall + 2 + line * spacing;
      const heights = Array.from({ length: points }, (_, p) => ({
        x: (p / (points - 1)) * width,
        y: base - rise(strongest(grid, line, p, points)),
      }));
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (const { x, y } of heights) ctx.lineTo(x, y);
      ctx.lineTo(width, height);
      // Filled, so nearer lines hide the ones behind them.
      ctx.fillStyle = C.paper;
      ctx.fill();
      ctx.beginPath();
      for (const { x, y } of heights) ctx.lineTo(x, y);
      ctx.strokeStyle = tint(hue, line === highest ? 1 : 0.4);
      ctx.lineWidth = line === highest ? 1.6 : 0.8;
      ctx.stroke();
    }
  }

  /** The last second of signal, one dot for each millisecond. */
  private drawDots(time: number, track: Track, color: string) {
    const { ctx, width, height } = sheet(this.dots);
    ctx.fillStyle = C.faint;
    ctx.fillRect(Math.round(width / 2), 0, 1, height);
    ctx.fillRect(0, Math.round(height / 2), width, 1);
    const end = Math.min(track.length, Math.max(0, track.at(time)));
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.6;
    const scale = Math.min(width, height) / 3.4 / track.size;
    for (let k = Math.max(0, end - 1000); k < end; k++) {
      const [i, q] = [track.signal[2 * k]! * track.sign, track.signal[2 * k + 1]! * track.sign];
      const [x, y] = [width / 2 + i * scale, height / 2 - q * scale];
      if (x > 0 && x < width && y > 0 && y < height) ctx.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
    }
    ctx.globalAlpha = 1;
  }
}

/** The best match among the cells that one point of the landscape covers. */
function strongest(grid: Float32Array, line: number, point: number, points: number) {
  const [from, to] = [point, point + 1].map((p) => Math.floor((p * GRID_COLUMNS) / points)) as [number, number];
  let best = 0;
  for (let row = line * ROWS_PER_LINE; row < Math.min(GRID_ROWS, (line + 1) * ROWS_PER_LINE); row++) {
    for (let column = from; column < to; column++) best = Math.max(best, grid[row * GRID_COLUMNS + column]!);
  }
  return best;
}

function facts(time: number, history: History, track: Track): [string, string][] {
  const rows: [string, string][] = [];
  const state = track.state(time);
  if (state) {
    rows.push(['Signal strength', `${state.strength.toFixed(0)} dB-Hz`]);
    rows.push(['Carrier offset', `${Math.round(state.carrier).toLocaleString('en')} Hz`]);
  }
  const words = track.words.filter((w) => w.end <= time);
  if (words.length > 0) {
    const good = words.filter((w) => w.data !== null).length;
    rows.push(['Words without errors', `${good} of ${words.length}`]);
  }
  if (track.orbit && time >= track.orbit.time) {
    const { clockOffset, axis, inclination } = track.orbit.value;
    const ahead = clockOffset > 0 ? 'fast' : 'slow';
    rows.push(['Its clock', `${Math.abs(clockOffset * 1e6).toFixed(1)} µs ${ahead}`]);
    rows.push(['Orbit radius', `${Math.round(axis / 1000).toLocaleString('en')} km`]);
    rows.push(['Orbit tilt', `${((inclination * 180) / Math.PI).toFixed(1)}°`]);
  }
  const story = Math.max(0, state?.story ?? 0);
  const used = history.fix(story, time)?.value.satellites.find((s) => s.prn === track.prn);
  if (used) {
    rows.push(['Distance', `${(used.range / 1000).toLocaleString('en', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} km`]);
    rows.push(['Above the horizon', `${((used.elevation * 180) / Math.PI).toFixed(0)}°`]);
  }
  return rows;
}
