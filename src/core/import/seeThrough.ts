/**
 * Layered files that See-through (an AI that takes one picture of a character apart) writes. They need two things an artist's file does not:
 * - nearly every layer carries a few faint specks in the corners of the canvas, which make the layer as big as the document and pull the
 *   auto-rig's bones off the body: they are wiped and the layer is cut to what is left (a part the picture does not show is all specks
 *   and is left out);
 * - both legs (and both feet, and the arms when asked so) come as one layer: it is cut into the left and the right one;
 * - everything in the hands comes as one layer: each thing gets its own, so that it can go with the hand that has it.
 * The sides are those of the character, as in the other layers of the file: its left is on the right of the picture.
 */
import type { PsdFile, PsdLayer, PsdPixels } from './psd';

const OWN_NAMES = new Set(['topwear', 'bottomwear', 'legwear', 'footwear', 'handwear', 'headwear', 'neckwear', 'eyewhite', 'irides']);
const PAIRS = new Set(['legwear', 'footwear', 'handwear']);
/** An island that is nowhere more opaque than this is a speck. */
const FAINT = 64;
const VISIBLE = 12;

/** Three or more different names that only these files use. */
export function isSeeThrough(layers: readonly { name: string }[]): boolean {
  return new Set(layers.map((l) => l.name.replace(/-[lr]$/, '')).filter((n) => OWN_NAMES.has(n))).size >= 3;
}

interface Island {
  pixels: number[];
  strongest: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The islands of pixels more opaque than `over`, from row `fromRow` down. */
export function islands({ data, width, height }: PsdPixels, over: number, fromRow = 0): Island[] {
  const seen = new Uint8Array(width * height);
  const out: Island[] = [];
  for (let start = fromRow * width; start < seen.length; start++) {
    if (seen[start] || data[start * 4 + 3] <= over) continue;
    const island: Island = { pixels: [start], strongest: 0, minX: width, minY: height, maxX: 0, maxY: 0 };
    seen[start] = 1;
    for (let k = 0; k < island.pixels.length; k++) {
      const at = island.pixels[k];
      const x = at % width;
      const y = (at - x) / width;
      island.strongest = Math.max(island.strongest, data[at * 4 + 3]);
      island.minX = Math.min(island.minX, x);
      island.maxX = Math.max(island.maxX, x);
      island.minY = Math.min(island.minY, y);
      island.maxY = Math.max(island.maxY, y);
      for (let ny = Math.max(fromRow, y - 1); ny <= Math.min(height - 1, y + 1); ny++)
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx;
          if (seen[next] || data[next * 4 + 3] <= over) continue;
          seen[next] = 1;
          island.pixels.push(next);
        }
    }
    out.push(island);
  }
  return out;
}

/** The layer with only the pixels `keep` names, cut to them. */
function cut(layer: PsdLayer, name: string, keep: Uint8Array): PsdLayer {
  const { data, width } = layer.pixels;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < keep.length; i++) {
    if (!keep[i]) continue;
    const x = i % width;
    const y = (i - x) / width;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const from = (minY + y) * width + minX + x;
      if (keep[from]) pixels.set(data.subarray(from * 4, from * 4 + 4), (y * w + x) * 4);
    }
  return {
    ...layer,
    name,
    left: layer.left + minX,
    top: layer.top + minY,
    width: w,
    height: h,
    pixels: { width: w, height: h, data: pixels },
  };
}

function withoutSpecks(layer: PsdLayer): PsdLayer | null {
  const solid = islands(layer.pixels, 0).filter((i) => i.strongest > FAINT);
  if (!solid.length) return null;
  const keep = new Uint8Array(layer.width * layer.height);
  for (const island of solid) for (const at of island.pixels) keep[at] = 1;
  return cut(layer, layer.name, keep);
}

