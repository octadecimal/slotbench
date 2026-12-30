import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { SceneController } from '../studio/scene/controller.ts';
import { AccessUnavailable, lockedRestore, Rejected, revisions } from '../studio/scene/revisions.ts';
import { browserDrawings } from '../studio/live/drawings.ts';
import { request as studioRequest, type Session } from '../studio/home/http.ts';
import { BuildRefused } from '../studio/concept/plan.ts';
import { jobClient, JobHttpError } from '../../../libs/scenaria/job-client/index.ts';
import { applyEdit, EditCommand, LockError } from '../../../libs/scenaria/scene/index.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';
import type { Candidate } from '../studio/live/inspection.tsx';
import 'tsx/esm';

const { openProject } = await import('../studio/live/session.ts');

const moveLeft = { target: 'left', edit: { type: 'MoveElement', position: { x: 78, y: 164 } } } as const;
const hideRight = { target: 'right', edit: { type: 'SetVisibility', visible: false } } as const;
const CommandPayload = z.object({ command: EditCommand, confirmation: z.string().optional() });
const ApplyBody = z.object({ requestId: z.string(), confirmation: z.string().optional() });

function conflictFixture(initial = scene(true)) {
  let saved = structuredClone(initial);
  let rejectNext: typeof saved | undefined;
  const confirms: string[] = [];
  let confirmAnswer: (question: string) => boolean = () => true;
  let rev = 1;
  const writes: z.infer<typeof CommandPayload>[] = [];
  const api = revisions((path, body) => promiseOf(() => {
    if (path !== '/commands') return Response.json({ scene: saved });
    if (rejectNext) {
      const conflict = rejectNext;
      rejectNext = undefined;
      saved = conflict;
      return Response.json({ code: 'conflict', saved: conflict }, { status: 409 });
    }
    const parsed = CommandPayload.parse(body);
    writes.push(parsed);
    try {
      const applied = applyEdit(saved, parsed.command, {
        actor: 'artist',
        revisionId: 'v' + ++rev,
        ...(parsed.confirmation !== undefined && { confirmation: parsed.confirmation }),
      });
      saved = applied.scene;
      return Response.json({ scene: saved, inverse: applied.inverse });
    } catch (error) {
      if (error instanceof LockError) {
        return Response.json({ code: 'locked', confirmation: error.confirmation }, { status: 409 });
      }
      throw error;
    }
  }));
  const controller = new SceneController(
    initial,
    { ownerId: 'artist', current: () => 'artist', subscribe: () => () => {}, api },
    question => { confirms.push(question); return confirmAnswer(question); },
  );
  return {
    controller, close: controller.connect(), writes, confirms,
    setConfirm: (fn: (q: string) => boolean) => { confirmAnswer = fn; },
    setRejectNext: (next: typeof saved) => { rejectNext = next; },
    getSaved: () => saved,
  };
}

void test('resolve preserves pending edits when discard is declined and applies only kept edits when confirmed', async t => {
  const f = conflictFixture();
  t.after(f.close);
  await t.waitFor(() => assert.ok(f.controller.ready));

  const remote = applyEdit(f.getSaved(), {
    commandId: 'remote-move', expectedRevision: 'v1', target: 'left',
    edit: { type: 'MoveElement', position: { x: 40, y: 120 } },
  }, { actor: 'artist', revisionId: 'v-remote' }).scene;
  f.setRejectNext(remote);
  f.controller.disconnect();
  f.controller.edit(moveLeft);
  f.controller.edit(hideRight);
  f.controller.retry();
  await t.waitFor(() => assert.equal(f.controller.conflict?.revisionId, 'v-remote'));

  f.setConfirm(() => false);
  f.controller.resolve(new Set([1]));
  assert.equal(f.controller.conflict?.revisionId, 'v-remote');
  assert.deepEqual(f.controller.pending, [moveLeft, hideRight]);
  assert.match(f.confirms.at(-1) ?? '', /Discard 1 pending edit/);

  f.setConfirm(() => true);
  f.controller.resolve(new Set([1]));
  await t.waitFor(() => assert.ok(f.controller.ready));
  assert.equal(f.controller.conflict, undefined);
  assert.equal(f.controller.scene.layouts.landscape.placements.left!.position.x, 40);
  assert.equal(f.controller.scene.layouts.landscape.placements.right!.visible, false);
  assert.equal(f.controller.edits, 1);
});

