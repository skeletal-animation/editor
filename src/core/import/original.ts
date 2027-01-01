/** A layered file next to the picture it was made from: the picture brought to the size of the document, and the layers drawn over each other. */
import type { PsdFile, PsdLayer, PsdPixels } from './psd';

/** `other`: not the picture the file was made from; `background`: the character cannot be told from what is behind it. */
export type OriginalProblem = 'other' | 'background';

export const SOLID = 128;

export interface Compared extends ReturnType<typeof flatten> {
  /** The picture in the size of the document, without its background. */
  px: Uint8ClampedArray;
  /** Pixels of the document for every one of a document 1024 wide. */
  unit: number;
}

/** The picture in the size of the document: made square around its middle and scaled, as the AI got it. */
function fit({ data, width, height }: PsdPixels, w: number, h: number): Uint8ClampedArray {
  const scale = Math.min(w / width, h / height);
  const [dx, dy] = [(w - width * scale) / 2, (h - height * scale) / 2];
  const n = Math.max(1, Math.ceil(1 / scale));
  const out = new Uint8ClampedArray(w * h * 4);
  const sum = [0, 0, 0, 0];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      sum.fill(0);
      for (let k = 0; k < n * n; k++) {
        const px = (x + ((k % n) + 0.5) / n - dx) / scale - 0.5;
        const py = (y + (Math.floor(k / n) + 0.5) / n - dy) / scale - 0.5;
        if (px < -0.5 || py < -0.5 || px > width - 0.5 || py > height - 0.5) continue;
        const [x0, y0] = [Math.floor(px), Math.floor(py)];
        for (const [cx, wx] of [
          [x0, x0 + 1 - px],
          [x0 + 1, px - x0],
        ])
          // prettier-ignore
          for (const [cy, wy] of [[y0, y0 + 1 - py], [y0 + 1, py - y0]]) { // prettier-ignore
            const at = (Math.min(height - 1, Math.max(0, cy)) * width + Math.min(width - 1, Math.max(0, cx))) * 4;
            const alpha = data[at + 3] * wx * wy;
            for (let c = 0; c < 3; c++) sum[c] += data[at + c] * alpha;
            sum[3] += alpha;
          }
      }
      const at = (y * w + x) * 4;
      if (sum[3] > 0) for (let c = 0; c < 3; c++) out[at + c] = sum[c] / sum[3];
      out[at + 3] = sum[3] / (n * n);
    }
  return out;
}

export const differ = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j = 0) =>
  Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i + 1] - b[j + 1]), Math.abs(a[i + 2] - b[j + 2]));

/** Clears a plain background in place, edges included. False when there is none to clear and the picture is not cut out either. */
function clearBackground(px: Uint8ClampedArray, w: number, h: number): boolean {
  let clear = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 16) clear++;
  // the bars that made the picture square are clear too: a picture that is cut out is clear along most of its own edge
  const own: number[] = [];
  const opaque = (x: number, y: number) => px[(y * w + x) * 4 + 3] > 250;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (opaque(x, y) && (x < 2 || y < 2 || x > w - 3 || y > h - 3 || !opaque(x - 2, y) || !opaque(x + 2, y) || !opaque(x, y - 2) || !opaque(x, y + 2))) own.push((y * w + x) * 4); // prettier-ignore
  if (!own.length) return false;
  const middle = (c: number) => own.map((at) => px[at + c]).sort((a, b) => a - b)[own.length >> 1];
  const back = [middle(0), middle(1), middle(2)];
  const plain = own.filter((at) => differ(px, at, back) <= 16).length / own.length;
  const full = px.length / 4 - clear;
  let box = { x0: w, y0: h, x1: 0, y1: 0 };
  for (const at of own) {
    const x = (at / 4) % w;
    const y = Math.floor(at / 4 / w);
    box = { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) };
  }
  const framed = full > (box.x1 - box.x0 + 1) * (box.y1 - box.y0 + 1) * 0.97;
  if (!framed) return clear > px.length / 400;
  if (plain < 0.8) return false;
  // from the frame inwards, and what the character encloses when it is the very same colour
  const gone = new Uint8Array(w * h);
  const spread = (queue: number[], tolerance: number) => {
    for (let k = 0; k < queue.length; k++) {
      const at = queue[k];
      const x = at % w;
      for (const next of [x > 0 ? at - 1 : -1, x < w - 1 ? at + 1 : -1, at - w, at + w])
        if (next >= 0 && next < gone.length && !gone[next] && (px[next * 4 + 3] < 16 || differ(px, next * 4, back) <= tolerance)) {
          gone[next] = 1;
          queue.push(next);
        }
    }
    return queue;
  };
  const start = own.map((at) => at / 4).filter((at) => differ(px, at * 4, back) <= 16);
  for (const at of start) gone[at] = 1;
  spread(start, 16);
  for (let at = 0; at < gone.length; at++) {
    if (gone[at] || differ(px, at * 4, back) > 5) continue;
    gone[at] = 1;
    const area = spread([at], 5);
    if (area.length < (w * h) / 100000) for (const p of area) gone[p] = 0;
  }
  const soft = new Map<number, [number, number, number, number]>();
  for (let at = 0; at < gone.length; at++) {
    if (gone[at]) continue;
    const x = at % w;
    const y = (at - x) / w;
    let touches = false;
    let best = -1;
    let far = 0;
    for (let ny = Math.max(0, y - 2); ny <= Math.min(h - 1, y + 2); ny++)
      for (let nx = Math.max(0, x - 2); nx <= Math.min(w - 1, x + 2); nx++) {
        const next = ny * w + nx;
        if (gone[next]) touches ||= Math.abs(nx - x) + Math.abs(ny - y) <= 2;
        else if (differ(px, next * 4, back) > far) {
          far = differ(px, next * 4, back);
          best = next;
        }
      }
    // an edge pixel is its neighbour's colour mixed with the background
    if (touches && best >= 0)
      soft.set(at, [px[best * 4], px[best * 4 + 1], px[best * 4 + 2], Math.min(1, differ(px, at * 4, back) / far) * 255]);
  }
  for (const [at, value] of soft) px.set(value, at * 4);
  for (let at = 0; at < gone.length; at++) if (gone[at]) px[at * 4 + 3] = 0;
  return true;
}

