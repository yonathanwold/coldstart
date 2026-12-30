/** The live map: one recording being received, with everything there is to see about it. */

import { calm } from '../canvas';
import { type Area, CUES, Follow, SETTLED, cameraAt, framing } from '../map/camera';
import type { Ground } from '../map/ground';
import { Hand } from '../map/hand';
import { drawLights } from '../map/lights';
import { Plot } from '../map/plot';
import { type Camera, distance } from '../map/view';
import { h, icon, say } from '../dom';
import { clock, compass, coordinates, date, elapsed, length, pace, short, weekday } from '../format';
import type { Actions, Instrument, Moment } from '../instruments/instrument';
import { LogList } from '../instruments/log';
import { Match } from '../instruments/match';
import { MessageTable } from '../instruments/message';
import { POSITION, TRUST } from '../instruments/readings';
import { Roll } from '../instruments/roll';
import { SatelliteDetail } from '../instruments/satellite';
import { Search } from '../instruments/search';
import { Signals, drawTraces, made } from '../instruments/signals';
import { Sky } from '../instruments/sky';
import { Spectrum } from '../instruments/spectrum';
import { Strips } from '../instruments/strips';
import { Timeline } from '../instruments/timeline';
import { History, PRNS, STILL, speed } from '../receiver/history';
import type { FromWorker, Signal, Verdict } from '../receiver/messages';
import { type Stage, stageAt, textFor } from '../receiver/story';
import ReceiverWorker from '../receiver/worker?worker';
import { exportMenu } from '../recordings/export';
import { type Item, remember } from '../recordings/library';
import { aboutDialog } from './about';
import { earth } from './earth';
import type { View } from './view';

/**
 * The search uses the first instant of the recording, so it gets seconds of its
 * own before zero: some to go through the codes and some to look at the result.
 */
const SWEEP = 2.6;
const SEARCH = SWEEP + 1.9;
const DAY = 86_400;
const SPEEDS = [1, 4, 16];
/** Pixels between the panels, and between them and the edge. */
const GAP = 16;

const TRUSTED: Record<Verdict, string> = {
  unknown: 'Too early to trust',
  clear: 'Nothing suspicious',
  odd: 'Something is off',
  jammed: 'Being jammed',
  fake: 'Fake signals',
};

export class ListenView implements View {
  readonly title: string;
  readonly element: HTMLElement;
  readonly actions: HTMLElement[];

  private readonly history = new History();
  private worker: Worker | null = null;
  private time = -SEARCH;
  private playing = true;
  private speed = 1;
  private selected: Signal | null = null;
  private hovered: number | null = null;
  private stage: Stage | null = null;
  /** Why the receiver gave up, if it did. */
  private problem: string | null = null;
  private dirty = true;
  /** Seconds since the page opened, for what moves whether or not the recording does. */
  private beat = 0;
  /** Whether the instruments are open. */
  private inside = false;
  private area: Area = { width: 0, height: 0, x: 0, y: 0 };
  private measured = -1;
  /** When the map was drawn last. */
  private mapped = -1;

  private readonly plot: Plot;
  private readonly hand: Hand;
  private readonly follow = new Follow();
  private jumped = true;
  private readonly roll: Roll;
  private readonly sky: Sky;
  private readonly detail: SatelliteDetail;
  private readonly timeline: Timeline;
  private readonly tabs: { name: string; note: string; instrument: Instrument; button: HTMLButtonElement }[];
  private tab = 1;

