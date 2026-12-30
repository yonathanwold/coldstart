/** Setting up a made-up recording: where, when, how it moves, and who is spoiling it. */

import { C, font, sheet, veil } from '../canvas';
import type { Ground } from '../map/ground';
import { Flight } from '../map/camera';
import { Hand } from '../map/hand';
import { drawBeams, drawLights } from '../map/lights';
import { around, fix, label } from '../map/marks';
import type { Patch } from '../map/names';
import type { Lights } from '../map/plot';
import { type Camera, EARTH, type Spot, View as Projection, distance, spot, travel } from '../map/view';
import { h, icon, say } from '../dom';
import { compass, coordinates, length } from '../format';
import { dome, dot, onDome } from '../instruments/sky';
import { Hues } from '../receiver/hues';
import type { Scenario, Threat } from '../receiver/messages';
import { type Item, saveMade } from '../recordings/library';
import { satellites_above } from '../wasm/coldstart_web.js';
import type { View } from './view';

type Trouble = 'none' | 'jammer' | 'fake' | 'takeover';

/** Meters a second, and meters above the ground. */
const MOVING = {
  still: { name: 'Standing still', speed: 0, height: 10 },
  walking: { name: 'Walking', speed: 1.4, height: 2 },
  driving: { name: 'Driving', speed: 14, height: 2 },
  sailing: { name: 'Sailing', speed: 6, height: 20 },
  flying: { name: 'Flying', speed: 230, height: 10_500 },
} as const;
type Movement = keyof typeof MOVING;

/** How large the echoes off everything around are. */
const SURROUNDINGS: [number, string][] = [[0.05, 'Open sky'], [0.2, 'Houses and trees'], [0.45, 'Tall buildings']];
const TROUBLES: [Trouble, string, string][] = [
  ['none', 'Nothing', 'An ordinary recording.'],
  ['jammer', 'A jammer goes past', 'Noise that drowns the satellites for a while. It looks like losing signal in a tunnel.'],
  ['fake', 'A fake position', 'Louder signals for somewhere else. Drag the red mark to choose where.'],
  ['takeover', 'A quiet takeover', 'Fake signals that match the real ones at first, then ease away towards the red mark. The hard one to notice.'],
];
/** A quiet takeover that has to go further than this isn't quiet. */
const FURTHEST = 3000;
/** The receiver's sums take the date from ten bits, so it has to be one it can work out. */
const EARLIEST = '2008-01-01T00:00';

interface Form {
  title: string;
  place: Spot;
  /** Unix seconds, to the minute. */
  minute: number;
  movement: Movement;
  heading: number;
  reflections: number;
  seconds: number;
  trouble: Trouble;
  /** When the trouble starts, or is worst. */
  at: number;
  /** Decibels. */
  loud: number;
  /** Seconds a jammer is near, or a takeover takes. */
  lasts: number;
  fake: Spot;
  seed: number;
}

const FRESH = (): Form => ({
  title: '',
  place: { latitude: 40.758, longitude: -73.9855 },
  minute: Math.floor(Date.now() / 60_000) * 60 - 3600,
  movement: 'still',
  heading: 45,
  reflections: 0.05,
  seconds: 80,
  trouble: 'fake',
  at: 40,
  loud: 8,
  lasts: 30,
  fake: { latitude: 40.6413, longitude: -73.7781 },
  seed: Math.floor(Math.random() * 1e6),
});

