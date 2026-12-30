import { describe, expect, it, vi } from 'vitest';
import { SETTLED, cameraAt, framing } from '../src/map/camera';
import { clip } from '../src/map/land';
import { Names, holds } from '../src/map/names';
import { round } from '../src/map/scale';
import { EARTH, View, blend, direction, distance, extent } from '../src/map/view';
import { ROOF, fix, faked } from './made';

const barcelona = { latitude: 41.387, longitude: 2.17 };

describe('view', () => {
  const view = new View({ ...barcelona, scale: 1000, x: 10, y: -5 }, 400, 300);

  it('puts the place it looks at in the middle, with north up', () => {
    const middle = view.place(barcelona);
    expect(middle.x).toBeCloseTo(210);
    expect(middle.y).toBeCloseTo(145);
    expect(view.place({ latitude: 42, longitude: 2.17 }).y).toBeLessThan(middle.y);
    expect(view.place({ latitude: 41.387, longitude: 3 }).x).toBeGreaterThan(middle.x);
    expect(view.place({ latitude: -41.387, longitude: -177.83 }).depth).toBeCloseTo(-1);
  });

  it('finds the place under a pixel', () => {
    const { x, y } = view.place({ latitude: 45, longitude: 7 });
    const under = view.under(x, y)!;
    expect(under.latitude).toBeCloseTo(45);
    expect(under.longitude).toBeCloseTo(7);
    expect(view.under(4000, 0)).toBeNull();
  });

  it('knows what is out of view', () => {
    const close = new View({ ...barcelona, scale: 50_000, x: 0, y: 0 }, 400, 300);
    const around = (latitude: number, longitude: number) =>
      extent([direction(latitude - 0.1, longitude), direction(latitude + 0.1, longitude)]);
    expect(close.sees(around(41.4, 2.2))).toBe(true);
    // Half off the top edge, then well past it, then right behind the Earth.
    expect(close.sees(around(41.387 + 0.18, 2.17))).toBe(true);
    expect(close.sees(around(42.5, 2.17))).toBe(false);
    expect(close.sees(around(-41.387, -177.83))).toBe(false);
  });

  it('measures along the ground', () => {
    expect(distance({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 })).toBeCloseTo((EARTH * Math.PI) / 180, 0);
    expect(distance(barcelona, barcelona)).toBe(0);
  });

  it('turns the short way across the date line', () => {
    const at = (longitude: number) => ({ latitude: 0, longitude, scale: 100, x: 0, y: 0 });
    expect(blend(at(170), at(-170), 0.5).longitude).toBe(180);
  });
});

it('cuts coastlines to a box', () => {
  const square: [number, number][] = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
  const cut = clip(square, [0, 0, 5, 20]);
  expect(Math.min(...cut.map((p) => p[0]))).toBe(0);
  expect(Math.max(...cut.map((p) => p[0]))).toBe(5);
  expect(Math.max(...cut.map((p) => p[1]))).toBe(10);
  expect(clip(square, [20, 20, 30, 30])).toEqual([]);
});

describe('camera', () => {
  const frame = { span: 340, width: 800, height: 400, x: 0, y: 0 };

  it('ends up over the position', () => {
    const end = cameraAt(25 + SETTLED, { time: 25, value: fix(0) }, frame);
    expect(end.latitude).toBeCloseTo(ROOF.latitude);
    expect((800 / end.scale) * EARTH).toBeCloseTo(340);
  });

  it('keeps both positions in view once there are two', () => {
    const history = faked();
    expect(framing(35, history, frame)!.latitude).toBeCloseTo(ROOF.latitude);
    const both = framing(50, history, frame)!;
    expect(both.latitude).toBeCloseTo(ROOF.latitude + 0.05);
    const view = new View(both, frame.width, frame.height);
    for (const latitude of [ROOF.latitude, ROOF.latitude + 0.1]) {
      const { y } = view.place({ latitude, longitude: ROOF.longitude });
      expect(y).toBeGreaterThan(60);
      expect(y).toBeLessThan(340);
    }
  });
});

describe('names', () => {
  it('finds towns by the start of their name first, and without accents', async () => {
    const names = new Names();
    const changed = vi.fn();
    await names.load(changed);
    expect(changed).toHaveBeenCalled();
    expect(names.search('new york')[0]).toMatchObject({ name: 'New York', country: 'United States' });
    expect(names.search('SAO PAULO')[0]!.name).toBe('São Paulo');
    expect(names.search('sevas')[0]).toMatchObject({ country: 'Ukraine' });
    expect(names.search('  ')).toEqual([]);
  });

  it('tells whether a place is in a stretch of water', () => {
    const square = [0, 0, 10, 0, 10, 10, 0, 10];
    expect(holds(square, { latitude: 5, longitude: 5 })).toBe(true);
    expect(holds(square, { latitude: 5, longitude: 12 })).toBe(false);
  });
});

it('measures distances with round numbers', () => {
  expect([7, 130, 1999, 21_000].map(round)).toEqual([5, 100, 1000, 20_000]);
});
