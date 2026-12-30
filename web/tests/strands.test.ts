import { expect, it } from 'vitest';
import { Hues } from '../src/receiver/hues';
import { sketch, strands } from '../src/receiver/strands';
import { add, channel, report, started } from './made';

/** Satellite 1 for 60 seconds, with a louder copy from 40 s that gets the blame at 45 s. */
function copied() {
  const history = started();
  for (let tenth = 23; tenth <= 600; tenth++) {
    const time = tenth / 10;
    const channels = [channel(1), channel(11)];
    if (time >= 40) channels.push(channel(1, { copy: 1, began: 40, strength: 52, story: 1 }));
    add(history, time, [{ kind: 'checked', time, ...report(time >= 45 ? { verdict: 'fake', fake: 1 } : {}) }], channels);
  }
  return history;
}

it('gives satellites colors that are easy to tell apart', () => {
  const hues = new Hues();
  const prns = [1, 11, 13, 17, 20, 23, 32];
  hues.spread(prns);
  const all = prns.map((prn) => hues.of(prn)).sort((a, b) => a - b);
  for (const [i, hue] of all.slice(1).entries()) expect(hue - all[i]!).toBeGreaterThan(30);
});

it('gives a satellite that turns up later a color of its own, and keeps it', () => {
  const hues = new Hues();
  hues.spread([1, 11, 13]);
  const late = hues.of(8);
  for (const prn of [1, 11, 13]) expect(Math.abs(hues.of(prn) - late)).toBeGreaterThan(20);
  expect(hues.of(8)).toBe(late);
});

it('marks a signal as fake only from when it was known', () => {
  const lines = strands(copied());
  expect(lines).toHaveLength(3);
  const copy = lines[2]!.points;
  expect(copy.find((p) => p.fake)!.time).toBeCloseTo(45, 0);
  expect(lines[0]!.points.some((p) => p.fake)).toBe(false);
});

it('boils a recording down to a few numbers for the list', () => {
  const [first, , copy] = sketch(copied(), 60);
  expect(first!.slice(1, 3)).toEqual([-1, 0]);
  expect(first!.slice(10, 12)).toEqual([45, 45]);
  expect(copy![1]).toBe(45);
  expect(copy!.slice(2, 42).every((strength) => strength === 0)).toBe(true);
  expect(copy!.at(-1)).toBe(52);
});
