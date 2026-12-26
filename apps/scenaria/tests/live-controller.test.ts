import assert from 'node:assert/strict';
import test from 'node:test';
import { SceneController, type Session } from '../studio/scene/controller.ts';
import { Rejected, revisions } from '../studio/scene/revisions.ts';
import { applyEdit } from '../../../libs/scenaria/scene/index.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';

function setup() {
  let saved = scene();
  let owner = 'artist';
  const api = revisions(async () => Response.json({ scene: saved }));
  const session: Session = {
    ownerId: owner, current: () => owner, subscribe: () => () => {},
    api: { ...api, async save(write) {
      assert.equal(write.path, '/commands');
      saved = applyEdit(saved, write.body.command, { actor: 'artist', revisionId: 'undone' }).scene;
      return saved;
    } },
  };
  const controller = new SceneController(saved, session, () => true);
  const close = controller.connect();
  function publish() {
    const base = saved.variants[0]!;
    const result = applyEdit(saved, {
      commandId: 'apply', expectedRevision: saved.revisionId, target: 'left',
      edit: { type: 'SelectVariant', variantId: 'new', variant: { ...base, id: 'new' } },
    }, { actor: 'artist', revisionId: 'selected' });
    saved = result.scene;
    return result;
  }
  return { controller, close, publish, switchOwner() { owner = 'other'; controller.retry(); },
    moveOther() {
      saved = applyEdit(saved, { commandId: 'automatic', expectedRevision: saved.revisionId,
        target: 'right', edit: { type: 'MoveElement', position: { x: 245, y: 164 } },
      }, { actor: 'director', revisionId: 'moved' }).scene;
      controller.retry();
    } };
}

test('lost Apply receipt is reconciled before automatic changes and manual undo', async t => {
  const { controller, close, publish, moveOther } = setup();
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  let calls = 0;
  const receipt = publish();
  controller.applyCandidate('v1', async () => {
    if (++calls === 1) throw new Error('Lost receipt');
    return receipt;
  });
  await t.waitFor(() => assert.ok(controller.offline));
  assert.ok(controller.dirty);
  assert.equal(controller.canUndo, false);
  moveOther();
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'moved'));
  assert.equal(calls, 2);
  assert.equal(controller.localActions, 1);
  assert.ok(controller.canUndo);
  controller.step('undo');
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'undone'));
  assert.equal(controller.scene.layouts.landscape.placements.right!.position.x, 245);
  const left = controller.scene.hierarchy.elements.find(e => e.id === 'left')!;
  assert.ok('variantId' in left && left.variantId === 'left-1');
});

test('stale, rejected and cross-account selections never supply an undo', async t => {
  const { controller, close, publish, switchOwner } = setup();
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  controller.applyCandidate('stale', async () => assert.fail('stale selection'));
  controller.applyCandidate('v1', async () => { throw new Rejected('Lock kept'); });
  await t.waitFor(() => assert.equal(controller.error, 'Lock kept'));
  assert.equal(controller.canUndo, false);
  assert.equal(controller.localActions, 0);
  const pending = Promise.withResolvers<ReturnType<typeof publish>>();
  controller.applyCandidate('v1', () => pending.promise);
  assert.ok(controller.dirty);
  switchOwner();
  pending.resolve(publish());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.owner, false);
  assert.equal(controller.scene.revisionId, 'v1');
  assert.equal(controller.canUndo, false);
});
