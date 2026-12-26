import assert from 'node:assert/strict';
import test from 'node:test';
import { splitLayers, type Layers, type Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import { composite } from '../../../libs/scenaria/scene/composite.ts';
import type { Sprite } from '../../../libs/scenaria/scene/drawing.ts';

type Size = { width: number; height: number };
type Rgb = [number, number, number];

const size: Size = { width: 60, height: 40 };

function paint(channels: 1 | 3 | 4, at: (x: number, y: number) => number[], dimensions: Size = size): Picture {
  const { width, height } = dimensions;
  const pixels = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.set(at(x, y), (y * width + x) * channels);
  }
  return { width, height, pixels };
}

const flat = (color: Rgb, dimensions?: Size) => paint(3, () => color, dimensions);
const coverage = (at: (x: number, y: number) => number, dimensions?: Size) => paint(1, (x, y) => [at(x, y)], dimensions);
const none = coverage(() => 0);

// A soft box: full inside, one ring at each of two part values.
function box(left: number, top: number, right: number, bottom: number) {
  return coverage((x, y) => {
    const out = Math.max(left - x, x - right, top - y, y - bottom, 0);
    return [255, 170, 60][out] ?? 0;
  });
}

// Draw with the app's own composite, back to front.
function reassemble(layers: Layers, dimensions: Size = size, hide: string[] = [], move = { x: 0, y: 0 }) {
  const images = new Map<string, Uint8Array>();
  const sprites: Sprite[] = [];
  for (const name of ['background', 'panel', 'frame', 'foreground'] as const) {
    const pixels = layers[name];
    if (!pixels || hide.includes(name)) continue;
    images.set(name, pixels);
    const shift = name === 'foreground' ? move : { x: 0, y: 0 };
    sprites.push({
      elementId: name, kind: 'artwork', imageId: name, size: dimensions, opacity: 1, tint: '#ffffff',
      transform: { a: 1, b: 0, c: 0, d: 1, tx: shift.x, ty: shift.y },
    });
  }
  return composite(dimensions, sprites, images);
}

const rgbAt = (rgba: Uint8Array, x: number, y: number, width = size.width) =>
  [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
const alphaAt = (rgba: Uint8Array, x: number, y: number, width = size.width) => rgba[(y * width + x) * 4 + 3]!;
const colorAt = (picture: Picture, x: number, y: number) =>
  [...picture.pixels.subarray((y * picture.width + x) * 3, (y * picture.width + x) * 3 + 3)];

// Known layers: scenery, a panel, a frame of rails around it and a foreground object over the left rail.
const scenery = (x: number, y: number): Rgb => [40 + x, 90 + y, 140];
const panelColor: Rgb = [70, 60, 50];
const rail: Rgb = [200, 160, 40];
const object: Rgb = [30, 180, 90];
const inBox = (x: number, y: number, l: number, t: number, r: number, b: number) => x >= l && x <= r && y >= t && y <= b;
const mask = coverage((x, y) => inBox(x, y, 20, 12, 44, 30) ? 255 : inBox(x, y, 19, 11, 45, 31) ? 128 : 0);
const panel = box(18, 10, 46, 32);
const frameBox = box(16, 8, 48, 34);
const frame = coverage((x, y) => inBox(x, y, 20, 12, 44, 30) ? 0 : frameBox.pixels[y * size.width + x]!);
const foreground = box(8, 20, 22, 34);
const painted = (x: number, y: number): Rgb => inBox(x, y, 28, 18, 34, 24) ? [255, 0, 255] : panelColor;

const over = (top: Rgb, alpha: number, under: number[]): Rgb =>
  top.map((value, i) => value * alpha / 255 + under[i]! * (1 - alpha / 255)) as Rgb;
const at = (picture: Picture, x: number, y: number) => picture.pixels[y * size.width + x]!;
const stack = (x: number, y: number) => {
  let color: number[] = scenery(x, y);
  color = over(painted(x, y), at(panel, x, y), color);
  color = over(rail, at(frame, x, y), color);
  color = over(object, at(foreground, x, y), color);
  return color.map(Math.round) as Rgb;
};
const concept = paint(3, stack);
const backgroundFill = paint(3, scenery);
const frameFill = flat(rail);
const panelFill = flat(panelColor);

const input = { concept, foreground, background: backgroundFill, frame: { coverage: frame, fill: frameFill }, panel, panelFill, reelMask: mask };
const bare = { concept, foreground, background: backgroundFill, reelMask: mask };

function outside(check: (x: number, y: number) => void) {
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) if (at(mask, x, y) === 0) check(x, y);
  }
}

