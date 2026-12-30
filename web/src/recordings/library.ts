/** The recordings people can choose from, and what became of them last time. */

import type { Known } from '../map/plot';
import { type Spot, distance } from '../map/view';
import type { History } from '../receiver/history';
import type { Job, Samples, Scenario, Verdict } from '../receiver/messages';
import { type Sketch, sketch } from '../receiver/strands';
import { unpack } from './files';
import found from './found.json';

export interface About {
  paragraphs: string[];
  sources: { text: string; url: string }[];
}

export interface Item {
  id: string;
  title: string;
  kind: 'real' | 'recreated' | 'made' | 'file';
  /** Where and when, in a few words. */
  note: string;
  /** Where to put it on the globe before anyone has listened to it. */
  place: Spot | null;
  seconds: number | null;
  job: Job;
  /** Meters across the map once it is over the position. */
  span: number;
  known: Known | null;
  about: About;
}

/** What the receiver made of a recording. */
export interface Result extends Spot {
  verdict: Verdict;
  /** Seconds without a position after the first one. */
  lost: number;
  /** Meters between the two positions, if there were two. */
  apart: number | null;
  /** Every signal's strength over time, for the list. */
  lines?: Sketch[];
}

const unpacked = new Map<string, Blob>();

/** One of the real recordings, cut short and packed down to two bits. */
const clip = (name: string): Samples => ({
  // The version of the app that is a single file carries them at its end.
  get source() {
    const packed = document.getElementById(name);
    if (!packed) return `${import.meta.env.BASE_URL}${name}`;
    if (!unpacked.has(name)) unpacked.set(name, unpack(packed.textContent));
    return unpacked.get(name)!;
  },
  format: 'packed2',
  rate: 2_048_000,
  intermediate: 0,
});

const utc = (text: string) => Date.parse(`${text}Z`) / 1000;

const RECREATED = 'The event was real. These signals are made up. Nobody published a recording of it, so the app calculates what the satellites and the culprit would have sounded like, and then the receiver works through that without being told anything.';
const ORBITS = 'The satellites follow real orbits from January 2022, moved to that date, so they aren’t exactly where they were on the day.';

const scenario = (part: Partial<Scenario> & Pick<Scenario, 'latitude' | 'longitude' | 'unix' | 'seconds'>): Scenario => ({
  height: 0, speed: 0, heading: 0, turn: 0, strength: 49, reflections: 0, seed: 1, threat: null, ...part,
});

const CLIPPED = 'These are the real samples, cut short and resampled to 2 million a second at two bits each so that they fit in a web page.';
const FGI = { text: 'Finnish Geospatial Research Institute, FGI OSNMA datasets, CC BY 4.0', url: 'https://doi.org/10.23729/9559efea-22fc-48ac-8de4-c4d1cba367be' };