  private readonly map = h('canvas', { class: 'map', tabIndex: 0, attrs: { role: 'application', 'aria-label': 'Map. Drag or use the arrow keys to move it, and plus and minus to zoom.' } });
  private readonly lights = h('canvas', { class: 'lights', attrs: { 'aria-hidden': 'true' } });
  private readonly about = h('dl', { class: 'facts' });
  private readonly verdict = h('p', { class: 'verdict' });
  private readonly heading = h('h1');
  private readonly body = h('p');
  private readonly traces = h('canvas', { class: 'traces', attrs: { role: 'img', 'aria-label': 'The signals as they arrive' } });
  private readonly results = h('dl', { class: 'facts' });
  private readonly opener = h('button', { type: 'button', class: 'quiet', onclick: () => this.open(true) }, 'Look inside the signals');
  private readonly story: HTMLElement;
  private readonly left: HTMLElement;
  private readonly right: HTMLElement;
  private readonly foot: HTMLElement;
  private readonly follower = h('button', { type: 'button', class: 'follow', hidden: true, onclick: () => this.hand.release() }, 'Follow the receiver');
  private readonly note = h('p', { class: 'note' });
  private readonly panel = h('div', { class: 'instrument', id: 'instrument', attrs: { role: 'tabpanel' } });
  private readonly play = h('button', { type: 'button', class: 'play', onclick: () => this.toggle() }, icon('M6 3.2v13.6L16.6 10z', 'go'), icon('M5 3h3.4v14H5zM11.6 3H15v14h-3.4z', 'stop'));
  private readonly elapsed = h('output');
  private readonly total = h('span');
  private readonly line = h('canvas', { attrs: { 'aria-hidden': 'true' } });
  private readonly seeker = h('input', { type: 'range', min: '0', step: '0.1', value: '0', attrs: { 'aria-label': 'Position in the recording' } });
  private readonly speeds: HTMLButtonElement[];

  constructor(private readonly item: Item, ground: Ground) {
    this.title = `${item.title} - Coldstart`;
    this.plot = new Plot(this.map, ground);
    this.plot.known = item.known;
    this.hand = new Hand(this.map, { current: () => this.camera(0), changed: () => this.changed() });
    this.timeline = new Timeline(this.line);
    this.roll = new Roll(this.do);
    this.sky = new Sky(this.do);
    this.detail = new SatelliteDetail(this.do);

    this.tabs = [
      ['Search', 'All 32 codes, tried against the first moments. The ones that stand up are satellites.', new Search()],
      ['Signals', 'What each satellite is sending, twenty milliseconds to a bit.', new Signals(this.do)],
      ['Match', 'One signal makes one clean peak. A second peak means there is another copy.', new Match(this.do)],
      ['Spectrum', 'Everything on the GPS frequency. The satellites themselves are below the noise.', new Spectrum(this.do)],
      ['Message', 'The satellite’s own words, six seconds to a row.', new MessageTable(this.do)],
      ['Position', 'Ten positions a second. Point at a line to read it, click to go there.', new Strips('Position over time', POSITION, this.do)],
      ['Trust', 'Six things a real sky wouldn’t do. Dashed lines are the limits.', new Strips('Checks over time', TRUST, this.do)],
      ['Log', 'What happened, and when. Click to go there.', new LogList(this.do)],
    ].map(([name, note, instrument], i) => ({
      name: name as string,
      note: note as string,
      instrument: instrument as Instrument,
      button: h('button', { type: 'button', onclick: () => this.show(i), attrs: { role: 'tab', 'aria-controls': 'instrument' } }, name as string),
    }));
    this.speeds = SPEEDS.map((speed) => h('button', { type: 'button', onclick: () => this.setSpeed(speed) }, `${speed}×`));

    this.seeker.oninput = () => this.do.seek(Number(this.seeker.value));
    const track = h('div', { class: 'track' }, this.line, this.seeker);
    track.addEventListener('pointermove', (e) => {
      const box = track.getBoundingClientRect();
      this.do.hover(((e.clientX - box.left) / box.width) * this.duration);
    });
    track.addEventListener('pointerleave', () => this.do.hover(null));

    this.story = h(
      'div',
      { class: 'story' },
      this.verdict,
      h('div', { attrs: { 'aria-live': 'polite' } }, this.heading, this.body),
      h('div', { class: 'scene' }, this.traces, this.sky.canvas),
      this.results,
      this.opener,
    );
    this.detail.element.hidden = true;
    this.left = h('section', { class: 'left panel', attrs: { 'aria-label': 'Satellites' } }, this.roll.element, this.about);
    this.right = h('section', { class: 'right panel', attrs: { 'aria-label': 'What is happening' } }, this.story, this.detail.element);
    this.foot = h(
      'section',
      { class: 'foot panel', attrs: { 'aria-label': 'Playback' } },
      this.play,
      h('p', { class: 'clock' }, this.elapsed, this.total),
      track,
      h('div', { class: 'choice', attrs: { role: 'group', 'aria-label': 'Speed' } }, ...this.speeds),
    );
    this.element = h(
      'main',
      { class: 'listen' },
      this.map,
      this.lights,
      h(
        'div',
        { class: 'tools' },
        this.follower,
        h('button', { type: 'button', attrs: { 'aria-label': 'Zoom in' }, onclick: () => this.zoom(2) }, icon('M9 4h2v5h5v2h-5v5H9v-5H4V9h5z')),
        h('button', { type: 'button', attrs: { 'aria-label': 'Zoom out' }, onclick: () => this.zoom(0.5) }, icon('M4 9h12v2H4z')),
      ),
      this.left,
      this.right,
      h(
        'section',
        { class: 'inside panel', attrs: { 'aria-label': 'Inside the signals' } },
        h(
          'div',
          { class: 'tabs' },
          h('div', { class: 'names', attrs: { role: 'tablist' } }, ...this.tabs.map((t) => t.button)),
          h('button', { type: 'button', class: 'quiet', onclick: () => this.open(false) }, 'Back to the map'),
        ),
        this.note,
        this.panel,
      ),
      this.foot,
    );
    const simulated = item.kind === 'recreated' || item.kind === 'made';
    this.actions = [
      h('p', { class: 'recording' }, h('b', {}, item.title), h('span', {}, item.note), simulated && h('span', { class: 'tag' }, 'Simulated')),
      h('button', { type: 'button', class: 'quiet', onclick: () => aboutDialog(item) }, 'About'),
      exportMenu(item, this.history),
    ];
    this.show(1);
    this.open(false);
    this.setSpeed(1);
    this.setPlaying(true);
    earth.open(item.title, () => this.skip());
    this.start();
  }

