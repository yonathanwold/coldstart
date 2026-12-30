/** Lets people move a map: drag, scroll, pinch, or use the keyboard. */

import { type Camera, EARTH, type Spot, View } from './view';

/** Seconds that a zoom takes to get most of the way. */
const SETTLE = 0.09;
/** Pixels a pointer can wander and still count as a click. */
const CLICK = 5;

export interface Handlers {
  /** The camera to start from when someone takes hold. */
  current: () => Camera;
  /** Something needs drawing again. */
  changed: () => void;
  /** Someone clicked on the ground without dragging. */
  click?: (at: Spot, x: number, y: number) => void;
  /** Returns what to call as the thing under the pointer is dragged, or null to move the map. */
  hold?: (x: number, y: number) => ((at: Spot) => void) | null;
  /** The pointer moved without a button down. */
  hover?: (x: number, y: number) => void;
}

export class Hand {
  /** Where the map has been moved to, or null while nobody has touched it. */
  camera: Camera | null = null;
  /** The zoom being moved towards, and the pixel that stays where it is. */
  private zooming: { scale: number; x: number; y: number } | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private moved = 0;
  private held: ((at: Spot) => void) | null = null;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly handlers: Handlers) {
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.pointers.delete(e.pointerId));
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { x, y } = this.at(e);
      const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 30 : 1;
      this.zoom(Math.exp(-Math.max(-240, Math.min(240, e.deltaY * lines)) * 0.0022), x, y);
    }, { passive: false });
    canvas.addEventListener('keydown', (e) => this.key(e));
  }

  /** Lets go, so that the map moves by itself again. */
  release() {
    this.camera = null;
    this.zooming = null;
    this.handlers.changed();
  }

  zoom(factor: number, x = this.canvas.clientWidth / 2, y = this.canvas.clientHeight / 2) {
    const camera = this.take();
    this.zooming = { scale: this.limit((this.zooming?.scale ?? camera.scale) * factor), x, y };
    this.handlers.changed();
  }

  /** Moves a zoom along by `step` seconds. */
  tick(step: number) {
    if (!this.zooming || !this.camera) return;
    const { scale, x, y } = this.zooming;
    const left = Math.log(scale / this.camera.scale);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const done = Math.abs(left) < 0.002 || still;
    this.rescale(done ? scale : this.camera.scale * Math.exp(left * (1 - Math.exp(-step / SETTLE))), x, y);
    if (done) this.zooming = null;
    this.handlers.changed();
  }

  private take() {
    return (this.camera ??= { ...this.handlers.current() });
  }

  private view() {
    return new View(this.take(), this.canvas.clientWidth, this.canvas.clientHeight);
  }

  /** From the whole globe with room around it down to about a hundred meters across. */
  private limit(scale: number) {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    return Math.min((width / 110) * EARTH, Math.max(0.3 * Math.min(width, height), scale));
  }

  private rescale(scale: number, x: number, y: number) {
    const camera = this.take();
    const before = this.view().under(x, y);
    camera.scale = this.limit(scale);
    const after = this.view().under(x, y);
    if (before && after) this.shift(before.latitude - after.latitude, before.longitude - after.longitude);
  }

  private pan(dx: number, dy: number) {
    const { latitude, scale } = this.take();
    const degrees = 180 / Math.PI / scale;
    // Near the poles, or on a whole globe, this keeps it from spinning wildly.
    this.shift(dy * degrees, (-dx * degrees) / Math.max(0.25, Math.cos((latitude * Math.PI) / 180)));
  }

  private shift(north: number, east: number) {
    const camera = this.take();
    camera.latitude = Math.max(-85, Math.min(85, camera.latitude + north));
    camera.longitude = ((((camera.longitude + east + 180) % 360) + 360) % 360) - 180;
    this.handlers.changed();
  }

  private at(e: MouseEvent) {
    const box = this.canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  private down(e: PointerEvent) {
    if (e.button !== 0) return;
    const at = this.at(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, at);
    this.moved = 0;
    this.held = this.pointers.size === 1 ? (this.handlers.hold?.(at.x, at.y) ?? null) : null;
  }

  private move(e: PointerEvent) {
    const now = this.at(e);
    const before = this.pointers.get(e.pointerId);
    if (!before) {
      this.handlers.hover?.(now.x, now.y);
      return;
    }
    const [dx, dy] = [now.x - before.x, now.y - before.y];
    this.moved += Math.hypot(dx, dy);
    this.pointers.set(e.pointerId, now);
    if (this.moved < CLICK) return;
    this.canvas.dataset.dragging = 'true';
    if (this.held) {
      const under = this.view().under(now.x, now.y);
      if (under) this.held(under);
      return;
    }
    const other = [...this.pointers].find(([id]) => id !== e.pointerId)?.[1];
    if (!other) {
      this.zooming = null;
      this.pan(dx, dy);
      return;
    }
    const spread = Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y));
    this.rescale(this.take().scale * spread, (now.x + other.x) / 2, (now.y + other.y) / 2);
    this.pan(dx / 2, dy / 2);
  }

  private up(e: PointerEvent) {
    if (!this.pointers.delete(e.pointerId)) return;
    delete this.canvas.dataset.dragging;
    this.held = null;
    if (this.moved >= CLICK || this.pointers.size > 0 || !this.handlers.click) return;
    const { x, y } = this.at(e);
    // Clicking shouldn't take hold of the map, so look without taking.
    const at = new View(this.camera ?? this.handlers.current(), this.canvas.clientWidth, this.canvas.clientHeight).under(x, y);
    if (at) this.handlers.click(at, x, y);
  }

  private key(e: KeyboardEvent) {
    const step = 60;
    const moves: Record<string, () => void> = {
      ArrowLeft: () => this.pan(step, 0),
      ArrowRight: () => this.pan(-step, 0),
      ArrowUp: () => this.pan(0, step),
      ArrowDown: () => this.pan(0, -step),
      '+': () => this.zoom(1.6),
      '=': () => this.zoom(1.6),
      '-': () => this.zoom(1 / 1.6),
    };
    const move = moves[e.key];
    if (!move || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    move();
  }
}