export class MakeView implements View {
  readonly title = 'Simulate - Coldstart';
  readonly element: HTMLElement;
  private readonly form: Form;
  private readonly map = h('canvas', { class: 'map', tabIndex: 0, attrs: { role: 'application', 'aria-label': 'Map. Click to choose the place. Arrow keys move it, plus and minus zoom.' } });
  private readonly lights = h('canvas', { class: 'lights', attrs: { 'aria-hidden': 'true' } });
  private readonly sky = h('canvas', { attrs: { role: 'img', 'aria-label': 'The satellites that will be up' } });
  private readonly plan = h('canvas', { attrs: { role: 'img', 'aria-label': 'What happens when' } });
  private readonly where = h('p', { class: 'where' });
  private readonly up = h('p', { class: 'note' });
  private readonly panel: HTMLElement;
  /** What lies on top of the map. */
  private readonly over: HTMLElement[];
  private readonly hand: Hand;
  /** Where the map settles, until something else changes that. */
  private camera: Camera | null = null;
  private readonly flight = new Flight();
  private shown: Camera | null = null;
  private drawn: Camera | null = null;
  /** Fields that only some choices need, and when. */
  private readonly optional: [HTMLElement, () => boolean][] = [];
  private readonly readouts: [HTMLElement, () => string][] = [];
  /** The satellites that will be high enough to hear, and their colors. */
  private usable: { prn: number; azimuth: number; elevation: number }[] = [];
  private readonly hues = new Hues();
  private moving: Lights = { beams: [], bright: 1, alpha: 1, link: null, pings: [] };
  private beat = 0;
  private dirty = true;

  constructor(private readonly ground: Ground, private readonly from: Item | null) {
    this.form = from && 'scenario' in from.job ? unpack(from.title, from.job.scenario) : FRESH();
    this.hand = new Hand(this.map, {
      current: () => this.shown ?? this.view(),
      changed: () => this.changed(),
      click: (at) => this.move('place', at),
      hold: (x, y) => {
        const which = this.markAt(x, y);
        return which && ((at) => this.move(which, at));
      },
      hover: (x, y) => (this.map.style.cursor = this.markAt(x, y) ? 'grab' : ''),
    });
    this.panel = h('section', { class: 'left panel' }, this.controls());
    this.over = [
      this.panel,
      h('section', { class: 'right panel' }, h('h2', {}, 'The sky there'), this.sky, this.up),
      h('section', { class: 'foot panel' }, this.plan),
    ];
    this.element = h(
      'main',
      { class: 'make' },
      this.map,
      this.lights,
      h(
        'div',
        { class: 'tools' },
        h('button', { type: 'button', attrs: { 'aria-label': 'Zoom in' }, onclick: () => this.zoom(2) }, icon('M9 4h2v5h5v2h-5v5H9v-5H4V9h5z')),
        h('button', { type: 'button', attrs: { 'aria-label': 'Zoom out' }, onclick: () => this.zoom(0.5) }, icon('M4 9h12v2H4z')),
      ),
      ...this.over,
    );
    this.sync();
  }

  changed() {
    this.dirty = true;
  }

  resized() {
    this.camera = null;
    this.changed();
  }

  frame(step: number) {
    this.beat += step;
    this.hand.tick(step);
    drawLights(this.lights, this.moving, this.beat);
    if (this.map.clientWidth > 0) this.shown = this.flight.towards(this.view(), step, this.map.clientWidth);
    if (!this.dirty && !this.flight.moving && this.shown === this.drawn) return;
    this.drawn = this.shown;
    this.dirty = false;
    this.draw();
  }

  // ---- The form ----