  leave() {
    this.worker?.terminate();
    earth.close();
    for (const dialog of document.querySelectorAll('dialog[data-item]')) dialog.remove();
  }

  changed() {
    this.dirty = true;
  }

  resized() {
    this.measured = -1;
    this.jumped = true;
    this.changed();
  }

  frame(step: number) {
    this.beat += step;
    this.hand.tick(step);
    if (this.playing) this.advance(step);
    if (this.time >= 0 && !this.inside) {
      drawLights(this.lights, this.plot.lights, this.beat);
      if (!this.story.hidden && !this.sky.canvas.hidden) this.sky.draw({ time: this.time, history: this.history }, this.beat);
    }
    if (!this.dirty && !this.playing && !this.follow.moving) return;
    this.dirty = false;
    this.draw(step);
  }

  key(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (target.closest('input, select, textarea, dialog') || event.ctrlKey || event.metaKey || event.altKey) return;
    const keys: Record<string, () => void> = {
      ' ': () => this.toggle(),
      ArrowLeft: () => this.do.seek(this.time - 1),
      ArrowRight: () => this.do.seek(this.time + 1),
      f: () => this.hand.release(),
      i: () => this.open(!this.inside),
      Escape: () => (this.inside ? this.open(false) : this.do.select(null)),
    };
    if (this.time < 0 && [' ', 'Enter', 'Escape'].includes(event.key)) return this.skip();
    const chosen = Number(event.key);
    const act = chosen >= 1 && chosen <= this.tabs.length ? () => {
      this.show(chosen - 1);
      this.open(true);
    } : keys[event.key];
    // The space bar already presses whatever button has the focus.
    if (!act || this.time < 0 || (event.key === ' ' && target.closest('button, a'))) return;
    event.preventDefault();
    act();
  }

  // ---- The receiver ----

  private start() {
    const { job } = this.item;
    this.worker = new ReceiverWorker();
    this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => this.receive(data);
    this.worker.onerror = () => this.receive({ kind: 'failed', reason: 'The receiver stopped unexpectedly. Reload the page to try again.' });
    if ('scenario' in job) {
      this.worker.postMessage(job);
      return;
    }
    const { samples } = job;
    this.history.rate = samples.rate;
    // The worker's own address isn't the page's, so a relative one would go astray.
    const source = typeof samples.source === 'string' ? new URL(samples.source, document.baseURI).href : samples.source;
    this.worker.postMessage({ samples: { ...samples, source } });
  }