function within(actual: number[], expected: number[], tolerance: number, message: string) {
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]!) <= tolerance, `${message}: ${actual} vs ${expected}`));
}

const clean = { over10: 0, clamped: 0, faults: 0 };

test('known soft layers and a panel reassemble within 1 level outside the reel area', () => {
  const layers = splitLayers(input);
  const drawn = reassemble(layers);
  outside((x, y) => within(rgbAt(drawn, x, y), colorAt(concept, x, y), 1, `${x},${y}`));
  assert.deepEqual(layers.measures, { atRest: clean, transparentBackground: 0, frameInReelArea: 0 });
});

test('inside the reel area the frame is clear and the panel shows no painted symbol', () => {
  const layers = splitLayers(input);
  for (let y = 12; y <= 30; y++) {
    for (let x = 20; x <= 44; x++) {
      assert.equal(alphaAt(layers.frame!, x, y), 0);
      assert.equal(alphaAt(layers.panel!, x, y), 255);
      assert.deepEqual(rgbAt(layers.panel!, x, y), panelColor);
    }
  }
});

test('frame coverage given inside the reel area is removed', () => {
  const layers = splitLayers({ ...input, frame: { coverage: coverage(() => 255), fill: frameFill } });
  assert.equal(alphaAt(layers.frame!, 30, 20), 0);
  assert.equal(alphaAt(layers.frame!, 5, 5), 255);
  assert.equal(layers.measures.frameInReelArea, 0);
});

test('hiding or moving the foreground shows the fill, with no foreground color at its old edge', () => {
  const layers = splitLayers(input);
  const hidden = reassemble(layers, size, ['foreground']);
  const moved = reassemble(layers, size, [], { x: 30, y: -15 });
  outside((x, y) => {
    const behind = over(rail, at(frame, x, y), over(panelColor, at(panel, x, y), scenery(x, y))).map(Math.round);
    const source = colorAt(concept, x, y);
    const expected = at(foreground, x, y) ? behind : source;
    within(rgbAt(hidden, x, y), expected, 1, `hidden ${x},${y}`);
    // The moved object lands above and to the right of these pixels.
    if (x < 30 && y > 20) within(rgbAt(moved, x, y), expected, 1, `moved ${x},${y}`);
  });
});

test('the frame gives way steadily along the soft mask edge', () => {
  const values = [0, 1, 64, 128, 253, 254, 255];
  const dimensions = { width: values.length, height: 1 };
  const layers = splitLayers({
    concept: flat(rail, dimensions), foreground: coverage(() => 0, dimensions), background: flat([0, 0, 0], dimensions),
    frame: { coverage: coverage(() => 255, dimensions), fill: flat(rail, dimensions) },
    reelMask: coverage(x => values[x]!, dimensions),
  });
  assert.deepEqual(values.map((_, x) => alphaAt(layers.frame!, x, 0, values.length)), [255, 254, 191, 127, 2, 0, 0]);
  assert.deepEqual(rgbAt(layers.frame!, 3, 0, values.length), rail);
  assert.equal(layers.measures.frameInReelArea, 0);
});

