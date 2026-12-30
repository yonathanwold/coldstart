import { describe, expect, it } from 'vitest';
import { CUES, SETTLED } from '../src/map/camera';
import { distance } from '../src/map/view';
import { History, last } from '../src/receiver/history';
import { log } from '../src/receiver/log';
import { stageAt, textFor } from '../src/receiver/story';
import { ROOF, add, channel, faked, fix, report, started } from './made';

const FIRST = { prn: 1, copy: 0 };

describe('history', () => {
  it('finds the latest entry at any moment', () => {
    const entries = [1, 2, 3].map((time) => ({ time }));
    expect(last(entries, 0.5)).toBeNull();
    expect(last(entries, 2)?.time).toBe(2);
    expect(last(entries, 99)?.time).toBe(3);
  });

  it('knows which satellites were found and which way up they are', () => {
    const h = started();
    expect(h.found).toEqual([1, 11]);
    expect(h.track(FIRST, 2)?.sign).toBe(-1);
    expect(h.track(FIRST, 2)?.length).toBe(100);
  });

  it('keeps a signal that comes back apart from the one that was lost', () => {
    const h = started();
    add(h, 5, [{ kind: 'lost', time: 5, ...FIRST }]);
    add(h, 9, [{ kind: 'joined', time: 9, ...FIRST }], [channel(1, { began: 8 })]);
    expect(h.tracks.filter((t) => t.prn === 1)).toHaveLength(2);
    expect(h.alive(6).map((t) => t.prn)).toEqual([11]);
    expect(h.alive(9).map((t) => t.prn)).toEqual([1, 11]);
    expect(log(h).map((e) => e.text)).toContain('Satellite 1 came back');
  });

  it('works out the time from the message until there is a position', () => {
    const h = started();
    // Read 1.2 seconds after it was sent, 2.2 seconds in.
    expect(h.secondsOfWeek(1)).toBeCloseTo(368_601);
    add(h, 25.1, [{ kind: 'fix', time: 25.1, story: 0, fix: fix(368_625.03) }]);
    expect(h.secondsOfWeek(26.1)).toBeCloseTo(368_626.03);
  });

  it('averages a position that stands still, but not one that moves', () => {
    const still = started();
    const moving = started();
    [0, 0.001, 0.002].forEach((north, i) => {
      const place = { latitude: ROOF.latitude + north };
      add(still, 20 + i, [{ kind: 'fix', time: 20 + i, story: 0, fix: fix(0, place) }]);
      add(moving, 20 + i, [{ kind: 'fix', time: 20 + i, story: 0, fix: fix(0, place, [0, 100, 0, 0]) }]);
    });
    expect(still.position(0, 22)!.latitude).toBeCloseTo(ROOF.latitude + 0.001, 6);
    expect(moving.position(0, 22)!.latitude).toBeCloseTo(ROOF.latitude + 0.002, 6);
  });
});

describe('story', () => {
  it('goes in order', () => {
    const h = started();
    add(h, 25.1, [{ kind: 'fix', time: 25.1, story: 0, fix: fix(0) }]);
    const times = [-1, 1, 3, 25.2, 25.1 + CUES.clock[0], 25.1 + CUES.region[1]];
    expect(times.map((t) => stageAt(t, h))).toEqual(['search', 'signals', 'time', 'placed', 'clock', 'zoom']);
    expect(textFor('clock', 25.1, h, null).body).toContain('2.6 milliseconds');
  });

  it('settles on where it is, and says how far off that was if it knows', () => {
    const h = started();
    for (let time = 20; time <= 20 + SETTLED; time++) {
      add(h, time, [{ kind: 'fix', time, story: 0, fix: fix(0) }], [], { ...ROOF, latitude: ROOF.latitude + 0.0001 });
    }
    expect(stageAt(20 + SETTLED, h)).toBe('settled');
    const { heading, body } = textFor('settled', 34, h, null);
    expect(heading).toBe('Found it');
    expect(body).toContain('11 meters from where this made-up receiver really was');
  });

  it('blames one of two positions, or admits that it can’t', () => {
    const h = faked();
    expect(stageAt(50, h)).toBe('fake');
    const apart = Math.round(distance(ROOF, { ...ROOF, latitude: ROOF.latitude + 0.1 }) / 1000);
    expect(textFor('fake', 50, h, null)).toMatchObject({ heading: 'Two places at once' });
    expect(textFor('fake', 50, h, null).body).toContain(`${apart} km apart. The louder set gets the blame`);
    add(h, 60.1, [{ kind: 'checked', time: 60.1, ...report({ verdict: 'fake', twins: [1, 11] }) }]);
    expect(textFor('fake', 60.1, h, null).body).toContain('can’t say which');
  });

  it('says so when there is nothing to find, or not enough', () => {
    const empty = new History();
    add(empty, 0.1, [{ kind: 'searched', found: [] }]);
    expect(stageAt(0, empty)).toBe('nothing');
    const short = started();
    short.done = true;
    expect(stageAt(2.2, short)).toBe('stuck');
    expect(textFor('stuck', 2.2, short, null).body).toContain('2 seconds long');
  });
});

it('logs what happened, once each and in order', () => {
  const entries = log(faked());
  expect(entries.map((e) => e.time)).toEqual(entries.map((e) => e.time).toSorted((a, b) => a - b));
  const texts = entries.map((e) => e.text);
  expect(texts[0]).toBe('Found satellites 1 and 11');
  expect(texts.filter((t) => t === 'Some of these signals are fake')).toHaveLength(1);
  expect(texts).toContain('Some signals agree on a second position, 11 km from the first');
});