  private receive(message: FromWorker) {
    this.changed();
    const { history } = this;
    switch (message.kind) {
      case 'length':
        // Not every server says how long a file is.
        history.length = message.seconds || (this.item.seconds ?? 0);
        history.band = message.band;
        break;
      case 'candidate':
        history.candidates.push(message.candidate);
        break;
      case 'progress':
        history.add(message);
        break;
      case 'done':
        history.done = true;
        history.length = history.time;
        this.element.dataset.done = 'true';
        if (!history.searched) this.receive({ kind: 'failed', reason: 'This recording is too short to search.' });
        else remember(this.item.id, history);
        break;
      case 'failed':
        this.problem = message.reason;
        this.stage = null;
        this.time = Math.max(0, this.time);
        this.setPlaying(false);
        break;
    }
  }

  // ---- Controls ----

  private readonly do: Actions = {
    select: (signal) => {
      this.selected = signal;
      this.changed();
    },
    seek: (time) => {
      const limit = this.history.done ? this.duration : this.history.time;
      const to = Math.max(0, Math.min(limit, time));
      this.jumped = Math.abs(to - this.time) > 0.5;
      this.time = to;
      this.changed();
    },
    hover: (time) => {
      if (time === this.hovered) return;
      this.hovered = time;
      this.changed();
    },
  };

  private show(index: number) {
    this.tab = index;
    const { note, instrument } = this.tabs[index]!;
    this.tabs.forEach(({ button }, i) => button.setAttribute('aria-selected', String(i === index)));
    this.tabs[index]!.button.scrollIntoView({ block: 'nearest', inline: 'center' });
    this.note.textContent = note;
    this.panel.replaceChildren(instrument.element);
    this.hovered = null;
    this.changed();
  }

  /** Opens the instruments over the map, or goes back to it. */
  private open(inside: boolean) {
    this.inside = inside;
    this.element.dataset.inside = String(inside);
    this.changed();
  }

  private zoom(factor: number) {
    const { width, height } = this.plot.size;
    this.hand.zoom(factor, width / 2 + this.area.x, height / 2 + this.area.y);
  }

  /** Goes past the search, once that is over. */
  private skip() {
    if (this.time < 0 && this.history.searched) this.time = 0;
    this.changed();
  }

  private setSpeed(speed: number) {
    this.speed = speed;
    this.speeds.forEach((button, i) => button.setAttribute('aria-pressed', String(SPEEDS[i] === speed)));
  }

  private setPlaying(playing: boolean) {
    this.playing = playing;
    this.play.dataset.playing = String(playing);
    this.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    this.changed();
  }

  private toggle() {
    if (!this.playing && this.history.done && this.time >= this.duration - 0.01) this.do.seek(0);
    this.setPlaying(!this.playing);
  }

  /** Long enough for the map to get all the way down, even if the recording isn't. */
  private get duration() {
    const fix = this.history.firstFix;
    return Math.max(this.history.length, fix ? fix.time + SETTLED + 1 : 0, 1);
  }

  private advance(step: number) {
    const { history } = this;
    if (this.time < 0) {
      // The codes go by at a readable pace, or as they come if that is slower.
      const limit = history.searched ? 0 : -SEARCH + (history.candidates.length / PRNS) * SWEEP;
      this.time = Math.min(this.time + step, Math.max(this.time, limit));
      return;
    }
    const limit = history.done ? this.duration : Math.max(this.time, history.time - 0.1);
    this.time = Math.min(limit, this.time + step * this.speed);
    if (history.done && this.time >= this.duration) this.setPlaying(false);
  }

  // ---- Drawing ----

