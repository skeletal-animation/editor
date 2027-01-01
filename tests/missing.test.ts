/** What an AI left out of the layers it made of a picture is found by comparing the two. */
import { describe, expect, it } from 'vitest';
import { findMissing } from '@/core/import/missing';
import { compareWithOriginal } from '@/core/import/original';
import { restoreVisible } from '@/core/import/restore';
import type { MissingPart } from '@/core/import/missing';
import type { PsdFile, PsdLayer, PsdPixels } from '@/core/import/psd';

type Box = [x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]];
const SIZE = 256;
const GREY: Box[4] = [120, 120, 130];
const WOOD: Box[4] = [130, 80, 40];

function picture(boxes: Box[], back?: [number, number, number]): PsdPixels {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  if (back) for (let i = 0; i < data.length; i += 4) data.set([...back, 255], i);
  for (const [x0, y0, x1, y1, rgb] of boxes)
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([...rgb, 255], (y * SIZE + x) * 4);
  return { width: SIZE, height: SIZE, data };
}
const layer = (name: string, box: Box): PsdLayer => ({
  name,
  left: 0,
  top: 0,
  width: SIZE,
  height: SIZE,
  opacity: 1,
  blend: 'normal',
  pixels: picture([box]),
});

const HEAD: Box = [108, 20, 148, 60, [200, 150, 120]];
const CHEST: Box = [100, 60, 156, 150, GREY];
const ARM: Box = [70, 64, 92, 160, [90, 100, 160]];
const LEGS: Box = [104, 150, 152, 240, [60, 60, 70]];
/** A horn on the head, and a staff that the hand holds and that runs behind the legs. */
const HORN: Box = [148, 26, 176, 38, WOOD];
const STAFF: Box = [20, 146, 220, 156, WOOD];
const file: PsdFile = {
  width: SIZE,
  height: SIZE,
  layers: [layer('legwear', LEGS), layer('topwear', CHEST), layer('handwear-r', ARM), layer('headwear', HEAD)],
  hidden: [],
  skipped: { hidden: 0, empty: 0 },
};
const BODY = [LEGS, CHEST, ARM, HEAD];
const compared = (original: PsdPixels, of = file) => {
  const result = compareWithOriginal(of, original);
  if (typeof result === 'string') throw new Error(result);
  return result;
};
const found = (original: PsdPixels): MissingPart[] => findMissing(file, compared(original));
const alpha = ({ layer: l }: MissingPart, x: number, y: number) =>
  x < l.left || y < l.top || x >= l.left + l.width || y >= l.top + l.height
    ? 0
    : l.pixels.data[((y - l.top) * l.width + x - l.left) * 4 + 3];

describe('what the layers of a picture leave out', () => {
  it.each([
    ['cut out', undefined],
    ['on a plain background', [250, 250, 250] as [number, number, number]],
  ])('comes back as layers, with the picture %s', (_, back) => {
    const parts = found(picture([HORN, STAFF, ...BODY], back));
    expect(parts.map((p) => [p.layer.name, p.beside.name])).toEqual(
      expect.arrayContaining([
        ['extra-1', 'headwear'],
        ['objects', 'handwear-r'],
      ]),
    );
    expect(parts).toHaveLength(2);
    const staff = parts.find((p) => p.layer.name === 'objects')!;
    // one staff from end to end: what the hand, the gap and the legs hid is painted in
    for (const x of [24, 60, 80, 96, 110, 128, 145, 170, 215]) expect(alpha(staff, x, 151)).toBeGreaterThan(200);
    expect(alpha(staff, 128, 180)).toBe(0);
    expect(staff.below.name).toBe('legwear');
  });

  it('goes with the thing in a hand it is set along', () => {
    const STICK: Box = [20, 100, 72, 106, WOOD];
    const CANOPY: Box = [44, 66, 70, 100, [150, 20, 40]];
    const umbrella: PsdFile = { ...file, layers: [...file.layers, layer('objects', STICK)] };
    const parts = findMissing(umbrella, compared(picture([...BODY, CANOPY, STICK]), umbrella));
    expect(parts.map((p) => p.beside.name)).toEqual(['objects']);
  });

  it('is nothing when the layers show it all, outlines a few pixels off included', () => {
    const wider = BODY.map(([x0, y0, x1, y1, c]): Box => [x0 - 1, y0 - 1, x1 + 1, y1 + 1, c]);
    expect(found(picture(wider))).toEqual([]);
  });

  it('is found in a picture of another size and shape', () => {
    const big = picture([HORN, ...BODY]);
    // twice the size, without the empty columns on both sides
    const width = 400;
    const data = new Uint8ClampedArray(width * 512 * 4);
    for (let y = 0; y < 512; y++)
      for (let x = 0; x < width; x++) {
        const from = ((y >> 1) * SIZE + ((x + 56) >> 1)) * 4;
        data.set(big.data.subarray(from, from + 4), (y * width + x) * 4);
      }
    const [horn, ...rest] = found({ width, height: 512, data });
    expect(rest).toEqual([]);
    expect(horn.layer.left + horn.layer.width).toBeCloseTo(176, -1);
  });

  it('is not looked for in another picture, or in front of a background like the character', () => {
    expect(compareWithOriginal(file, picture([[60, 20, 200, 240, [20, 200, 40]]]))).toBe('other');
    const busy = picture(BODY, [200, 200, 200]);
    for (let i = 0; i < busy.data.length; i += 4)
      if (busy.data[i] === 200 && busy.data[i + 1] === 200) busy.data.set([(i * 7) % 256, (i * 13) % 256, (i * 29) % 256], i);
    expect(compareWithOriginal(file, busy)).toBe('background');
  });
});