export const BUILT_IN: Item[] = [
  {
    id: 'otaniemi',
    title: 'The roof with a known address',
    kind: 'real',
    note: 'Espoo, Finland, October 31, 2023',
    place: { latitude: 60.182_26, longitude: 24.828_44 },
    seconds: 60,
    job: { samples: clip('espoo.iq') },
    span: 340,
    known: {
      // Measured with a geodetic receiver.
      reference: { latitude: 60.182_26, longitude: 24.828_44, label: 'Surveyed position' },
    },
    about: {
      paragraphs: [
        'The Finnish Geospatial Research Institute recorded this from an antenna on its own roof, under a clear sky with nobody interfering. The antenna’s position was measured with a geodetic receiver, so it shows how close this one gets.',
        CLIPPED,
      ],
      sources: [FGI],
    },
  },
  {
    id: 'andoya',
    title: 'The island where GPS gets attacked',
    kind: 'real',
    note: 'Andøya, Norway, September 20, 2023',
    place: { latitude: 69.275, longitude: 15.97 },
    seconds: 75,
    job: { samples: clip('andoya.iq') },
    span: 1500,
    known: null,
    about: {
      paragraphs: [
        'Jammertest is a yearly event on a Norwegian island, where the authorities let people jam and fake GPS so that others can test their equipment. In this test a transmitter sends copies of the satellites that are in step with the real ones. It starts about 34 seconds in.',
        CLIPPED,
      ],
      sources: [FGI],
    },
  },
  {
    id: 'black-sea',
    title: 'The ships that were at an airport',
    kind: 'recreated',
    note: 'Black Sea, June 22, 2017',
    place: { latitude: 44.261_667, longitude: 37.548_333 },
    seconds: 80,
    job: {
      scenario: scenario({
        latitude: 44.261_667, longitude: 37.548_333, height: 25, unix: utc('2017-06-22T07:10:11'), seconds: 80,
        speed: 5.5, heading: 40, seed: 22,
        threat: { kind: 'spoofer', from: 46, advantage: 9, latitude: 44.5822, longitude: 38.0125, height: 30, moves: false, delay: 0, pull: null },
      }),
    },
    span: 26_000,
    known: null,
    about: {
      paragraphs: [
        'On June 22, 2017, a ship off Novorossiysk reported that its GPS had put it at Gelendzhik airport, 25 nautical miles away and well inland. More than twenty ships nearby had the same trouble. It is one of the first cases of GPS spoofing on a large scale that became public. Nobody has claimed it.',
        `${RECREATED} The ship’s position is the reported one. How loud the fake was is a guess, and so are the ship’s speed and direction.`,
        ORBITS,
      ],
      sources: [
        { text: 'US Maritime Administration, alert 2017-005A', url: 'https://www.maritime.dot.gov/msci/2017-005a-black-sea-gps-interference' },
        { text: 'The Maritime Executive, Mass GPS spoofing attack in Black Sea?', url: 'https://www.maritime-executive.com/editorials/mass-gps-spoofing-attack-in-black-sea' },
      ],
    },
  },
  {
    id: 'yacht',
    title: 'The yacht that drifted without knowing',
    kind: 'recreated',
    note: 'Off Italy, June 2013',
    place: { latitude: 38.05, longitude: 16.85 },
    seconds: 90,
    job: {
      scenario: scenario({
        latitude: 38.05, longitude: 16.85, height: 40, unix: utc('2013-06-20T12:00:13'), seconds: 90,
        speed: 6, heading: 95, seed: 65,
        threat: { kind: 'spoofer', from: 38, advantage: 4, latitude: 38.0608, longitude: 16.8512, height: 40, moves: true, delay: 0, pull: [44, 84] },
      }),
    },
    span: 3200,
    known: null,
    about: {
      paragraphs: [
        'In June 2013 a team from the University of Texas at Austin, led by Todd Humphreys, tried this on the 65-meter yacht White Rose of Drachs, with its owner’s permission. About 30 miles off Italy, on the way from Monaco to Rhodes, they started with fake signals that matched the real ones exactly, made them a little louder, and then eased them away. The crew ended up hundreds of meters off their line. No alarm went off.',
        `${RECREATED} The exact place and time weren’t published, so those are guesses, and it all happens much faster here than it did at sea.`,
        ORBITS,
      ],
      sources: [{ text: 'UT News, Spoofing a superyacht at sea', url: 'https://news.utexas.edu/2013/07/30/spoofing-a-superyacht-at-sea/' }],
    },
  },
  {
    id: 'newark',
    title: 'The truck that silenced a runway',
    kind: 'recreated',
    note: 'Newark, August 4, 2012',
    place: { latitude: 40.6885, longitude: -74.1682 },
    seconds: 100,
    job: {
      scenario: scenario({
        latitude: 40.6885, longitude: -74.1682, height: -20, unix: utc('2012-08-04T15:00:13'), seconds: 100,
        strength: 48, seed: 95,
        threat: { kind: 'jammer', closest: 56, width: 0.8, power: 32 },
      }),
    },
    span: 5200,
    known: null,
    about: {
      paragraphs: [
        'In August 2012 a satellite landing system being tested at Newark Liberty airport kept losing GPS. An FCC agent traced it to a pickup truck at the airport gate. The driver had plugged in a jammer to hide from the company’s vehicle tracking. The FCC proposed a fine of $31,875.',
        `${RECREATED} Where the airport’s antennas stood isn’t in the public record, so this one is simply beside a runway. The jammer’s strength is a guess.`,
        ORBITS,
      ],
      sources: [{ text: 'Federal Communications Commission, FCC 13-106', url: 'https://transition.fcc.gov/eb/Orders/2013/FCC-13-106A1.html' }],
    },
  },
];

// ---- What people add ----

const SAVED = 'coldstart.made';
const RESULTS = 'coldstart.results.2';

function stored<T>(key: string, otherwise: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? otherwise;
  } catch {
    return otherwise;
  }
}

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows may refuse. Everything still works until the page closes.
  }
}

interface Made {
  id: string;
  title: string;
  note: string;
  scenario: Scenario;
}

/** Recordings that were opened from a file. Browsers forget those with the page. */
const files: Item[] = [];
let made = stored<Made[]>(SAVED, []);

const madeItem = ({ id, title, note, scenario: s }: Made): Item => ({
  id, title, note,
  kind: 'made',
  place: { latitude: s.latitude, longitude: s.longitude },
  seconds: s.seconds,
  job: { scenario: s },
  span: spanFor(s),
  known: null,
  about: {
    paragraphs: ['You made this one. The app calculates what the satellites would sound like there, and the receiver works through that without being told anything.', ORBITS],
    sources: [],
  },
});

/** Enough of the ground to see where it goes. */
function spanFor({ speed: meters, seconds }: Scenario) {
  return Math.max(1500, meters * seconds * 5);
}

export function items(): Item[] {
  return [...files, ...made.map(madeItem), ...BUILT_IN];
}

