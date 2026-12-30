import assert from 'node:assert/strict';
import test from 'node:test';
import { SceneController, type Session } from '../studio/scene/controller.ts';
import { Rejected, revisions } from '../studio/scene/revisions.ts';
import { applyEdit } from '../../../libs/scenaria/scene/index.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';

function setup() {
  let saved = scene();
  let owner = 'artist';
  const api = revisions(() => promiseOf(() => Response.json({ scene: saved })));
  const session: Session = {
    ownerId: owner, current: () => owner, subscribe: () => () => {},
    api: { ...api, save(write) {
      return promiseOf(() => {
        assert.equal(write.path, '/commands');
        saved = applyEdit(saved, write.body.command, { actor: 'artist', revisionId: 'undone' }).scene;
        return saved;
      });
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
  return { controller, close, publish, switchOwner(this: void) { owner = 'other'; controller.retry(); },
    moveOther(this: void) {
      saved = applyEdit(saved, { commandId: 'automatic', expectedRevision: saved.revisionId,
        target: 'right', edit: { type: 'MoveElement', position: { x: 245, y: 164 } },
      }, { actor: 'director', revisionId: 'moved' }).scene;
      controller.retry();
    } };
}

void test('lost Apply receipt is reconciled before automatic changes and manual undo', async t => {
  const { controller, close, publish, moveOther } = setup();
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  let calls = 0;
  const receipt = publish();
  controller.applyCandidate('v1', () => {
    return promiseOf(() => {
      if (++calls === 1) throw new Error('Lost receipt');
      return receipt;
    });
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

void test('stale, rejected and cross-account selections never supply an undo', async t => {
  const { controller, close, publish, switchOwner } = setup();
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  controller.applyCandidate('stale', () => promiseOf(() => assert.fail('stale selection')));
  controller.applyCandidate('v1', () => { return promiseOf(() => { throw new Rejected('Lock kept'); }); });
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

void test('abandoning a failed apply reconciles server truth before resuming and ignores stale replies', async t => {
  let saved = scene();
  let openCalls = 0;
  let openGate: PromiseWithResolvers<Response> | undefined;
  const api = revisions(() => {
    openCalls++;
    if (openGate) return openGate.promise;
    return promiseOf(() => Response.json({ scene: saved }));
  });
  let saveCalls = 0;
  const session: Session = {
    ownerId: 'artist',
    current: () => 'artist',
    subscribe: () => () => {},
    api: {
      ...api,
      save(write) {
        saveCalls++;
        return promiseOf(() => {
          assert.equal(write.path, '/commands');
          throw new Error('HTTP 500');
        });
      },
    },
  };
  const controller = new SceneController(saved, session, () => true);
  const close = controller.connect();
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));

  // 1. Failed applyReviewed leaves controller offline with candidate pending.
  const pendingApply = controller.applyReviewed('v1', {
    target: 'left',
    edit: { type: 'SetVisibility', visible: false },
  });
  assert.ok(pendingApply);
  await t.waitFor(() => assert.ok(controller.offline));
  assert.equal(saveCalls, 1);
  assert.equal(controller.editable, false);

  // 2. Abandoning retries must NOT assume unapplied: editable stays false while authoritative read is in flight or failing.
  openGate = Promise.withResolvers<Response>();
  controller.abandonCandidate();
  const applyResult = await pendingApply;
  assert.equal(applyResult, false);
  assert.equal(controller.editable, false);

  // Authoritative read fails -> stays non-editable & offline, and retry() retries ONLY the read, not save().
  openGate.reject(new Error('Read failed'));
  await t.waitFor(() => assert.ok(controller.offline));
  assert.equal(controller.editable, false);
  assert.equal(saveCalls, 1);

  // Server actually had applied the change before the 500; authoritative read returns server truth.
  saved = applyEdit(saved, {
    commandId: 'server-landed',
    expectedRevision: saved.revisionId,
    target: 'left',
    edit: { type: 'SetVisibility', visible: false },
  }, { actor: 'artist', revisionId: 'v2-server' }).scene;
  openGate = undefined;
  const readsBeforeRetry = openCalls;
  controller.retry();
  await t.waitFor(() => assert.ok(controller.editable));
  assert.ok(openCalls > readsBeforeRetry);
  assert.equal(saveCalls, 1);
  assert.equal(controller.scene.revisionId, 'v2-server');

  // 3. Stale in-flight reply after abandonCandidate does not overwrite scene or undo stack.
  const staleReply = Promise.withResolvers<{ scene: ReturnType<typeof scene>; inverse: { target: string; edit: { type: 'SetVisibility'; visible: boolean } } }>();
  controller.applyCandidate('v2-server', () => staleReply.promise);
  assert.equal(controller.editable, false);
  controller.abandonCandidate();
  assert.equal(controller.editable, false);
  const undoBeforeStale = controller.edits;
  staleReply.resolve({
    scene: { ...saved, revisionId: 'stale-rev' },
    inverse: { target: 'left', edit: { type: 'SetVisibility', visible: true } },
  });
  await t.waitFor(() => assert.ok(controller.editable));
  assert.equal(controller.scene.revisionId, 'v2-server');
  assert.equal(controller.edits, undoBeforeStale);
});

void test('abandonCandidate aborts in-flight signal, stays locked across invalidated second read failure, and invalidates incompatible redo history', async t => {
  let saved = scene();
  let openNext: (() => Promise<Response>) | undefined;
  const api = revisions(() => {
    if (openNext) return openNext();
    return promiseOf(() => Response.json({ scene: saved }));
  });
  let failNextCommand = false;
  let revSeq = 0;
  const session: Session = {
    ownerId: 'artist',
    current: () => 'artist',
    subscribe: () => () => {},
    api: {
      ...api,
      save(write) {
        return promiseOf(() => {
          assert.equal(write.path, '/commands');
          if (failNextCommand) throw new Error('HTTP 500');
          saved = applyEdit(saved, write.body.command, { actor: 'artist', revisionId: `rev-${++revSeq}` }).scene;
          return saved;
        });
      },
    },
  };
  const controller = new SceneController(saved, session, () => true);
  const close = controller.connect();
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));

  // Finding 1: applyCandidate passes an AbortSignal that aborts on abandonCandidate.
  let receivedSignal: AbortSignal | undefined;
  const pendingSend = Promise.withResolvers<{ scene: ReturnType<typeof scene>; inverse: { target: string; edit: { type: 'SetVisibility'; visible: boolean } } }>();
  controller.applyCandidate('v1', (sig?: AbortSignal) => {
    receivedSignal = sig;
    return pendingSend.promise;
  });
  assert.ok(receivedSignal, 'applyCandidate should pass an AbortSignal to send');
  assert.equal(receivedSignal.aborted, false);
  controller.abandonCandidate();
  assert.equal(receivedSignal.aborted, true);
  pendingSend.reject(new Error('Aborted'));
  await t.waitFor(() => assert.ok(controller.ready));

  // Finding 4: Apply A, undo A (canRedo = true), then apply B with lost receipt + abandon:
  // If server stayed unchanged, redo is preserved; if server advanced to B, redo is invalidated.
  assert.ok(controller.edit({ target: 'left', edit: { type: 'SetVisibility', visible: false } }));
  await t.waitFor(() => assert.ok(controller.ready));
  controller.step('undo');
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(controller.canRedo, true);

  failNextCommand = true;
  const applyB = controller.applyReviewed(controller.scene.revisionId, {
    target: 'left',
    edit: { type: 'SetVisibility', visible: false },
  });
  assert.ok(applyB);
  await t.waitFor(() => assert.ok(controller.offline));
  controller.abandonCandidate();
  assert.equal(await applyB, false);
  await t.waitFor(() => assert.ok(controller.ready));
  // Unchanged server revision preserves valid redo history.
  assert.equal(controller.canRedo, true);

  // Now server advances during lost receipt -> redo history must be invalidated.
  const applyB2 = controller.applyReviewed(controller.scene.revisionId, {
    target: 'left',
    edit: { type: 'SetVisibility', visible: false },
  });
  assert.ok(applyB2);
  await t.waitFor(() => assert.ok(controller.offline));
  saved = applyEdit(saved, {
    commandId: 'b2-landed',
    expectedRevision: saved.revisionId,
    target: 'left',
    edit: { type: 'SetVisibility', visible: false },
  }, { actor: 'artist', revisionId: 'rev-b2' }).scene;
  controller.abandonCandidate();
  assert.equal(await applyB2, false);
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(controller.scene.revisionId, 'rev-b2');
  assert.equal(controller.canRedo, false);

  // Finding 2: Invalidation during reconciliation + failed second read must keep editable === false.
  const applyC = controller.applyReviewed('rev-b2', {
    target: 'left',
    edit: { type: 'SetVisibility', visible: true },
  });
  assert.ok(applyC);
  await t.waitFor(() => assert.ok(controller.offline));

  const read1 = Promise.withResolvers<Response>();
  const read2 = Promise.withResolvers<Response>();
  let seq = 0;
  openNext = () => {
    seq++;
    return seq === 1 ? read1.promise : read2.promise;
  };

  controller.abandonCandidate();
  assert.equal(await applyC, false);
  // Trigger a second invalidation while read1 is in flight.
  controller.retry();
  read1.resolve(Response.json({ scene: saved }));
  read2.reject(new Error('Read 2 failed'));
  await t.waitFor(() => assert.ok(controller.offline));
  assert.equal(controller.editable, false);

  // Recover on third read.
  openNext = undefined;
  controller.retry();
  await t.waitFor(() => assert.ok(controller.editable));
});