  /** Finds out how much of the map the panels leave free. */
  private measure() {
    if (this.beat - this.measured < 1 && this.measured >= 0) return;
    this.measured = this.beat;
    const { width, height } = this.plot.size;
    const panels = [this.left, this.right, this.foot].filter((e) => getComputedStyle(e).position === 'absolute');
    const patch = (e: HTMLElement) => ({ left: e.offsetLeft - 8, right: e.offsetLeft + e.offsetWidth + 8, top: e.offsetTop - 8, bottom: e.offsetTop + e.offsetHeight + 8 });
    this.plot.covers = panels.map(patch);
    const [left, right, bottom] = panels.length === 3
      ? [this.left.offsetLeft + this.left.offsetWidth, this.right.offsetLeft, this.foot.offsetTop]
      : [0, width, height];
    const free = { width: right - left, height: bottom };
    this.plot.corner = { x: left + GAP + 8, y: bottom - GAP - 4 };
    this.area = { ...free, x: (left + right - width) / 2, y: (bottom - height) / 2 };
  }

  private camera(step: number): Camera {
    const frame = { ...this.area, span: this.item.span };
    const time = Math.max(0, this.time);
    const first = this.history.firstFix;
    const settled = first && time >= first.time + SETTLED ? framing(time, this.history, frame) : null;
    const target = settled ?? cameraAt(time, first, frame);
    // The way down keeps time with the recording. After that it swings freely.
    const jump = !settled || this.jumped;
    if (step > 0) this.jumped = false;
    return this.follow.towards(target, step, jump);
  }

  private draw(step: number) {
    const { history } = this;
    const searching = this.time < 0;
    this.element.dataset.searching = String(searching);
    if (searching) {
      earth.search(history, ((this.time + SEARCH) / SWEEP) * PRNS);
      return;
    }
    earth.close();
    this.measure();
    const { time } = this;
    const auto = this.camera(step);
    this.follower.hidden = this.hand.camera === null;
    const moment: Moment = { time, duration: this.duration, history, selected: this.selected, hover: this.hovered };
    if (this.inside) this.tabs[this.tab]!.instrument.draw(moment);
    else this.chart(time, this.hand.camera ?? auto);
    this.tell();
    if (this.stage === 'nothing' && this.playing) this.setPlaying(false);

    this.roll.draw(moment);
    this.timeline.draw(moment);
    const track = this.selected && history.track(this.selected, time);
    this.detail.element.hidden = !track;
    this.story.hidden = Boolean(track);
    if (track && !this.inside) this.detail.draw(time, history, track);
    this.place(time);
    this.seeker.max = String(this.duration);
    this.seeker.value = String(time);
    this.seeker.setAttribute('aria-valuetext', `${elapsed(time)} of ${elapsed(this.duration)}`);
    const total = short(Math.round(this.duration));
    say(this.elapsed, time >= this.duration ? total : short(time));
    say(this.total, `of ${total}`);
  }

  private chart(time: number, camera: Camera) {
    // An idle globe turns so slowly that half the pictures will do.
    const first = this.history.firstFix;
    const idle = !this.hand.camera && (!first || time < first.time);
    if (idle && this.beat - this.mapped < 1 / 32) return this.changed();
    this.mapped = this.beat;
    this.plot.draw(time, this.history, camera);
    if (this.plot.stale) this.changed();
  }

  private tell() {
    const { history, time } = this;
    const stage = this.problem ? 'failed' : stageAt(time, history);
    // Some of these change as they go, but not so fast that nobody can read them.
    const text = this.problem ? { heading: 'That didn’t work', body: this.problem } : textFor(stage, time, history, this.item.known);
    const changed = this.stage !== stage && this.stage !== null;
    this.stage = stage;
    say(this.heading, text.heading);
    say(this.body, text.body);
    this.element.dataset.stage = stage;
    if (changed && !calm()) {
      for (const [i, element] of [this.heading, this.body].entries()) {
        element.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: i * 60, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
      }
    }

    const report = history.report(time);
    const verdict = report?.verdict ?? 'unknown';
    this.verdict.dataset.verdict = verdict;
    say(this.verdict, TRUSTED[verdict]);

    // The signals until there is a position, and then the sky that they come from.
    const first = history.firstFix;
    const placed = first !== null && time >= first.time;
    this.traces.hidden = placed || this.problem !== null;
    this.sky.canvas.hidden = !placed;
    if (!placed && !this.inside && !this.story.hidden) drawTraces(this.traces, { time, history });
    this.opener.hidden = history.tracks.length === 0;
    list(this.results, placed ? this.findings(time) : []);
  }

