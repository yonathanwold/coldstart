/** Canvases that stay sharp, and the colors that go on them. */

export interface Sheet {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
}

/** Sizes a canvas to its box on the page and returns it ready to draw on. One with data-print gets the detail that paper needs. */
export function sheet(canvas: HTMLCanvasElement): Sheet {
  const ratio = 'print' in canvas.dataset ? 3 : Math.min(window.devicePixelRatio || 1, 2);
  const { clientWidth: width, clientHeight: height } = canvas;
  const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

/**
 * Black, white and grays, so that the only colors are the satellites' own. Red
 * is for what can't be trusted, and always comes with dashes or words as well.
 * style.css has the ones it needs under the same names.
 */
const SCREEN = {
  ink: '#f4f4f2',
  quiet: '#9a9ea5',
  faint: '#292c30',
  paper: '#0e0f11',
  ground: '#08090a',
  globe: '#0c0e11',
  land: '#1b1e22',
  shore: '#474d55',
  water: '#76828e',
  glow: '168 196 220',
  halo: 'rgb(8 9 10 / 0.8)',
  warn: '#ff5a47',
  odd: '#f2b64b',
  good: '#4fd18b',
  street: '#2f343a',
  building: '#2a2f35',
  wall: '#4b525a',
  /** Lightness and colorfulness of the satellites. */
  hue: '0.8 0.135',
};

/** The same for a printed page. */
const PRINT: typeof SCREEN = {
  ink: '#16181b',
  quiet: '#5b6068',
  faint: '#dcdee1',
  paper: '#ffffff',
  ground: '#eaf1f6',
  globe: '#eaf1f6',
  land: '#fbfbfa',
  shore: '#a9b4bc',
  water: '#5d7485',
  glow: '255 255 255',
  halo: 'rgb(255 255 255 / 0.85)',
  warn: '#cf2a1b',
  odd: '#a86f00',
  good: '#137a45',
  street: '#dfe2e5',
  building: '#e6e4df',
  wall: '#bdbab2',
  hue: '0.6 0.14',
};

export let C = SCREEN;

/** Draws something in colors that suit paper. */
export function onPaper(draw: () => void) {
  C = PRINT;
  try {
    draw();
  } finally {
    C = SCREEN;
  }
}

/** A satellite's color, from its hue. */
export const tint = (hue: number, alpha = 1) => `oklch(${C.hue} ${hue}${alpha < 1 ? ` / ${alpha}` : ''})`;

/** A color like #08090a, partly see-through. */
export const veil = (color: string, alpha: number) => color + Math.round(alpha * 255).toString(16).padStart(2, '0');

export const font = (size: number, weight: '' | 'medium' | 'bold' = '') =>
  `${weight === 'bold' ? 600 : weight === 'medium' ? 500 : 400} ${size}px "Geist Variable", system-ui, sans-serif`;

/** Text that stays readable over lines. */
export function halo(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = C.halo;
  ctx.lineWidth = 5;
  ctx.strokeText(text, x, y);
  ctx.fillText(text, x, y);
}

/** Whether to leave out movement that isn't needed to understand anything. */
const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
export const calm = () => still?.matches ?? false;
