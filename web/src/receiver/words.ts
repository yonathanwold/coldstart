/** What each word of the message holds, from IS-GPS-200. */

const CLOCK = [
  'Telemetry', 'Time of week', 'Week number', 'Reserved', 'Reserved',
  'Reserved', 'Group delay', 'Clock time', 'Clock drift', 'Clock error',
];
const ORBIT_ONE = [
  'Telemetry', 'Time of week', 'Radius shift', 'Speed shift', 'Place in orbit',
  'Latitude shift', 'Oval shape', 'Latitude shift', 'Orbit size', 'Orbit time',
];
const ORBIT_TWO = [
  'Telemetry', 'Time of week', 'Tilt shift', 'Crossing point', 'Tilt shift',
  'Tilt', 'Radius shift', 'Lowest point', 'Crossing drift', 'Tilt drift',
];
const OTHER = ['Telemetry', 'Time of week', ...Array<string>(8).fill('Other orbits')];

export function wordName(subframe: number, index: number) {
  return [CLOCK, ORBIT_ONE, ORBIT_TWO, OTHER, OTHER][subframe - 1]![index]!;
}

/** What each of the five subframes holds. */
export const SUBFRAMES = ['Clock', 'Orbit, part 1', 'Orbit, part 2', 'Other satellites', 'Other satellites'];