/** How far every pixel is from the nearest one of `from`, near enough (steps of 1 and √2), and never more than `limit`. */
export function distances(from: (at: number) => boolean, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h).fill(1e6);
  for (let i = 0; i < d.length; i++) if (from(i)) d[i] = 0;
  const pass = (x: number, y: number, side: 1 | -1) => {
    const at = y * w + x;
    const look = (dx: number, dy: number, step: number) => {
      const [nx, ny] = [x + dx, y + dy];
      if (nx >= 0 && nx < w && ny >= 0 && ny < h) d[at] = Math.min(d[at], d[ny * w + nx] + step);
    };
    look(-side, 0, 1);
    look(0, -side, 1);
    look(-side, -side, Math.SQRT2);
    look(side, -side, Math.SQRT2);
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pass(x, y, 1);
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) pass(x, y, -1);
  return d;
}

/** The layers drawn over each other, and how opaque the densest one is at every place. */
export function flatten(file: PsdFile) {
  const { width: w, height: h } = file;
  const colour = new Float32Array(w * h * 3);
  const cover = new Uint8Array(w * h);
  const visit = (layer: PsdLayer, see: (at: number, from: number) => void) => {
    for (let y = Math.max(0, -layer.top); y < Math.min(layer.height, h - layer.top); y++)
      for (let x = Math.max(0, -layer.left); x < Math.min(layer.width, w - layer.left); x++)
        see((y + layer.top) * w + x + layer.left, (y * layer.width + x) * 4);
  };
  for (const layer of file.layers)
    visit(layer, (at, from) => {
      const alpha = layer.pixels.data[from + 3];
      if (!alpha) return;
      cover[at] = Math.max(cover[at], alpha);
      for (let c = 0; c < 3; c++) colour[at * 3 + c] += ((layer.pixels.data[from + c] - colour[at * 3 + c]) * alpha) / 255;
    });
  return { colour, cover, visit };
}

export function compareWithOriginal(file: PsdFile, original: PsdPixels): Compared | OriginalProblem {
  const { width: w, height: h } = file;
  const px = fit(original, w, h);
  const flat = flatten(file);
  const { colour, cover } = flat;
  let off = 0;
  let both = 0;
  let covered = 0;
  for (let at = 0; at < cover.length; at++) {
    if (cover[at] < 250) continue;
    covered++;
    if (px[at * 4 + 3] < 250) continue;
    both++;
    off += differ(px, at * 4, colour, at * 3);
  }
  // the AI paints every layer anew: the same picture is off by 10 to 20, another one by far more
  if (!both || both < covered * 0.8 || off / both > 45) return 'other';
  if (!clearBackground(px, w, h)) return 'background';
  return { ...flat, px, unit: Math.max(w, h) / 1024 };
}