test('a separated panel takes the painted panel once, with or without a foreground over it', () => {
  const dimensions = { width: 1, height: 1 };
  const run = (over: number, own: number) => splitLayers({
    concept: flat([0, 0, 0], dimensions), foreground: coverage(() => over, dimensions), background: flat([0, 0, 0], dimensions),
    panel: coverage(() => own, dimensions), panelFill: flat([255, 255, 255], dimensions), reelMask: coverage(() => 128, dimensions),
  });
  // Half the panel's own coverage shows through the half that the mask leaves.
  for (const layers of [run(0, 128), run(1, 128)]) {
    assert.deepEqual([...layers.panel!], [255, 255, 255, 192]);
    assert.deepEqual(rgbAt(reassemble(layers, dimensions, ['foreground']), 0, 0, 1), [192, 192, 192]);
  }
  // Its own color is the fill here too, since no panel pixel lies outside the reel area.
  assert.deepEqual([...run(0, 0).panel!], [255, 255, 255, 128]);
  assert.deepEqual([...run(0, 255).panel!], [255, 255, 255, 255]);
});

test('a separated panel mixes its own color from outside the reel area into the painted panel', () => {
  const dimensions = { width: 2, height: 1 };
  const run = (own: number) => splitLayers({
    concept: paint(3, x => x ? [255, 0, 0] : [0, 0, 0], dimensions), foreground: coverage(() => 0, dimensions),
    background: flat([0, 0, 0], dimensions), panel: coverage(x => x ? own : 255, dimensions),
    panelFill: flat([255, 255, 255], dimensions), reelMask: coverage(x => x ? 128 : 0, dimensions),
  }).panel!;
  assert.deepEqual([...run(255)], [0, 0, 0, 255, 128, 128, 128, 255]);
  assert.deepEqual([...run(128)], [0, 0, 0, 255, 170, 170, 170, 192]);
  assert.deepEqual([...run(0)], [0, 0, 0, 255, 255, 255, 255, 128]);
});

test('a painted symbol that crosses the soft mask edge leaves nothing behind the runtime symbols', () => {
  const dimensions = { width: 11, height: 11 };
  const ring = (x: number, y: number) => Math.min(x, y, 10 - x, 10 - y);
  const reelMask = coverage((x, y) => [0, 0, 128][ring(x, y)] ?? 255, dimensions);
  for (const own of [253, 254, 255, undefined]) {
    const layers = splitLayers({
      concept: paint(3, (x, y) => y === 5 && ring(x, y) >= 2 ? [255, 0, 0] : [0, 0, 0], dimensions),
      foreground: coverage(() => 0, dimensions), background: flat([0, 0, 0], dimensions),
      ...(own && { panel: coverage(() => own, dimensions) }),
      panelFill: flat([0, 0, 0], dimensions), reelMask,
    });
    const drawn = reassemble(layers, dimensions);
    for (let p = 0; p < 121; p++) assert.deepEqual([...drawn.subarray(p * 4, p * 4 + 3)], [0, 0, 0], `coverage ${own}, pixel ${p}`);
  }
});

test('painted symbols inside the mask change no layer', () => {
  const { frame: framed, panel: separated, ...rest } = input;
  for (const [name, parts] of Object.entries({
    both: { frame: framed, panel: separated }, frame: { frame: framed }, panel: { panel: separated }, neither: {},
  })) {
    // Where a foreground or frame is solid, the concept shows that layer and no symbol.
    const run = (symbol: Rgb) => splitLayers({
      ...rest, ...parts,
      concept: paint(3, (x, y) => at(mask, x, y) && at(foreground, x, y) < 254 && !('frame' in parts && at(frame, x, y) >= 254)
        ? over(object, at(foreground, x, y), symbol).map(Math.round) : colorAt(concept, x, y)),
    });
    const one = run([255, 0, 255]), other = run([0, 255, 0]);
    for (const layer of ['background', 'panel', 'frame', 'foreground'] as const) {
      assert.deepEqual(one[layer], other[layer], `${name}: ${layer}`);
    }
  }
});

