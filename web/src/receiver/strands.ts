/** Every signal's strength over the whole recording, ready to draw as lines. */

import type { History, Track } from './history';

/** Readings averaged into each point of a line. */
const GROUP = 5;

export interface Strand {
  hue: number;
  points: {
    time: number;
    strength: number;
    /** Whether the receiver took it for a fake at that time. */
    fake: boolean;
  }[];
}

/** Fakes come last, so that they lie on top. */
export function strands(history: History): Strand[] {
  return [...history.tracks]
    .sort((a, b) => a.copy - b.copy || a.prn - b.prn)
    .map((track) => ({ hue: history.hues.of(track.prn), points: points(track, history) }));
}

function points(track: Track, history: History) {
  const all: Strand['points'] = [];
  let report = 0;
  for (let i = 0; i < track.states.length; i += GROUP) {
    const some = track.states.slice(i, i + GROUP);
    const { time, story } = some[some.length >> 1]!;
    if (time < track.announced) continue;
    while (history.reports[report + 1] && history.reports[report + 1]!.time <= time) report++;
    const told = history.reports[report]?.value;
    all.push({
      time,
      strength: some.reduce((sum, s) => sum + s.strength, 0) / some.length,
      fake: told?.verdict === 'fake' && told.fake !== null && told.fake === story,
    });
  }
  return all;
}

/** A strand boiled down for a small picture: its hue, the step from which it's known to be a fake or -1, and a reading or 0 for each step. */
export type Sketch = [hue: number, fake: number, ...strengths: number[]];

export function sketch(history: History, steps = 48): Sketch[] {
  return strands(history).flatMap(({ hue, points }) => {
    if (points.length < 4) return [];
    const line = Array.from({ length: steps }, (_, i) => {
      const [from, to] = [i, i + 1].map((n) => (n * history.time) / steps) as [number, number];
      const some = points.filter((p) => p.time >= from && p.time < to);
      return some.length === 0 ? 0 : Math.round(some.reduce((sum, p) => sum + p.strength, 0) / some.length);
    });
    const fake = points.at(-1)!.fake ? points.find((p) => p.fake)!.time : null;
    return [[Math.round(hue), fake === null ? -1 : Math.floor((fake * steps) / history.time), ...line] as Sketch];
  });
}