void test('resolve re-checks locks on the new base and rejects incompatible subsets without losing work', async t => {
  const f = conflictFixture();
  t.after(f.close);
  await t.waitFor(() => assert.ok(f.controller.ready));

  const remoteLocked = applyEdit(f.getSaved(), {
    commandId: 'remote-lock', expectedRevision: 'v1', target: 'left',
    edit: { type: 'SetLock', lock: 'layout' },
  }, { actor: 'artist', revisionId: 'v-locked' }).scene;
  f.setRejectNext(remoteLocked);
  f.controller.edit(moveLeft);
  await t.waitFor(() => assert.equal(f.controller.conflict?.revisionId, 'v-locked'));

  f.setConfirm(() => false);
  f.controller.resolve(new Set([0]));
  assert.equal(f.controller.conflict?.revisionId, 'v-locked');
  assert.deepEqual(f.controller.pending, [moveLeft]);
  assert.match(f.confirms.at(-1) ?? '', /Override protection/);

  f.setConfirm(() => true);
  f.controller.resolve(new Set([0]));
  await t.waitFor(() => assert.ok(f.controller.ready));
  assert.equal(f.writes.length, 1);
  assert.ok(f.writes[0]?.confirmation);
  assert.equal(f.getSaved().layouts.landscape.placements.left!.position.x, 78);

  const f2 = conflictFixture();
  t.after(f2.close);
  await t.waitFor(() => assert.ok(f2.controller.ready));
  const missingTarget = structuredClone(f2.getSaved());
  missingTarget.revisionId = 'v-gone';
  missingTarget.hierarchy.elements = missingTarget.hierarchy.elements.filter(e => e.id !== 'right' && !e.id.startsWith('right-'));
  const pair = missingTarget.hierarchy.elements.find(e => e.id === 'pair');
  if (pair && 'children' in pair) pair.children = pair.children.filter(id => id !== 'right');
  for (const id of ['right', 'right-art', 'right-shadow', 'right-glow']) {
    Reflect.deleteProperty(missingTarget.layouts.landscape.placements, id);
  }
  missingTarget.variants = missingTarget.variants.filter(v => v.assetId !== 'right');
  f2.setRejectNext(missingTarget);
  f2.controller.edit(hideRight);
  await t.waitFor(() => assert.equal(f2.controller.conflict?.revisionId, 'v-gone'));
  f2.controller.resolve(new Set([0]));
  assert.equal(f2.controller.conflict?.revisionId, 'v-gone');
  assert.match(f2.controller.error, /no longer applies/i);
  assert.deepEqual(f2.controller.pending, [hideRight]);
});

void test('one-time lock override never silently replays across an independent remote rebase', async t => {
  const locked = applyEdit(scene(true), {
    commandId: 'lock', expectedRevision: 'v1', target: 'right', edit: { type: 'SetLock', lock: 'layout' },
  }, { actor: 'artist', revisionId: 'v-lock' }).scene;
  let head = locked;
  let calls = 0;
  const api = revisions(() => promiseOf(() => Response.json({ scene: head })));
  const controller = new SceneController(locked, {
    ownerId: 'artist', current: () => 'artist', subscribe: () => () => {},
    api: {
      ...api,
      save: write => promiseOf(() => {
        calls++;
        assert.equal(write.path, '/commands');
        write.onRebase?.();
        const remote = applyEdit(head, {
          commandId: 'remote', expectedRevision: head.revisionId, target: 'frame',
          edit: { type: 'MoveElement', position: { x: 162, y: 92 } },
        }, { actor: 'artist', revisionId: 'v-remote' }).scene;
        head = applyEdit(remote, { ...write.body.command, expectedRevision: remote.revisionId },
          { actor: 'artist', revisionId: 'v-rebased' }).scene;
        return head;
      }),
    },
  }, () => true);
  t.after(controller.connect());
  await t.waitFor(() => assert.ok(controller.ready));

  controller.disconnect();
  controller.edit(moveLeft);
  controller.edit(hideRight);
  controller.retry();
  await t.waitFor(() => assert.equal(controller.conflict?.revisionId, 'v-rebased'));
  assert.equal(calls, 1);
  assert.deepEqual(controller.pending, [hideRight]);
});

void test('whenReadyAt waits through an in-flight refresh and reports revision change or abort', async t => {
  let saved = scene(true);
  let gate: PromiseWithResolvers<Response> | undefined;
  let notify: ((revisionId?: string) => void) | undefined;
  const controller = new SceneController(saved, {
    ownerId: 'artist', current: () => 'artist',
    subscribe: fn => { notify = fn; return () => { notify = undefined; }; },
    api: revisions(() => gate ? gate.promise : promiseOf(() => Response.json({ scene: saved }))),
  }, () => true);
  t.after(controller.connect());
  await t.waitFor(() => assert.ok(controller.ready));

  gate = Promise.withResolvers<Response>();
  notify!(undefined);
  const waitSame = controller.whenReadyAt('v1', new AbortController().signal);
  gate.resolve(Response.json({ scene: saved }));
  gate = undefined;
  assert.equal(await waitSame, true);

  gate = Promise.withResolvers<Response>();
  notify!('v2');
  const waitMoved = controller.whenReadyAt('v1', new AbortController().signal);
  saved = { ...saved, revisionId: 'v2' };
  gate.resolve(Response.json({ scene: saved }));
  gate = undefined;
  assert.equal(await waitMoved, false);

  gate = Promise.withResolvers<Response>();
  notify!(undefined);
  const ac = new AbortController();
  const waitAborted = controller.whenReadyAt('v2', ac.signal);
  ac.abort();
  assert.equal(await waitAborted, false);
  gate.resolve(Response.json({ scene: saved }));
  gate = undefined;
  await t.waitFor(() => assert.ok(controller.ready));
});

