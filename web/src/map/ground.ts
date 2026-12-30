/** The Earth before anything is marked on it: at night, with its cities lit. */

import { C, veil } from '../canvas';
import { Land } from './land';
import { Names, type Patch } from './names';
import { drawScale, scalePatch } from './scale';
import { Streets } from './streets';
import { type Point, type View, ramp } from './view';

/** The light around all the coasts of a globe is soft, so it's drawn this many times smaller. */
const COARSE = 4;
/** Widths in pixels of that light, and how bright each one is. */
const GLOW = [[64, 0.025], [36, 0.035], [14, 0.045]] as const;

export class Ground {
  readonly land = new Land();
  readonly names = new Names();
  readonly streets: Streets;
  private readonly haze = document.createElement('canvas').getContext('2d')!;

  /** `changed` is called whenever there is more to show. */
  constructor(private readonly changed: () => void) {
    this.streets = new Streets(changed);
  }

  load() {
    void this.land.load(this.changed);
    void this.names.load(this.changed);
  }

  /** Draws the Earth, and then whatever `plot` adds. Names keep clear of the patches in `taken`, and `corner` is where the scale goes. */
  draw(ctx: CanvasRenderingContext2D, view: View, taken: Patch[], plot: () => void, corner: Pick<Point, 'x' | 'y'> | null = null) {
    const land = this.land.outline(view);
    this.earth(ctx, view, land);
    const ratio = ctx.getTransform().a;
    const dry = (x: number, y: number) => ctx.isPointInPath(land, x * ratio, y * ratio);
    this.names.draw(ctx, view, corner ? [...taken, scalePatch(corner)] : taken, dry);
    plot();
    if (corner) drawScale(ctx, view, corner);
  }

  private earth(ctx: CanvasRenderingContext2D, view: View, land: Path2D) {
    const { scale, x, y } = view.camera;
    const [cx, cy] = [view.width / 2 + x, view.height / 2 + y];
    const covers = scale > Math.hypot(view.width / 2 + Math.abs(x), view.height / 2 + Math.abs(y));
    if (!covers) this.air(ctx, cx, cy, scale);
    ctx.save();
    ctx.beginPath();
    if (covers) ctx.rect(0, 0, view.width, view.height);
    else ctx.arc(cx, cy, scale, 0, 2 * Math.PI);
    ctx.fillStyle = covers ? C.ground : C.globe;
    ctx.fill();
    ctx.clip();

    this.glow(ctx, view, land, !covers);
    ctx.fillStyle = C.land;
    ctx.fill(land);
    ctx.strokeStyle = C.shore;
    ctx.lineJoin = 'round';
    ctx.lineWidth = scale < 600 ? 0.6 : 1;
    ctx.stroke(land);

    const far = 1 - ramp(scale, 2000, 6000);
    if (far > 0) this.names.lights(ctx, view, far);
    if (!covers) this.shade(ctx, cx, cy, scale);
    this.streets.near(view)?.draw(ctx, view);
    ctx.restore();
    if (!covers) this.limb(ctx, cx, cy, scale);
  }

  /** Light along the coasts, which fades out over the water. */
  private glow(ctx: CanvasRenderingContext2D, { width, height, camera }: View, land: Path2D, whole: boolean) {
    const trace = (on: CanvasRenderingContext2D) => {
      on.lineJoin = 'round';
      // On a whole globe the widest one can't be told from the next.
      for (const [wide, bright] of whole ? GLOW.slice(1) : GLOW) {
        on.strokeStyle = `rgb(${C.glow} / ${bright})`;
        on.lineWidth = wide * Math.min(1, camera.scale / 900);
        on.stroke(land);
      }
    };
    if (!whole) return trace(ctx);
    const { haze } = this;
    const { canvas } = haze;
    const [w, h] = [Math.ceil(width / COARSE), Math.ceil(height / COARSE)];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    haze.setTransform(1, 0, 0, 1, 0, 0);
    haze.clearRect(0, 0, w, h);
    haze.scale(1 / COARSE, 1 / COARSE);
    trace(haze);
    ctx.drawImage(canvas, 0, 0, w * COARSE, h * COARSE);
  }

  /** The air glows a little way out from the edge of the Earth. */
  private air(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale: number) {
    const reach = Math.min(70, scale * 0.16);
    const light = ctx.createRadialGradient(cx, cy, scale * 0.98, cx, cy, scale + reach);
    light.addColorStop(0, 'rgb(214 224 236 / 0.2)');
    light.addColorStop(0.35, 'rgb(190 206 226 / 0.06)');
    light.addColorStop(1, 'rgb(190 206 226 / 0)');
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.arc(cx, cy, scale + reach, 0, 2 * Math.PI);
    ctx.fill();
  }

  /** Darker towards the edge, or it looks like a flat disk. */
  private shade(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale: number) {
    const dark = ctx.createRadialGradient(cx + scale * 0.25, cy - scale * 0.3, scale * 0.3, cx, cy, scale);
    dark.addColorStop(0, veil(C.ground, 0));
    dark.addColorStop(1, veil(C.ground, 0.6));
    ctx.fillStyle = dark;
    ctx.fillRect(cx - scale, cy - scale, 2 * scale, 2 * scale);
  }

  /** Sunlight along one side. */
  private limb(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale: number) {
    const sun = ctx.createLinearGradient(cx + scale * 0.75, cy - scale * 0.66, cx - scale * 0.5, cy + scale * 0.45);
    sun.addColorStop(0, 'rgb(255 243 228 / 0.95)');
    sun.addColorStop(0.45, 'rgb(255 243 228 / 0.3)');
    sun.addColorStop(1, 'rgb(255 243 228 / 0.08)');
    ctx.strokeStyle = sun;
    for (const [wide, bright] of [[7, 0.1], [3.5, 0.22], [1.3, 1]] as const) {
      ctx.globalAlpha = bright;
      ctx.lineWidth = wide;
      ctx.beginPath();
      ctx.arc(cx, cy, scale, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}