  private controls() {
    const { form } = this;
    const title = h('input', { type: 'text', value: form.title, maxLength: 80, placeholder: 'My recording', oninput: () => (form.title = title.value) });
    const when = h('input', {
      type: 'datetime-local', value: minutes(form.minute), min: EARLIEST, max: minutes(Date.now() / 1000), required: true,
      oninput: () => {
        const typed = Date.parse(`${when.value}Z`) / 1000;
        if (Number.isFinite(typed)) form.minute = typed;
        this.sync();
      },
    });
    const field = (name: string, ...inside: (Node | string)[]) => h('div', { class: 'field' }, h('span', { class: 'label' }, name), ...inside);
    const troubled = () => form.trouble !== 'none';
    return h(
      'form',
      { class: 'controls', onsubmit: (e: SubmitEvent) => {
        e.preventDefault();
        this.save();
      } },
      h(
        'div',
        { class: 'fields' },
        h('h1', {}, this.from ? 'Change a recording' : 'Simulate a recording'),
        h('p', { class: 'lead' }, 'Choose a place and a time, and the app works out what an antenna there would have heard. Then see if the receiver can tell what you did.'),
        field('Place', this.search(), this.where),
        field('Trouble', this.choices('trouble', TROUBLES.map(([value, name]) => [value, name])), this.live(() => TROUBLES.find((t) => t[0] === form.trouble)![2])),
        this.only(this.slider('Starts at', 'at', 0, 120, 1, (n) => `${n} s`), () => troubled() && form.trouble !== 'jammer'),
        this.only(this.slider('Closest at', 'at', 0, 120, 1, (n) => `${n} s`), () => form.trouble === 'jammer'),
        this.only(this.slider('Loudness', 'loud', 2, 34, 1, (n) => `+${n} dB`), troubled),
        this.only(this.slider('Time to pull away', 'lasts', 15, 80, 1, (n) => `${n} s`), () => form.trouble === 'takeover'),
        this.only(this.slider('Lasts for', 'lasts', 4, 60, 1, (n) => `${n} s`), () => form.trouble === 'jammer'),
        field('Moving', this.choices('movement', Object.entries(MOVING).map(([value, { name }]) => [value as Movement, name]))),
        this.only(this.slider('Direction', 'heading', 0, 345, 15, (n) => capitalised(compass(Math.sin(radians(n)), Math.cos(radians(n))))), () => form.movement !== 'still'),
        field('Surroundings', this.choices('reflections', SURROUNDINGS)),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Date and time, UTC'), when),
        this.slider('Length', 'seconds', 40, 150, 5, (n) => `${n} s`),
        h('label', { class: 'field' }, h('span', { class: 'label' }, 'Name'), title),
      ),
      h('div', { class: 'buttons' }, h('button', { type: 'submit' }, 'Listen to it')),
    );
  }

  private only(element: HTMLElement, when: () => boolean) {
    this.optional.push([element, when]);
    return element;
  }

  /** Text that follows the form. */
  private live(text: () => string) {
    const element = h('p', { class: 'note' });
    this.readouts.push([element, text]);
    return element;
  }