void test('revisions client maps 409 unsettled_step, locked, conflict reason, 400, access loss, and 500', async () => {
  const s = scene(true);
  const send = (status: number, body?: unknown) =>
    revisions(() => promiseOf(() => body === undefined ? new Response(null, { status }) : Response.json(body, { status })))
      .save({ path: '/commands', body: { command: { commandId: 'c', expectedRevision: 'v1', ...moveLeft } } });

  await assert.rejects(send(409, { code: 'unsettled_step', message: 'Stop symbol painting first.' }),
    (e: unknown) => e instanceof Rejected && e.message === 'Stop symbol painting first.' && e.saved === undefined);
  await assert.rejects(send(409, { code: 'locked' }),
    (e: unknown) => e instanceof Rejected && e.message === lockedRestore && e.saved === undefined);
  await assert.rejects(send(409, { code: 'conflict', saved: s, reason: 'Lamp was removed' }),
    (e: unknown) => e instanceof Rejected && e.message === 'Lamp was removed' && e.saved?.revisionId === s.revisionId);
  await assert.rejects(send(400, {}), (e: unknown) => e instanceof Rejected && e.saved === undefined);
  for (const code of [401, 403, 404]) await assert.rejects(send(code), AccessUnavailable);
  await assert.rejects(send(500, { scene: s }),
    (e: unknown) => e instanceof Error && !(e instanceof Rejected) && !(e instanceof AccessUnavailable) && !(e instanceof SyntaxError));
});

void test('openProject preserves apply requestId on lock override, distinguishes 404 candidate vs expired session, and guards identity', async t => {
  const baseScene = scene(true);
  const project = { projectId: baseScene.projectId, sceneId: baseScene.sceneId, name: 'Test' };
  const account: Session = { account: { id: 'artist', username: 'artist' }, csrfToken: 'csrf-1' };
  const originalFetch = globalThis.fetch;
  let confirmReply = true;
  const g = globalThis as Record<string, unknown>;
  const savedGlobals = new Map<string, { had: boolean; value: unknown }>();
  const stubGlobal = (key: string, value: unknown) => {
    savedGlobals.set(key, { had: Object.hasOwn(g, key), value: g[key] });
    g[key] = value;
  };
  stubGlobal('window', { confirm: () => confirmReply });
  stubGlobal('createImageBitmap', (blob: Blob) => blob.text().then(text => {
    const [width, height] = text.split('x').map(Number);
    return { width, height, close() {} };
  }));
  stubGlobal('document', {
    createElement: () => ({
      width: 0, height: 0,
      getContext() {
        return {
          drawImage() {},
          getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        };
      },
    }),
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, { had, value }] of savedGlobals) {
      if (had) g[key] = value;
      else Reflect.deleteProperty(g, key);
    }
  });

  const sizes = new Map<string, string>();
  for (const v of baseScene.variants) {
    const dim = `${v.crop.output.width}x${v.crop.output.height}`;
    sizes.set(v.id, dim);
    if (v.effects) { sizes.set(v.effects.shadow, dim); sizes.set(v.effects.glow, dim); }
  }
  const item: Candidate = {
    jobId: 'job-1', elementId: 'left', variantId: 'left-2', currentRevision: 'v1', current: 'left-1',
    superseded: false, pivot: { x: 1, y: 1 },
    artwork: { variant: { ...baseScene.variants[0]!, id: 'left-2' } },
  };
  const posted: z.infer<typeof ApplyBody>[] = [];
  let expired = 0;
  let mode: 'lock-ok' | 'cand-404-proj-200' | 'cand-404-proj-401' | 'wrong-project' | 'wrong-scene' = 'lock-ok';
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/files/')) {
      const id = url.split('/files/')[1]!;
      return Promise.resolve(new Response(sizes.get(id) ?? '1x1', { status: 200 }));
    }
    if (url.endsWith('/candidates/apply')) {
      const body = ApplyBody.parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      posted.push(body);
      if (mode !== 'lock-ok') return Promise.resolve(new Response(null, { status: 404 }));
      if (!body.confirmation) return Promise.resolve(Response.json({ code: 'locked', confirmation: 'tok-1' }, { status: 409 }));
      return Promise.resolve(Response.json({
        scene: { ...baseScene, revisionId: 'v2' },
        inverse: { target: 'left', edit: { type: 'SelectVariant', variantId: 'left-1' } },
      }));
    }
    if (url === '/projects/' + project.projectId) {
      return Promise.resolve(mode === 'cand-404-proj-200' ? Response.json(project) : new Response(null, { status: 401 }));
    }
    const sceneReply = mode === 'wrong-project' ? { ...baseScene, projectId: 'foreign-proj' }
      : mode === 'wrong-scene' ? { ...baseScene, sceneId: 'foreign-scene' }
      : baseScene;
    return Promise.resolve(Response.json({ scene: sceneReply }));
  };

  const ac = new AbortController();
  const doc = openProject({
    account, signal: ac.signal, expire: () => { expired++; }, project,
    client: jobClient(project.projectId, account.csrfToken, ac.signal),
  });

  const receipt = await doc.apply(item, true)();
  assert.equal(receipt.scene.revisionId, 'v2');
  assert.equal(posted.length, 2);
  assert.equal(posted[0]!.requestId, posted[1]!.requestId);
  assert.equal(posted[1]!.confirmation, 'tok-1');

  confirmReply = false;
  posted.length = 0;
  await assert.rejects(doc.apply(item, true)(), Rejected);
  assert.equal(posted.length, 1);

  mode = 'cand-404-proj-200';
  await assert.rejects(doc.apply(item, true)(), Rejected);
  assert.equal(expired, 0);

  mode = 'cand-404-proj-401';
  await assert.rejects(doc.apply(item, true)(), JobHttpError);
  assert.equal(expired, 1);

  mode = 'wrong-project';
  await assert.rejects(doc.initial(), /Scene identity changed/);
  assert.equal(expired, 2);

  mode = 'wrong-scene';
  await assert.rejects(doc.initial(), /Scene identity changed/);
  assert.equal(expired, 3);
});