describe('layers an AI painted anew', () => {
  const at = (l: PsdLayer, pixels: PsdPixels, x: number, y: number) => [
    ...pixels.data.slice((y * l.width + x) * 4, (y * l.width + x) * 4 + 4),
  ];
  const tint = ([x0, y0, x1, y1, [r, g, b]]: Box, by: number): Box => [x0, y0, x1, y1, [r + by, g - by, b + by]];
  // the skirt is drawn over the leg although the picture shows the leg in its slit, and over the chest's lower edge, where it belongs
  const CLOTH: Box[4] = [30, 80, 190];
  const SKIRT: Box = [90, 140, 166, 200, CLOTH];
  const LEG: Box = [110, 130, 134, 240, [170, 170, 175]];
  const [leg, chest, skirt] = [layer('legwear', tint(LEG, 12)), layer('topwear', tint(CHEST, 12)), layer('bottomwear', tint(SKIRT, 12))];
  const painted: PsdFile = { ...file, layers: [leg, chest, skirt] };
  // in the picture the skirt is open from y 170 on
  const original = picture([LEG, CHEST, SKIRT, [110, 170, 134, 200, LEG[4]]]);
  const { pixels: changed, moved } = restoreVisible(painted, compared(original, painted));

  it('show the colours of the picture where they can be seen', () => {
    expect(at(chest, changed.get(chest)!, 128, 100)).toEqual([...GREY, 255]);
    expect(at(leg, changed.get(leg)!, 122, 220)).toEqual([...LEG[4], 255]);
    expect(at(skirt, changed.get(skirt)!, 98, 180)).toEqual([...CLOTH, 255]);
  });

  it('are opened where they cover what the picture shows', () => {
    expect(at(skirt, changed.get(skirt)!, 122, 185)[3]).toBe(0);
    expect(at(leg, changed.get(leg)!, 122, 185)).toEqual([...LEG[4], 255]);
    expect(moved).toEqual([]);
  });

  it('go below what they cover wherever the two meet, in one piece', () => {
    const FIST: Box = [60, 100, 90, 130, [210, 170, 140]];
    const SWORD: Box = [20, 108, 200, 122, [90, 60, 40]];
    const [fist, sword] = [layer('handwear-r', FIST), layer('objects', SWORD)];
    const held: PsdFile = { ...file, layers: [chest, fist, sword] };
    const result = restoreVisible(held, compared(picture([CHEST, SWORD, FIST]), held));
    expect(result.moved).toEqual([{ layer: sword, below: fist }]);
    expect(at(sword, result.pixels.get(sword) ?? sword.pixels, 75, 115)).toEqual([...SWORD[4], 255]);
  });

  it('stay as they are where another layer hides them', () => {
    expect(at(chest, changed.get(chest)!, 104, 145)).toEqual(at(chest, chest.pixels, 104, 145));
    expect(chest.pixels).not.toBe(changed.get(chest));
  });
});
