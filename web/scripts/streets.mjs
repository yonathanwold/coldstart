// Downloads the streets and buildings around one of the recordings that come
// with the app from OpenStreetMap, and keeps only what the map draws.
//
//   node scripts/streets.mjs <place> [already-downloaded.json]

import { readFileSync, writeFileSync } from 'node:fs';

/** West, south, east and north. */
const PLACES = {
  otaniemi: [24.808, 60.1725, 24.848, 60.192],
  andoya: [15.935, 69.264, 16.003, 69.287],
  newark: [-74.1885, 40.6795, -74.1505, 40.7055],
  gelendzhik: [37.998, 44.565, 38.034, 44.6],
};
const [place, saved] = process.argv.slice(2);
const box = PLACES[place];
if (!box) throw new Error(`Name one of these: ${Object.keys(PLACES).join(', ')}`);
const [longitude, latitude] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];

async function download() {
  const response = await fetch(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${box}`);
  if (!response.ok) throw new Error(`OpenStreetMap answered ${response.status}: ${await response.text()}`);
  return response.json();
}

const { elements } = saved ? JSON.parse(readFileSync(saved, 'utf8')) : await download();

/** Meters across, by kind of road. */
const WIDTHS = {
  motorway: 14, trunk: 12, primary: 10, secondary: 9, tertiary: 8,
  motorway_link: 7, trunk_link: 7, primary_link: 7, secondary_link: 7, tertiary_link: 7,
  residential: 6, unclassified: 6, living_street: 5, pedestrian: 5, service: 4,
};
const GREEN = {
  leisure: ['park', 'garden', 'pitch'],
  landuse: ['grass', 'forest', 'meadow'],
  natural: ['wood', 'scrub'],
};

const nodes = new Map(elements.filter((e) => e.type === 'node').map((n) => [n.id, n]));
/** Steps of a millionth of a degree from the origin, longitude then latitude. */
const steps = (way) =>
  way.nodes
    .map((id) => nodes.get(id))
    .flatMap((n) => [Math.round((n.lon - longitude) * 1e6), Math.round((n.lat - latitude) * 1e6)]);

const meters = (tag, usual) => Number.parseFloat(tag) || usual;

const middle = (points) => [0, 1].map((axis) => {
  const along = points.filter((_, i) => i % 2 === axis);
  return Math.round((Math.min(...along) + Math.max(...along)) / 2);
});

const map = { origin: [longitude, latitude], buildings: [], runways: [], aprons: [], roads: [], paths: [], green: [], names: [] };
for (const way of elements.filter((e) => e.type === 'way' && e.tags)) {
  const { aeroway, building, highway, area } = way.tags;
  const closed = way.nodes[0] === way.nodes.at(-1);
  if (aeroway === 'runway' && !closed) map.runways.push({ width: meters(way.tags.width, 45), points: steps(way) });
  else if (aeroway === 'taxiway' && !closed) map.runways.push({ width: meters(way.tags.width, 20), points: steps(way) });
  else if (aeroway === 'apron' && closed) map.aprons.push(steps(way));
  else if (building) {
    map.buildings.push(steps(way));
    const name = way.tags.short_name ?? way.tags.name;
    // Longer ones run into their neighbors.
    if (name?.length <= 24) map.names.push({ text: name, at: middle(steps(way)) });
  } else if (highway in WIDTHS && area !== 'yes') map.roads.push({ width: WIDTHS[highway], points: steps(way) });
  else if (highway) map.paths.push(steps(way));
  else if (Object.entries(GREEN).some(([key, kinds]) => kinds.includes(way.tags[key]))) map.green.push(steps(way));
}
// Wide roads go on top.
map.roads.sort((a, b) => a.width - b.width);
map.runways.sort((a, b) => a.width - b.width);
writeFileSync(new URL(`../src/map/streets/${place}.json`, import.meta.url), JSON.stringify(map));
console.log(Object.entries(map).map(([k, v]) => `${k}: ${v.length}`).slice(1).join(', '));
