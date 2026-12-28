import assert from 'node:assert/strict';
import test from 'node:test';
import { readPicture, SplitProgress } from '../../../libs/scenaria/splits/index.ts';
import { creativeWorker } from '../worker/creative.ts';
import { checkSaved, splitSetup, type SplitSetup } from './split-setup.ts';

// Slice 8's checkpoint: no planned stages, and Combined without a workflow for taking objects off.
function asSliceEight(f: SplitSetup) {
  const { id, checkpoint } = f.job();
  const { planned, workflows, ...rest } = SplitProgress.parse(checkpoint);
  assert.ok(planned);
  const { removeForeground, ...older } = workflows;
  assert.ok(removeForeground ?? rest.method === 'one-pass');
  f.db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_set(job,'$.checkpoint',json(?)) WHERE id=?`,
    JSON.stringify({ ...rest, workflows: rest.method === 'combined' ? older : workflows }), id));
}
const sentences = 'Moonlit harbor at night. A weathered driftwood frame. On the left, a brass diving bell stands in front of the frame. '
  + 'On the right, a coil of rope lies in front of the frame.';
for (const [method, expected] of [['combined', ['splitImage', 'reelArea', 'removeFrame']], ['one-pass', ['splitImage', 'reelArea']],
  ['step-by-step', ['removeForeground', 'reelArea', 'removeFrame']]] as const) {
  void test('a build that Slice 8 began goes on as it would have then, from every stage: ' + method, async t => {
    const f = await splitSetup(t, { method, text: sentences, leaves: [0, 1], copies: [0] });
    // Slice 8 read no object from these sentences, so it asked for one removal of everything.
    asSliceEight(f);
    for (let i = 0; i < 24 && f.job().state !== 'completed'; i++) {
      assert.ok(await f.turn(creativeWorker(f.db, f.root, { localMaterialRouting: true, splitConcepts: true })), f.job().state);
      const progress = SplitProgress.parse(f.job().checkpoint);
      assert.equal(progress.planned, undefined);
      assert.deepEqual(f.stages(), expected.slice(0, f.stages().length));
    }
    assert.equal(f.job().state, 'completed', f.said());
    assert.deepEqual(f.stages(), expected);
    for (const { operation } of f.calls) if (operation.kind === 'removeForeground') assert.match(operation.prompt, /^Remove everything that stands in front/);
    const split = await checkSaved(f);
    // It keeps the copy, as it would have then.
    const { pixels } = await readPicture(f.store, f.projectId, split.layers.foreground);
    assert.ok(pixels.some((value, i) => i % 4 === 3 && value === 255));
    const again = await splitSetup(t, { method, text: sentences });
    await again.until(() => again.job().state === 'completed');
    assert.equal(again.stages().filter(kind => kind === 'removeForeground').length, method === 'step-by-step' ? 2 : 0);
  });
}