  private slider(name: string, key: 'heading' | 'at' | 'loud' | 'lasts' | 'seconds', min: number, max: number, step: number, text: (n: number) => string) {
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), attrs: { 'aria-label': name }, oninput: () => {
      this.form[key] = Number(input.value);
      this.sync();
    } });
    const output = h('output');
    this.readouts.push([output, () => {
      if (Number(input.value) !== this.form[key]) input.value = String(this.form[key]);
      return text(Number(input.value));
    }]);
    return h('div', { class: 'field slider' }, h('span', { class: 'label' }, name), input, output);
  }

  private choices<K extends 'movement' | 'reflections' | 'trouble'>(key: K, options: [Form[K], string][]) {
    return h(
      'div',
      { class: 'choices', attrs: { role: 'radiogroup' } },
      ...options.map(([value, text]) => {
        const input = h('input', { type: 'radio', name: key, checked: this.form[key] === value, onchange: () => {
          this.form[key] = value;
          if (key === 'trouble') {
            this.suit();
            this.frameAgain();
          }
          this.sync();
        } });
        return h('label', {}, input, h('span', {}, text));
      }),
    );
  }

  /** Starts each kind of trouble off with settings that suit it. */
  private suit() {
    const { form } = this;
    if (form.trouble === 'jammer') Object.assign(form, { at: 50, loud: 30, lasts: 24 });
    if (form.trouble === 'fake') Object.assign(form, { at: 40, loud: 8, fake: offset(form.place, 2, 25_000) });
    if (form.trouble === 'takeover') Object.assign(form, { at: 36, loud: 4, lasts: 40, seconds: Math.max(90, form.seconds), fake: offset(form.place, 1, 1400) });
  }

  private search() {
    const input: HTMLInputElement = h('input', { type: 'text', placeholder: 'Search for a town, or click the map', attrs: { role: 'combobox', 'aria-expanded': 'false', 'aria-label': 'Search for a town', autocomplete: 'off' } });
    const list = h('ul', { hidden: true });
    let chosen = 0;
    const pick = (index: number) => {
      const town = this.ground.names.search(input.value)[index];
      if (!town) return;
      const { latitude, longitude, name } = town;
      input.value = name;
      list.hidden = true;
      this.move('place', { latitude, longitude });
      this.frameAgain();
    };
    const show = () => {
      const towns = this.ground.names.search(input.value);
      list.hidden = towns.length === 0;
      input.setAttribute('aria-expanded', String(!list.hidden));
      list.replaceChildren(
        ...towns.map(({ name, country }, i) =>
          h('li', { class: i === chosen ? 'chosen' : '', onpointerdown: (e: PointerEvent) => {
            e.preventDefault();
            pick(i);
          } }, h('b', {}, name), ` ${country}`),
        ),
      );
    };
    input.oninput = () => {
      chosen = 0;
      show();
    };
    input.onblur = () => (list.hidden = true);
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        chosen = Math.max(0, Math.min(list.childElementCount - 1, chosen + (e.key === 'ArrowDown' ? 1 : -1)));
        show();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!list.hidden) pick(chosen);
      } else if (e.key === 'Escape') list.hidden = true;
    };
    return h('div', { class: 'towns' }, input, list);
  }

  private sync() {
    const { form } = this;
    form.at = Math.min(form.at, form.seconds - 5);
    for (const [element, when] of this.optional) element.hidden = !when();
    for (const [element, text] of this.readouts) say(element, text());
    say(this.where, coordinates(form.place.latitude, form.place.longitude));
    this.changed();
  }

  private save() {
    const { form } = this;
    const place = nearest(this.ground.names.towns, form.place);
    const kind = { none: 'Nothing wrong', jammer: 'A jammer', fake: 'A fake position', takeover: 'A quiet takeover' }[form.trouble];
    const title = form.title.trim() || `${kind}${place ? ` near ${place}` : ''}`;
    const day = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(form.minute * 1000);
    // The name it gets by itself already says where.
    const note = !place ? `At sea, ${day}` : form.title.trim() ? `Near ${place}, ${day}` : day;
    const item = saveMade(title, note, pack(form), this.from?.kind === 'made' ? this.from.id : undefined);
    location.hash = `#/listen/${item.id}`;
  }

  // ---- The map ----

  private get faking() {
    return this.form.trouble === 'fake' || this.form.trouble === 'takeover';
  }

  private move(which: 'place' | 'fake', at: Spot) {
    const { form } = this;
    if (which === 'place') {
      // The fake keeps its distance, so that moving far away still makes sense.
      form.fake = {
        latitude: Math.max(-80, Math.min(80, form.fake.latitude + at.latitude - form.place.latitude)),
        longitude: form.fake.longitude + at.longitude - form.place.longitude,
      };
      form.place = { latitude: Math.max(-80, Math.min(80, at.latitude)), longitude: at.longitude };
    } else {
      const away = distance(form.place, at);
      const far = form.trouble === 'takeover' ? FURTHEST : Infinity;
      form.fake = away <= far ? at : along(form.place, at, far);
    }
    this.sync();
  }

  /** Flies to where both marks can be seen. */
  private frameAgain() {
    // From where it is now, also if that is where somebody dragged it.
    if (this.hand.camera) this.flight.take(this.hand.camera);
    this.hand.release();
    this.camera = null;
  }

  private view(): Camera {
    if (this.camera) return this.camera;
    const { clientWidth: width, clientHeight: height } = this.map;
    const { place, fake } = this.form;
    const span = this.faking ? Math.max(3 * distance(place, fake), 2500) : 60_000;
    const middle = this.faking ? { latitude: (place.latitude + fake.latitude) / 2, longitude: (place.longitude + fake.longitude) / 2 } : place;
    const x = this.beside;
    return (this.camera = { ...middle, scale: (Math.min(width - 2 * x, 1.3 * height) / span) * EARTH, x, y: 0 });
  }

  /** How far right of the middle the free part of the map has its own middle. */
  private get beside() {
    return getComputedStyle(this.panel).position === 'absolute' ? (this.panel.offsetLeft + this.panel.offsetWidth) / 2 : 0;
  }

  private zoom(factor: number) {
    this.hand.zoom(factor, this.map.clientWidth / 2 + this.beside, this.map.clientHeight / 2);
  }

  private markAt(x: number, y: number): 'place' | 'fake' | null {
    const view = new Projection(this.hand.camera ?? this.shown ?? this.view(), this.map.clientWidth, this.map.clientHeight);
    const near = (at: Spot) => Math.hypot(view.place(at).x - x, view.place(at).y - y) < 18;
    if (this.faking && near(this.form.fake)) return 'fake';
    return near(this.form.place) ? 'place' : null;
  }

  private draw() {
    this.drawSky();
    this.drawMap();
    this.drawPlan();
  }

  private drawMap() {
    const { ctx, width, height } = sheet(this.map);
    if (width === 0) return;
    const { form } = this;
    const view = new Projection(this.hand.camera ?? this.shown ?? this.view(), width, height);
    const here = view.place(form.place);
    const there = view.place(form.fake);
    const marks: Patch[] = [around(here), ...(this.faking ? [around(there)] : [])];
    this.moving = {
      beams: this.usable.map(({ prn, azimuth }) => ({ from: here, azimuth, hue: this.hues.of(prn) })),
      link: this.faking ? [here, there] : null,
      pings: [{ at: here, color: C.ink }, ...(this.faking ? [{ at: there, color: C.warn }] : [])],
      bright: 1,
      alpha: 1,
    };
    const covers = this.over.map((e) => ({ left: e.offsetLeft, right: e.offsetLeft + e.offsetWidth, top: e.offsetTop, bottom: e.offsetTop + e.offsetHeight }));
    this.ground.draw(ctx, view, [...marks, ...covers], () => {
      const taken = [...marks, ...covers];
      drawBeams(ctx, this.moving, Math.hypot(width, height));
      const { speed } = MOVING[form.movement];
      if (speed > 0) {
        // Where it will have got to by the end, and an arrowhead.
        const end = view.project(travel(form.place, radians(form.heading), (speed * form.seconds) / EARTH));
        const long = Math.hypot(end.x - here.x, end.y - here.y);
        const [ux, uy] = [(end.x - here.x) / long, (end.y - here.y) / long];
        const reach = Math.max(34, long);
        const tip = { x: here.x + ux * reach, y: here.y + uy * reach };
        ctx.strokeStyle = ctx.fillStyle = C.ink;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(here.x + ux * 12, here.y + uy * 12);
        ctx.lineTo(tip.x - ux * 6, tip.y - uy * 6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(tip.x - ux * 10 - uy * 5, tip.y - uy * 10 + ux * 5);
        ctx.lineTo(tip.x - ux * 10 + uy * 5, tip.y - uy * 10 - ux * 5);
        ctx.fill();
      }
      if (this.faking) {
        fix(ctx, there, false);
        label(ctx, view, 'Fake position', there, taken, { color: C.warn, note: `${length(distance(form.place, form.fake))} away` });
      }
      fix(ctx, here);
      label(ctx, view, 'Antenna', here, taken);
      this.ground.streets.near(view)?.drawNames(ctx, view, taken);
    });
  }

  private drawSky() {
    const { ctx, width, height } = sheet(this.sky);
    const { form } = this;
    const list = satellites_above(form.place.latitude, form.place.longitude, start(form));
    const satellites = Array.from({ length: list.length / 3 }, (_, i) => ({ prn: list[3 * i]!, azimuth: list[3 * i + 1]!, elevation: list[3 * i + 2]! }));
    // Any lower and they're behind something.
    this.usable = satellites.filter((s) => s.elevation > radians(10)).sort((a, b) => a.prn - b.prn);
    this.hues.spread(this.usable.map((s) => s.prn));
    const [cx, cy, radius] = [width / 2, height / 2, Math.min(width, height) / 2 - 20];
    dome(ctx, cx, cy, radius);
    for (const s of this.usable) {
      const { x, y } = onDome(s, cx, cy, radius);
      dot(ctx, x, y, this.hues.of(s.prn));
    }
    say(this.up, `${this.usable.length} satellites high enough to hear`);
  }

  /** What happens when. */
  private drawPlan() {
    const { ctx, width, height } = sheet(this.plan);
    if (width === 0) return;
    const { form } = this;
    const x = (time: number) => (Math.min(form.seconds, Math.max(0, time)) / form.seconds) * width;
    const [top, tall] = [26, height - 50];
    const bar = (from: number, to: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x(from), top, Math.max(0, x(to) - x(from) - 2), tall, 6);
      ctx.fill();
    };
    const first = firstFix(start(form));
    bar(0, first, veil(C.ink, 0.06));
    bar(first, form.seconds, veil(C.ink, 0.13));
    ctx.textAlign = 'left';
    ctx.font = font(13, 'medium');
    ctx.fillStyle = C.ink;
    ctx.fillText('What will happen', 0, 13);
    ctx.font = font(13);
    ctx.fillStyle = C.quiet;
    const told = 'The receiver isn’t told any of this';
    if (width > 460) {
      ctx.textAlign = 'right';
      ctx.fillText(told, width, 13);
      ctx.textAlign = 'left';
    }
    const middle = top + tall / 2 + 4.5;
    if (x(first) > 130) ctx.fillText('Reading the orbits', 12, middle);
    ctx.fillStyle = C.ink;
    if (form.trouble !== 'none') this.drawTrouble(ctx, x, top, tall);
    const next = form.trouble === 'none' ? form.seconds : form.trouble === 'jammer' ? form.at - form.lasts / 2 : form.at;
    if (x(next) - x(first) > 120) ctx.fillText('Position found', x(first) + 12, middle);

    ctx.fillStyle = C.quiet;
    ctx.font = font(12);
    const apart = form.seconds > 100 || width < 500 ? 20 : 10;
    for (let time = 0; time <= form.seconds; time += apart) {
      const wide = ctx.measureText(`${time}`).width;
      ctx.fillText(`${time}`, Math.min(width - wide, Math.max(0, x(time) - wide / 2)), height - 4);
    }
  }

  private drawTrouble(ctx: CanvasRenderingContext2D, x: (time: number) => number, top: number, tall: number) {
    const { form } = this;
    const spans: Record<Exclude<Trouble, 'none'>, [number, number]> = {
      jammer: [form.at - form.lasts / 2, form.at + form.lasts / 2],
      fake: [form.at, form.seconds],
      takeover: [form.at, form.seconds],
    };
    if (form.trouble === 'none') return;
    const [from, to] = spans[form.trouble];
    ctx.fillStyle = veil(C.warn, 0.42);
    ctx.beginPath();
    if (form.trouble === 'fake') ctx.roundRect(x(from), top, x(to) - x(from) - 2, tall, 6);
    else {
      // Fades in and out, or eases away.
      ctx.moveTo(x(from), top + tall);
      if (form.trouble === 'jammer') {
        for (let i = -20; i <= 20; i++) ctx.lineTo(x(form.at + (i / 40) * form.lasts), top + tall - tall * (1 - (i / 20) ** 2) ** 0.7);
      } else {
        const peak = form.at + 6 + form.lasts;
        ctx.lineTo(x(from), top + tall * 0.7);
        ctx.lineTo(x(from + 6), top + tall * 0.7);
        ctx.lineTo(x(peak), top);
        ctx.lineTo(x(to) - 2, top);
      }
      ctx.lineTo(x(to) - 2, top + tall);
    }
    ctx.fill();
    ctx.fillStyle = C.ink;
    ctx.font = font(13, 'medium');
    const text = { jammer: 'Jammer', fake: 'Fake signals', takeover: 'Fake signals, easing away' }[form.trouble];
    const wide = ctx.measureText(text).width;
    const at = form.trouble === 'jammer' ? x(form.at) - wide / 2 : x(from) + 12;
    ctx.fillText(text, Math.max(8, Math.min(at, x(form.seconds) - wide - 10)), top + tall / 2 + 4.5);
  }
}

