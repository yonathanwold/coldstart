import { expect, it } from 'vitest';
import { clock, compass, coordinates, date, elapsed, length, list, pace, satellites, short, weekday } from '../src/format';

it('names the hemisphere instead of using signs', () => {
  expect(coordinates(41.274834, 1.987699)).toBe('41.27483° N, 1.98770° E');
  expect(coordinates(-54.8019, -68.303)).toBe('54.80190° S, 68.30300° W');
});

it('writes times and dates', () => {
  expect(clock(23_028.99)).toBe('06:23:48');
  expect(weekday(4 * 86_400 + 1)).toBe('Thursday');
  expect(date(1_365_056_611_000)).toBe('Thursday, April 4, 2013');
  expect(elapsed(59.97)).toBe('0:59.9');
  expect(elapsed(61.04)).toBe('1:01.0');
  expect(elapsed(-3)).toBe('0:00.0');
  expect([58.9, 100].map(short)).toEqual(['0:58', '1:40']);
});

it('gives distances no finer than they are known', () => {
  expect([0.7, 13.98, 1512, 174_650].map(length)).toEqual(['1 meter', '14 meters', '1.5 km', '175 km']);
  expect([0.5, 6].map(pace)).toEqual(['1.8 km/h', '22 km/h']);
});

it('says which way something goes', () => {
  expect([compass(0, 1), compass(1, 1), compass(-1, 0), compass(-0.1, 1)]).toEqual(['north', 'northeast', 'west', 'north']);
});

it('lists things as people do', () => {
  expect(list([1, 11, 32])).toBe('1, 11 and 32');
  expect([satellites([5]), satellites([5, 9])]).toEqual(['satellite 5', 'satellites 5 and 9']);
});
