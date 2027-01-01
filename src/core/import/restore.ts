/**
 * An AI that takes a picture apart paints every layer anew. What the picture shows of a layer is put back as it was painted by the artist;
 * only what other layers hide stays the work of the AI. Two things go wrong in such a file:
 * - a layer covers what the picture shows (a skirt drawn over the leg in its slit, a hilt over the fingers): it gets a hole there;
 * - the colours and the lines are a little off: they are taken from the picture.
 */
import { differ, distances, flatten } from './original';
import type { Compared } from './original';
import { islands } from './seeThrough';
import type { PsdFile, PsdLayer, PsdPixels } from './psd';

const OPAQUE = 250;
/** A layer shows something else than the picture from here on; repainting alone is off by less. */
const WRONG = 45;
const FEATURES = /^(?:face|nose|mouth|eyewhite|irides|eyelash|eyebrow)(?:-[lr])?$/;

const [HOLE, RIGHT, UNKNOWN] = [1, 2, 3];

export interface Restored {
  /** The layers that change, each with its new pixels (the same size). */
  pixels: Map<PsdLayer, PsdPixels>;
  /** Layers that belong right below another one than they were, in the order to move them. */
  moved: { layer: PsdLayer; below: PsdLayer }[];
}

/**
 * A layer that hides another one wherever the two meet, while the picture shows the other, is in the wrong place: a hilt lies in the hand,
 * not on it. It goes below. A hole would do in this pose, and take the thing apart when it turns.
 */
function sort(file: PsdFile, px: Uint8ClampedArray, unit: number): { layers: PsdLayer[]; moved: Restored['moved'] } {
  const w = file.width;
  const layers = [...file.layers];
  const moved: Restored['moved'] = [];
  const at = (layer: PsdLayer, x: number, y: number) => {
    const [lx, ly] = [x - layer.left, y - layer.top];
    const from = lx < 0 || ly < 0 || lx >= layer.width || ly >= layer.height ? -1 : (ly * layer.width + lx) * 4;
    return from >= 0 && layer.pixels.data[from + 3] >= 200 ? from : -1;
  };
  for (const layer of file.layers) {
    const k = layers.indexOf(layer);
    const { data } = layer.pixels;
    // for every layer under it: how much would come right, and how much would be hidden that is right now
    const gain = new Array<number>(k).fill(0);
    const loss = new Array<number>(k).fill(0);
    for (let y = Math.max(0, layer.top); y < Math.min(file.height, layer.top + layer.height); y++)
      for (let x = Math.max(0, layer.left); x < Math.min(w, layer.left + layer.width); x++) {
        const from = at(layer, x, y);
        const spot = (y * w + x) * 4;
        if (from < 0 || px[spot + 3] < OPAQUE || layers.slice(k + 1).some((l) => at(l, x, y) >= 0)) continue;
        const own = differ(px, spot, data, from);
        for (let under = k - 1, hidden = false; under >= 0; under--) {
          const other = at(layers[under], x, y);
          if (other >= 0 && !hidden) {
            hidden = true;
            if (own > WRONG && differ(px, spot, layers[under].pixels.data, other) <= 35) gain[under]++;
          }
          if (hidden && own <= 35) loss[under]++;
        }
      }
    const best = gain.indexOf(Math.max(0, ...gain));
    if (best < 0 || gain[best] < 120 * unit * unit || loss[best] > gain[best] * 0.8) continue;
    const below = layers[best];
    layers.splice(k, 1);
    layers.splice(layers.indexOf(below), 0, layer);
    moved.push({ layer, below });
  }
  return { layers, moved };
}

