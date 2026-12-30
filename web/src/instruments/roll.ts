/** The satellites being heard, one row each, with how far along each one is and how strong. */

import { calm } from '../canvas';
import { h, say } from '../dom';
import { capital, count } from '../format';
import type { History, Track } from '../receiver/history';
import type { Actions, Moment } from './instrument';
import { colorOf, made } from './signals';

/** Decibel-hertz at the two ends of a bar. */
const [WEAKEST, STRONGEST] = [28, 56];
/** Words in the three subframes that a position needs. */
const NEEDED = 30;

interface Row {
  prn: number;
  button: HTMLButtonElement;
  ring: HTMLElement;
  own: HTMLElement;
  copy: HTMLElement;
  value: HTMLElement;
}

export class Roll {
  private readonly heading = h('h2');
  private readonly note = h('p', { class: 'note' });
  private readonly list = h('ul', { class: 'roll' });
  readonly element = h('div', {}, this.heading, this.note, this.list);
  private rows: Row[] = [];

  constructor(private readonly actions: Actions) {}

  draw({ time, history, selected }: Moment) {
    const tracks = history.alive(time).filter((t) => t.announced <= time);
    const prns = [...new Set(tracks.map((t) => t.prn))];
    if (prns.join() !== this.rows.map((r) => r.prn).join()) this.fill(prns);

    const twice = prns.filter((prn) => tracks.filter((t) => t.prn === prn).length > 1).length;
    say(this.heading, prns.length === 0 ? 'No satellites' : `${capital(count(prns.length))} satellite${prns.length === 1 ? '' : 's'}`);
    say(this.note, summary(time, history, tracks, twice));

    for (const row of this.rows) {
      const [first, second] = [0, 1].map((copy) => tracks.find((t) => t.prn === row.prn && t.copy === copy));
      const main = first ?? second!;
      const strength = main.state(time)?.strength ?? 0;
      row.button.style.setProperty('--own', colorOf(main, time, history));
      row.ring.style.setProperty('--done', `${(progress(main, time) * 100).toFixed(1)}%`);
      // Strength is averaged over a tenth of a second, so it flickers. That is real.
      row.own.style.transform = `scaleX(${share(strength)})`;
      row.copy.hidden = !(first && second);
      if (first && second) {
        row.copy.style.setProperty('--own', colorOf(second, time, history));
        row.copy.style.transform = `scaleX(${share(second.state(time)?.strength ?? 0)})`;
      }
      const fake = [first, second].some((t) => t && made(t, time, history));
      row.button.classList.toggle('twice', Boolean(first && second));
      row.button.setAttribute('aria-pressed', String(selected?.prn === row.prn));
      say(row.value, `${strength.toFixed(0)} dB`);
      row.button.title = first && second ? 'Heard twice' : fake ? 'Fake' : '';
    }
  }

  private fill(prns: number[]) {
    const before = new Set(this.rows.map((r) => r.prn));
    this.rows = prns.map((prn) => {
      const known = this.rows.find((r) => r.prn === prn);
      if (known) return known;
      const [ring, own, copy, value] = [h('i', { class: 'ring' }), h('i'), h('i', { hidden: true }), h('span', { class: 'value' })];
      const button = h('button', { type: 'button', onclick: () => this.actions.select({ prn, copy: 0 }) }, ring, h('b', {}, `G${prn}`), h('span', { class: 'bars' }, copy, own), value);
      return { prn, button, ring, own, copy, value };
    });
    const items = this.rows.map((r) => (r.button.parentElement as HTMLLIElement | null) ?? h('li', {}, r.button));
    this.list.replaceChildren(...items);
    if (calm()) return;
    this.rows.filter((r) => !before.has(r.prn)).forEach(({ button }, i) =>
      button.animate([{ opacity: 0, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: i * 55, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }));
  }
}

const share = (strength: number) => Math.max(0.02, Math.min(1, (strength - WEAKEST) / (STRONGEST - WEAKEST)));

/** How much of its orbit a satellite has sent so far. */
function progress(track: Track, time: number) {
  if (track.orbit && track.orbit.time <= time) return 1;
  const have = new Set<number>();
  for (const w of track.words) {
    if (w.end > time) break;
    if (w.subframe <= 3 && w.data !== null) have.add(w.subframe * 10 + w.index);
  }
  return Math.min(1, have.size / NEEDED);
}

function summary(time: number, history: History, tracks: Track[], twice: number) {
  if (tracks.length === 0) return 'Nothing can be heard right now';
  if (twice > 0) return twice === new Set(tracks.map((t) => t.prn)).size ? 'Every one is heard twice' : `${capital(count(twice))} heard twice`;
  const fix = history.firstFix;
  if (fix && time >= fix.time) return history.fix(0, time) ? 'Each one heard once' : 'Not enough for a position';
  const parts = tracks.map((t) => progress(t, time));
  const done = parts.reduce((a, b) => a + b, 0) / parts.length;
  return done === 0 ? 'Waiting for their orbits' : `Reading their orbits, ${Math.floor(done * 100)}%`;
}
