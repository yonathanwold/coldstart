/** The figures on the page about how it works. Each one is worked out on the spot. */

import { C, calm, font, sheet, tint, veil } from '../canvas';
import { ramp } from '../map/view';
import { h } from '../dom';
import { CHIP, PER_CHIP, TAPS, drawShape } from '../instruments/match';

/** Seconds that a figure takes to go through what it shows, there and back. */
const ROUND = 11;
/** The satellite in the figures that only need one. */
const BLUE = 262;

/** A drawing, a slider that changes it, and a sentence that says what it shows. */
abstract class Figure {
  private readonly canvas: HTMLCanvasElement;
  private readonly slider: HTMLInputElement;
  private readonly text = h('figcaption');
  readonly element: HTMLElement;
  private drawn = false;
  /** Whether someone has taken the slider. Until then it moves by itself. */
  private taken = false;
  private beat = 0;

  constructor(name: string, private readonly range: { min: number; max: number; step: number; value: number }, control: string) {
    const { min, max, step, value } = range;
    this.canvas = h('canvas', { attrs: { role: 'img', 'aria-label': name } });
    this.slider = h('input', {
      type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), attrs: { 'aria-label': control },
      oninput: () => {
        this.taken = true;
        this.draw();
      },
    });
    this.element = h('figure', {}, this.canvas, this.slider, this.text);
  }

  /** Moves the slider along while it is in view, `step` seconds at a time. */
  tick(step: number) {
    const { top, bottom } = this.canvas.getBoundingClientRect();
    const seen = bottom > 0 && top < innerHeight - 80;
    if (!this.drawn) this.draw();
    if (this.taken || !seen || calm()) return;
    this.beat = (this.beat + step) % ROUND;
    const at = this.beat / ROUND;
    const { min, max, step: notch } = this.range;
    const value = min + (max - min) * (ramp(at, 0.04, 0.46) - ramp(at, 0.58, 1));
    const next = String(min + Math.round((value - min) / notch) * notch);
    if (next === this.slider.value) return;
    this.slider.value = next;
    this.draw();
  }

  draw() {
    const { ctx, width, height } = sheet(this.canvas);
    if (width === 0) return;
    this.drawn = true;
    this.text.textContent = this.show(ctx, width, height, Number(this.slider.value));
  }

  /** Draws the figure and returns its caption. */
  protected abstract show(ctx: CanvasRenderingContext2D, width: number, height: number, value: number): string;
}

const CHIPS = 1023;

/** The code of satellite 5, from two shift registers as IS-GPS-200 describes. */
function code() {
  const [g1, g2] = [Array(10).fill(1), Array(10).fill(1)] as [number[], number[]];
  return Array.from({ length: CHIPS }, () => {
    // Satellite 5 takes its second register from stages 1 and 9.
    const chip = g1[9]! ^ g2[0]! ^ g2[8]!;
    g1.unshift(g1[2]! ^ g1[9]!);
    g2.unshift([1, 2, 5, 7, 8, 9].reduce((sum, stage) => sum ^ g2[stage]!, 0));
    g1.pop();
    g2.pop();
    return chip ? -1 : 1;
  });
}

/** The same noise every time, so that moving the slider back undoes it. */
function noise(seed: number) {
  let state = seed;
  const uniform = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state + 1) / 2 ** 32;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

/** One satellite's code buried in noise, and what comes of comparing them at every place. */
export class BuriedFigure extends Figure {
  private static readonly WEAKER = 70;
  private static readonly PLACE = 640;
  private static readonly MOST = 20;
  /** The match at each place, for each number of repeats added up. */
  private readonly matches: Float32Array[] = [];
  private readonly heard = new Float32Array(CHIPS);

  constructor() {
    super('Noise, and the match that comes out of it', { min: 1, max: BuriedFigure.MOST, step: 1, value: 1 }, 'Repeats of the code to add up');
    const { WEAKER, PLACE, MOST } = BuriedFigure;
    const own = code();
    const random = noise(77);
    const sum = new Float32Array(CHIPS);
    for (let repeat = 1; repeat <= MOST; repeat++) {
      for (let i = 0; i < CHIPS; i++) {
        const sample = random() + own[(i + CHIPS - PLACE) % CHIPS]! / Math.sqrt(WEAKER);
        if (repeat === 1) this.heard[i] = sample;
        sum[i]! += sample;
      }
      const match = new Float32Array(CHIPS);
      for (let place = 0; place < CHIPS; place++) {
        for (let i = 0; i < CHIPS; i++) match[place]! += sum[(i + place) % CHIPS]! * own[i]!;
        // Counted in steps of what the noise alone would typically give.
        match[place] = Math.abs(match[place]!) / Math.sqrt(repeat * CHIPS);
      }
      this.matches.push(match);
    }
  }

