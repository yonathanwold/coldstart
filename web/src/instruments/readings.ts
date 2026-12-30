/** The two instruments made of strips: the trust checks and the position. */

import { distance } from '../map/view';
import { length, pace } from '../format';
import { type History, last, speed } from '../receiver/history';
import type { Report } from '../receiver/messages';
import type { Strip } from './strips';

/** One line for each thing the receiver checks. The limits are those in guard.rs. */
const check = (name: string, note: string, value: (r: Report) => number, limit: number, least: number, say: Strip['say']): Strip => ({
  name, note, least, limit, say,
  points: ({ reports }) => reports.map(({ time, value: r }) => ({ time, value: value(r), bad: value(r) > limit })),
});

const some = (n: number) => (n === 0 ? 'None' : n === 1 ? '1 satellite' : `${n} satellites`);
const decibels = (n: number) => `${n < 0.05 ? '0' : `+${n.toFixed(1)}`} dB`;

export const TRUST: Strip[] = [
  check('Heard twice', 'There is only one of each', (r) => r.twins.length, 0, 4, some),
  check('Bent signals', 'Another one is on top', (r) => r.bent.length, 0, 4, some),
  check('Noise', 'Against the satellites', (r) => r.noise, 3, 8, decibels),
  check('Strength', 'All louder at once', (r) => Math.max(0, r.louder), 5, 8, decibels),
  check('Wobble', 'Shared by all satellites', (r) => r.wobble, 3.5, 6, (n) => `${n.toFixed(1)}°`),
  check('Jumps', 'Faster than it moves', (r) => r.leap, 75, 110, (n) => (n < 1 ? '0 meters' : length(n))),
];

const latest = (history: History, read: (fix: History['fixes'][0][number]) => number) =>
  history.fixes[0].map((f) => ({ time: f.time, value: read(f) }));

export const POSITION: Strip[] = [
  {
    name: 'Off by', note: 'From where it really was', least: 12, say: length,
    when: (history) => history.truth.length > 0,
    points: (history) => latest(history, ({ time, value }) => {
      const truth = last(history.truth, time + 0.05)?.value;
      return truth ? distance(value, truth) : 0;
    }),
  },
  {
    name: 'Height', note: 'Above the ellipsoid', least: 60, floating: true, extreme: null, say: (n) => `${Math.round(n).toLocaleString('en')} meters`,
    points: (history) => latest(history, (f) => f.value.height),
  },
  {
    name: 'Speed', note: 'Over the ground', least: 1.5, say: pace,
    points: (history) => latest(history, (f) => speed(f.value)),
  },
  {
    name: 'Satellites', note: 'Used for the position', least: 12, extreme: { name: 'Fewest', of: Math.min }, say: String,
    points: (history) => latest(history, (f) => f.value.satellites.length),
  },
  {
    name: 'Disagreement', note: 'Between those satellites', least: 6, say: (n) => `${n.toFixed(1)} meters`,
    points: (history) => latest(history, (f) => f.value.disagreement),
  },
];
