/** The satellite's own message, word by word as it was received. */

import { h, say } from '../dom';
import type { History, Track, Word } from '../receiver/history';
import type { Signal } from '../receiver/messages';
import { SUBFRAMES, wordName } from '../receiver/words';
import type { Actions, Instrument, Moment } from './instrument';
import { colorOf, naming } from './signals';

export class MessageTable implements Instrument {
  private readonly names = h('div', { class: 'names', attrs: { role: 'group', 'aria-label': 'Satellite' } });
  private readonly body = h('tbody');
  private readonly facts = h('dl', { class: 'facts' });
  private readonly empty = h('p', { class: 'empty' }, 'No words yet. The first ones take up to twelve seconds, because the receiver has to find where a message starts.');
  private readonly table = h('table', {}, this.body);
  private readonly scroll = h('div', { class: 'words' }, this.empty, this.table);
  readonly element = h('div', { class: 'fill message' }, this.names, this.scroll, this.facts);
  private key = '';
  private list = '';

  constructor(private readonly actions: Actions) {}

  draw({ time, history, selected }: Moment) {
    const tracks = history.tracks.filter((t) => t.announced <= time);
    const signals = [...new Map(tracks.map((t) => [`${t.prn}.${t.copy}`, t])).values()].sort((a, b) => a.prn - b.prn || a.copy - b.copy);
    const chosen: Signal | null = selected ?? signals.find((t) => t.words.some((w) => w.end <= time)) ?? signals[0] ?? null;
    this.choices(signals, chosen, time, history);

    const own = chosen ? tracks.filter((t) => t.prn === chosen.prn && t.copy === chosen.copy) : [];
    const words = own.flatMap((t) => t.words).filter((w) => w.end <= time);
    const arriving = own.flatMap((t) => t.words).find((w) => w.start <= time && w.end > time) ?? null;
    const key = `${chosen?.prn}.${chosen?.copy} ${words.length} ${arriving?.start}`;
    if (key === this.key) return;
    this.key = key;
    this.empty.hidden = words.length > 0;
    this.table.hidden = words.length === 0;
    this.body.replaceChildren(...frames(words, arriving).map(row));
    this.describe(own, time, words);
    this.scroll.scrollTop = this.scroll.scrollHeight;
  }

  private choices(signals: Track[], chosen: Signal | null, time: number, history: History) {
    const list = signals.map((t) => `${t.prn}.${t.copy}`).join();
    if (list !== this.list) {
      this.list = list;
      this.names.replaceChildren(
        ...signals.map(({ prn, copy }) => h('button', { type: 'button', onclick: () => this.actions.select({ prn, copy }) }, h('i', { class: 'dot' }), h('span'))),
      );
    }
    signals.forEach((track, i) => {
      const button = this.names.children[i] as HTMLElement;
      button.style.setProperty('--own', colorOf(track, time, history));
      say(button.lastElementChild!, naming(track, time, history));
      button.setAttribute('aria-pressed', String(track.prn === chosen?.prn && track.copy === chosen.copy));
    });
  }

  private describe(own: Track[], time: number, words: Word[]) {
    const orbit = own.map((t) => t.orbit).findLast((o) => o && o.time <= time)?.value;
    const good = words.filter((w) => w.data !== null).length;
    const degrees = (radians: number) => `${((radians * 180) / Math.PI).toFixed(3)}°`;
    const rows: [string, string][] = [];
    if (words.length > 0) rows.push(['Words that checked out', `${good} of ${words.length}`]);
    if (orbit) {
      rows.push(
        ['Its own health report', orbit.healthy ? 'Healthy' : 'Not healthy'],
        ['Clock error', `${(orbit.clockOffset * 1e6).toFixed(3)} µs`],
        ['Clock drift', `${(orbit.clockDrift * 86_400 * 1e9).toFixed(2)} ns a day`],
        ['Size of the orbit', `${(orbit.axis / 1000).toLocaleString('en', { maximumFractionDigits: 1 })} km`],
        ['How oval', orbit.eccentricity.toFixed(6)],
        ['Tilt to the equator', degrees(orbit.inclination)],
      );
    } else if (words.length > 0) rows.push(['Orbit', 'Not complete yet']);
    this.facts.replaceChildren(...rows.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))));
  }
}

interface Subframe {
  subframe: number;
  start: number;
  words: (Word | null)[];
}

/** Words put back into subframes of ten. */
function frames(words: Word[], arriving: Word | null): Subframe[] {
  const all: Subframe[] = [];
  for (const word of arriving ? [...words, arriving] : words) {
    const start = word.start - word.index * 0.6;
    let frame = all.at(-1);
    if (!frame || Math.abs(frame.start - start) > 1) {
      all.push((frame = { subframe: word.subframe, start, words: Array<Word | null>(10).fill(null) }));
    }
    frame.words[word.index] = word;
  }
  return all;
}

function row({ subframe, words }: Subframe) {
  const now = words.findLastIndex(Boolean);
  return h(
    'tr',
    {},
    h('th', { attrs: { scope: 'row' } }, SUBFRAMES[subframe - 1]!),
    ...words.map((word, i) => {
      const state = !word ? 'missing' : word.data === null ? 'failed' : 'read';
      const text = !word ? (i > now ? '' : 'Missed') : word.data === null ? 'Failed' : word.data.toString(16).toUpperCase().padStart(6, '0');
      return h('td', { class: state }, h('span', {}, wordName(subframe, i)), h('b', {}, text));
    }),
  );
}