void test('browserDrawings and studio http request handle storage isolation, quota failures, and error decoding', async t => {
  const store = new Map<string, string>();
  let failWrites = false;
  const g = globalThis as Record<string, unknown>;
  const hadStorage = Object.hasOwn(g, 'localStorage');
  const prevStorage = g.localStorage;
  const prevFetch = globalThis.fetch;
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { if (failWrites) throw new Error('QuotaExceededError'); store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  t.after(() => {
    globalThis.fetch = prevFetch;
    if (hadStorage) g.localStorage = prevStorage;
    else Reflect.deleteProperty(g, 'localStorage');
  });

  const a = browserDrawings('proj-a'), b = browserDrawings('proj-b');
  const draft = {
    variantId: 'var-1', prompt: 'Lantern',
    drawing: { room: { x: 0, y: 0, width: 64, height: 64 }, ops: [{ tool: 'brush' as const, color: '#ffaa00', size: 4, points: [{ x: 10, y: 20 }] }] },
  };
  assert.equal(a.keep('prop-1', draft), true);
  assert.deepEqual(a.saved('prop-1'), draft);
  assert.equal(b.saved('prop-1'), undefined);
  store.set('scenaria:shape:proj-a:bad', '{bad-json');
  assert.equal(a.saved('bad'), undefined);
  failWrites = true;
  assert.equal(a.keep('prop-1', draft), false);
  failWrites = false;
  assert.equal(a.keep('prop-1'), true);
  assert.equal(a.saved('prop-1'), undefined);

  let reply: () => Response = () => Response.json({ missing: 'combined', message: 'Needs combined layers.' }, { status: 409 });
  globalThis.fetch = () => Promise.resolve(reply());
  await assert.rejects(studioRequest('/concepts/confirm', new AbortController().signal, 'csrf', {}),
    (e: unknown) => e instanceof BuildRefused && e.message === 'Needs combined layers.');
  reply = () => Response.json({ error: 'Bad Request', message: 'Nothing hidden is marked.' }, { status: 400 });
  await assert.rejects(studioRequest('/splits/repairs', new AbortController().signal, 'csrf', {}),
    (e: unknown) => e instanceof JobHttpError && e.status === 400 && e.reason === 'Nothing hidden is marked.');
  reply = () => Response.json({ error: 'Other', message: 'Ignored' }, { status: 400 });
  await assert.rejects(studioRequest('/splits/repairs', new AbortController().signal, 'csrf', {}),
    (e: unknown) => e instanceof JobHttpError && e.status === 400 && e.reason === undefined);
});
