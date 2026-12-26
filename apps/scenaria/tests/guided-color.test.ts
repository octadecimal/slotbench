import assert from 'node:assert/strict';
import test from 'node:test';
import { colorTarget, recolor } from '../../../libs/scenaria/refinements/color.ts';

test('only single whole-prop color requests use the color workflow', () => {
  const parse = (prompt: string) => colorTarget(prompt, 'Left lantern');
  for (const prompt of ['Recolor it cobalt blue', 'Make the whole lantern cobalt blue.',
    ' Please change the color of this prop to cobalt blue! ', 'Paint the left lantern #0047AB',
    'Turn this cobalt blue, keep the shape and texture', 'Recolour the selected object cobalt blue']) {
    assert.equal(parse(prompt), '#0047ab', prompt);
  }
  for (const prompt of ['Blue glass', 'red', 'Make a red lantern', 'Make the tube red',
    'Make the right lantern red', 'Color only the left lantern handle red', 'Make it red and gold',
    'Make the entire tube red', 'Make the lantern red with a gold collar', 'Repaint the base blue',
    'Make this red or blue', 'Make it gold and keep the pedestal black', 'Paint it blue glass',
    'Recolor it red except for the base', 'Keep the pedestal gold, make it blue', 'Do not make it red',
    'Recolor it cobalt blue and add a finial', 'Paint it #ab', 'Make it transparent', 'Paint it constructor']) {
    assert.equal(parse(prompt), undefined, prompt);
  }
});

test('flat props take the requested color regardless of the original brightness', () => {
  for (const value of [0, 30, 128, 240, 255]) {
    for (const hex of ['#000000', '#ffffff', '#ff0000', '#0047ab']) {
      const pixel = Uint8Array.of(value, value, value, 255);
      recolor(pixel, hex);
      assert.deepEqual([...pixel], [...Buffer.from(hex.slice(1), 'hex'), 255], value + ' to ' + hex);
    }
  }
});

test('a barely visible edge does not shift a flat black or white target', () => {
  for (const target of [0, 255]) {
    const pixels = Uint8Array.of(128, 128, 128, 255, target, target, target, 1);
    recolor(pixels, target === 0 ? '#000000' : '#ffffff');
    assert.deepEqual(pixels.slice(0, 4), Uint8Array.of(target, target, target, 255));
  }
});

test('visible tone dominates low-coverage fringe and retains dark and light gradients', () => {
  for (const base of [30, 240]) {
    for (const hex of ['#000000', '#ffffff', '#ff0000']) {
      const ramp = Uint8Array.from([-10, -5, 0, 0, 0, 5, 10].flatMap(d => [base + d, base + d, base + d, 255])
        .concat(Array(50).fill([128, 128, 128, 1]).flat()));
      recolor(ramp, hex);
      const sum = (i: number) => ramp[i]! + ramp[i + 1]! + ramp[i + 2]!;
      assert.ok(sum(0) < sum(4) && sum(4) < sum(8) && sum(8) < sum(20) && sum(20) < sum(24));
      if (hex === '#000000') assert.ok(sum(8) <= 120);
      if (hex === '#ffffff') assert.ok(sum(8) >= 645);
      if (hex === '#ff0000') assert.deepEqual(ramp.slice(8, 11), Uint8Array.of(255, 0, 0));
    }
  }
});

test('black and white targets keep a visible ramp on both sides of the midtone', () => {
  for (const hex of ['#000000', '#ffffff']) {
    const ramp = Uint8Array.from([0, 50, 128, 180, 255].flatMap(y => [y, y, y, 255]));
    recolor(ramp, hex);
    for (let i = 4; i < ramp.length; i += 4) assert.ok(ramp[i]! > ramp[i - 4]!);
  }
});

test('the color ramp retains highlights, shadow detail, coverage and hidden RGB', () => {
  const pixels = Uint8Array.from([0, 30, 78, 128, 192, 245, 255].flatMap(value =>
    [value, value, value, value === 78 ? 64 : 255]).concat([70, 100, 170, 0]));
  const before = pixels.slice();
  recolor(pixels, '#0047ab');
  assert.deepEqual(pixels.filter((_, i) => i % 4 === 3), before.filter((_, i) => i % 4 === 3));
  assert.deepEqual(pixels.slice(0, 4), before.slice(0, 4));
  assert.deepEqual(pixels.slice(-8), before.slice(-8));
  let previous = -1;
  for (let i = 0; i < 28; i += 4) {
    const sum = pixels[i]! + pixels[i + 1]! + pixels[i + 2]!;
    assert.ok(sum > previous);
    previous = sum;
    if (i > 0 && i < 24) assert.ok(pixels[i + 2]! > pixels[i + 1]! && pixels[i + 1]! > pixels[i]!);
  }
});
