import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { SceneController, type Session } from '../studio/scene/controller.ts';
import { revisions, type Write } from '../studio/scene/revisions.ts';
import { applyEdit, EditCommand } from '../../../libs/scenaria/scene/index.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';

const move = { target: 'left', edit: { type: 'MoveElement', position: { x: 78, y: 164 } } } as const;
const hide = { target: 'right', edit: { type: 'SetVisibility', visible: false } } as const;

void test('a queued move can cross a remote ground change', async t => {
  const writes: Write[] = [];
  const { controller, close } = setup(request => {
    writes.push(request);
    assert.equal(request.path, '/commands');
    if (request.path !== '/commands') throw new Error('Expected edit');
    if (writes.length === 1) request.onRebase?.();
    const base = scene(true);
    base.revisionId = request.body.command.expectedRevision;
    base.layouts.landscape.ground = { top: 10, depth: 0.3 };
    return Promise.resolve(applyEdit(base, request.body.command, { actor: 'artist', revisionId: 'remote-' + writes.length }).scene);
  });
  t.after(close);
  controller.edit(move);
  controller.edit(hide);
  await t.waitFor(() => assert.equal(writes.length, 2));
  assert.equal(controller.conflict, undefined);
});

function setup(save: Session['api']['save'], initial = scene(true)) {
  let account = 'owner';
  const api = revisions(() => promiseOf(() => Response.json({ scene: initial })));
  const controller = new SceneController(initial, {
    api: { ...api, save }, ownerId: account, current: () => account, subscribe: () => () => {},
  }, () => true);
  const close = controller.connect();
  return { controller, close, switchOwner: () => { account = 'other'; controller.retry(); } };
}