  /** What the verdict rests on. */
  private findings(time: number): Fact[] {
    const { history } = this;
    const report = history.report(time);
    if (!report) return [];
    const alive = history.alive(time).filter((t) => t.announced <= time);
    const heard = new Set(alive.map((t) => t.prn)).size;
    // Some may have turned up after the first search.
    const known = new Set(history.tracks.filter((t) => t.announced <= time).map((t) => t.prn)).size;
    const noise = `Up ${Math.max(0, report.noise).toFixed(0)} dB`;
    if (report.verdict === 'jammed') return [['Noise', noise], ['Still heard', `${heard} of ${known}`]];
    if (report.verdict === 'fake' || report.twins.length > 0) {
      const pairs = alive.filter((t) => t.copy === 1).flatMap((copy) => {
        const other = alive.find((t) => t.prn === copy.prn && t.copy === 0);
        const [a, b] = [copy.state(time)?.strength, other?.state(time)?.strength];
        return other && a !== undefined && b !== undefined ? [made(other, time, history) ? b - a : a - b] : [];
      });
      const louder = pairs.reduce((sum, n) => sum + n, 0) / pairs.length;
      return [
        pairs.length === 0 && report.wobble > 3.5 ? ['Wobble together by', `${report.wobble.toFixed(1)}°`] : ['Heard twice', `${pairs.length} of ${heard}`],
        ...(pairs.length > 0 && report.fake !== null && louder > 0.5 ? [['Louder by', `${louder.toFixed(0)} dB`] as Fact] : []),
        ['Noise', noise],
      ];
    }
    const fix = history.fix(0, time)?.value;
    if (!fix) return [['Noise', noise], ['Still heard', `${heard} of ${known}`]];
    return [
      ['Used for the position', `${fix.satellites.length} of ${heard}`],
      ['They disagree by', `${fix.disagreement.toFixed(1)} m`],
      ['Noise', noise],
    ];
  }

  /** The time and the place, as far as they are known. */
  private place(time: number) {
    const { history } = this;
    const facts: Fact[] = [];
    if (history.clock && time >= history.clock.time) {
      const seconds = history.secondsOfWeek(time);
      const unix = history.unix(time);
      facts.push(['Time', unix === null ? `${clock(seconds % DAY)} GPS` : `${clock((unix / 1000) % DAY)} UTC`]);
      facts.push(['Date', unix !== null && time >= history.week!.time ? date(unix) : weekday(seconds)]);
    }
    const report = history.report(time);
    const first = history.firstFix;
    // The map explains the first position before it gives it away.
    if (first && time >= first.time + CUES.clock[1]) {
      const fake = report?.verdict === 'fake' ? report.fake : null;
      const both = history.fix(0, time) && history.fix(1, time);
      const best = fake === 0 && both ? 1 : 0;
      const spot = history.position(best, time) ?? history.position(1, time);
      const now = history.fix(best, time) ?? history.fix(1 - best, time);
      if (spot) facts.push([now ? 'Position' : 'Last known', coordinates(spot.latitude, spot.longitude)]);
      const other = both && report?.verdict === 'fake' ? history.position(1 - best, time) : null;
      if (other) facts.push([fake === null ? 'Or' : 'Fake', coordinates(other.latitude, other.longitude), fake !== null]);
      if (now && speed(now.value) > STILL) {
        const [east, north] = now.value.motion!;
        facts.push(['Speed', `${pace(speed(now.value))}, ${compass(east, north)}`]);
      }
      if (other && spot) facts.push(['Apart', length(distance(spot, other))]);
    }
    list(this.about, facts);
  }
}

type Fact = [name: string, value: string, bad?: boolean];

/** Fills in a list of facts, touching only what changed. */
function list(element: HTMLElement, facts: Fact[]) {
  while (element.childElementCount > facts.length) element.lastElementChild!.remove();
  while (element.childElementCount < facts.length) element.append(h('div', {}, h('dt'), h('dd')));
  facts.forEach(([name, value, bad = false], i) => {
    const [dt, dd] = element.children[i]!.children as unknown as [HTMLElement, HTMLElement];
    say(dt, name);
    say(dd, value);
    dd.classList.toggle('bad', bad);
  });
}