test('a rail that stays in the background fades into the panel with no fill between them', () => {
  const values = [0, 0, 64, 128, 192, 255, 255];
  const dimensions = { width: values.length, height: 3 };
  const layers = splitLayers({
    concept: paint(3, x => x < 5 ? rail : [255, 0, 255], dimensions), foreground: coverage(() => 0, dimensions),
    background: flat([0, 0, 255], dimensions), panelFill: flat(panelColor, dimensions), reelMask: coverage(x => values[x]!, dimensions),
  });
  values.forEach((value, x) => assert.deepEqual(
    rgbAt(layers.background, x, 1, values.length), over(panelColor, value, rail).map(Math.round), `mask ${value}`));
});

test('a background with nothing in reach outside the mask takes the method\'s background', () => {
  const dimensions = { width: 1, height: 1 };
  const layers = splitLayers({
    concept: flat([255, 0, 0], dimensions), foreground: coverage(() => 0, dimensions), background: flat([0, 0, 100], dimensions),
    panelFill: flat([0, 0, 0], dimensions), reelMask: coverage(() => 51, dimensions),
  });
  assert.deepEqual([...layers.background], [0, 0, 80, 255]);
});

test('a painted symbol under a soft front edge in the reel area does not color the front layer', () => {
  // An object with a soft edge three pixels wide, whose tip lies over the reel area.
  const leaf = coverage((x, y) => y < 18 || y > 24 ? 0 : [255, 170, 90, 1][Math.max(0, x - 24)] ?? 0);
  const run = (symbol: Rgb) => splitLayers({
    ...input, foreground: leaf,
    concept: paint(3, (x, y) => over(object, at(leaf, x, y), inBox(x, y, 25, 15, 34, 26) ? symbol : stack(x, y)).map(Math.round)),
  });
  const plain = run(panelColor);
  assert.deepEqual(run([255, 0, 255]).foreground, plain.foreground);
  for (const x of [24, 25, 26, 27]) assert.deepEqual(rgbAt(plain.foreground, x, 20), object);
});

test('a soft edge in the reel area takes the nearest solid pixel, the upper and then the left one on a tie', () => {
  const dimensions = { width: 11, height: 5 };
  const run = (solid: number[][]) => splitLayers({
    concept: paint(3, (x, y) => [x * 20, y * 20, 7], dimensions), background: flat([0, 0, 0], dimensions),
    foreground: coverage((x, y) => solid.some(([sx, sy]) => sx === x && sy === y) ? 255 : x === 2 && y === 2 ? 100 : 0, dimensions),
    panelFill: flat([50, 60, 70], dimensions), reelMask: coverage(() => 255, dimensions),
  });
  const color = (solid: number[][]) => rgbAt(run(solid).foreground, 2, 2, 11);
  assert.deepEqual(color([[3, 2], [2, 4]]), [60, 40, 7]);
  assert.deepEqual(color([[3, 2], [1, 2], [2, 1], [2, 3]]), [40, 20, 7]);
  assert.deepEqual(color([[3, 2], [1, 2], [2, 3]]), [20, 40, 7]);
  assert.deepEqual(color([[10, 2]]), [200, 40, 7]);
  // Out of reach: 8 across and 1 down. The edge then takes the color behind it.
  assert.deepEqual(color([[10, 3]]), [50, 60, 70]);
});