/** The two limbs of a layer where they stand apart, side by side: as they are, or below the row where they part. */
function twoLimbs(pixels: PsdPixels): { limbs: [Island, Island]; from: number } | null {
  const at = (share: number) => Math.floor(pixels.height * share);
  for (let share = 0; share <= 0.6; share += 0.1) {
    const limbs = sideBySide(pixels, at(share));
    if (limbs) return { limbs, from: at(share) };
  }
  // legs that touch all the way down are told apart by the line drawn between them
  for (const share of [0, 0.2, 0.3, 0.4]) {
    const opened = openSeam(pixels, at(share));
    const limbs = opened && sideBySide(opened, at(share));
    if (limbs) return { limbs, from: at(share) };
  }
  return null;
}

function sideBySide(pixels: PsdPixels, from: number): [Island, Island] | null {
  const found = islands(pixels, VISIBLE, from).sort((a, b) => b.pixels.length - a.pixels.length);
  if (found.length < 2) return null;
  const [a, b] = found;
  const total = found.reduce((sum, i) => sum + i.pixels.length, 0);
  const size = (i: Island) => ({ w: i.maxX - i.minX + 1, h: i.maxY - i.minY + 1, cx: (i.minX + i.maxX) / 2 });
  const [sa, sb] = [size(a), size(b)];
  const level = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) + 1;
  if (
    b.pixels.length < a.pixels.length * 0.3 ||
    a.pixels.length + b.pixels.length < total * 0.6 ||
    Math.abs(sa.cx - sb.cx) <= Math.max(sa.w, sb.w) * 0.5 ||
    level < Math.min(sa.h, sb.h) * 0.4
  )
    return null;
  return sa.cx < sb.cx ? [a, b] : [b, a];
}

/** The picture with the darkest line that runs down its middle from row `from` taken out, null when no line is drawn there. */
function openSeam({ data, width, height }: PsdPixels, from: number): PsdPixels | null {
  const light = (at: number) => data[at * 4] * 0.3 + data[at * 4 + 1] * 0.59 + data[at * 4 + 2] * 0.11;
  const rows: { y: number; cx: number; w: number }[] = [];
  for (let y = from; y < height; y++) {
    let [lo, hi] = [width, -1];
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > VISIBLE) [lo, hi] = [Math.min(lo, x), x];
    if (hi >= 0) rows.push({ y, cx: (lo + hi) / 2, w: hi - lo + 1 });
  }
  if (rows.length < 8) return null;
  // the middle of the two: a straight line through the middles of the rows that show both
  const typical = rows.map((r) => r.w).sort((a, b) => a - b)[rows.length >> 1];
  const both = rows.filter((r) => r.w > typical * 0.7);
  const mean = (of: (r: (typeof rows)[number]) => number) => both.reduce((sum, r) => sum + of(r), 0) / both.length;
  const [my, mx] = [mean((r) => r.y), mean((r) => r.cx)];
  const slope = mean((r) => (r.y - my) * (r.cx - mx)) / (mean((r) => (r.y - my) ** 2) || 1);

  const around = Math.max(3, Math.round(typical * 0.08));
  const depth = new Float32Array(width * height).fill(1);
  const cost = new Float64Array(width * height);
  const before = new Int8Array(width * height);
  for (let y = from; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const solid = data[at * 4 + 3] > VISIBLE;
      if (solid) {
        let [sum, n] = [0, 0];
        for (let k = Math.max(0, x - around); k <= Math.min(width - 1, x + around); k++)
          if (data[(y * width + k) * 4 + 3] > VISIBLE) [sum, n] = [sum + light(y * width + k), n + 1];
        depth[at] = Math.min(1.5, (light(at) + 4) / (sum / n + 4));
      }
      const off = (x - (mx + slope * (y - my))) / (typical / 2);
      let least = y === from ? 0 : Infinity;
      for (let k = -1; k <= 1 && y > from; k++) {
        if (x + k < 0 || x + k >= width) continue;
        const c = cost[at - width + k] + (k ? 0.05 : 0);
        if (c < least) [least, before[at]] = [c, k];
      }
      cost[at] = least + (solid ? depth[at] : 0.2) + off * off * 2;
    }
  }
  let x = 0;
  for (let k = 1; k < width; k++) if (cost[(height - 1) * width + k] < cost[(height - 1) * width + x]) x = k;
  const open = data.slice();
  let [dark, n] = [0, 0];
  for (let y = height - 1; y >= from; y--) {
    const at = y * width + x;
    if (data[at * 4 + 3] > VISIBLE) [dark, n] = [dark + depth[at], n + 1];
    // two wide, so that nothing is connected across a diagonal step
    open[at * 4 + 3] = 0;
    if (x + 1 < width) open[at * 4 + 7] = 0;
    x += before[at];
  }
  return n && dark / n < 0.75 ? { data: open, width, height } : null;
}

