/** The first page: every recording there is, and a globe with all of them on it. */

import { C, calm, sheet, tint } from '../canvas';
import type { Ground } from '../map/ground';
import { Hand } from '../map/hand';
import { around, fix, label } from '../map/marks';
import { type Camera, type Point, type Spot, View as Projection, blend, distance, ease } from '../map/view';
import { h } from '../dom';
import { length, short } from '../format';
import type { Sketch } from '../receiver/strands';
import { type Item, type Result, items, remove, results } from '../recordings/library';
import { author } from './author';
import { openFile } from './open';
import type { View } from './view';

const KINDS: Record<Item['kind'], string> = { real: 'Real', recreated: 'Simulated', made: 'Simulated', file: 'From a file' };
/** Everything that comes with the app is on this side of the Earth. */
const START: Spot = { latitude: 34, longitude: -20 };
/** Degrees that the globe sways to either side, and seconds that it takes. */
const [SWAY, SWAYING] = [16, 60];
/** Seconds between two pictures of it while it only sways, which is slow enough for nobody to notice. */
const EASY = 1 / 32;
/** Seconds that the globe takes to get most of the way to somewhere. */
const TURN = 0.45;
/** Seconds that a set of lines takes to draw itself, and between one row and the next. */
const [DRAWING, LATER] = [1.1, 0.12];
/** Seconds that a ring around a pin takes to spread, and pixels that it gets. */
const [SPREAD, FAR] = [2.8, 26];
/** Decibels at the bottom and the top of a set of lines. */
const [LOW, HIGH] = [28, 56];

interface Row {
  item: Item;
  element: HTMLElement;
  canvas: HTMLCanvasElement;
  /** When its lines started to draw themselves. */
  since: number;
  /** Whether they have all been drawn. */
  settled: boolean;
}

export class LibraryView implements View {
  readonly title = 'Coldstart, a GPS receiver that notices fakes';
  readonly element: HTMLElement;
  private readonly canvas = h('canvas', { tabIndex: 0, attrs: { role: 'img', 'aria-label': 'A globe with a mark for every recording' } });
  private readonly list = h('ul', { class: 'logbook' });
  private readonly hand: Hand;
  private rows: Row[] = [];
  private found: Record<string, Result> = {};
  /** The one being pointed at, in the list or on the globe. */
  private pointed: string | null = null;
  /** Where to turn to, or null to sway. */
  private spot: Spot | null = null;
  private shown: Spot = START;
  private pins: { id: string; at: Point }[] = [];
  private beat = 0;
  private drawn = 0;
  private dirty = true;

  constructor(private readonly ground: Ground) {
    this.hand = new Hand(this.canvas, {
      current: () => this.camera(),
      changed: () => this.changed(),
      hover: (x, y) => {
        const pin = this.pinAt(x, y);
        this.canvas.style.cursor = pin ? 'pointer' : '';
        if (pin !== this.pointed) this.point(pin, false);
      },
      click: (_, x, y) => {
        const pin = this.pinAt(x, y);
        if (pin) location.hash = `#/listen/${pin}`;
      },
    });
    this.element = h(
      'main',
      { class: 'library' },
      this.canvas,
      h(
        'section',
        { class: 'shelf' },
        h('h1', {}, 'A GPS receiver you can look inside'),
        h('p', { class: 'lead' }, 'Give it raw radio. It finds the satellites, works out where the antenna was, and tells you if somebody was faking it.'),
        h(
          'div',
          { class: 'buttons' },
          h('button', { type: 'button', onclick: openFile }, 'Open a recording'),
          h('a', { class: 'button quiet', href: '#/make' }, 'Simulate one'),
        ),
        this.list,
        author(),
      ),
    );
    this.fill();
  }

  changed() {
    this.dirty = true;
  }

  resized() {
    for (const row of this.rows) row.settled = false;
    this.changed();
  }

  frame(step: number) {
    this.beat += step;
    this.hand.tick(step);
    for (const row of this.rows) this.lines(row);
    this.turn(step);
    if (!this.dirty && (calm() || this.beat - this.drawn < EASY)) return;
    this.dirty = false;
    this.drawn = this.beat;
    this.draw();
  }

  private fill() {
    this.found = results();
    this.rows = items().map((item, i) => {
      const canvas = h('canvas', { class: 'lines', attrs: { 'aria-hidden': 'true' } });
      return { item, canvas, element: this.row(item, canvas), since: this.beat + 0.3 + i * LATER, settled: false };
    });
    this.list.replaceChildren(...this.rows.map((r) => r.element));
    this.changed();
  }

  private row(item: Item, canvas: HTMLCanvasElement) {
    const { id } = item;
    const result = this.found[id];
    return h(
      'li',
      { data: { id }, onmouseenter: () => this.point(id, true), onmouseleave: () => this.point(null, true) },
      h(
        'a',
        { class: 'row', href: `#/listen/${id}`, onfocus: () => this.point(id, true) },
        canvas,
        h('span', { class: 'title' }, h('b', {}, item.title), h('span', {}, item.note)),
        h(
          'span',
          { class: 'end' },
          h('span', { class: `found ${result?.verdict ?? 'none'}` }, result ? finding(result) : 'Not opened yet'),
          h('span', { class: 'kind' }, item.seconds === null ? KINDS[item.kind] : `${KINDS[item.kind]}, ${short(item.seconds)}`),
        ),
      ),
      (item.kind === 'made' || item.kind === 'file') &&
        h(
          'span',
          { class: 'own' },
          item.kind === 'made' && h('a', { href: `#/make/${id}` }, 'Change'),
          h('button', { type: 'button', attrs: { 'aria-label': `Remove ${item.title}` }, onclick: () => {
            remove(id);
            this.fill();
          } }, 'Remove'),
        ),
    );
  }

