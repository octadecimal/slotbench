import assert from 'node:assert/strict';
import test from 'node:test';
import { propDirection, readDirection } from '../worker/directions.ts';
import { lighting } from '../../../libs/scenaria/provider/masks.ts';
import { propPivot } from '../../../libs/scenaria/scene/index.ts';
import { checkProp, longSide, objectPhrase, propRequests } from '../tools/trial-props.ts';

const region = { x: 16, y: 360, width: 200, height: 296 };
// Synthetic directions. The scored concepts stay outside the repository.
const named = 'Sunken reef at dusk, watercolor. A coral frame. On the left, a jade dragon statue. On the right, an old clay urn with two handles.';
const unnamed = 'Sunken reef at dusk, watercolor. A coral frame.';

test('today\'s request is the app\'s own for a default element name', () => {
  assert.equal(propRequests('left', region, named).today, propDirection({ name: 'Left subject', region }, named, true));
  assert.equal(propRequests('right', region, named).today, propDirection({ name: 'Right subject', region }, named, false));
  assert.ok(propRequests('right', region, named).today.startsWith('Watercolor style game asset illustration of an old clay urn with two handles. '));
  // Without a named prop the app invents one, a different one on each side.
  assert.ok(propRequests('left', region, unnamed).today.startsWith('Watercolor style game asset illustration of one freestanding ornamental object. '));
  assert.ok(propRequests('right', region, unnamed).today.startsWith('Watercolor style game asset illustration of one decorated vessel with a lid and a wide foot. '));
  assert.equal(longSide, 768);
});

test('Kontext is told to keep the object the app reads for that side', () => {
  assert.equal(propRequests('left', region, named).kontext,
    'Replace everything around the jade dragon statue with a plain flat light gray background. '
    + 'Keep the jade dragon statue exactly as it is, with the same colors, shading, lighting and painted style.');
  assert.equal(objectPhrase(named, 'right'), 'the old clay urn with two handles');
  // A pair names both sides, as it does for today's request.
  const pair = 'Sunken temple. A pair of jade dragons flank the frame.';
  assert.equal(objectPhrase(pair, 'right'), 'the ' + readDirection(pair).pair!.replace(/^an? /, ''));
  assert.equal(objectPhrase(pair, 'left'), objectPhrase(pair, 'right'));
});

test('a prompt that names no props gives the main foreground object', () => {
  for (const side of ['left', 'right'] as const) {
    assert.equal(propRequests(side, region, unnamed).kontext,
      'Replace everything around the main foreground object with a plain flat light gray background. '
      + 'Keep the main foreground object exactly as it is, with the same colors, shading, lighting and painted style.');
  }
});

test('only a cut-off prop is asked to complete anything', () => {
  const whole = propRequests('right', region, named).kontext;
  assert.equal(propRequests('right', region, named, true).kontext, whole + ' Complete the part that is cut off.');
  assert.ok(!/complete|add/i.test(whole));
  // Today's request never sees the crop, so it doesn't change.
  assert.equal(propRequests('right', region, named, true).today, propRequests('right', region, named).today);
});

const source = { width: 640, height: 400 }, opening = { x: 160, y: 80, width: 320, height: 240 };
/** A finished prop: one opaque box in a crop, with the app's own lighting. */
async function finished(crop: typeof region, box: { left: number; top: number; right: number; bottom: number }) {
  const dimensions = { width: crop.width, height: crop.height }, rgba = new Uint8Array(crop.width * crop.height * 4);
  for (let y = box.top; y < box.bottom; y++) for (let x = box.left; x < box.right; x++) rgba.set([120, 80, 40, 255], 4 * (y * crop.width + x));
  const alpha = rgba.filter((_, i) => i % 4 === 3);
  return { dimensions, rgba, effects: await lighting(alpha, dimensions) };
}

test('the build\'s check accepts a prop clear of the opening, at the app\'s contact point', async () => {
  const crop = { x: 10, y: 180, width: 140, height: 200 };
  const prop = await finished(crop, { left: 50, top: 60, right: 90, bottom: 150 });
  assert.deepEqual(checkProp(source, opening, crop, prop), { accepted: true, pivot: propPivot(prop.dimensions, prop.rgba), warnings: [] });
  assert.equal(propPivot(prop.dimensions, prop.rgba).y, 150);
});

test('the build\'s check rejects a prop that enters the reel opening', async () => {
  // The crop overlaps the opening by 20 px on its right.
  const crop = { x: 40, y: 180, width: 140, height: 200 };
  const clear = await finished(crop, { left: 50, top: 60, right: 90, bottom: 150 });
  assert.equal(checkProp(source, opening, crop, clear).accepted, true);
  const entering = await finished(crop, { left: 50, top: 60, right: 121, bottom: 150 });
  assert.deepEqual(checkProp(source, opening, crop, entering), { accepted: false, rejected: 'The build\'s layer check rejected the prop' });
  // Below the opening the same columns are clear of it.
  const below = await finished({ ...crop, y: 320, height: 80 }, { left: 50, top: 20, right: 130, bottom: 60 });
  assert.equal(checkProp(source, opening, { ...crop, y: 320, height: 80 }, below).accepted, true);
});

test('the build\'s check warns when the crop may clip the glow or shadow', async () => {
  const crop = { x: 10, y: 180, width: 140, height: 200 };
  const tight = await finished(crop, { left: 4, top: 60, right: 90, bottom: 150 });
  assert.deepEqual(checkProp(source, opening, crop, tight).warnings, ['The crop may clip the glow or shadow.']);
});

test('the build\'s check refuses a prop without its effects or with no clear pixel', async () => {
  const crop = { x: 10, y: 180, width: 140, height: 200 };
  const prop = await finished(crop, { left: 50, top: 60, right: 90, bottom: 150 });
  assert.equal(checkProp(source, opening, crop, { ...prop, effects: undefined }).accepted, false);
  const full = await finished(crop, { left: 0, top: 0, right: 140, bottom: 200 });
  assert.equal(checkProp(source, opening, crop, full).accepted, false);
});
