/** What happened and when, in words. */

import { capital, count, length, satellites, weekday, clock, date } from '../format';
import { distance } from '../map/view';
import type { History } from './history';
import type { Report } from './messages';

export interface Entry {
  time: number;
  text: string;
  /** A short name, for the few that matter most. */
  headline?: string;
  /** Bad news: something is off, or somebody is faking. */
  bad?: 'odd' | 'fake';
}

/** Seconds without a position before it counts as lost. */
const GAP = 1.5;
/** Things that happen to several satellites within this time are one entry. */
const TOGETHER = 1.2;

const cache = new WeakMap<History, { key: string; entries: Entry[] }>();

export function log(history: History, now = Date.now()): Entry[] {
  const key = `${history.time} ${history.done}`;
  const known = cache.get(history);
  if (known?.key === key) return known.entries;
  const entries = [...signals(history), ...facts(history, now), ...positions(history), ...verdicts(history)];
  entries.sort((a, b) => a.time - b.time);
  cache.set(history, { key, entries });
  return entries;
}

function signals(history: History): Entry[] {
  const found: { time: number; prn: number; what: 'found' | 'back' | 'twice' | 'lost' }[] = [];
  for (const [i, track] of history.tracks.entries()) {
    const before = history.tracks.slice(0, i).some((t) => t.prn === track.prn && t.copy === track.copy);
    const what = track.copy === 1 ? 'twice' : before ? 'back' : 'found';
    found.push({ time: Math.max(0, track.announced), prn: track.prn, what });
    if (Number.isFinite(track.lost) && track.copy === 0) found.push({ time: track.lost, prn: track.prn, what: 'lost' });
  }
  found.sort((a, b) => a.time - b.time);

  const entries: Entry[] = [];
  const words = {
    found: (s: string) => `Found ${s}`,
    back: (s: string) => `${capital(s)} came back`,
    twice: (s: string) => `Heard ${s} a second time`,
    lost: (s: string) => `Lost ${s}`,
  };
  const groups: { time: number; what: keyof typeof words; prns: number[] }[] = [];
  for (const { time, prn, what } of found) {
    const group = groups.findLast((g) => g.what === what);
    if (group && time - group.time < TOGETHER) group.prns.push(prn);
    else groups.push({ time, what, prns: [prn] });
  }
  for (const { time, what, prns } of groups) {
    const unique = [...new Set(prns)].sort((a, b) => a - b);
    entries.push({ time, text: words[what](satellites(unique)), bad: what === 'twice' ? 'fake' : what === 'lost' ? 'odd' : undefined });
  }
  return entries;
}

function facts(history: History, now: number): Entry[] {
  const entries: Entry[] = [];
  if (history.clock) {
    const seconds = history.secondsOfWeek(history.clock.time);
    entries.push({ time: history.clock.time, text: `Read the time: ${weekday(seconds)}, ${clock(seconds % 86_400)} by the satellites’ clocks` });
  }
  const day = history.week && history.unix(history.week.time, now);
  if (day) entries.push({ time: history.week!.time, text: `Read the date: ${date(day)}` });
  const complete = history.tracks.filter((t) => t.orbit && t.copy === 0).map((t) => t.orbit!.time).sort((a, b) => a - b);
  if (complete.length >= 4) entries.push({ time: complete[3]!, text: 'Read the orbits of four satellites, enough for a position' });
  return entries;
}

function positions(history: History): Entry[] {
  const entries: Entry[] = [];
  const [first, second] = history.fixes;
  first.forEach((fix, i) => {
    const before = first[i - 1];
    if (!before) {
      const from = capital(count(fix.value.satellites.length));
      entries.push({ time: fix.time, text: `${from} satellites agree on a position`, headline: 'Position' });
    } else if (fix.time - before.time > GAP) {
      entries.push({ time: before.time, text: 'Lost the position', bad: 'odd' });
      entries.push({ time: fix.time, text: `Position again, after ${Math.round(fix.time - before.time)} seconds`, headline: 'Position again' });
    }
  });
  const end = first.at(-1);
  if (end && history.time - end.time > GAP) entries.push({ time: end.time, text: 'Lost the position', bad: 'odd' });

  const other = second[0];
  if (other) {
    const same = history.fix(0, other.time);
    const apart = same ? `, ${length(distance(same.value, other.value))} from the first` : '';
    entries.push({ time: other.time, text: `Some signals agree on a second position${apart}`, headline: 'Second position', bad: 'fake' });
  }
  return entries;
}

function verdicts(history: History): Entry[] {
  const entries: Entry[] = [];
  let before: Report['verdict'] = 'unknown';
  let worst: Report['verdict'] = 'clear';
  for (const { time, value } of history.reports) {
    if (value.verdict === before) continue;
    if (value.verdict === 'fake') {
      const captured = value.wobble > 3.5 && value.twins.length === 0;
      const text = captured ? 'Every satellite now comes from the same transmitter' : 'Some of these signals are fake';
      entries.push({ time, text, headline: 'Fake signals', bad: 'fake' });
    } else if (value.verdict === 'jammed') {
      entries.push({ time, text: 'Noise is drowning the satellites', headline: 'Jammed', bad: 'odd' });
    } else if (value.verdict === 'odd') {
      if (before !== 'fake' && before !== 'jammed') entries.push({ time, text: `Something is off: ${reason(value)}`, bad: 'odd' });
    } else if (value.verdict === 'clear' && worst !== 'clear') {
      entries.push({ time, text: 'Nothing suspicious any more' });
    }
    worst = value.verdict === 'clear' ? 'clear' : value.verdict;
    before = value.verdict;
  }
  return entries;
}

/** What set off a warning. */
export function reason({ twins, bent, noise, louder, wobble }: Report) {
  if (twins.length > 0) return `${satellites(twins)} heard twice`;
  if (bent.length > 0) return `another signal on top of ${satellites(bent)}`;
  if (noise > 3) return `noise up by ${Math.round(noise)} decibels`;
  if (louder > 5) return `satellites suddenly ${Math.round(louder)} decibels stronger`;
  if (wobble > 3.5) return 'all satellites started to wobble together';
  return 'the position or the clock jumped';
}