  private point(id: string | null, turn: boolean) {
    this.pointed = id;
    for (const row of this.rows) {
      const own = row.item.id === id;
      row.element.classList.toggle('pointed', own);
      if (!own) continue;
      if (turn && row.settled) {
        row.since = this.beat;
        row.settled = false;
      }
      const place = this.place(row.item);
      if (turn && place) this.spot = { latitude: place.latitude * 0.7 + 8, longitude: place.longitude };
    }
    if (!id) this.spot = null;
    this.changed();
  }

  /** Where the receiver put it, or else where it claims to be from. */
  private place(item: Item): Spot | null {
    return this.found[item.id] ?? item.place;
  }

  private camera(): Camera {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (width <= 860) return { ...this.shown, scale: Math.min(width, height) * 0.45, x: 0, y: 0 };
    // Beside the list, and a little too big for the space there.
    const left = this.list.getBoundingClientRect().right;
    const free = width - left;
    return { ...this.shown, scale: Math.min(height * 0.46, free * 0.56), x: left + free * 0.53 - width / 2, y: 0 };
  }

  private turn(step: number) {
    const sway = { latitude: START.latitude, longitude: START.longitude + (calm() ? 0 : SWAY * Math.sin((this.beat / SWAYING) * 2 * Math.PI)) };
    const [from, to] = [this.shown, this.spot ?? sway].map((s) => ({ ...s, scale: 1, x: 0, y: 0 })) as [Camera, Camera];
    const { latitude, longitude } = blend(from, to, calm() ? 1 : 1 - Math.exp(-step / TURN));
    this.shown = { latitude, longitude };
    if (distance(this.shown, to) > 200_000 || (calm() && distance(from, to) > 10)) this.changed();
  }

  private pinAt(x: number, y: number) {
    const near = this.pins.map((p) => ({ id: p.id, away: Math.hypot(p.at.x - x, p.at.y - y) })).filter((p) => p.away < 18);
    return near.sort((a, b) => a.away - b.away)[0]?.id ?? null;
  }

  /** The strengths of everything in a recording, drawing themselves from left to right. */
  private lines(row: Row) {
    if (row.settled) return;
    const done = calm() ? 1 : Math.min(1, (this.beat - row.since) / DRAWING);
    if (done < 0) return;
    row.settled = done === 1;
    const { ctx, width, height } = sheet(row.canvas);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width * ease(done), height);
    ctx.clip();
    drawSketch(ctx, this.found[row.item.id]?.lines, width, height);
    ctx.restore();
  }

  private draw() {
    const { ctx, width, height } = sheet(this.canvas);
    if (width === 0) return;
    const view = new Projection(this.hand.camera ?? this.camera(), width, height);
    this.ground.draw(ctx, view, [], () => {
      this.pins = [];
      this.rows.toReversed().forEach(({ item }, i) => {
        const place = this.place(item);
        const at = place && view.place(place);
        if (!at || at.depth < 0.05) return;
        this.pins.push({ id: item.id, at });
        const trusted = this.found[item.id]?.verdict !== 'fake';
        if (!calm()) ring(ctx, at, trusted ? C.ink : C.warn, (this.beat / SPREAD + i * 0.31) % 1);
        fix(ctx, at, trusted, item.id === this.pointed ? 11 : 8);
      });
      const pin = this.pins.find((p) => p.id === this.pointed);
      const row = this.rows.find((r) => r.item.id === pin?.id);
      if (pin && row) label(ctx, view, row.item.title, pin.at, this.pins.map((p) => around(p.at, 11)), { note: row.item.note });
    });
  }
}

function ring(ctx: CanvasRenderingContext2D, { x, y }: Point, color: string, part: number) {
  ctx.globalAlpha = 0.6 * (1 - part) ** 1.5;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(x, y, 8 + (FAR - 8) * part, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawSketch(ctx: CanvasRenderingContext2D, lines: Sketch[] | undefined, width: number, height: number) {
  if (!lines) {
    ctx.strokeStyle = C.shore;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([2, 5]);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(1, height / 2);
    ctx.lineTo(width - 1, height / 2);
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  ctx.lineWidth = 1.3;
  ctx.lineJoin = 'round';
  for (const [hue, fake, ...strengths] of lines) {
    ctx.strokeStyle = tint(hue, 0.9);
    ctx.beginPath();
    let on = false;
    strengths.forEach((strength, i) => {
      const x = 1 + (i / (strengths.length - 1)) * (width - 2);
      const y = height - 1 - ((Math.max(LOW, Math.min(HIGH, strength)) - LOW) / (HIGH - LOW)) * (height - 2);
      if (strength > 0) ctx[on ? 'lineTo' : 'moveTo'](x, y);
      on = strength > 0;
      if (i !== fake) return;
      ctx.stroke();
      ctx.strokeStyle = C.warn;
      ctx.beginPath();
      if (on) ctx.moveTo(x, y);
    });
    ctx.stroke();
  }
}

/** The verdict in a few words. */
export function finding({ verdict, apart, lost }: Result) {
  if (verdict === 'fake') return apart && apart > 60 ? `Fake signals, ${length(apart)} off` : 'Fake signals';
  if (verdict === 'jammed') return lost > 0 ? `Jammed for ${Math.round(lost)} s` : 'Jammed';
  return verdict === 'clear' ? 'Nothing suspicious' : 'Too short to say';
}