// ---- Between the form and the scenario ----

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const capitalised = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const minutes = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 16);
const offset = (from: Spot, azimuth: number, meters: number): Spot => spot(travel(from, azimuth, meters / EARTH));

function along(from: Spot, to: Spot, meters: number): Spot {
  const part = meters / distance(from, to);
  return { latitude: from.latitude + (to.latitude - from.latitude) * part, longitude: from.longitude + (to.longitude - from.longitude) * part };
}

/** Leap seconds since GPS time began, for the dates the form allows. */
function leaps(unix: number) {
  const added = ['2009-01-01', '2012-07-01', '2015-07-01', '2017-01-01'].filter((day) => unix >= Date.parse(day) / 1000);
  return 14 + added.length;
}

/** Satellites send their orbits every half minute. This is the second of that at a moment. */
const second = (unix: number) => (unix + leaps(unix)) % 30;

/**
 * Starts just before the orbits are sent, within the minute that was chosen,
 * so nobody waits longer than they have to.
 */
const start = ({ minute }: Form) => minute + ((29 - second(minute) + 30) % 30);

/** Seconds until three whole subframes have arrived, which is when there can be a position. */
export function firstFix(unix: number) {
  const now = second(unix);
  const ends = [0, 6, 12].map((begins) => ((begins - now + 30) % 30) + 6);
  return Math.max(...ends) + 0.6;
}

