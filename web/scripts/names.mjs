// Turns Natural Earth's towns and seas into the two short lists that the map
// takes its names from.
//
//   node scripts/names.mjs [folder with the two files already downloaded]

import { readFileSync, writeFileSync } from 'node:fs';

const FROM = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/';
const folder = process.argv[2];

async function features(name) {
  const file = `${name}.geojson`;
  const text = folder ? readFileSync(`${folder}/${file}`, 'utf8') : await (await fetch(FROM + file)).text();
  return JSON.parse(text).features;
}

const save = (name, rows) => {
  writeFileSync(new URL(`../src/map/names/${name}.json`, import.meta.url), JSON.stringify(rows));
  console.log(`${rows.length} ${name}`);
};

// ---- Towns, the most important first ----

const COUNTRIES = {
  'United States of America': 'United States',
  'Necw Zealand': 'New Zealand',
  eSwatini: 'Eswatini',
  'Hong Kong S.A.R.': 'Hong Kong',
  'Macau S.A.R': 'Macau',
};
// Natural Earth goes by who is in control. This goes by whose land it is.
const crimea = ([longitude, latitude]) => longitude > 32.4 && longitude < 36.65 && latitude > 44.3 && latitude < 46.1;

const towns = (await features('ne_10m_populated_places_simple'))
  .map(({ properties: p, geometry }) => ({
    name: p.name,
    country: crimea(geometry.coordinates) ? 'Ukraine' : (COUNTRIES[p.adm0name] ?? p.adm0name),
    at: geometry.coordinates,
    rank: p.scalerank,
    people: p.pop_max,
  }))
  .filter((t) => t.rank <= 8)
  .sort((a, b) => a.rank - b.rank || b.people - a.people || a.name.localeCompare(b.name));
save('towns', towns.map((t) => [t.name, t.country, +t.at[1].toFixed(3), +t.at[0].toFixed(3), t.rank]));

// ---- Seas, each at the point furthest from its shores, with a rough outline ----

const GRID = 24;

const inside = (x, y, rings) =>
  rings.flat(0).reduce(
    (odd, ring) =>
      ring.reduce((o, [x1, y1], i) => {
        const [x0, y0] = ring[(i + ring.length - 1) % ring.length];
        return y0 > y !== y1 > y && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0 ? !o : o;
      }, odd),
    false,
  );
const area = (ring) =>
  Math.abs(ring.reduce((sum, [x1, y1], i) => {
    const [x0, y0] = ring[(i + ring.length - 1) % ring.length];
    return sum + x0 * y1 - x1 * y0;
  }, 0));

/** Drops the points of a line that are within `slack` of what is left (Douglas and Peucker). */
const simpler = (points, slack) => {
  if (points.length < 3) return points;
  const [[x0, y0], [x1, y1]] = [points[0], points.at(-1)];
  const long = Math.hypot(x1 - x0, y1 - y0);
  const off = ([x, y]) => (long ? Math.abs((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) / long : Math.hypot(x - x0, y - y0));
  const furthest = points.reduce((best, p, i) => (off(p) > off(points[best]) ? i : best), 0);
  if (off(points[furthest]) <= slack) return [points[0], points.at(-1)];
  return [...simpler(points.slice(0, furthest + 1), slack), ...simpler(points.slice(furthest), slack).slice(1)];
};

const seas = (await features('ne_10m_geography_marine_polys'))
  .filter(({ properties: p }) => (p.name_en || p.name) && p.scalerank <= 7)
  .flatMap(({ properties: p, geometry }) => {
    const parts = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const largest = parts.reduce((a, b) => (area(b[0]) > area(a[0]) ? b : a));
    // A few hundred points are plenty for finding the middle.
    const step = Math.max(1, Math.floor(largest[0].length / 400));
    const rings = largest.map((ring) => ring.filter((_, i) => i % step === 0));
    const [xs, ys] = [0, 1].map((axis) => largest[0].map((point) => point[axis]));
    const [west, east, south, north] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    let best = null;
    for (let i = 1; i < GRID; i++) {
      for (let j = 1; j < GRID; j++) {
        const [x, y] = [west + ((east - west) * i) / GRID, south + ((north - south) * j) / GRID];
        if (!inside(x, y, rings)) continue;
        const room = Math.min(...rings.flat().map(([a, b]) => Math.hypot(a - x, b - y)));
        if (!best || room > best.room) best = { x, y, room };
      }
    }
    const name = (p.name_en || p.name).replace(/\b([A-Z])([A-Z]+)\b/g, (_, a, b) => a + b.toLowerCase());
    if (!best) return [];
    const outline = simpler(largest[0], Math.max(0.05, best.room / 12)).slice(1);
    return [{ name, ...best, rank: p.scalerank, outline: outline.flat().map((n) => +n.toFixed(1)) }];
  })
  .sort((a, b) => a.rank - b.rank || b.room - a.room);
save('seas', seas.map((s) => [s.name, +s.y.toFixed(2), +s.x.toFixed(2), +s.room.toFixed(2), s.outline]));