export function restoreVisible(file: PsdFile, { px, unit }: Compared): Restored {
  const { width: w, height: h } = file;
  const { layers, moved } = sort(file, px, unit);
  const { colour, cover, visit } = flatten({ ...file, layers });
  const out = new Map<PsdLayer, PsdPixels>();
  const edit = (layer: PsdLayer) => {
    let pixels = out.get(layer);
    if (!pixels) out.set(layer, (pixels = { ...layer.pixels, data: new Uint8ClampedArray(layer.pixels.data) }));
    return pixels.data;
  };
  const inLayer = (layer: PsdLayer, at: number) => {
    const x = (at % w) - layer.left;
    const y = Math.floor(at / w) - layer.top;
    return x < 0 || y < 0 || x >= layer.width || y >= layer.height ? -1 : (y * layer.width + x) * 4;
  };
  const isLine = (at: number) => Math.max(px[at * 4], px[at * 4 + 1], px[at * 4 + 2]) < 70;
  const off = (at: number) => differ(px, at * 4, colour, at * 3);

  // ---- holes: below what is drawn there, other layers show what the picture shows
  // `keep` is the topmost layer that stays: everything over it is what covers the picture
  const keep = new Int16Array(w * h).fill(-1);
  const less = new Uint8Array(w * h).fill(255);
  const last = new Int16Array(w * h).fill(-1);
  layers.forEach((layer, k) => visit(layer, (at, from) => layer.pixels.data[from + 3] > 8 && (last[at] = k)));
  const drawn = new Float32Array(w * h * 3);
  const solid = new Uint8Array(w * h);
  layers.forEach((layer, k) =>
    visit(layer, (at, from) => {
      const { data } = layer.pixels;
      const alpha = data[from + 3];
      if (!alpha) return;
      for (let c = 0; c < 3; c++) drawn[at * 3 + c] += ((data[from + c] - drawn[at * 3 + c]) * alpha) / 255;
      solid[at] = Math.max(solid[at], alpha);
      if (k >= last[at] || solid[at] < 200) return;
      const d = Math.min(254, differ(px, at * 4, drawn, at * 3));
      if (d <= less[at]) [less[at], keep[at]] = [d, k];
    }),
  );
  const wrong = (at: number) => less[at] <= 35 && cover[at] >= OPAQUE && px[at * 4 + 3] >= OPAQUE && off(at) > WRONG;
  // lines are dark in both: close the small gaps they leave, where the layers below are no worse than what covers them
  const around = distances(wrong, w, h);
  const close = 3 * unit;
  const outside = distances((at) => around[at] > close, w, h);
  // a line that the AI drew a few pixels off is thin; what is covered by mistake is not
  const depth = distances((at) => !wrong(at) && !(outside[at] > close && keep[at] >= 0 && less[at] <= off(at) + 15), w, h);
  const holes = new Uint8Array(w * h);
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || depth[start] <= 2.5 * unit) continue;
    const area = [start];
    seen[start] = 1;
    let deep = 0;
    for (let i = 0; i < area.length; i++) {
      const at = area[i];
      if (depth[at] > 2.5 * unit) deep++;
      const x = at % w;
      for (const next of [x > 0 ? at - 1 : -1, x < w - 1 ? at + 1 : -1, at - w, at + w])
        if (next >= 0 && next < seen.length && !seen[next] && depth[next] > 0) {
          seen[next] = 1;
          area.push(next);
        }
    }
    if (deep >= 30 * unit * unit) for (const at of area) holes[at] = 1;
  }
  // from there on, as far as the layers below are the better match: shades can be alike
  const grown = [...holes.keys()].filter((at) => holes[at]);
  for (let i = 0; i < grown.length; i++) {
    const at = grown[i];
    const x = at % w;
    for (const near of [x > 0 ? at - 1 : -1, x < w - 1 ? at + 1 : -1, at - w, at + w])
      if (
        near >= 0 &&
        near < holes.length &&
        !holes[near] &&
        px[near * 4 + 3] >= OPAQUE &&
        less[near] <= 35 &&
        off(near) > 25 &&
        less[near] < off(near) * 0.6
      ) {
        holes[near] = 1;
        grown.push(near);
      }
  }
  // the rim of such a hole: what the picture shows there is the edge of the layer below, which the AI drew a little too small
  const rim = new Map<number, number>();
  let front = [...holes.keys()].filter((at) => holes[at]).map((at): [number, number] => [at, keep[at]]);
  for (let step = 0; step < 24 * unit && front.length; step++) {
    const next: [number, number][] = [];
    for (const [at, k] of front) {
      const x = at % w;
      for (const near of [x > 0 ? at - 1 : -1, x < w - 1 ? at + 1 : -1, at - w, at + w]) {
        if (near < 0 || near >= holes.length || holes[near] || rim.has(near) || px[near * 4 + 3] < OPAQUE || inLayer(layers[k], near) < 0)
          continue;
        // the outline is close by; further out only what the covering clearly has wrong
        if (off(near) <= WRONG && (step >= 7 * unit || (off(near) <= 30 && !isLine(near)))) continue;
        // no further than the covering goes
        if (last[near] <= k) continue;
        rim.set(near, k);
        next.push([near, k]);
      }
    }
    front = next;
  }
  for (const [at, k] of rim) {
    const from = inLayer(layers[k], at);
    edit(layers[k]).set([px[at * 4], px[at * 4 + 1], px[at * 4 + 2], 255], from);
    holes[at] = 1;
    keep[at] = k;
  }
  const isSolid = (layer: PsdLayer, at: number) => {
    const from = inLayer(layer, at);
    return from >= 0 && layer.pixels.data[from + 3] >= 200;
  };
  const shownAbove = (at: number, k: number) => layers.some((layer, i) => i > k && !(holes[at] && keep[at] < i) && isSolid(layer, at));
  // where something else lies over the covering the picture cannot tell: it goes on there the way it is around that place
  const hidden: [PsdLayer, number[]][] = [];
  layers.forEach((layer, k) => {
    if (FEATURES.test(layer.name)) return;
    const state = new Uint8Array(w * h);
    let cut = false;
    visit(layer, (at, from) => {
      if (layer.pixels.data[from + 3] < 200) return;
      state[at] = holes[at] && keep[at] < k ? HOLE : last[at] > k && shownAbove(at, k) ? UNKNOWN : RIGHT;
      cut ||= state[at] === HOLE;
    });
    if (!cut) return;
    // the nearer of the two decides, the ragged rim of both left out
    const near = (kind: number) => {
      const inside = distances((at) => state[at] !== kind, w, h);
      return distances((at) => inside[at] > 3 * unit, w, h);
    };
    const [toHole, toRight] = [near(HOLE), near(RIGHT)];
    const gone: number[] = [];
    for (let at = 0; at < state.length; at++)
      if (state[at] === UNKNOWN && toHole[at] < toRight[at] && layers.some((l, i) => i < k && isSolid(l, at))) gone.push(at);
    if (gone.length) hidden.push([layer, gone]);
  });
  layers.forEach((layer, k) => {
    const gone: number[] = [];
    visit(layer, (at, from) => {
      if (holes[at] && keep[at] < k && layer.pixels.data[from + 3]) gone.push(from);
    });
    if (!gone.length) return;
    const data = edit(layer);
    for (const from of gone) data[from + 3] = 0;
    // a loose patch that is mostly wrong is wrong as a whole
    for (const { pixels } of islands(layer.pixels, 0))
      if (pixels.filter((i) => !data[i * 4 + 3]).length > pixels.length / 2) for (const i of pixels) data[i * 4 + 3] = 0;
    // and so are the scraps the holes leave, as long as something is under them
    const before = islands(layer.pixels, 0).length;
    const scraps = islands({ ...layer.pixels, data }, 0);
    if (scraps.length > before)
      for (const { pixels } of scraps) {
        if (pixels.length > 600 * unit * unit) continue;
        const spots = pixels.map((i) => (Math.floor(i / layer.width) + layer.top) * w + (i % layer.width) + layer.left);
        if (
          pixels.length < 40 * unit * unit ||
          spots.filter((at) => keep[at] >= 0 && keep[at] < k && less[at] <= off(at) + 15).length > pixels.length * 0.6
        )
          for (const i of pixels) data[i * 4 + 3] = 0;
      }
  });

  for (const [layer, gone] of hidden) {
    const data = edit(layer);
    for (const at of gone) data[inLayer(layer, at) + 3] = 0;
  }

  // ---- colours: every pixel of the layer that is seen there. The features of a face lie on each other and move little: they count as one
  const feature = layers.map((l) => FEATURES.test(l.name));
  const top = new Int16Array(w * h).fill(-1);
  layers.forEach((layer, k) => {
    const { data } = out.get(layer) ?? layer.pixels;
    visit(layer, (at, from) => {
      const alpha = data[from + 3];
      if (alpha >= OPAQUE) top[at] = k;
      else if (alpha > 8 && !(feature[k] && feature[top[at]])) top[at] = -1;
    });
  });
  const part = (at: number) => (feature[top[at]] ? -2 : top[at]);
  const inner = distances(
    (at) => (at % w < w - 1 && part(at + 1) !== part(at)) || (at + w < top.length && part(at + w) !== part(at)),
    w,
    h,
  );
  const paint = (layer: PsdLayer, at: number, from: number) => {
    const d = differ(px, at * 4, layer.pixels.data, from);
    // at its edge the picture may already show the neighbour, which must not stick to this layer when it moves; a dark outline may
    const share = inner[at] > 3 * unit || isLine(at) ? 1 : Math.max(0, Math.min(1, (WRONG + 15 - d) / 30));
    if (!share) return;
    const data = edit(layer);
    for (let c = 0; c < 3; c++) data[from + c] += (px[at * 4 + c] - data[from + c]) * share;
  };
  for (let at = 0; at < top.length; at++)
    if (top[at] >= 0 && px[at * 4 + 3] >= OPAQUE) paint(layers[top[at]], at, inLayer(layers[top[at]], at));
  // the soft parts of the features over that, such as lashes
  layers.forEach((layer, k) => {
    if (!feature[k]) return;
    visit(layer, (at, from) => {
      const alpha = layer.pixels.data[from + 3];
      if (alpha > 8 && alpha < OPAQUE && k > top[at] && feature[top[at]] && px[at * 4 + 3] >= OPAQUE) paint(layer, at, from);
    });
  });
  return { pixels: out, moved };
}
