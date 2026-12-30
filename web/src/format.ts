/** Numbers as people read them. */

/** Five decimal places are about a meter. */
export function coordinates(latitude: number, longitude: number) {
  const part = (value: number, positive: string, negative: string) =>
    `${Math.abs(value).toFixed(5)}° ${value < 0 ? negative : positive}`;
  return `${part(latitude, 'N', 'S')}, ${part(longitude, 'E', 'W')}`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const two = (n: number) => String(n).padStart(2, '0');

/** Time of day from seconds since midnight. */
export function clock(seconds: number) {
  const s = Math.floor(seconds);
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

export function weekday(secondsOfWeek: number) {
  return WEEKDAYS[Math.floor(secondsOfWeek / 86_400) % 7]!;
}

export function date(milliseconds: number) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(milliseconds);
}

/** Minutes and seconds into the recording. */
export function elapsed(seconds: number) {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${(Math.floor(s * 10) / 10 % 60).toFixed(1).padStart(4, '0')}`;
}

/** The same without the fractions, where they would only flicker. */
export function short(seconds: number) {
  const s = Math.floor(Math.max(0, seconds));
  return `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** A distance in meters or kilometers, no finer than it is known. */
export function length(meters: number) {
  if (meters >= 10_000) return `${Math.round(meters / 1000).toLocaleString('en')} km`;
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  const n = Math.round(meters);
  return n === 1 ? '1 meter' : `${n} meters`;
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

export function count(n: number) {
  return NUMBERS[n] ?? String(n);
}

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function list(items: (string | number)[]) {
  return new Intl.ListFormat('en-GB').format(items.map(String));
}

/** A speed over the ground, from meters a second. */
export function pace(metersPerSecond: number) {
  const kilometers = metersPerSecond * 3.6;
  return `${kilometers < 10 ? kilometers.toFixed(1) : Math.round(kilometers)} km/h`;
}

const WINDS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

/** The compass direction of something going so far east and north. */
export function compass(east: number, north: number) {
  const eighths = Math.round((Math.atan2(east, north) / (2 * Math.PI)) * 8);
  return WINDS[(eighths + 8) % 8]!;
}

/** "satellite 5" or "satellites 5, 9 and 12". */
export function satellites(prns: number[]) {
  return `${prns.length === 1 ? 'satellite' : 'satellites'} ${list(prns)}`;
}
