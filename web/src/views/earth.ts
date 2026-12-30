/**
 * The loading screen: the Earth from orbit, and along that orbit one light for
 * each satellite as the receiver finds it. The 32 codes are spread along the
 * line, so the light runs as far as the search has got.
 */

import { calm, tint } from '../canvas';
import { say } from '../dom';
import { type History, PRNS } from '../receiver/history';

/** Size of the picture, and where the orbit in it runs: every 240 pixels across, how far down and how steep. */
const [WIDE, HIGH] = [1672, 941];
const KNOT = 240;
const ORBIT = [[344.2, -0.4242], [259.1, -0.2967], [200.1, -0.193], [168.3, -0.0678], [169.2, 0.0763], [205.2, 0.225], [278.3, 0.391], [400.3, 0.6385]] as const;

function down(x: number) {
  const i = Math.min(ORBIT.length - 2, Math.floor(x / KNOT));
  const t = x / KNOT - i;
  const [[a, da], [b, db]] = [ORBIT[i]!, ORBIT[i + 1]!];
  const [t2, t3] = [t * t, t * t * t];
  return (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * KNOT * da + (3 * t2 - 2 * t3) * b + (t3 - t2) * KNOT * db;
}

const NS = 'http://www.w3.org/2000/svg';
const make = (tag: string, attributes: Record<string, string | number>) => {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  return element;
};

class Earth {
  private readonly screen = document.getElementById('earth')!;
  private readonly orbit = this.screen.querySelector<SVGPathElement>('.orbit')!;
  private readonly glow = this.orbit.cloneNode() as SVGPathElement;
  private readonly lights = this.screen.querySelector<SVGGElement>('.sky g')!;
  private readonly hues = this.screen.querySelector<SVGLinearGradientElement>('#hues')!;
  private readonly name = this.screen.querySelector('.name span')!;
  private readonly status = this.screen.querySelector('.status')!;
  private shown = new Set<number>();
  private colored = false;

  constructor() {
    this.glow.classList.add('hues');
    this.orbit.after(this.glow);
  }

  /** Brings it up, with a name and nothing found yet. A click on it is from somebody who has seen enough. */
  open(name: string, skip: () => void) {
    this.screen.onclick = skip;
    this.shown.clear();
    this.colored = false;
    this.lights.replaceChildren();
    this.screen.dataset.colored = 'false';
    this.screen.dataset.on = 'true';
    this.screen.dataset.search = 'true';
    this.reach(0);
    say(this.name, name);
    say(this.status, 'Getting ready');
  }

  /** Shows the search after `count` of the codes have been tried. */
  search(history: History, count: number) {
    const tried = Math.min(PRNS, Math.floor(count), history.candidates.length);
    this.reach(this.across(Math.min(PRNS, count, history.candidates.length)));
    for (const { prn, offset } of history.candidates.slice(0, tried)) {
      if (offset === null || this.shown.has(prn)) continue;
      this.shown.add(prn);
      this.light(prn);
    }
    if (tried < PRNS || !history.searched) {
      say(this.status, tried < PRNS ? `Listening for satellites, code ${Math.max(1, tried)} of ${PRNS}` : 'Checking what it found');
      return;
    }
    if (this.colored) return;
    this.colored = true;
    this.color(history);
    const n = history.found.length;
    say(this.status, n === 0 ? 'No satellites found' : `${n} ${n === 1 ? 'satellite' : 'satellites'} found. Now to hear what ${n === 1 ? 'it says' : 'they say'}.`);
  }

  close() {
    this.screen.onclick = null;
    this.screen.dataset.on = 'false';
  }

  /** The part of the picture that fits in the window, which crops it to fill the space. */
  private get visible() {
    const { clientWidth: width, clientHeight: height } = this.screen;
    const wide = Math.min(WIDE, width / Math.max(width / WIDE, height / HIGH));
    return { left: (WIDE - wide) / 2, wide };
  }

  /** Where a code goes along the orbit, short of the satellite that is already in the picture. */
  private across(code: number) {
    const { left, wide } = this.visible;
    return left + wide * (0.04 + 0.78 * (code / PRNS));
  }

  private reach(x: number) {
    // The line's own length is measured along it, which is close to the distance across.
    const long = this.orbit.getTotalLength();
    let [low, high] = [0, long];
    for (let i = 0; i < 14; i++) {
      const middle = (low + high) / 2;
      if (this.orbit.getPointAtLength(middle).x < x) low = middle;
      else high = middle;
    }
    for (const line of [this.orbit, this.glow]) line.style.strokeDashoffset = String(1 - low / long);
  }

  private light(prn: number) {
    const x = this.across(prn - 0.5);
    const y = down(x);
    // The same size on every window, but smaller where there is less room.
    const { clientWidth: width, clientHeight: height } = this.screen;
    const scale = Math.min(1, 0.4 + width / 1500) / Math.max(width / WIDE, height / HIGH);
    const group = make('g', { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(3)})` });
    group.setAttribute('data-prn', String(prn));
    const inside = make('g', { class: 'light' });
    const text = make('text', { y: -22, 'text-anchor': 'middle' });
    text.textContent = `G${prn}`;
    inside.append(make('circle', { r: 6.5, class: 'ping' }), make('circle', { r: 6.5 }), text);
    group.append(inside);
    this.lights.append(group);
  }

  /** Once every satellite is known, each one gets its color, one after another. */
  private color(history: History) {
    // What the search saw and what the receiver settled on can differ by one or two.
    for (const group of [...this.lights.children]) {
      if (!history.found.includes(Number(group.getAttribute('data-prn')))) group.remove();
    }
    history.found.forEach((prn, i) => {
      if (!this.shown.has(prn)) this.light(prn);
      const group = this.lights.querySelector<SVGGElement>(`[data-prn="${prn}"]`)!;
      group.style.setProperty('--own', tint(history.hues.of(prn)));
      group.style.setProperty('--late', calm() ? '0s' : `${i * 0.07}s`);
    });
    this.hues.replaceChildren(...history.found.map((prn) => make('stop', { offset: (this.across(prn - 0.5) / WIDE).toFixed(4), style: `stop-color: ${tint(history.hues.of(prn))}` })));
    this.screen.dataset.colored = 'true';
  }
}

export const earth = new Earth();
