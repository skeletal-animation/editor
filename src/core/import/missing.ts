/**
 * What a layered file left out of the picture it was made from. An AI that takes a character apart drops things it has no name for (a bow,
 * antlers, a quiver): where the picture shows the character and no layer does, that part of the picture becomes a layer of its own.
 */
import { differ, distances, SOLID } from './original';
import type { Compared } from './original';
import type { PsdFile, PsdLayer } from './psd';

export interface MissingPart {
  layer: PsdLayer;
  /** The layer of the file it belongs to: it moves with that one. */
  beside: PsdLayer;
  /** The layer it goes right below: the lowest one it runs under, which hides the seam. */
  below: PsdLayer;
}

export function findMissing(file: PsdFile, { px, cover, visit, unit }: Compared): MissingPart[] {
  const { width: w, height: h } = file;
  const away = distances((at) => cover[at] >= 40, w, h);
  // the AI's outline wanders by a few pixels: a part counts from a little further out, and then up to the layers
  const missing = (at: number) => cover[at] < SOLID && px[at * 4 + 3] > 24;
  const core = (at: number) => missing(at) && px[at * 4 + 3] >= SOLID && away[at] > 5 * unit;
  const reach = distances(core, w, h);
  const owner = new Int32Array(w * h);
  const parts: number[][] = [];
  for (let start = 0; start < owner.length; start++) {
    if (owner[start] || !core(start)) continue;
    const id = parts.length + 1;
    const area = [start];
    owner[start] = id;
    for (let k = 0; k < area.length; k++) {
      const at = area[k];
      const x = at % w;
      const y = (at - x) / w;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++)
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const next = ny * w + nx;
          if (owner[next] || !missing(next) || reach[next] > 8 * unit) continue;
          owner[next] = id;
          area.push(next);
        }
    }
    parts.push(area);
  }

  const pieces = parts.filter((area) => area.filter((at) => away[at] > 5 * unit).length >= 120 * unit * unit);
  const pieceOf = new Int32Array(w * h).fill(-1);
  pieces.forEach((area, i) => area.forEach((at) => (pieceOf[at] = i)));
  const touch = Math.round(4 * unit);
  const chest = file.layers.find((l) => l.name === 'topwear');
  /** The layers something runs under, the one it touches most first. */
  const meets = (near: Float32Array) =>
    file.layers
      .flatMap((layer) => {
        const seen: number[] = [];
        visit(layer, (at, from) => {
          if (near[at] <= touch && layer.pixels.data[from + 3] >= SOLID) seen.push(at);
        });
        return seen.length > 8 * unit ? [{ layer, seen }] : [];
      })
      .sort((a, b) => b.seen.length - a.seen.length);
  const isArm = (layer: PsdLayer) => layer.name.startsWith('handwear');
  const held = pieces.map((_, i) => {
    const near = distances((at) => pieceOf[at] === i, w, h);
    return chest && meets(near).find(({ layer, seen }) => isArm(layer) && atHand(layer, chest, seen, w))?.layer;
  });

  // a long thing in a hand that runs behind the body comes out of it in pieces: those whose ends run into each other are one
  const group = pieces.map((_, i) => i);
  const bridges: [Cut, Cut][] = [];
  const cuts = pieces.flatMap((area, i) => cutsOf(area, i, px, away, w, unit));
  const pairs = cuts.flatMap((a, i) =>
    cuts.slice(i + 1).flatMap((b): [Cut, Cut][] => {
      if (a.piece === b.piece || !meet(a, b, unit)) return [];
      const hidden = path(a, b).every(([x, y]) => {
        const at = Math.round(y) * w + Math.round(x);
        return cover[at] >= SOLID || pieceOf[at] === a.piece || pieceOf[at] === b.piece;
      });
      return hidden ? [[a, b]] : [];
    }),
  );
  pairs.sort(([a, b], [c, d]) => gap(a, b) - gap(c, d));
  const inHand = (i: number) => held.some((arm, k) => arm && group[k] === group[i]);
  for (let next = 0; next >= 0;) {
    next = pairs.findIndex(([a, b]) => group[a.piece] !== group[b.piece] && (inHand(a.piece) || inHand(b.piece)));
    if (next < 0) break;
    const [pair] = pairs.splice(next, 1);
    if (bridges.flat().some((cut) => pair.includes(cut))) continue;
    bridges.push(pair);
    const [to, from] = pair.map((cut) => group[cut.piece]);
    group.forEach((g, i) => (group[i] = g === from ? to : g));
  }

  const names = new Set(file.layers.map((l) => l.name));
  let extra = 0;
  return [...new Set(group)].flatMap((id): MissingPart[] => {
    const mine = new Uint8Array(w * h);
    pieces.forEach((area, i) => group[i] === id && area.forEach((at) => (mine[at] = 1)));
    const near = distances((at) => mine[at] === 1, w, h);
    const met = meets(near);
    if (!met.length) return [];
    const hand = held.find((arm, i) => arm && group[i] === id);
    // a big thing behind an arm (a quiver at the shoulder) is carried by the body, a twig on the sleeve by the arm
    const [first] = met;
    const armArea = isArm(first.layer) ? first.layer.pixels.data.filter((v, i) => i % 4 === 3 && v >= SOLID).length : Infinity;
    const size = pieces.reduce((sum, area, i) => sum + (group[i] === id ? area.length : 0), 0);
    // what is set along a thing in a hand is part of it: the canopy on the stick of an umbrella
    const around = met.reduce((sum, m) => sum + m.seen.length, 0);
    const thing = met.find(({ layer, seen }) => /^objects(-\d+)?$/.test(layer.name) && seen.length >= around * 0.25)?.layer;
    const beside = hand ?? thing ?? (chest && size > armArea * 0.1 ? chest : first.layer);
    const below = file.layers.find((layer) => met.some((m) => m.layer === layer))!;
    const out = px.slice();
    // a little of it goes on under the layers, so that no gap shows when they turn
    for (let at = 0; at < mine.length; at++) if (near[at] <= touch && cover[at] >= 40 && px[at * 4 + 3] > 24) mine[at] = 1;
    const joined = bridges.filter(([a]) => group[a.piece] === id).map((pair) => pair.map((cut) => trim(cut, mine, w, unit)) as [Cut, Cut]);
    for (const [a, b] of joined) bridge(a, b, px, out, mine, w, h);
    let name = hand ? 'objects' : `extra-${++extra}`;
    for (let n = 2; names.has(name); n++) name = `objects-${n}`;
    names.add(name);
    return [{ layer: crop(mine, out, w, name), beside, below }];
  });
}