test('the nearest solid pixel is the one a search of every pixel finds', () => {
  const dimensions = { width: 48, height: 40 };
  // Scattered single solid pixels, denser on the left, in a soft layer.
  const solid = (x: number, y: number) => (x * 7919 + y * 104729 + x * y * 31) % (13 + x * 8) === 0;
  const layers = splitLayers({
    concept: paint(3, (x, y) => [x, y, 200], dimensions), background: flat([0, 0, 0], dimensions),
    foreground: coverage((x, y) => solid(x, y) ? 255 : 90, dimensions),
    panelFill: flat([250, 251, 252], dimensions), reelMask: coverage(() => 255, dimensions),
  });
  let missed = 0;
  for (let y = 0; y < dimensions.height; y++) {
    for (let x = 0; x < dimensions.width; x++) {
      let best = 8 * 8, expected = [250, 251, 252];
      for (let v = dimensions.height - 1; v >= 0; v--) {
        for (let u = dimensions.width - 1; u >= 0; u--) {
          const distance = (u - x) ** 2 + (v - y) ** 2;
          if (solid(u, v) && distance <= best) [best, expected] = [distance, [u, v, 200]];
        }
      }
      if (expected[2] === 252) missed++;
      assert.deepEqual(rgbAt(layers.foreground, x, y, dimensions.width), expected, `${x},${y}`);
    }
  }
  assert.ok(missed > 0 && missed < 1500, `${missed} out of reach`);
});

test('a soft rail in the reel area takes rail color that the foreground and the mask leave, or its fill', () => {
  const dimensions = { width: 4, height: 1 };
  const run = (front: number[], reel: number[]) => rgbAt(splitLayers({
    concept: paint(3, x => [x * 50, 0, 0], dimensions), foreground: coverage(x => front[x]!, dimensions),
    background: flat([0, 0, 0], dimensions), reelMask: coverage(x => reel[x]!, dimensions),
    frame: { coverage: coverage(x => [100, 255, 255, 0][x]!, dimensions), fill: flat(rail, dimensions) },
  }).frame!, 0, 0, 4);
  assert.deepEqual(run([0, 0, 0, 0], [60, 60, 0, 0]), [50, 0, 0]);
  assert.deepEqual(run([0, 9, 0, 0], [60, 60, 0, 0]), [100, 0, 0]);
  assert.deepEqual(run([0, 0, 0, 0], [60, 255, 0, 0]), [100, 0, 0]);
  assert.deepEqual(run([0, 9, 9, 0], [60, 60, 0, 0]), rail);
});

test('an object that crosses the mask edge keeps one color on both sides', () => {
  const layers = splitLayers({ ...input, frame: undefined });
  for (let y = 22; y <= 28; y++) {
    for (let x = 6; x <= 24; x++) {
      if (alphaAt(layers.foreground, x, y)) within(rgbAt(layers.foreground, x, y), object, 3, `${x},${y}`);
    }
  }
});

test('a fill that differs from the concept changes nothing at rest where nothing covers it', () => {
  const wrong = flat([255, 0, 0]);
  const layers = splitLayers({ ...input, background: wrong, frame: { coverage: frame, fill: wrong } });
  const drawn = reassemble(layers);
  outside((x, y) => {
    if (at(foreground, x, y) || at(frame, x, y) || at(panel, x, y)) return;
    assert.deepEqual(rgbAt(drawn, x, y), colorAt(concept, x, y));
    assert.deepEqual(rgbAt(layers.background, x, y), colorAt(concept, x, y));
  });
});

test('three stacked soft layers give the front one the solved color and the others their fills', () => {
  const soft = (value: number) => coverage(() => value);
  const bg: Rgb = [10, 200, 60], pa: Rgb = [60, 90, 120], fr: Rgb = [130, 40, 200], fg: Rgb = [90, 150, 80];
  const exact = over(fg, 100, over(fr, 120, over(pa, 140, bg))).map(Math.round) as Rgb;
  const layers = splitLayers({
    concept: flat(exact), foreground: soft(100), background: flat(bg),
    frame: { coverage: soft(120), fill: flat(fr) }, panel: soft(140), panelFill: flat(pa), reelMask: none,
  });
  assert.deepEqual(rgbAt(layers.background, 3, 3), bg);
  assert.deepEqual(rgbAt(layers.panel!, 3, 3), pa);
  assert.deepEqual(rgbAt(layers.frame!, 3, 3), fr);
  within(rgbAt(layers.foreground, 3, 3), fg, 2, 'solved');
  within(rgbAt(reassemble(layers), 3, 3), exact, 1, 'at rest');
  assert.deepEqual(layers.measures.atRest, clean);
});