export const find = (id: string) => items().find((item) => item.id === id) ?? null;

export function addFile(title: string, seconds: number | null, samples: Samples): Item {
  const item: Item = {
    id: `file-${files.length + 1}`,
    title,
    kind: 'file',
    note: 'From your computer',
    place: null,
    seconds,
    job: { samples },
    span: 1500,
    known: null,
    about: { paragraphs: ['You opened this from a file. It never leaves your computer.'], sources: [] },
  };
  files.unshift(item);
  return item;
}

/** Keeps a made-up recording, in place of the one with the same name in the address if there is one. */
export function saveMade(title: string, note: string, scenario: Scenario, id = `made-${Date.now().toString(36)}`): Item {
  const entry = { id, title, note, scenario };
  made = [entry, ...made.filter((m) => m.id !== id)];
  store(SAVED, made);
  forget(id);
  return madeItem(entry);
}

export function remove(id: string) {
  made = made.filter((m) => m.id !== id);
  const index = files.findIndex((f) => f.id === id);
  if (index >= 0) files.splice(index, 1);
  store(SAVED, made);
  forget(id);
}

// ---- What came of them ----

/** What the receiver finds in the recordings that come with the app, so that the list has it from the start. */
const FOUND = found as unknown as Record<string, Result>;

export const results = () => ({ ...FOUND, ...stored<Record<string, Result>>(RESULTS, {}) });

function forget(id: string) {
  const { [id]: _, ...rest } = stored<Record<string, Result>>(RESULTS, {});
  store(RESULTS, rest);
}

export function remember(id: string, history: History) {
  const result = conclude(history);
  // Files get their numbers from the order they were opened in, so they'd mix.
  if (result && !id.startsWith('file-')) store(RESULTS, { ...stored<Record<string, Result>>(RESULTS, {}), [id]: { ...result, lines: sketch(history) } });
}

/** The worst that the receiver found, and where it thinks it was. */
export function conclude(history: History): Result | null {
  const order: Verdict[] = ['unknown', 'clear', 'odd', 'jammed', 'fake'];
  const worst = history.reports.reduce((a, { value }) => Math.max(a, order.indexOf(value.verdict)), 0);
  // A recording with a passing oddity is still fine.
  const verdict = order[worst] === 'odd' ? 'clear' : order[worst]!;
  const end = history.report(history.time);
  const story = verdict === 'fake' && end?.fake === 0 ? 1 : 0;
  const place = history.position(story, history.time) ?? history.position(1 - story, history.time);
  if (!place) return null;
  const [first, second] = history.fixes;
  const gaps = first.map((f, i) => (i > 0 ? f.time - first[i - 1]!.time : 0)).filter((gap) => gap > 1.5);
  return {
    latitude: place.latitude,
    longitude: place.longitude,
    verdict,
    lost: gaps.reduce((a, b) => a + b, 0),
    apart: first.length > 0 && second.length > 0
      ? distance(history.position(0, history.time)!, history.position(1, history.time)!)
      : null,
  };
}

// ---- Sharing one in an address ----

export function encode(title: string, scenario: Scenario) {
  const bytes = new TextEncoder().encode(JSON.stringify([title, scenario]));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function decode(text: string): { title: string; scenario: Scenario } | null {
  try {
    const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    const [title, scenario] = JSON.parse(new TextDecoder().decode(bytes)) as [unknown, unknown];
    return typeof title === 'string' && valid(scenario) ? { title: title.slice(0, 80), scenario } : null;
  } catch {
    return null;
  }
}

/** Checks a scenario from outside, since an address can say anything. */
export function valid(value: unknown): value is Scenario {
  const s = value as Scenario;
  const number = (n: unknown, low: number, high: number) => typeof n === 'number' && n >= low && n <= high;
  const place = (p: Scenario) => number(p.latitude, -85, 85) && number(p.longitude, -180, 180) && number(p.height, -500, 20_000);
  if (typeof s !== 'object' || s === null || !place(s)) return false;
  const plain = number(s.unix, 1.2e9, 4e9) && number(s.speed, 0, 400) && number(s.heading, -360, 360) && number(s.turn, -10, 10)
    && number(s.strength, 35, 60) && number(s.reflections, 0, 1) && number(s.seed, 0, 1e9) && number(s.seconds, 10, 180);
  if (!plain) return false;
  const t = s.threat;
  if (t === null) return true;
  if (t.kind === 'jammer') return number(t.closest, 0, 180) && number(t.width, 0.01, 60) && number(t.power, 0, 50);
  return t.kind === 'spoofer' && place(t as unknown as Scenario) && number(t.from, 0, 180) && number(t.advantage, 0, 30)
    && typeof t.moves === 'boolean' && number(t.delay, 0, 1)
    && (t.pull === null || (Array.isArray(t.pull) && t.pull.length === 2 && t.pull.every((n) => number(n, 0, 180))));
}