/** Where a piece runs under the layers: the middle of that edge, how wide it is, and which way the piece is heading there. */
interface Cut {
  piece: number;
  at: [number, number];
  heading: [number, number];
  width: number;
  colour: [number, number, number];
  inside: number[];
}

function cutsOf(area: number[], piece: number, px: Uint8ClampedArray, away: Float32Array, w: number, unit: number): Cut[] {
  const left = new Set(area.filter((at) => away[at] <= 2.5 && px[at * 4 + 3] >= SOLID));
  const cuts: Cut[] = [];
  for (const start of left) {
    const edge = [start];
    left.delete(start);
    for (let k = 0; k < edge.length; k++)
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const next = edge[k] + dy * w + dx;
          if (left.delete(next)) edge.push(next);
        }
    if (edge.length < 6 * unit) continue;
    const mean = (list: number[]): [number, number] => [
      list.reduce((t, at) => t + (at % w), 0) / list.length,
      list.reduce((t, at) => t + Math.floor(at / w), 0) / list.length,
    ];
    const at = mean(edge);
    const inside = area.filter((p) => Math.hypot((p % w) - at[0], Math.floor(p / w) - at[1]) <= 28 * unit && px[p * 4 + 3] >= 200);
    if (!inside.length) continue;
    const back = mean(inside);
    const length = Math.hypot(at[0] - back[0], at[1] - back[1]);
    if (length < 4 * unit) continue;
    const heading: [number, number] = [(at[0] - back[0]) / length, (at[1] - back[1]) / length];
    const across = edge.map((p) => (Math.floor(p / w) - at[1]) * heading[0] - ((p % w) - at[0]) * heading[1]);
    const width = Math.max(...across) - Math.min(...across) + 1;
    const colour = [0, 1, 2].map((c) => inside.reduce((t, p) => t + px[p * 4 + c], 0) / inside.length) as Cut['colour'];
    cuts.push({ piece, at, heading, width, colour, inside });
  }
  return cuts;
}

/** Takes the last bit of a piece off, where the outline of the layer over it got into the picture; the bridge starts from there. */
function trim(cut: Cut, mine: Uint8Array, w: number, unit: number): Cut {
  const back = 7 * unit;
  const reach = Math.ceil(cut.width / 2 + 14 * unit);
  const [cx, cy] = cut.at.map(Math.round);
  const beyond = (x: number, y: number) => (x - cut.at[0]) * cut.heading[0] + (y - cut.at[1]) * cut.heading[1] > -back;
  for (let y = cy - reach; y <= cy + reach; y++)
    for (let x = cx - reach; x <= cx + reach; x++)
      if (x >= 0 && x < w && y >= 0 && y * w + x < mine.length && beyond(x, y)) mine[y * w + x] = 0;
  const inside = cut.inside.filter((p) => !beyond(p % w, Math.floor(p / w)));
  return inside.length ? { ...cut, at: [cut.at[0] - cut.heading[0] * back, cut.at[1] - cut.heading[1] * back], inside } : cut;
}

const gap = (a: Cut, b: Cut) => Math.hypot(b.at[0] - a.at[0], b.at[1] - a.at[1]);