test('a frame or a panel alone over its fill is the layer solved', () => {
  for (const name of ['frame', 'panel'] as const) {
    const exact = over(rail, 90, scenery(0, 0)).map(Math.round) as Rgb;
    const soft = coverage(() => 90);
    const layers = splitLayers({
      concept: flat(exact), foreground: none, background: flat(scenery(0, 0)), reelMask: none,
      ...(name === 'frame' ? { frame: { coverage: soft, fill: flat([0, 0, 0]) } } : { panel: soft, panelFill: flat([0, 0, 0]) }),
    });
    within(rgbAt(layers[name]!, 0, 0), rail, 2, name);
    within(rgbAt(reassemble(layers), 0, 0), exact, 1, name);
  }
});

test('coverage of 1 and 253 stays soft, 254 and 255 are full', () => {
  const values = [1, 253, 254, 255];
  const dimensions = { width: 4, height: 1 };
  const layers = splitLayers({
    concept: flat([100, 100, 100], dimensions),
    foreground: coverage(x => values[x]!, dimensions),
    background: flat([100, 100, 100], dimensions),
    reelMask: coverage(() => 0, dimensions),
  });
  assert.deepEqual(values.map((_, x) => alphaAt(layers.foreground, x, 0, 4)), [1, 253, 255, 255]);
  assert.deepEqual(layers.measures.atRest, clean);
});

test('a soft edge that no color can reach is counted apart from faults', () => {
  const dimensions = { width: 3, height: 1 };
  // Coverage 1 over a fill far from the concept cannot be undone. Coverage 253 nearly can.
  const layers = splitLayers({
    concept: flat([200, 200, 200], dimensions),
    foreground: coverage(x => [1, 253, 0][x]!, dimensions),
    background: flat([0, 0, 0], dimensions),
    reelMask: coverage(() => 0, dimensions),
  });
  assert.deepEqual(layers.measures.atRest, { over10: 1 / 3, clamped: 1, faults: 0 });
});

test('clamping is reported only when the 1-level rule is impossible', () => {
  const dimensions = { width: 1, height: 1 };
  const run = (value: number, alpha: number, fill: number) => splitLayers({
    concept: flat([value, value, value], dimensions), foreground: coverage(() => alpha, dimensions),
    background: flat([fill, fill, fill], dimensions), reelMask: coverage(() => 0, dimensions),
  }).measures.atRest.clamped;
  // At coverage 128 over black the reachable range ends at 128.
  assert.equal(run(129, 128, 0), 0);
  assert.equal(run(130, 128, 0), 1);
  // Over white it starts at 127.
  assert.equal(run(126, 128, 255), 0);
  assert.equal(run(125, 128, 255), 1);
});

test('a clamped channel does not excuse a fault in another', () => {
  const dimensions = { width: 1, height: 1 };
  // Red is out of reach over black. The clear background spoils every channel.
  const run = (alpha: number) => splitLayers({
    concept: flat([200, 80, 90], dimensions), foreground: coverage(() => 128, dimensions),
    background: paint(4, () => [0, 0, 0, alpha], dimensions), reelMask: coverage(() => 0, dimensions),
  }).measures.atRest;
  assert.deepEqual(run(255), { over10: 1, clamped: 1, faults: 0 });
  assert.deepEqual(run(0), { over10: 1, clamped: 0, faults: 1 });
});

test('the share over 10 levels counts 11 and not 10, among pixels outside the reel area', () => {
  const dimensions = { width: 3, height: 1 };
  // Coverage 1 over black reaches 1 at most, so these pixels are off by 10 and 11.
  const layers = splitLayers({
    concept: paint(3, x => Array(3).fill([11, 12, 200][x]), dimensions),
    foreground: coverage(() => 1, dimensions), background: flat([0, 0, 0], dimensions),
    reelMask: coverage(x => x === 2 ? 255 : 0, dimensions),
  });
  assert.deepEqual(layers.measures.atRest, { over10: 0.5, clamped: 2, faults: 0 });
});

