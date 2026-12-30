import { expect, test } from 'vitest';
import { Flight } from '../src/map/camera';
import { type Camera, distance } from '../src/map/view';

const baltimore: Camera = { latitude: 39.29, longitude: -76.61, scale: 1e5, x: 0, y: 0 };
const sydney: Camera = { latitude: -33.87, longitude: 151.21, scale: 2e5, x: 0, y: 0 };

test('a flight goes up, gets there, and stays', () => {
  const flight = new Flight();
  expect(flight.towards(baltimore, 0.02, 1000)).toEqual(baltimore);
  const path = Array.from({ length: 200 }, () => flight.towards(sydney, 0.02, 1000));
  const scales = path.map(({ scale }) => scale);
  expect(Math.min(...scales)).toBeLessThan(2000);
  const left = path.map((camera) => distance(camera, sydney));
  for (let i = 1; i < left.length; i++) expect(left[i]).toBeLessThanOrEqual(left[i - 1]! + 1);
  // Nothing moves faster than about a tenth of the map from one picture to the next.
  for (let i = 1; i < path.length; i++) expect((distance(path[i]!, path[i - 1]!) / 6_371_000) * path[i]!.scale).toBeLessThan(150);
  expect(path.at(-1)).toEqual(sydney);
  expect(flight.moving).toBe(false);
});

test('a flight that only zooms keeps its place', () => {
  const flight = new Flight();
  flight.towards(baltimore, 0.02, 1000);
  const closer = { ...baltimore, scale: 4e5 };
  const halfway = flight.towards(closer, 0.35, 1000);
  expect(halfway.latitude).toBeCloseTo(baltimore.latitude);
  expect(halfway.scale).toBeGreaterThan(baltimore.scale);
  expect(halfway.scale).toBeLessThan(closer.scale);
});