/** Whether two cut ends look like one thing that goes on behind the body. */
function meet(a: Cut, b: Cut, unit: number): boolean {
  const d = gap(a, b);
  if (d > 220 * unit || Math.max(a.width, b.width) > Math.min(a.width, b.width) * 2.5) return false;
  const way = [(b.at[0] - a.at[0]) / (d || 1), (b.at[1] - a.at[1]) / (d || 1)];
  const facing = (h: [number, number], sign: 1 | -1) => (h[0] * way[0] + h[1] * way[1]) * sign;
  // close ends may be off to the side by their own width
  const enough = d < 50 * unit ? 0.3 : 0.7;
  return facing(a.heading, 1) > enough && facing(b.heading, -1) > enough && differ(a.colour, 0, b.colour) < 60;
}

/** A smooth way from one end to the other that leaves and arrives the way the two are heading. */
function path(a: Cut, b: Cut): [number, number][] {
  const d = gap(a, b);
  const steps = Math.max(2, Math.ceil(d * 2));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const [p, q] = [t * t * (3 - 2 * t), t * (1 - t) * d];
    // both headings point into the gap
    const on = (k: 0 | 1) => a.at[k] * (1 - p) + b.at[k] * p + q * ((1 - t) * a.heading[k] + t * b.heading[k]);
    return [on(0), on(1)];
  });
}

/** Paints what is behind the body between two ends: the colours across the one end run over into those of the other. */
function bridge(a: Cut, b: Cut, px: Uint8ClampedArray, out: Uint8ClampedArray, mine: Uint8Array, w: number, h: number) {
  const profile = (cut: Cut, flip: 1 | -1) => {
    const n = Math.max(3, Math.ceil(cut.width * 2));
    return Array.from({ length: n }, (_, i) => {
      const side = ((i + 0.5) / n - 0.5) * cut.width * flip;
      // a little inside the piece, past the soft edge
      const [x, y] = [cut.at[0] - cut.heading[0] * 4 - cut.heading[1] * side, cut.at[1] - cut.heading[1] * 4 + cut.heading[0] * side];
      let best = cut.inside[0];
      let least = Infinity;
      for (const p of cut.inside) {
        const far = Math.hypot((p % w) - x, Math.floor(p / w) - y);
        if (far < least) [best, least] = [p, far];
      }
      return best * 4;
    });
  };
  const [from, to] = [profile(a, 1), profile(b, -1)];
  const way = path(a, b);
  const painted = new Map<number, number[]>();
  way.forEach(([x, y], i) => {
    const t = i / (way.length - 1);
    const [p, q] = [way[Math.max(0, i - 1)], way[Math.min(way.length - 1, i + 1)]];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const width = a.width * (1 - t) + b.width * t;
    const n = Math.max(3, Math.ceil(width * 2));
    for (let k = 0; k < n; k++) {
      const s = (k + 0.5) / n;
      const side = (s - 0.5) * width;
      const [cx, cy] = [Math.round(x - ((q[1] - p[1]) / l) * side), Math.round(y + ((q[0] - p[0]) / l) * side)];
      const at = cy * w + cx;
      if (cx < 0 || cy < 0 || cx >= w || cy >= h || mine[at]) continue;
      const [f, g] = [from[Math.floor(s * from.length)], to[Math.floor(s * to.length)]];
      painted.set(at, [0, 1, 2].map((c) => px[f + c] * (1 - t) + px[g + c] * t)); // prettier-ignore
    }
  });
  for (const [at, colour] of painted) {
    mine[at] = 1;
    out.set([...colour, 255], at * 4);
  }
}

/** Whether the places `seen` of an arm are at its hand: the end that is furthest from the chest. */
function atHand(arm: PsdLayer, chest: PsdLayer, seen: number[], w: number): boolean {
  const [cx, cy] = [chest.left + chest.width / 2, chest.top + chest.height / 3];
  const far: number[] = [];
  for (let y = 0; y < arm.height; y += 2)
    for (let x = 0; x < arm.width; x += 2)
      if (arm.pixels.data[(y * arm.width + x) * 4 + 3] >= SOLID) far.push(Math.hypot(arm.left + x - cx, arm.top + y - cy));
  const reach = far.reduce((m, d) => Math.max(m, d), 0);
  const close = far.reduce((m, d) => Math.min(m, d), Infinity);
  const hand = seen.filter((at) => Math.hypot((at % w) - cx, Math.floor(at / w) - cy) > close + (reach - close) * 0.75);
  return hand.length >= Math.max(10, seen.length * 0.3);
}

function crop(mine: Uint8Array, px: Uint8ClampedArray, w: number, name: string): PsdLayer {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
  for (let at = 0; at < mine.length; at++) {
    if (!mine[at]) continue;
    const x = at % w;
    const y = (at - x) / w;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const [width, height] = [x1 - x0 + 1, y1 - y0 + 1];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y0 + y) * w + x0 + x;
      if (mine[at]) data.set(px.subarray(at * 4, at * 4 + 4), (y * width + x) * 4);
    }
  return { name, left: x0, top: y0, width, height, opacity: 1, blend: 'normal', pixels: { width, height, data } };
}