test('coverage becomes full after scaling, not before', () => {
  const dimensions = { width: 3, height: 1 };
  const layers = splitLayers({
    concept: flat([9, 9, 9], dimensions), foreground: coverage(x => [254, 252][x]!, { width: 2, height: 1 }),
    background: flat([9, 9, 9], dimensions), reelMask: coverage(() => 0, dimensions),
  });
  assert.deepEqual([0, 1, 2].map(x => alphaAt(layers.foreground, x, 0, 3)), [255, 253, 252]);
});

test('transparent pixels in a method\'s background are kept and counted', () => {
  const background = paint(4, (x, y) => [...scenery(x, y), x === 0 ? 0 : 255]);
  const layers = splitLayers({ ...bare, background, foreground: coverage(x => x < 2 ? 255 : 0) });
  assert.equal(layers.measures.transparentBackground, size.height);
  assert.equal(alphaAt(layers.background, 0, 0), 0);
});

test('a method that separates no frame or panel leaves them out, and the background holds the panel', () => {
  const layers = splitLayers({ ...bare, panelFill });
  assert.equal(layers.frame, undefined);
  assert.equal(layers.panel, undefined);
  assert.deepEqual(rgbAt(layers.background, 30, 20), panelColor);
});

test('without a painted panel the reel area takes one color from the concept along the mask edge', () => {
  const symbols = paint(3, (x, y) => {
    if (!inBox(x, y, 20, 12, 44, 30)) return scenery(x, y);
    if (inBox(x, y, 25, 17, 39, 25)) return [255, 0, 255];
    return inBox(x, y, 20, 12, 22, 14) ? [250, 250, 250] : panelColor;
  });
  const layers = splitLayers({ concept: symbols, foreground: none, background: backgroundFill, reelMask: mask });
  assert.deepEqual(rgbAt(layers.background, 30, 20), panelColor);
  assert.deepEqual(rgbAt(layers.background, 21, 13), panelColor);
  const separated = splitLayers({ concept: symbols, foreground: none, background: backgroundFill, panel, reelMask: mask });
  assert.deepEqual(rgbAt(separated.panel!, 30, 20), panelColor);
});

test('the panel color skips pixels a front layer covers', () => {
  const covered = paint(3, (x, y) =>
    inBox(x, y, 20, 12, 32, 30) ? object : inBox(x, y, 20, 12, 44, 30) ? panelColor : scenery(x, y));
  const layers = splitLayers({
    concept: covered, background: backgroundFill, reelMask: mask,
    foreground: coverage((x, y) => inBox(x, y, 20, 12, 32, 30) ? 255 : 0),
  });
  assert.deepEqual(rgbAt(layers.background, 40, 20), panelColor);
});

test('the panel color ignores frame coverage and moves inward a ring at a time under the foreground', () => {
  const dimensions = { width: 11, height: 11 };
  const ring = (x: number, y: number) => Math.min(x, y, 10 - x, 10 - y);
  const run = (colors: Rgb[], front: number, framed: boolean) => rgbAt(splitLayers({
    concept: paint(3, (x, y) => colors[ring(x, y)] ?? [255, 0, 255], dimensions),
    foreground: coverage((x, y) => ring(x, y) <= front ? 255 : 0, dimensions), background: flat([0, 0, 0], dimensions),
    ...(framed && { frame: { coverage: coverage((x, y) => ring(x, y) <= 1 ? 255 : 0, dimensions), fill: flat(rail, dimensions) } }),
    reelMask: coverage((x, y) => ring(x, y) >= 1 ? 255 : 0, dimensions),
  }).background, 5, 5, 11);
  const edge: Rgb = [10, 20, 30], next: Rgb = [40, 50, 60];
  for (const framed of [false, true]) {
    assert.deepEqual(run([[0, 0, 0], edge], -1, framed), edge);
    assert.deepEqual(run([[0, 0, 0], edge, next], 1, framed), next);
    // Covered throughout, it is the edge's own color.
    assert.deepEqual(run([[0, 0, 0], edge, next], 5, framed), edge);
  }
});