void test('frame shadow undo uses the inverse for the measured feet returned by the server', async t => {
  const initial = BuiltScene.parse(JSON.parse(readFileSync(
    new URL(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json')), 'utf8')));
  let head = initial;
  const writes: Write[] = [];
  const api = revisions((_path, body) => promiseOf(() => {
    const { command } = z.object({ command: EditCommand }).parse(body);
    const result = applyEdit(head, command, { actor: 'artist', revisionId: 'canonical-' + writes.length,
      ...(writes.length === 1 && { verifiedFrameFeet: { 'frame-1': { x: 3, y: 4 } } }) });
    head = result.scene;
    return Response.json(result);
  }));
  const { controller, close } = setup(write => { writes.push(write); return api.save(write); }, initial);
  t.after(close);
  controller.edit({ target: 'frame', edit: { type: 'SetLightShadows', pieces: [
    { id: 'frame', amount: 1, feet: { 'frame-1': { x: 2, y: 4 } } },
  ] } });
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'canonical-1'));
  controller.step('undo');
  await t.waitFor(() => assert.equal(writes.length, 2));
  await t.waitFor(() => assert.deepEqual(head.hierarchy, initial.hierarchy));
});

void test('an in-flight receipt cannot start the next write under a new account', async t => {
  const receipt = Promise.withResolvers<ReturnType<typeof scene>>();
  const writes: Write[] = [];
  const { controller, switchOwner, close } = setup(request => {
    writes.push(request);
    return receipt.promise;
  });
  t.after(close);
  controller.edit(move);
  controller.edit(hide);
  await t.waitFor(() => assert.equal(writes.length, 1));
  switchOwner();
  receipt.resolve(scene(true));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 1);
  assert.equal(controller.pending.length, 2);
  assert.equal(controller.editable, false);
});

void test('a server rebase does not implicitly authorize a buffered edit against the newer scene', async t => {
  const writes: Write[] = [];
  const { controller, close } = setup(request => {
    return promiseOf(() => {
      writes.push(request);
      if (request.path !== '/commands') throw new Error('Expected edit');
      const base = scene(true);
      base.layouts.landscape.placements.right!.visible = false;
      return applyEdit(base, request.body.command, { actor: 'artist', revisionId: 'new' }).scene;
    });
  });
  t.after(close);
  controller.edit(move);
  controller.edit(hide);
  await t.waitFor(() => assert.ok(controller.conflict));
  assert.equal(writes.length, 1);
  assert.deepEqual(controller.pending, [hide]);
  assert.equal(controller.conflict?.revisionId, 'new');
  assert.equal(controller.canUndo, false);
});

void test('one-time lock approval remains bound to the acknowledged predecessor while offline', async t => {
  let saved = scene(true);
  let count = 0;
  const { controller, close } = setup(request => {
    return promiseOf(() => {
      if (request.path !== '/commands') throw new Error('Expected edit');
      const { command, confirmation } = request.body;
      saved = applyEdit(saved, command, { actor: 'artist', confirmation, revisionId: 'saved-' + ++count }).scene;
      return saved;
    });
  });
  t.after(close);
  controller.disconnect();
  controller.edit({ target: 'pair', edit: { type: 'SetLock', lock: 'all' } });
  controller.edit(move);
  controller.retry();
  await t.waitFor(() => assert.equal(controller.dirty, false));
  assert.equal(count, 2);
  assert.equal(saved.layouts.landscape.placements.left!.position.x, 78);
  assert.equal(saved.hierarchy.elements.find(e => e.id === 'pair')?.lock, 'all');
});

function connected(request: Parameters<typeof revisions>[0]) {
  const controller = new SceneController(scene(true), {
    api: revisions(request), ownerId: 'owner', current: () => 'owner', subscribe: () => () => {},
  }, () => true);
  const close = controller.connect();
  return { controller, close };
}

void test('a stalled initial refresh releases the writer and retries the original queued commands', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stalled = Promise.withResolvers<Response>();
  let saved = scene(true);
  const writes: object[] = [];
  let reads = 0;
  const { controller, close } = connected(async (path, body) => {
    if (!path && ++reads === 1) return stalled.promise;
    if (path === '/commands') {
      writes.push(body!);
      assert.ok(body && 'command' in body);
      if (writes.length !== 2) {
        saved = applyEdit(saved, EditCommand.parse(body.command),
          { actor: 'artist', revisionId: writes.length === 1 ? 'v2' : 'v3' }).scene;
      }
      if (writes.length === 1) throw new Error('lost acknowledgment');
    }
    return Response.json({ scene: saved });
  });
  t.after(close);
  controller.edit(move);
  const firstId = controller.scene.revisionId.slice('local-'.length);
  controller.edit(hide);
  const secondId = controller.scene.revisionId.slice('local-'.length);
  controller.retry();
  t.mock.timers.tick(30_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.offline, true);
  assert.deepEqual(controller.pending, [move, hide]);
  assert.equal(writes.length, 0);
  controller.retry();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.offline, true);
  assert.equal(writes.length, 1);
  controller.retry();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(controller.ready);
  assert.equal(writes.length, 3);
  assert.deepEqual(writes[0], writes[1]);
  assert.partialDeepStrictEqual(writes, [
    { command: { commandId: firstId, expectedRevision: 'v1' } },
    { command: { commandId: firstId, expectedRevision: 'v1' } },
    { command: { commandId: secondId, expectedRevision: 'v2' } },
  ]);
  stalled.resolve(Response.json({ scene: scene(true) }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.scene.revisionId, 'v3');
  assert.equal(controller.scene.layouts.landscape.placements.left!.position.x, 78);
  assert.equal(controller.scene.layouts.landscape.placements.right!.visible, false);
});

void test('a rejected restore drains the refresh queued during the write', async t => {
  const response = Promise.withResolvers<Response>();
  let saved = scene(true);
  const { controller, close } = connected(async path => {
    if (path === '/restore') return response.promise;
    return Response.json({ scene: saved });
  });
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  controller.restore({ current: controller.scene, target: scene(true), changes: [] });
  assert.equal(controller.dirty, true);
  controller.retry();
  response.resolve(Response.json({ code: 'conflict', saved: { ...saved, revisionId: 'v2' } }, { status: 409 }));
  saved = { ...saved, revisionId: 'v3' };
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'v3'));
  assert.ok(controller.ready);
});

for (const status of [401, 403, 404]) {
  void test('a background read pauses on ' + status + ' and clears the access error after recovery', async t => {
    let denied = true;
    const { controller, close } = connected(() => promiseOf(() => denied
      ? new Response(null, { status }) : Response.json({ scene: scene(true) })));
    t.after(close);
    await t.waitFor(() => assert.ok(controller.error));
    assert.equal(controller.offline, true);
    assert.equal(controller.ready, false);
    denied = false;
    controller.retry();
    await t.waitFor(() => assert.ok(controller.ready));
    assert.equal(controller.error, '');
  });
}

