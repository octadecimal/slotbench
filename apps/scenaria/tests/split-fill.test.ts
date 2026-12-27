import assert from 'node:assert/strict';
import test from 'node:test';
import { savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import { readPicture } from '../../../libs/scenaria/splits/index.ts';
import { fillArea } from '../../../libs/scenaria/splits/fill-area.ts';
import { builtScene, splitSize as size } from './split-setup.ts';
import { drawn, look, near, ready, stroke } from './split-repairs.ts';
import { splitScene } from './split-model.ts';

const at = (x: number, y: number) => y * size.width + x;

void test('a gap in the Frame behind the object is filled, compared, applied, undone and opened again', async t => {
  const { f, r } = await ready(t), first = builtScene(f), before = await drawn(f);
  // Takes the rail away where the left object hides it, as a split does that loses it there.
  const gap = await r.correct('frame', stroke('remove', 7, [122, 190], [122, 300]));
  r.edit(r.use(gap.repaired.id));
  const was = await look(f, gap.repaired);
  assert.equal(was.at('frame', 122, 240)[3], 0);
  const shown = builtScene(f), calls = f.calls.length;

  const { of, layer, fill, repaired } = await r.fill('frame', stroke('keep', 9, [122, 185], [122, 260]));
  const [split] = f.db.read(tx => savedSplits(tx, f.projectId));
  assert.deepEqual([of, layer, fill, f.calls.length - calls], [split!.id, 'frame', true, 1]);
  assert.deepEqual(builtScene(f), shown, 'the scene stays as it was');
  assert.match(f.said()!, /^The Local fill of the Frame is ready\. The scene hasn’t changed\. Select the Frame/);
  const is = await look(f, repaired);
  assert.deepEqual(is.at('frame', 122, 240), [...splitScene.rail, 255]);
  assert.equal(is.at('frame', 122, 290)[3], 0, 'only where it was marked');

  // Nothing that the scene shows changes in any layer, and nothing at all outside the marks.
  const read = async (id: string) => (await readPicture(f.store, f.projectId, id)).pixels;
  const { layers } = gap.repaired, foreground = await read(layers.foreground);
  const hidden = fillArea('frame', { foreground, mask: was.mask });
  const old = await read(layers.frame!), now = await read(repaired.layers.frame!);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
    const i = at(x, y), marked = x >= 111 && x <= 133 && y >= 174 && y <= 271;
    if (!hidden[i] || !marked) assert.deepEqual(now.subarray(i * 4, i * 4 + 4), old.subarray(i * 4, i * 4 + 4), `${x},${y}`);
  }
  for (const name of ['background', 'panel'] as const) assert.deepEqual(await read(repaired.layers[name]!), await read(layers[name]!), name);

  const applied = r.edit(r.use(repaired.id));
  assert.ok(near(await drawn(f), before), 'the scene at rest');
  const undone = r.edit(applied.inverse!);
  assert.deepEqual(undone.scene.variants, shown.variants);
  assert.deepEqual(r.edit(undone.inverse!).scene.variants, applied.scene.variants);
  assert.deepEqual(r.list().repairs.map(({ layer, fill }) => [layer, fill]), [['frame', undefined], ['frame', true]]);
  assert.deepEqual(r.edit(r.use(split!.id)).scene.variants, first.variants);
});