  protected show(ctx: CanvasRenderingContext2D, width: number, height: number, repeats: number) {
    const match = this.matches[repeats - 1]!;
    const x = (place: number) => (place / (CHIPS - 1)) * width;
    const split = 58;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = veil(C.quiet, 0.6);
    ctx.beginPath();
    this.heard.forEach((v, i) => ctx.lineTo(x(i), (split - 8) / 2 - Math.max(-3.6, Math.min(3.6, v)) * 6.5));
    ctx.stroke();

    const floor = height - 22;
    const most = Math.max(7, ...match) * 1.12;
    const y = (value: number) => floor - (value / most) * (floor - split - 4);
    const best = match.indexOf(Math.max(...match));
    const sure = match[best]! > 5;
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = C.quiet;
    ctx.beginPath();
    match.forEach((v, i) => ctx.lineTo(x(i), y(v)));
    ctx.stroke();
    if (sure) {
      ctx.strokeStyle = tint(BLUE);
      ctx.fillStyle = C.ink;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = best - 1; i <= best + 1; i++) ctx.lineTo(x(i), y(match[i]!));
      ctx.stroke();
      ctx.font = font(14, 'medium');
      ctx.textAlign = 'left';
      ctx.fillText(`Satellite 5, at place ${best}`, x(best) + 10, y(match[best]!) + 14);
    }
    ctx.fillStyle = C.quiet;
    ctx.font = font(12);
    ctx.textAlign = 'left';
    ctx.fillText('Place 0', 0, height - 5);
    ctx.textAlign = 'right';
    ctx.fillText('1,022', width, height - 5);

    const buried = `Above, a signal ${BuriedFigure.WEAKER} times weaker than the noise. Below, how well the code matches at each place.`;
    return repeats === 1
      ? `${buried} With one repeat added up, several places look about as good as each other.`
      : `${buried} With ${repeats} repeats added up, ${sure ? 'only one place is left.' : 'it is still hard to say.'}`;
  }
}

/** Kilometers that light goes in a millisecond. */
const LIGHT = 299.792;

/** Distances from five satellites, which only agree once the receiver's clock is right. */
export class ClockFigure extends Figure {
  /** Which way each one is, in degrees, how far the point below it is, how much a longer range widens its circle, and its hue. */
  private static readonly SATELLITES = [
    [38, 5200, 1.5, 262], [97, 2600, 2.6, 205], [171, 6900, 1.25, 155], [236, 4100, 1.8, 95], [318, 6100, 1.35, 320],
  ] as const;

  constructor() {
    super('Circles that cross at one point when the clock is right', { min: -1, max: 1, step: 0.02, value: 0.6 }, 'Thousandths of a second that the clock is wrong by');
  }

  protected show(ctx: CanvasRenderingContext2D, width: number, height: number, off: number) {
    // The figure is 2,600 km across.
    const scale = width / 2600;
    const [x, y] = [width / 2, height / 2];
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.lineWidth = 2;
    for (const [azimuth, away, widens, hue] of ClockFigure.SATELLITES) {
      const angle = (azimuth * Math.PI) / 180;
      ctx.strokeStyle = tint(hue);
      ctx.beginPath();
      ctx.arc(x + Math.sin(angle) * away * scale, y - Math.cos(angle) * away * scale, (away + off * LIGHT * widens) * scale, 0, 2 * Math.PI);
      ctx.stroke();
    }
    const right = Math.abs(off) < 0.005;
    ctx.strokeStyle = ctx.fillStyle = right ? C.ink : C.shore;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 11, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 2.5, 0, 2 * Math.PI);
    ctx.fill();
    ctx.restore();
    if (right) return 'The clock is right, and all five circles cross at the antenna.';
    const wrong = Math.abs(off).toFixed(2);
    return `The clock is ${wrong} thousandths of a second ${off > 0 ? 'fast' : 'slow'}, so every distance comes out ${Math.round(Math.abs(off) * LIGHT)} km too ${off > 0 ? 'long' : 'short'}. The circles miss each other. Find where they meet.`;
  }
}

/** The match while a fake slides off the real signal. */
export class TakeoverFigure extends Figure {
  constructor() {
    super('A peak that splits in two as the fake moves away', { min: 0, max: 800, step: 5, value: 240 }, 'Meters between the fake and the real signal');
  }

  protected show(ctx: CanvasRenderingContext2D, width: number, height: number, meters: number) {
    const triangle = (chips: number) => Math.max(0, 1 - Math.abs(chips));
    // The receiver holds on to the fake, and the real one is two thirds as large.
    const both = Array.from({ length: TAPS }, (_, tap) => {
      const at = (tap - (TAPS - 1) / 2) / PER_CHIP;
      return Math.hypot(triangle(at), 0.67 * triangle(at + meters / CHIP));
    });
    const middle = both[(TAPS - 1) / 2]!;
    drawShape(ctx, both.map((v) => v / middle), { left: 0, top: 0, right: width, bottom: height - 18 }, BLUE, true);
    return meters < 60
      ? `${meters} meters apart. The two look like one signal, and nothing gives them away.`
      : meters < 430
        ? `${meters} meters apart. The real signal sticks out from under the fake, on the early side.`
        : `${meters} meters apart. Two signals, and the receiver can follow each of them.`;
  }
}