/** Gives every pixel to the limb it is connected to by the shortest way, and lets the two lie over each other a little where they meet. */
function apart(layer: PsdLayer): PsdLayer[] {
  const { data, width, height } = layer.pixels;
  const found = twoLimbs(layer.pixels);
  if (!found) return [layer];
  const { limbs, from: parting } = found;
  const owner = new Uint8Array(width * height);
  const grow = (queue: number[], take: (at: number, from: number) => boolean) => {
    for (let k = 0; k < queue.length; k++) {
      const at = queue[k];
      const x = at % width;
      if (x > 0 && take(at - 1, at)) queue.push(at - 1);
      if (x < width - 1 && take(at + 1, at)) queue.push(at + 1);
      if (at >= width && take(at - width, at)) queue.push(at - width);
      if (at < width * (height - 1) && take(at + width, at)) queue.push(at + width);
    }
  };
  const seeds: number[] = [];
  limbs.forEach((limb, i) => {
    for (const at of limb.pixels) {
      owner[at] = i + 1;
      seeds.push(at);
    }
  });
  grow(seeds, (at, from) => {
    if (owner[at] || !data[at * 4 + 3]) return false;
    owner[at] = owner[from];
    return true;
  });
  const middle = (limbs[0].maxX + limbs[1].minX) / 2;
  const keep = limbs.map((_, i) =>
    owner.map((o, at) => (o ? Number(o === i + 1) : Number(data[at * 4 + 3] > 0 && at % width < middle === !i))),
  );
  const reach = Math.round(height * 0.03);
  for (const [i, mine] of keep.entries()) {
    const steps = new Map<number, number>();
    const edge = seeds.filter((at) => owner[at] === i + 1);
    grow(edge, (at, from) => {
      const step = (steps.get(from) ?? 0) + 1;
      // only what is solid: a soft pixel drawn twice would show
      if (mine[at] || step > reach || at >= (parting + reach) * width || owner[at] !== 2 - i || data[at * 4 + 3] < 255) return false;
      steps.set(at, step);
      mine[at] = 1;
      return true;
    });
  }
  return [cut(layer, `${layer.name}-r`, keep[0]), cut(layer, `${layer.name}-l`, keep[1])];
}

interface Thing {
  pixels: number[];
  at: [number, number];
  axis: [number, number];
  length: number;
  width: number;
}

