/**
 * Decides when to take a picture by itself: the view holds something detailed, it has
 * stopped moving, and it isn't what was just photographed.
 */
export class Steady {
  private prev: Float32Array | null = null;
  private last: Float32Array | null = null;
  private calm = 0;
  private blanks: Float32Array[] = [];
  /** Feed small greyscale frames about five times a second. True means "take it now". */
  push(frame: Float32Array): boolean {
    const moved = this.prev ? diff(frame, this.prev) : Infinity;
    this.prev = frame;
    this.calm = moved < 5 ? this.calm + 1 : 0;
    if (this.calm < 3 || spread(frame) < 16) return false;
    if (this.last && diff(frame, this.last) < 16) return false;
    if (this.blanks.some((b) => diff(frame, b) < 10)) return false;
    this.last = frame;
    return true;
  }
  /** After a tap on the shutter: this view is done. */
  took() { this.last = this.prev; }
  /** What the last picture was taken of. */
  get shot() { return this.last; }
  /** No card in this view (usually the bare table), so don't spend a lookup on it again. */
  blank(frame: Float32Array) { this.blanks = [frame, ...this.blanks].slice(0, 6); }
}
const diff = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
const spread = (a: Float32Array) => { let m = 0, s = 0; for (const x of a) m += x; m /= a.length; for (const x of a) s += (x - m) ** 2; return Math.sqrt(s / a.length); };
export function grey(rgba: Uint8ClampedArray): Float32Array {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11;
  return out;
}