void test('a lost restore receipt survives an access failure and clears manual undo on recovery', async t => {
  let saved = scene(true);
  const restores: object[] = [];
  const { controller, close } = connected((path, body) => {
    return promiseOf(() => {
      if (path === '/commands') {
        saved = applyEdit(saved, { ...move, expectedRevision: 'v1', commandId: 'move' },
          { actor: 'artist', revisionId: 'v2' }).scene;
      }
      if (path === '/restore') {
        restores.push(body!);
        if (restores.length === 1) {
          saved = { ...scene(true), revisionId: 'v3' };
          throw new Error('lost receipt');
        }
        if (restores.length === 2) return new Response(null, { status: 401 });
      }
      return Response.json({ scene: saved });
    });
  });
  t.after(close);
  controller.edit(move);
  await t.waitFor(() => assert.ok(controller.ready));
  assert.ok(controller.canUndo);
  controller.restore({ current: controller.scene, target: scene(true), changes: [] });
  await t.waitFor(() => assert.ok(controller.offline));
  assert.equal(controller.editable, false);
  controller.retry();
  await t.waitFor(() => assert.ok(controller.error));
  assert.ok(controller.dirty);
  controller.retry();
  await t.waitFor(() => assert.ok(controller.ready));
  assert.deepEqual(restores, [restores[0], restores[0], restores[0]]);
  assert.equal(controller.scene.revisionId, 'v3');
  assert.equal(controller.canUndo, false);
  assert.equal(controller.canRedo, false);
});

for (const status of [201, 400, 409]) {
  void test('edits queue behind an interrupted snapshot and survive its ' + status + ' response', async t => {
    const snapshots: object[] = [];
    const edits: object[] = [];
    let saved = scene(true);
    const { controller, close } = connected((path, body) => {
      return promiseOf(() => {
        if (path === '/history') {
          snapshots.push(body!);
          if (snapshots.length === 1) return new Response(null, { status: 403 });
          if (status === 409) {
            const competing = { ...move, edit: { ...move.edit, position: { x: 42, y: 164 } } };
            saved = applyEdit(saved, { ...competing, expectedRevision: 'v1', commandId: 'other' },
              { actor: 'artist', revisionId: 'v2' }).scene;
            return Response.json({ code: 'conflict', saved }, { status });
          }
          return Response.json({ ...body, commandId: 'name', revisionId: 'v1', kind: 'named', at: 1, changes: [] }, { status });
        }
        if (path === '/commands') {
          edits.push(body!);
          if (status === 409) return Response.json({ code: 'conflict', saved }, { status });
          saved = applyEdit(saved, { ...move, expectedRevision: 'v1', commandId: 'move' },
            { actor: 'artist', revisionId: 'v3' }).scene;
        }
        return Response.json({ scene: saved });
      });
    });
    t.after(close);
    await t.waitFor(() => assert.ok(controller.ready));
    controller.name('Twilight');
    await t.waitFor(() => assert.ok(controller.error));
    assert.ok(controller.dirty);
    controller.edit(move);
    assert.deepEqual(controller.pending, [move]);
    controller.retry();
    if (status === 409) {
      await t.waitFor(() => assert.ok(controller.conflict));
      assert.equal(controller.conflict!.layouts.landscape.placements.left!.position.x, 42);
      assert.deepEqual(controller.pending, [move]);
      assert.equal(controller.scene.layouts.landscape.placements.left!.position.x, 78);
    } else {
      await t.waitFor(() => assert.ok(controller.ready));
      assert.equal(saved.layouts.landscape.placements.left!.position.x, 78);
    }
    assert.deepEqual(snapshots, [snapshots[0], snapshots[0]]);
    assert.partialDeepStrictEqual(edits, [{ command: { ...move, expectedRevision: 'v1' } }]);
    assert.equal(edits.length, 1);
    if (status !== 201) assert.match(controller.snapshotError, /Snapshot/);
  });
}

void test('transport loss while naming a snapshot still permits loaded-scene editing', async t => {
  const { controller, close } = connected(path => {
    return promiseOf(() => {
      if (path === '/history') throw new Error('offline');
      return Response.json({ scene: scene(true) });
    });
  });
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  controller.name('Garden');
  await t.waitFor(() => assert.ok(controller.offline));
  controller.edit(hide);
  assert.deepEqual(controller.pending, [hide]);
  assert.equal(controller.scene.layouts.landscape.placements.right!.visible, false);
});

