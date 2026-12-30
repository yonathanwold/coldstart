/** Gives every satellite in a recording a color of its own. */

/** Degrees around the color wheel. The rest is too close to the red of a fake. */
const [LEAST, MOST] = [80, 336];
/** Where the first one goes: blue. */
const FIRST = 262;

export class Hues {
  private readonly known = new Map<number, number>();

  /** Spreads the satellites of the first search evenly, in the order of their numbers. */
  spread(prns: number[]) {
    this.known.clear();
    const step = (MOST - LEAST) / Math.max(1, prns.length - 1);
    // Down from blue through green to yellow, and then from pink back to blue.
    const start = Math.round((FIRST - LEAST) / step);
    prns.forEach((prn, i) => this.known.set(prn, LEAST + ((start - i + prns.length) % prns.length) * step));
  }

  /** One that turns up later goes in the widest gap. */
  of(prn: number) {
    const own = this.known.get(prn);
    if (own !== undefined) return own;
    const taken = [LEAST, ...this.known.values(), MOST].sort((a, b) => a - b);
    let [middle, widest] = [FIRST, 0];
    taken.forEach((hue, i) => {
      const gap = hue - (taken[i - 1] ?? hue);
      if (gap > widest) [middle, widest] = [hue - gap / 2, gap];
    });
    this.known.set(prn, middle);
    return middle;
  }
}