/**
 * How far away a jammer can be and still drown the satellites, in terms of how
 * far away it is half as loud. They start to go when the noise rises by 6 dB.
 */
const nearness = (decibels: number) => Math.sqrt(Math.max(0.5, 10 ** ((decibels - 6) / 10) - 1));

function pack(form: Form): Scenario {
  const { speed, height } = MOVING[form.movement];
  const place = (at: Spot) => ({ latitude: at.latitude, longitude: ((((at.longitude + 180) % 360) + 360) % 360) - 180, height });
  const threats: Record<Trouble, () => Threat | null> = {
    none: () => null,
    jammer: () => ({ kind: 'jammer', closest: form.at, width: form.lasts / 2 / nearness(form.loud), power: form.loud }),
    fake: () => ({ kind: 'spoofer', ...place(form.fake), from: form.at, advantage: form.loud, moves: false, delay: 0, pull: null }),
    takeover: () => ({ kind: 'spoofer', ...place(form.fake), from: form.at, advantage: form.loud, moves: true, delay: 0, pull: [form.at + 6, form.at + 6 + form.lasts] }),
  };
  return {
    ...place(form.place),
    unix: start(form),
    speed,
    heading: speed > 0 ? form.heading : 0,
    turn: 0,
    strength: 48,
    reflections: form.reflections,
    seed: form.seed,
    seconds: form.seconds,
    threat: threats[form.trouble](),
  };
}