void test('replaying one scale axis preserves the other axis and manual undo', async t => {
  let head = scene(true);
  const writes: Write[] = [];
  const { controller, close } = setup(request => {
    return promiseOf(() => {
      if (request.path !== '/commands') throw new Error('Expected edit');
      writes.push(request);
      if (writes.length === 1) head.layouts.landscape.placements.left!.scaleY = 2;
      head = applyEdit(head, request.body.command, { actor: 'artist', revisionId: 'saved-' + writes.length }).scene;
      return head;
    });
  });
  t.after(close);
  controller.edit(move);
  controller.edit({ target: 'left', edit: { type: 'ResizeElement', scaleX: 1.25 } });
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(head.layouts.landscape.placements.left!.scaleX, 1.25);
  controller.step('undo');
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(head.layouts.landscape.placements.left!.scaleX, 1);
  assert.equal(head.layouts.landscape.placements.left!.scaleY, 2);
});

void test('a changed ancestor lock stops replay before the next buffered edit', async t => {
  let count = 0;
  const { controller, close } = setup(request => {
    return promiseOf(() => {
      if (request.path !== '/commands') throw new Error('Expected edit');
      count++;
      const saved = applyEdit(scene(true), request.body.command, { actor: 'artist', revisionId: 'saved' }).scene;
      saved.hierarchy.elements.find(e => e.id === 'pair')!.lock = 'layout';
      return saved;
    });
  });
  t.after(close);
  controller.edit(move);
  controller.edit(hide);
  await t.waitFor(() => assert.ok(controller.conflict));
  assert.equal(count, 1);
  assert.deepEqual(controller.pending, [hide]);
});

void test('invalid snapshot names are rejected locally and can be corrected', async t => {
  const writes: object[] = [];
  const { controller, close } = connected((path, body) => {
    return promiseOf(() => {
      if (path === '/history') {
        writes.push(body!);
        return Response.json({ ...body, commandId: 'name', revisionId: 'v1', kind: 'named', at: 1, changes: [] });
      }
      return Response.json({ scene: scene(true) });
    });
  });
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  for (const name of ['Dusk\tone', 'a'.repeat(161), '  ']) {
    controller.name(name);
    assert.equal(writes.length, 0);
    assert.match(controller.snapshotError, /Snapshot/);
  }
  controller.name('Dusk one');
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(controller.snapshotError, '');
  assert.equal(writes.length, 1);
});

void test('revision notifications skip already adopted bases and still reread unknown, reconnect, online and close pairs', async t => {
  let saved = scene(true);
  let reads = 0;
  let notify: ((revisionId?: string) => void) | undefined;
  const api = revisions(path => {
    if (!path) reads++;
    return promiseOf(() => Response.json({ scene: saved }));
  });
  const controller = new SceneController(saved, {
    ownerId: 'owner', current: () => 'owner',
    subscribe: listener => {
      notify = listener;
      return () => { notify = undefined; };
    },
    api: {
      ...api,
      async save(request) {
        if (request.path !== '/commands') return api.save(request);
        saved = applyEdit(saved, request.body.command, { actor: 'artist', revisionId: 'rev-saved' }).scene;
        return saved;
      },
    },
  }, () => true);
  t.after(controller.connect());
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(reads, 1);

  // Known initial and saved bases do not reread or drop readiness.
  notify!('v1');
  assert.equal(controller.ready, true);
  controller.edit(move);
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(controller.scene.revisionId, 'rev-saved');
  notify!('rev-saved');
  assert.equal(controller.ready, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);

  // Unknown revision, reconnect and online all reread.
  saved = { ...saved, revisionId: 'rev-remote-1' };
  notify!('rev-remote-1');
  assert.equal(controller.ready, false);
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'rev-remote-1'));
  assert.ok(controller.ready);
  assert.equal(reads, 2);

  notify!(undefined);
  assert.equal(controller.ready, false);
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(reads, 3);

  controller.retry();
  assert.equal(controller.ready, false);
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(reads, 4);

  // A known and an unknown revision arriving close together (either order) still reread.
  saved = { ...saved, revisionId: 'rev-remote-2' };
  notify!('rev-saved');
  notify!('rev-remote-2');
  assert.equal(controller.ready, false);
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'rev-remote-2'));
  assert.ok(controller.ready);
  assert.equal(reads, 5);

  saved = { ...saved, revisionId: 'rev-remote-3' };
  notify!('rev-remote-3');
  notify!('rev-remote-2');
  assert.equal(controller.ready, false);
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'rev-remote-3'));
  assert.ok(controller.ready);
  assert.equal(reads, 6);
});