/** The layer cut into the things it shows. A long thing that runs behind the body comes in pieces along one line: those stay together. */
function things(layer: PsdLayer): PsdLayer[] {
  const { width: w, height: h } = layer.pixels;
  const found: Thing[] = islands(layer.pixels, VISIBLE).map(({ pixels }) => {
    const mean = (of: (p: number) => number) => pixels.reduce((sum, p) => sum + of(p), 0) / pixels.length;
    const at: [number, number] = [mean((p) => p % w), mean((p) => Math.floor(p / w))];
    const xx = mean((p) => ((p % w) - at[0]) ** 2);
    const yy = mean((p) => (Math.floor(p / w) - at[1]) ** 2);
    const xy = mean((p) => ((p % w) - at[0]) * (Math.floor(p / w) - at[1]));
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    const spread = Math.hypot((xx - yy) / 2, xy);
    const side = (v: number) => Math.sqrt(12 * Math.max(0, v)) + 1;
    return {
      pixels,
      at,
      axis: [Math.cos(angle), Math.sin(angle)],
      length: side((xx + yy) / 2 + spread),
      width: side((xx + yy) / 2 - spread),
    };
  });
  const total = found.reduce((sum, t) => sum + t.pixels.length, 0);
  const main = found.filter((t) => t.pixels.length >= total * 0.02);
  if (main.length < 2) return [layer];
  const gap = (a: Thing, b: Thing) => {
    let least = Infinity;
    const some = (t: Thing) => t.pixels.filter((_, i) => i % Math.ceil(t.pixels.length / 400) === 0);
    const other = some(b);
    for (const p of some(a))
      for (const q of other) least = Math.min(least, Math.hypot((p % w) - (q % w), Math.floor(p / w) - Math.floor(q / w)));
    return least;
  };
  const long = (t: Thing) => t.length > t.width * 3;
  const aside = (t: Thing, x: number, y: number) => Math.abs((x - t.at[0]) * t.axis[1] - (y - t.at[1]) * t.axis[0]);
  const near = Math.max(w, h) * 0.02;
  const same = (a: Thing, b: Thing): boolean => {
    const apart = gap(a, b);
    if (apart <= near) return true;
    const room = Math.max(a.width, b.width);
    if (long(a) && long(b))
      return Math.abs(a.axis[0] * b.axis[0] + a.axis[1] * b.axis[1]) > 0.97 && aside(a, ...b.at) <= room && aside(b, ...a.at) <= room;
    // the handle or the head at the end of a stick
    const [stick, end] = long(a) ? [a, b] : [b, a];
    return long(stick) && apart <= stick.length && end.pixels.some((p) => aside(stick, p % w, Math.floor(p / w)) <= 1);
  };
  const group = main.map((_, i) => i);
  main.forEach((a, i) =>
    main.forEach((b, k) => {
      if (k <= i || group[i] === group[k] || !same(a, b)) return;
      const [to, from] = [group[i], group[k]];
      group.forEach((g, n) => (group[n] = g === from ? to : g));
    }),
  );
  const keep = new Map<number, Uint8Array>();
  for (const t of found) {
    const own = main.indexOf(t);
    const host = own >= 0 ? own : main.map((m, i) => [gap(m, t), i]).sort((a, b) => a[0] - b[0])[0][1];
    const mine = keep.get(group[host]) ?? new Uint8Array(w * h);
    for (const p of t.pixels) mine[p] = 1;
    keep.set(group[host], mine);
  }
  if (keep.size < 2) return [layer];
  return [...keep.values()].map((mine, i) => cut(layer, i ? `${layer.name}-${i + 1}` : layer.name, mine));
}

/**
 * The file ready for the import; any other file comes back as it is. A layer the project already has a picture of in its full size (`known`)
 * stays whole, so an update does not move the texture of a mesh that was made before this step existed.
 */
export function tidySeeThrough(file: PsdFile, known: readonly { name: string; width: number; height: number }[] = []): PsdFile {
  if (!isSeeThrough(file.layers)) return file;
  let empty = file.skipped.empty;
  const layers = file.layers.flatMap((layer) => {
    if (known.some((k) => k.name === layer.name && k.width === layer.width && k.height === layer.height)) return [layer];
    const clean = withoutSpecks(layer);
    if (!clean) {
      empty++;
      return [];
    }
    if (known.some((k) => k.name === layer.name)) return [clean];
    return PAIRS.has(layer.name) ? apart(clean) : layer.name === 'objects' ? things(clean) : [clean];
  });
  return { ...file, layers, skipped: { ...file.skipped, empty } };
}