function unpack(title: string, s: Scenario): Form {
  const t = s.threat;
  const names = Object.keys(MOVING) as Movement[];
  const closest = <T>(options: T[], away: (option: T) => number) => options.reduce((a, b) => (away(b) < away(a) ? b : a));
  const fresh = FRESH();
  const place = { latitude: s.latitude, longitude: s.longitude };
  return {
    ...fresh,
    title,
    place,
    minute: Math.floor(s.unix / 60) * 60,
    movement: closest(names, (n) => Math.abs(MOVING[n].speed - s.speed)),
    heading: s.heading,
    reflections: closest(SURROUNDINGS.map((o) => o[0]), (n) => Math.abs(n - s.reflections)),
    seconds: s.seconds,
    seed: s.seed,
    trouble: !t ? 'none' : t.kind === 'jammer' ? 'jammer' : t.pull ? 'takeover' : 'fake',
    at: !t ? fresh.at : t.kind === 'jammer' ? t.closest : t.from,
    loud: !t ? fresh.loud : t.kind === 'jammer' ? t.power : t.advantage,
    lasts: !t ? fresh.lasts : t.kind === 'jammer' ? Math.round(2 * t.width * nearness(t.power)) : t.pull ? t.pull[1] - t.pull[0] : fresh.lasts,
    fake: t?.kind === 'spoofer' ? { latitude: t.latitude, longitude: t.longitude } : offset(place, 2, 25_000),
  };
}

/** The most important town nearby, for naming things. */
function nearest(towns: (Spot & { name: string })[], place: Spot) {
  const near = towns.map((t) => ({ name: t.name, away: distance(t, place) })).filter((t) => t.away < 60_000);
  return near.sort((a, b) => a.away - b.away)[0]?.name ?? null;
}