// The same bilinear sampling at pixel centers, written apart from the library.
function enlarge(picture: Picture, to: Size): Picture {
  const channels = picture.pixels.length / (picture.width * picture.height);
  const sample = (x: number, y: number, c: number) => picture.pixels[(y * picture.width + x) * channels + c]!;
  return paint(channels as 1 | 3, (x, y) => {
    const sx = Math.min(picture.width - 1, Math.max(0, (x + 0.5) * picture.width / to.width - 0.5));
    const sy = Math.min(picture.height - 1, Math.max(0, (y + 0.5) * picture.height / to.height - 0.5));
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    const x1 = Math.min(picture.width - 1, x0 + 1), y1 = Math.min(picture.height - 1, y0 + 1);
    const fx = sx - x0, fy = sy - y0;
    // The nudge rounds exact halves up, which float error could push down.
    return Array.from({ length: channels }, (_, c) => Math.round(
      (sample(x0, y0, c) * (1 - fx) + sample(x1, y0, c) * fx) * (1 - fy)
      + (sample(x0, y1, c) * (1 - fx) + sample(x1, y1, c) * fx) * fy + 1e-7));
  }, to);
}

test('coverage and fills at 768 x 448 give the same layers as the same pictures at 1152 x 672', () => {
  const small = { width: 768, height: 448 };
  const full = { width: 1152, height: 672 };
  const picture = paint(3, (x, y) => [x % 256, y % 256, 128], full);
  const soft = (left: number, top: number) => paint(1, (x, y) =>
    [Math.max(0, Math.min(255, 40 * Math.min(x - left, left + 300 - x, y - top, top + 200 - y)))], small);
  const fill = paint(3, (x, y) => [(x + y) % 256, x % 200, y % 200], small);
  const inputs = { foreground: soft(50, 60), background: fill, panel: soft(200, 100), panelFill: fill, reelMask: soft(260, 140) };
  const frameInput = { coverage: soft(180, 80), fill };
  const scaled = splitLayers({ concept: picture, ...inputs, frame: frameInput });
  const bigFill = enlarge(fill, full);
  const native = splitLayers({
    concept: picture, foreground: enlarge(inputs.foreground, full), background: bigFill, panel: enlarge(inputs.panel, full),
    panelFill: bigFill, reelMask: enlarge(inputs.reelMask, full),
    frame: { coverage: enlarge(frameInput.coverage, full), fill: bigFill },
  });
  assert.deepEqual(scaled.size, full);
  for (const name of ['background', 'panel', 'frame', 'foreground'] as const) {
    assert.ok(Buffer.from(scaled[name]!).equals(Buffer.from(native[name]!)), name);
  }
  assert.equal(scaled.measures.atRest.faults, 0);
});

test('a see-through fill is scaled by its own alpha, so its clear pixels add no color', () => {
  const small = { width: 2, height: 1 };
  const dimensions = { width: 4, height: 1 };
  const layers = splitLayers({
    concept: flat([9, 9, 9], dimensions),
    foreground: coverage(() => 255, dimensions),
    background: paint(4, x => x ? [0, 0, 0, 0] : [200, 100, 50, 255], small),
    reelMask: coverage(() => 0, dimensions),
  });
  assert.deepEqual(rgbAt(layers.background, 1, 0, 4), [200, 100, 50]);
});

test('pictures of the wrong length are refused', () => {
  assert.throws(() => splitLayers({ ...input, foreground: { ...size, pixels: new Uint8Array(5) } }), /foreground/);
  assert.throws(() => splitLayers({ ...input, concept: { ...size, pixels: new Uint8Array(size.width * size.height) } }), /concept/);
});
