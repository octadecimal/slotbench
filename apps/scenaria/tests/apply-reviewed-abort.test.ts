import assert from 'node:assert/strict';
import test from 'node:test';
import { SceneController, type Session } from '../studio/scene/controller.ts';
import { revisions } from '../studio/scene/revisions.ts';
import { applyEdit } from '../../../libs/scenaria/scene/index.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';

void test('applyReviewed forwards AbortSignal to command save and reconciles after abandonCandidate', async t => {
  let saved = scene();
  let readCalls = 0;
  let saveSignal: AbortSignal | undefined;
  let requestSignal: AbortSignal | undefined;
  let requestAborted = false;

  const baseApi = revisions((path, _body, signal) => {
    if (path === '') {
      readCalls++;
      return promiseOf(() => Response.json({ scene: saved }));
    }
    requestSignal = signal;
    return new Promise<Response>((_resolve, reject) => {
      if (signal?.aborted) {
        requestAborted = true;
        reject(new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      signal?.addEventListener(
        'abort',
        () => {
          requestAborted = true;
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        },
        { once: true },
      );
    });
  });

  const session: Session = {
    ownerId: 'artist',
    current: () => 'artist',
    subscribe: () => () => {},
    api: {
      ...baseApi,
      save(write, signal) {
        saveSignal = signal;
        return baseApi.save(write, signal);
      },
    },
  };

  const controller = new SceneController(saved, session, () => true);
  const close = controller.connect();
  t.after(close);
  await t.waitFor(() => assert.ok(controller.ready));
  const readsBefore = readCalls;

  const bg = saved.hierarchy.elements.find(e => e.kind === 'background')!;
  const pending = controller.applyReviewed(saved.revisionId, {
    target: bg.id,
    edit: { type: 'MoveElement', position: { x: 120, y: 80 } },
  });
  assert.ok(pending);

  await t.waitFor(() => assert.ok(requestSignal !== undefined));
  assert.ok(saveSignal instanceof AbortSignal, 'save must receive AbortSignal');
  assert.ok(requestSignal instanceof AbortSignal, 'request must receive AbortSignal');
  assert.equal(requestAborted, false);

  // Simulate server having already stored the apply before the client abandons.
  saved = applyEdit(
    saved,
    {
      commandId: 'server-applied',
      expectedRevision: saved.revisionId,
      target: bg.id,
      edit: { type: 'MoveElement', position: { x: 120, y: 80 } },
    },
    { actor: 'artist', revisionId: 'rev-server-applied' },
  ).scene;

  controller.abandonCandidate();
  assert.equal(await pending, false);
  assert.equal(requestAborted, true, 'in-flight command save must be aborted immediately');

  await t.waitFor(() => assert.ok(readCalls > readsBefore));
  await t.waitFor(() => assert.equal(controller.editable, true));
  assert.equal(controller.scene.revisionId, 'rev-server-applied');
});
