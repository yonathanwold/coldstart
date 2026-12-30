/** Coastlines from Natural Earth, at three levels of detail. */

import { geoOrthographic, geoPath } from 'd3-geo';
import type { MultiPolygon, Polygon, Position } from 'geojson';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import coarseUrl from 'world-atlas/land-110m.json?url';
import fineUrl from 'world-atlas/land-10m.json?url';
import middleUrl from 'world-atlas/land-50m.json?url';
import { type Extent, type Spot, type Vector, type View, direction, distance, extent, EARTH } from './view';

type Atlas = Topology<{ land: GeometryCollection }>;
type Ring = [longitude: number, latitude: number][];
type Box = [west: number, south: number, east: number, north: number];

async function load(url: string): Promise<Position[][][]> {
  const atlas = (await (await fetch(url)).json()) as Atlas;
  const land = feature(atlas, atlas.objects.land);
  return land.features.flatMap(({ geometry }) => {
    const { type, coordinates } = geometry as Polygon | MultiPolygon;
    return type === 'Polygon' ? [coordinates] : coordinates;
  });
}

/** Pixels of tinted water drawn around a coast. */
const SHALLOWS = 13;
/**
 * Maps with more detail. Each is cut to a box around the view, `reach` degrees
 * each way, and used while the view fits in it.
 */
const LEVELS = [
  { atlas: 1, reach: 2 },
  { atlas: 1, reach: 8 },
  { atlas: 0, reach: 24 },
];

interface Cut {
  center: Spot;
  coasts: (Extent & { points: Vector[] })[];
}

export class Land {
  /** One island or continent each. The first ring is the coast and any others are lakes. */
  private world: (Extent & { rings: Position[][] })[] = [];
  /** The 1:50 million and 1:10 million maps, once they have loaded. */
  private readonly atlases: ({ ring: Ring; box: Box }[] | null)[] = [null, null];
  private readonly cuts: (Cut | null)[] = LEVELS.map(() => null);

  /** Loads the coarse map, and then the others while the page carries on. */
  async load(changed: () => void) {
    const islands = await load(coarseUrl);
    this.world = islands.map((rings) => ({ rings, ...extent(rings[0]!.map(([x, y]) => direction(y!, x!))) }));
    changed();
    for (const [i, url] of [middleUrl, fineUrl].entries()) {
      const rings = (await load(url)).flat() as Ring[];
      this.atlases[i] = rings.map((ring) => ({ ring, box: bounds(ring) }));
      changed();
    }
  }

  /** The land visible in `view` as one path. */
  outline(view: View) {
    const outline = new Path2D();
    const coasts = this.closer(view);
    for (const { points } of coasts ?? []) {
      points.forEach((v, i) => {
        const p = view.project(v);
        if (i === 0) outline.moveTo(p.x, p.y);
        else outline.lineTo(p.x, p.y);
      });
      outline.closePath();
    }
    if (coasts) return outline;
    // It only ever adds to a path, so a path on its own will do for a canvas.
    const path = geoPath(globe(view), outline as unknown as CanvasRenderingContext2D);
    for (const island of this.world) {
      if (view.sees(island, SHALLOWS)) path({ type: 'Polygon', coordinates: island.rings });
    }
    return outline;
  }

  /** Coasts from the most detailed map that covers the view. */
  private closer(view: View) {
    const { camera } = view;
    const corner = (Math.hypot(view.width / 2 + Math.abs(camera.x), view.height / 2 + Math.abs(camera.y)) + SHALLOWS) / camera.scale;
    for (const [i, { atlas, reach }] of LEVELS.entries()) {
      // Leaves room to move before it has to be cut again.
      if (corner > Math.sin((reach * 0.6 * Math.PI) / 180)) continue;
      const rings = this.atlases[atlas];
      if (!rings) continue;
      let cut = this.cuts[i];
      const strayed = cut ? distance(cut.center, camera) / EARTH + corner : Infinity;
      if (!cut || strayed > (reach * 0.95 * Math.PI) / 180) {
        cut = { center: { latitude: camera.latitude, longitude: camera.longitude }, coasts: around(rings, camera, reach) };
        this.cuts[i] = cut;
      }
      return cut.coasts.filter((c) => view.sees(c, SHALLOWS));
    }
    return null;
  }
}

function globe(view: View) {
  const { latitude, longitude, scale } = view.camera;
  return geoOrthographic()
    .rotate([-longitude, -latitude])
    .scale(scale)
    .translate([view.width / 2 + view.camera.x, view.height / 2 + view.camera.y])
    .clipAngle(90)
    .precision(0.5);
}

function bounds(ring: Ring): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** The parts of some rings within `reach` degrees of a place. */
function around(rings: { ring: Ring; box: Box }[], { latitude, longitude }: Spot, reach: number): Cut['coasts'] {
  // Degrees of longitude shrink towards the poles, so it takes more of them.
  const furthest = Math.min(85, Math.abs(latitude) + reach);
  const wide = Math.min(180, reach / Math.cos((furthest * Math.PI) / 180));
  // The coastlines stop at 180 degrees, but the box may reach past it.
  const boxes = [-360, 0, 360]
    .map((turn) => longitude + turn)
    .filter((middle) => middle - wide < 180 && middle + wide > -180)
    .map((middle): Box => [middle - wide, latitude - reach, middle + wide, latitude + reach]);
  return boxes.flatMap((box) =>
    rings
      .filter(({ box: b }) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])
      .map(({ ring }) => clip(ring, box))
      .filter((cut) => cut.length > 2)
      .map((cut) => {
        const points = cut.map(([x, y]) => direction(y, x));
        return { points, ...extent(points) };
      }),
  );
}

/** Cuts a ring to a box, one edge at a time (Sutherland and Hodgman). */
export function clip(ring: Ring, [west, south, east, north]: Box) {
  const edges: [axis: 0 | 1, limit: number, keep: 1 | -1][] = [
    [0, west, 1],
    [0, east, -1],
    [1, south, 1],
    [1, north, -1],
  ];
  let points = ring;
  for (const [axis, limit, keep] of edges) {
    const inside = (p: [number, number]) => keep * (p[axis] - limit) >= 0;
    const next: Ring = [];
    points.forEach((b, i) => {
      const a = points[(i + points.length - 1) % points.length]!;
      if (inside(a) !== inside(b)) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]);
        next.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
      if (inside(b)) next.push(b);
    });
    points = next;
  }
  return points;
}