void test('409 saved scenes behind queued edits or an open conflict are not treated as known bases', async t => {
  let saved = scene(true);
  let reads = 0;
  let rejectNext = false;
  let notify: ((revisionId?: string) => void) | undefined;
  const snapshotGate = Promise.withResolvers<void>();
  const api = revisions(async (path, body) => {
    if (!path) {
      reads++;
      return Response.json({ scene: saved });
    }
    if (path === '/history') {
      await snapshotGate.promise;
      return Response.json({ code: 'conflict', saved: { ...saved, revisionId: 'rev-intervening' } }, { status: 409 });
    }
    if (path === '/commands') {
      if (rejectNext) {
        rejectNext = false;
        return Response.json({ code: 'conflict', saved: { ...saved, revisionId: 'rev-conflict' } }, { status: 409 });
      }
      assert.ok(body && 'command' in body);
      saved = applyEdit(saved, EditCommand.parse(body.command), { actor: 'artist', revisionId: 'rev-after-move' }).scene;
      return Response.json({ scene: saved });
    }
    return Response.json({ scene: saved });
  });
  const controller = new SceneController(saved, {
    ownerId: 'owner', current: () => 'owner',
    subscribe: listener => {
      notify = listener;
      return () => { notify = undefined; };
    },
    api,
  }, () => true);
  t.after(controller.connect());
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(reads, 1);

  // 409 on a snapshot while an edit is queued leaves base unchanged and does not mark error.saved known.
  controller.name('Dusk');
  controller.edit(move);
  snapshotGate.resolve();
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(controller.scene.revisionId, 'rev-after-move');
  notify!('rev-intervening');
  assert.equal(controller.ready, false);
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(reads, 2);

  // 409 opening a conflict does not mark error.saved known before resolve adopts it.
  rejectNext = true;
  controller.edit(hide);
  await t.waitFor(() => assert.equal(controller.conflict?.revisionId, 'rev-conflict'));
  saved = { ...saved, revisionId: 'rev-resolved' };
  controller.resolve(new Set());
  await t.waitFor(() => assert.equal(controller.scene.revisionId, 'rev-resolved'));
  assert.ok(controller.ready);
  assert.equal(reads, 3);
  notify!('rev-conflict');
  assert.equal(controller.ready, false);
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(reads, 4);
});

void test('editor-only history steps invalidate stale controller redo commands on branch', async t => {
  let saved = scene(true);
  const api = revisions(path => {
    if (!path) return promiseOf(() => Response.json({ scene: saved }));
    return promiseOf(() => Response.json({ scene: saved }));
  });
  const controller = new SceneController(saved, {
    ownerId: 'owner', current: () => 'owner',
    subscribe: () => () => {},
    api: {
      ...api,
      async save(request) {
        if (request.path !== '/commands') return api.save(request);
        saved = applyEdit(saved, request.body.command, { actor: 'artist', revisionId: 'rev-' + request.body.command.commandId }).scene;
        return saved;
      },
    },
  }, () => true);
  t.after(controller.connect());
  await t.waitFor(() => assert.ok(controller.ready));

  let kept = false;
  assert.equal(controller.edit(move), true);
  await t.waitFor(() => assert.ok(controller.ready));
  controller.step('undo');
  await t.waitFor(() => assert.ok(controller.ready));
  assert.equal(controller.canRedo, true);

  // Recording an editor-only step (Keep here) clears controller redo so the discarded move cannot be redone.
  controller.recordEditorStep(() => { kept = true; }, () => { kept = false; });
  assert.equal(kept, true);
  assert.equal(controller.canRedo, false);
  assert.equal(controller.canUndo, true);

  controller.step('undo');
  assert.equal(kept, false);
  assert.equal(controller.canRedo, true);
  controller.step('redo');
  assert.equal(kept, true);
  assert.notEqual(controller.scene.layouts.landscape.placements.left!.position.x, 78);
});
