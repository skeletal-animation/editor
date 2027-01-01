/** Files an AI took apart: specks wiped, pairs of limbs cut in two, and a file by anyone else left exactly as it is. */
import { describe, expect, it } from 'vitest';
import type { PsdFile, PsdLayer } from '@/core/import/psd';
import { tidySeeThrough } from '@/core/import/seeThrough';

type Box = [left: number, top: number, right: number, bottom: number, alpha?: number];

/** A layer as big as the document with boxes painted on it. */
function layer(name: string, ...boxes: Box[]): PsdLayer {
  const size = 100;
  const data = new Uint8ClampedArray(size * size * 4);
  for (const [x0, y0, x1, y1, alpha = 255] of boxes)
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([x, y, 7, alpha], (y * size + x) * 4);
  return { name, left: 0, top: 0, width: size, height: size, opacity: 1, blend: 'normal', pixels: { width: size, height: size, data } };
}
const file = (...layers: PsdLayer[]): PsdFile => ({ width: 100, height: 100, layers, hidden: [], skipped: { hidden: 0, empty: 0 } });
const SPECK: Box = [98, 98, 100, 100, 20];
const TOP = layer('topwear', [30, 10, 70, 50], SPECK);
const SKIRT = layer('bottomwear', [30, 45, 70, 70], SPECK);
const box = (l: PsdLayer) => [l.left, l.top, l.left + l.width, l.top + l.height];
const names = (f: PsdFile) => f.layers.map((l) => l.name);
const alphaAt = (l: PsdLayer, x: number, y: number) =>
  x < l.left || y < l.top || x >= l.left + l.width || y >= l.top + l.height
    ? 0
    : l.pixels.data[((y - l.top) * l.width + x - l.left) * 4 + 3];

describe('a file See-through wrote', () => {
  it('loses its specks, and the layers that are nothing else', () => {
    const out = tidySeeThrough(file(layer('ears-l', SPECK), TOP, SKIRT, layer('headwear', [40, 0, 60, 10])));
    expect(names(out)).toEqual(['topwear', 'bottomwear', 'headwear']);
    expect(box(out.layers[0])).toEqual([30, 10, 70, 50]);
    expect([...out.layers[0].pixels.data.slice(0, 4)]).toEqual([30, 10, 7, 255]);
    expect(out.skipped.empty).toBe(1);
  });

  it('gets a left and a right leg, the left one on the right of the picture, in the place of the pair', () => {
    const out = tidySeeThrough(file(TOP, layer('legwear', [32, 50, 45, 95], [55, 50, 68, 95], SPECK), SKIRT));
    expect(names(out)).toEqual(['topwear', 'legwear-r', 'legwear-l', 'bottomwear']);
    expect(box(out.layers[1])).toEqual([32, 50, 45, 95]);
    expect(box(out.layers[2])).toEqual([55, 50, 68, 95]);
  });

  it('parts trousers that are one piece at the top in the middle, without a gap where they meet', () => {
    const whole = layer('legwear', [32, 50, 68, 62], [32, 62, 46, 95], [54, 62, 68, 95]);
    const out = tidySeeThrough(file(TOP, whole, SKIRT));
    const [right, left] = [out.layers[1], out.layers[2]];
    for (let y = 0; y < 100; y++)
      for (let x = 0; x < 100; x++)
        expect(Math.max(alphaAt(right, x, y), alphaAt(left, x, y))).toBe(whole.pixels.data[(y * 100 + x) * 4 + 3]);
    expect(right.left + right.width).toBeGreaterThan(50);
    expect(right.left + right.width).toBeLessThan(54);
    expect(alphaAt(right, 60, 80)).toBe(0);
    expect(alphaAt(left, 40, 80)).toBe(0);
  });

  it('keeps legs whole that one cannot tell apart', () => {
    expect(names(tidySeeThrough(file(TOP, layer('legwear', [40, 50, 60, 95]), SKIRT)))).toContain('legwear');
  });

  it('parts legs that touch all the way down along the line drawn between them', () => {
    const legs = layer('legwear', [30, 50, 70, 95]);
    // light trousers, and a dark line that wanders from the crotch down
    for (let y = 50; y < 95; y++)
      for (let x = 30; x < 70; x++) {
        const line = Math.abs(x - (48 + Math.round(Math.sin(y / 9) * 3))) <= 1 && y >= 60;
        legs.pixels.data.set(line ? [20, 20, 25] : [150, 150, 160], (y * 100 + x) * 4);
      }
    const out = tidySeeThrough(file(TOP, legs, SKIRT));
    expect(names(out)).toEqual(['topwear', 'legwear-r', 'legwear-l', 'bottomwear']);
    const [right, left] = [out.layers[1], out.layers[2]];
    for (const y of [70, 80, 90]) {
      const middle = 48 + Math.round(Math.sin(y / 9) * 3);
      expect([alphaAt(right, middle - 4, y), alphaAt(left, middle - 4, y)]).toEqual([255, 0]);
      expect([alphaAt(right, middle + 4, y), alphaAt(left, middle + 4, y)]).toEqual([0, 255]);
    }
  });

  it('gets a layer for each thing in the hands, one that runs behind the body in a single one', () => {
    // a sword on the left, a staff in two pieces with a knob at its end, and a crumb beside the sword
    const held = layer('objects', [10, 40, 14, 95], [20, 20, 45, 23], [60, 20, 80, 23], [84, 17, 92, 25], [17, 60, 18, 61]);
    const out = tidySeeThrough(file(TOP, SKIRT, layer('headwear', [40, 0, 60, 10]), held));
    expect(names(out).slice(3).sort()).toEqual(['objects', 'objects-2']);
    expect(
      out.layers
        .slice(3)
        .map(box)
        .sort((a, b) => a[0] - b[0]),
    ).toEqual([
      [10, 40, 18, 95],
      [20, 17, 92, 25],
    ]);
  });

  it('keeps the size and the layers of a project that has them already', () => {
    const legs = layer('legwear', [32, 50, 45, 95], [55, 50, 68, 95], SPECK);
    const source = file(TOP, legs, SKIRT);
    const known = source.layers.map(({ name, width, height }) => ({ name, width, height }));
    expect(tidySeeThrough(source, known).layers).toEqual(source.layers);
  });
});

it('a file with names of its own is not touched', () => {
  const source = file(layer('legwear', [32, 50, 45, 95], [55, 50, 68, 95], SPECK), layer('body', [30, 10, 70, 50], SPECK));
  expect(tidySeeThrough(source)).toBe(source);
});
