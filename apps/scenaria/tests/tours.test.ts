import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { z } from 'zod';
import type { Candidate } from '../studio/live/inspection.tsx';
import { corner, strip } from '../studio/tours/cutout-steps.ts';
import { cutoutSample, roughLantern } from '../studio/tours/cutout.ts';
import { drawSample, widerUrn } from '../studio/tours/draw.ts';
import { historySample } from '../studio/tours/history.ts';
import { historySteps } from '../studio/tours/history-steps.ts';
import type { View } from '../studio/tours/player.ts';
import { manualIdleMs } from '../../../libs/scenaria/revisions/changes.ts';
import { redesignSample } from '../studio/tours/redesign.ts';
import { createSample, type Sample, type SampleJob } from '../studio/tours/sample.ts';
import { Rejected } from '../studio/scene/revisions.ts';
import { basePicture } from '../studio/live/cutout.ts';
import { outlineBounds, redraw, shapeRoom } from '../../../libs/scenaria/shapes/index.ts';
import { harborScene } from '../studio/tours/saffron-quay.ts';
import type { ShapeOp } from '../../../libs/scenaria/contracts/index.ts';

// The browser test reads candidates through the editor's own schema.
const candidate = z.unknown() as z.ZodType<Candidate>;
const bronze = new Uint8Array(218 * 220 * 4).fill(1);
const input = redesignSample(new Map([['comparison-2-flux-control-result', bronze]]));
const shape = { kind: 'shape', prompt: 'Give the urn a wider base', drawing: { room: { x: 0, y: 0, width: 40, height: 40 },
  ops: [{ tool: 'stretch', box: { x: 4, y: 4, width: 8, height: 8 }, width: 12 }] } } as const;

function open(t: TestContext, { confirm = () => true, ...overrides }: Partial<typeof input> & { confirm?: (question: string) => boolean } = {}) {
  const sample = createSample({ ...input, ...overrides }, { confirm, stepMs: () => 1 });
  const disconnect = sample.controller.connect();
  t.after(() => { disconnect(); sample.close(); });
  return sample;
}
const finished = { requestId: 'earlier', state: 'completed', attempt: 1, pauseRequested: false, progress: 1, warning: null } as const;
// A redesign the tour starts with, as if the artist had already asked for it.
const earlier: SampleJob = { ...finished, id: 'earlier', made: {
  request: { elementId: 'urn', change: { kind: 'prompt', prompt: 'Make it bronze' }, original: input.scene.variants.find(({ id }) => id === 'urn-1')! },
  result: { picture: bronze, pivot: { x: 12, y: 34 } },
} };
const live = (sample: Sample, id = 'urn') => {
  const element = sample.controller.scene.hierarchy.elements.find(item => item.id === id)!;
  return 'variantId' in element ? element.variantId : undefined;
};
let requests = 0;
function ask(sample: Sample, change: object = { kind: 'prompt', prompt: 'Make it bronze' }, elementId = 'urn') {
  return sample.document.send('/refinements', { requestId: 'request-' + ++requests, payload: { kind: 'refine', elementId,
    variantId: live(sample, elementId), revisionId: sample.controller.scene.revisionId, change } });
}
const job = (sample: Sample, id: string) => sample.snapshot().jobs.find(item => item.id === id)!;
const ready = (t: TestContext, sample: Sample) => t.waitFor(() => assert.ok(sample.controller.ready));
async function made(t: TestContext, sample: Sample) {
  const { id } = await ask(sample);
  await t.waitFor(() => assert.equal(job(sample, id).state, 'completed'));
  return () => sample.document.read('/candidates/' + id + '-result', candidate);
}

test('a sample saves edits like a project and leaves its input and other samples alone', async t => {
  const [first, second] = [open(t), open(t)];
  await ready(t, first);
  const before = structuredClone(input.scene);
  first.controller.edit({ target: 'left', edit: { type: 'MoveElement', position: { x: 300, y: 300 } } });
  first.controller.edit({ target: 'left', edit: { type: 'SetLock', lock: 'all' } });
  await ready(t, first);
  assert.equal(first.controller.scene.revisionId, 'sample-2');
  first.controller.step('undo');
  first.controller.step('undo');
  await ready(t, first);
  assert.deepEqual(first.controller.scene.layouts, before.layouts);
  const drawing = { variantId: 'urn-1', prompt: shape.prompt, drawing: structuredClone(shape.drawing) as never };
  assert.equal(first.document.drawings.keep('urn', drawing), true);
  assert.equal(first.document.drawings.saved('urn'), drawing);
  assert.equal(second.document.drawings.saved('urn'), undefined);
  first.document.drawings.keep('urn');
  assert.equal(first.document.drawings.saved('urn'), undefined);
  assert.deepEqual(second.controller.scene, before);
  assert.deepEqual(input.scene, before);
});

const pixels = () => {
  const held = new Map([['comparison-2-flux-control-result', bronze], ['sign-1', new Uint8Array(432 * 112 * 4).fill(100)]]);
  return historySample(held);
};
const at = (sample: Sample, id: string) => sample.controller.scene.layouts.landscape.placements[id]!.position;
const lockOf = (sample: Sample, id: string) => sample.controller.scene.hierarchy.elements.find(item => item.id === id)!.lock;
const listed = async (sample: Sample) => (await sample.document.session.api.list());
const reviewOf = (sample: Sample, id = 'opening') => sample.document.session.api.compare(id);

test('the history sample lists its snapshot, restores it and keeps every lock', async t => {
  const questions: string[] = [];
  const sample = open(t, { ...pixels(), confirm: question => { questions.push(question); return true; } });
  await ready(t, sample);
  assert.deepEqual((await listed(sample)).map(({ kind, commandId }) => kind + ' ' + commandId),
    ['manual arrange', 'named opening', 'prompt build']);
  // A lock set before restoring, on something the restore leaves alone.
  sample.controller.edit({ target: 'left', edit: { type: 'SetLock', lock: 'all' } });
  await ready(t, sample);
  const review = await reviewOf(sample);
  assert.deepEqual(review.changes!.map(({ target, edit }) => target + ' ' + edit.type).sort(),
    ['right MoveElement', 'urn MoveElement', 'urn ResizeElement']);
  sample.controller.restore(review);
  await ready(t, sample);
  assert.deepEqual(questions, ['Restore the whole scene and clear session undo and redo? Current locks stay in place.']);
  assert.deepEqual([at(sample, 'urn'), at(sample, 'right').y], [{ x: 1405, y: 750 }, 345]);
  assert.deepEqual([lockOf(sample, 'sign'), lockOf(sample, 'left')], ['all', 'all']);
  assert.equal(sample.controller.canUndo, false);
  assert.equal((await listed(sample))[0]!.kind, 'restore');
  assert.deepEqual((await reviewOf(sample)).changes, []);
});

test('the history sample refuses a restore that would move something locked, or that isn’t confirmed', async t => {
  let answer = false;
  const sample = open(t, { ...pixels(), confirm: () => answer });
  await ready(t, sample);
  sample.controller.restore(await reviewOf(sample));
  await ready(t, sample);
  assert.equal(sample.controller.scene.revisionId, 'arranged');
  sample.controller.edit({ target: 'urn', edit: { type: 'SetLock', lock: 'layout' } });
  await ready(t, sample);
  answer = true;
  sample.controller.restore(await reviewOf(sample));
  await ready(t, sample);
  assert.equal(sample.controller.error, 'Change the affected locks before restoring.');
  assert.deepEqual(at(sample, 'urn'), { x: 1120, y: 750 });
});

test('the history sample saves a snapshot and groups manual edits as the server does', async t => {
  const sample = open(t, pixels());
  await ready(t, sample);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const x of [300, 320]) {
    sample.controller.edit({ target: 'left', edit: { type: 'MoveElement', position: { x, y: 300 } } });
    await ready(t, sample);
  }
  // Still open, so not listed yet.
  assert.equal((await listed(sample))[0]!.commandId, 'arrange');
  t.mock.timers.tick(manualIdleMs);
  const [group] = await listed(sample);
  assert.deepEqual([group!.kind, group!.changes.length], ['manual', 2]);
  sample.controller.name(' Lantern moved ');
  await ready(t, sample);
  const [named] = await listed(sample);
  assert.deepEqual([named!.kind, named!.name, named!.revisionId], ['named', 'Lantern moved', sample.controller.scene.revisionId]);
  assert.equal(sample.controller.snapshotError, '');
  // Applying a saved result is a manual edit, and restoring the snapshot would take it back out.
  const candidateOf = () => sample.document.read('/candidates/bronze-result', candidate);
  sample.controller.applyCandidate(sample.controller.scene.revisionId, sample.document.apply(await candidateOf()));
  await ready(t, sample);
  assert.equal(live(sample), 'bronze-result');
  assert.ok((await reviewOf(sample)).changes!.some(({ edit }) => edit.type === 'SelectVariant'));
});

test('one job runs at a time, reports its progress and leaves a result of its own', async t => {
  const sample = open(t);
  const seen = new Set<string>();
  let most = 0;
  sample.subscribe(() => {
    const running = sample.snapshot().jobs.filter(item => item.state === 'running');
    most = Math.max(most, running.length);
    for (const item of running) seen.add(item.id + ' ' + item.progress);
  });
  const [first, second] = [await ask(sample), await ask(sample)];
  assert.deepEqual([first.state, second.state], ['running', 'queued']);
  await t.waitFor(() => assert.equal(job(sample, second.id).state, 'completed'));
  assert.equal(most, 1);
  assert.deepEqual([...seen], [first, second].flatMap(({ id }) => [0, 0.2, 0.4, 0.6, 0.8].map(progress => id + ' ' + progress)));
  assert.notDeepEqual(job(sample, first.id).result, job(sample, second.id).result);
  assert.equal(sample.document.artwork().get(first.id + '-result'), bronze);
  // The same request again is the same job, as when a receipt is lost.
  assert.equal((await sample.document.send('/refinements', { requestId: first.requestId, payload: { kind: 'refine', elementId: 'urn',
    variantId: 'urn-1', revisionId: 'v1', change: { kind: 'prompt', prompt: 'Make it bronze' } } })).id, first.id);
});

test('pausing, cancelling and closing stop a job, and the next one starts', async t => {
  const held = Promise.withResolvers<undefined>();
  let asked = 0;
  const sample = open(t, { result: () => { asked++; return held.promise; } });
  const [first, second] = [await ask(sample), await ask(sample)];
  await t.waitFor(() => assert.equal(asked, 1));
  await sample.client.control(first.id, { kind: 'pause' });
  assert.deepEqual([job(sample, first.id).state, job(sample, second.id).state], ['paused', 'running']);
  await sample.client.control(first.id, { kind: 'cancel' });
  await assert.rejects(sample.client.control(first.id, { kind: 'resume' }), { status: 409 });
  await t.waitFor(() => assert.equal(asked, 2));
  sample.close();
  held.resolve(undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([job(sample, first.id).state, job(sample, second.id).state], ['cancelled', 'running']);
});

test('a request the tour has no result for ends honestly, and a stale one is refused', async t => {
  const sample = open(t);
  await ready(t, sample);
  for (const [change, elementId] of [[shape, 'urn'], [undefined, 'left']] as const) {
    const { id } = await ask(sample, change, elementId);
    await t.waitFor(() => assert.equal(job(sample, id).state, 'failed'));
    const { message } = sample.snapshot().chat.entries.at(-1)!;
    assert.match(message.kind === 'summary' ? message.text : '', /no result ready for that request on (Stone urn|Left lantern)/);
  }
  const { revisionId } = sample.controller.scene;
  sample.controller.edit({ target: 'left', edit: { type: 'SetVisibility', visible: false } });
  await ready(t, sample);
  await assert.rejects(sample.document.send('/refinements', { requestId: 'stale', payload: { kind: 'refine', elementId: 'urn',
    variantId: 'urn-1', revisionId, change: { kind: 'prompt', prompt: 'Make it bronze' } } }), { status: 409 });
  await assert.rejects(sample.document.read('/candidates/unknown', candidate), Rejected);
});

test('applying a result asks about a lock, keeps the artist’s pivot and refuses an outdated comparison', async t => {
  let answer = false;
  const questions: string[] = [];
  const sample = open(t, { confirm: question => { questions.push(question); return answer; } });
  await ready(t, sample);
  const compare = await made(t, sample);
  const outdated = await compare();
  sample.controller.edit({ target: 'urn', edit: { type: 'SetPivot', variantId: 'urn-1', pivot: { x: 10, y: 20 } } });
  sample.controller.edit({ target: 'urn', edit: { type: 'SetLock', lock: 'artwork' } });
  await ready(t, sample);
  await assert.rejects(sample.document.apply(outdated)(), Rejected);
  const item = await compare();
  assert.deepEqual([item.current, item.superseded, item.pivot], ['urn-1', false, { x: 10, y: 20 }]);
  await assert.rejects(sample.document.apply(item)(), Rejected);
  await assert.rejects(sample.document.apply(item, false)(), Rejected);
  assert.equal(questions.length, 1);
  answer = true;
  sample.controller.applyCandidate(item.currentRevision, sample.document.apply(item));
  await ready(t, sample);
  assert.equal(live(sample), item.artwork.variant.id);
  const urn = sample.controller.scene.hierarchy.elements.find(element => element.id === 'urn')!;
  assert.deepEqual('pivots' in urn && urn.pivots?.[item.artwork.variant.id], { x: 10, y: 20 });
  assert.equal(urn.kind === 'prop' && urn.lock, 'artwork');
  assert.equal((await compare()).current, item.artwork.variant.id);
  sample.controller.step('undo');
  await ready(t, sample);
  assert.equal(live(sample), 'urn-1');
  // Applying it again reuses the artwork the scene already has.
  const again = await compare();
  sample.controller.applyCandidate(again.currentRevision, sample.document.apply(again));
  await ready(t, sample);
  assert.equal(live(sample), item.artwork.variant.id);
  assert.equal(sample.controller.scene.variants.filter(variant => variant.id === live(sample)).length, 1);
});

test('a result the tour starts with opens and applies like one made in the sample', async t => {
  const sample = open(t, { jobs: [...input.jobs, earlier] });
  await ready(t, sample);
  const { result } = job(sample, 'earlier');
  assert.deepEqual(result, { kind: 'candidate', elementId: 'urn', variantId: 'earlier-result' });
  const compare = () => sample.document.read('/candidates/earlier-result', candidate);
  const item = await compare();
  assert.deepEqual([item.jobId, item.variantId, item.current, item.superseded, item.pivot],
    ['earlier', 'urn-1', 'urn-1', false, { x: 12, y: 34 }]);
  assert.equal(item.artwork.settings?.operation?.prompt, 'Make it bronze');
  await sample.document.variant(item.artwork.variant);
  assert.equal(sample.document.artwork().get('earlier-result'), bronze);
  sample.controller.applyCandidate(item.currentRevision, sample.document.apply(item));
  await ready(t, sample);
  assert.equal(live(sample), 'earlier-result');
  assert.equal((await compare()).current, 'earlier-result');
  sample.controller.step('undo');
  await ready(t, sample);
  assert.equal(live(sample), 'urn-1');
  // The next request still runs, and leaves a result of its own.
  const next = await (await made(t, sample))();
  assert.notEqual(next.artwork.variant.id, 'earlier-result');
});

// Checked by the type checker: each line below must be an error.
test('a tour can start only with finished jobs, and a finished result must bring its artwork', () => {
  const jobs: SampleJob[] = [
    // @ts-expect-error A queued job has no request to work on.
    { ...finished, id: 'queued', state: 'queued', result: null },
    // @ts-expect-error A paused job could be resumed, with no request to work on.
    { ...finished, id: 'paused', state: 'paused', result: null },
    // @ts-expect-error A candidate without its artwork could not be opened.
    { ...finished, id: 'bare', result: { kind: 'candidate', elementId: 'urn', variantId: 'bare-result' } },
  ];
  assert.equal(jobs.length, 3);
});

test('asking to rebuild a flagged element ends honestly, and once for the same request', async t => {
  const sample = open(t);
  const command = { kind: 'retryElement', requestId: 'rebuild', issueId: 'issue', elementId: 'frame' };
  const { id, state } = await sample.document.send('/jobs/build/control', command);
  assert.equal(state, 'running');
  assert.equal((await sample.document.send('/jobs/build/control', command)).id, id);
  await t.waitFor(() => assert.equal(job(sample, id).state, 'failed'));
  const { message } = sample.snapshot().chat.entries.at(-1)!;
  assert.match(message.kind === 'summary' ? message.text : '', /no result ready for that request on Brass frame/);
  // The next request is a job of its own.
  const next = await ask(sample);
  assert.notEqual(next.id, id);
  await t.waitFor(() => assert.equal(job(sample, next.id).state, 'completed'));
  await assert.rejects(sample.document.send('/jobs/build/control', { kind: 'retry', attempt: 1, acknowledged: true }), { status: 409 });
});

/** Flat pictures the size of the sample's own. The urn is a light block on a dark plate, and the concept shows another one. */
function quay() {
  const flat = (width: number, height: number, tone: number) => new Uint8Array(width * height * 4).map((_, i) => i % 4 === 3 ? 255 : tone);
  const urn = flat(218, 220, 200);
  for (let i = 0; i < 218 * 220; i++) {
    const x = i % 218, y = Math.floor(i / 218);
    if (x < 20 || x >= 198 || y < 10 || y >= 210) urn[i * 4 + 3] = 0;
  }
  return new Map([['harbor-concept', flat(1600, 900, 90)], ['plate-1', flat(1596, 896, 10)], ['urn-1', urn],
    ['comparison-2-flux-control-result', flat(218, 220, 120)], ['right-1', lantern()]]);
}
/** A lantern's body with its cord, and a tassel like the sample's own. */
function lantern() {
  const rgba = new Uint8Array(234 * 430 * 4).fill(255);
  for (let i = 0; i < 234 * 430; i++) {
    const x = Math.abs(i % 234 - 117), y = Math.floor(i / 234);
    if (y < 316 ? x > 80 : y < 356 ? x > 2 : y > 417 || x > 11 + (y - 356) / 12) rgba[i * 4 + 3] = 0;
  }
  return rgba;
}
const { room } = shapeRoom(harborScene(), 'urn')!;
const base = { x: room.x + 75, y: 830, width: 178, height: 20 };
const stretched: ShapeOp = { tool: 'stretch', box: base, width: 260 };
const brushed: ShapeOp = { tool: 'brush', color: '#ff0000', size: 12, points: [{ x: base.x + 170, y: 700 }, { x: base.x + 215, y: 720 }] };

for (const [name, ops] of [['the base stretched', [stretched]], ['something else', [brushed]]] as const) {
  test('in the drawing tour, the result of ' + name + ' is that drawing, and can be drawn on again', async t => {
    const pictures = quay();
    const before = structuredClone(pictures);
    const sample = open(t, drawSample(pictures));
    await ready(t, sample);
    const original = sample.controller.scene.variants.find(({ id }) => id === 'urn-1')!;
    const paint = async (list: readonly ShapeOp[]) => {
      const { id } = await ask(sample, { kind: 'shape', prompt: shape.prompt, drawing: { room, ops: list } });
      await t.waitFor(() => assert.equal(job(sample, id).state, 'completed'));
      return sample.document.read('/candidates/' + id + '-result', candidate);
    };
    const item = await paint(ops);
    const { variant } = item.artwork;
    const files = sample.document.artwork();
    const drawing = redraw(basePicture(original, room, files)!, ops, room);
    // The stone urn is what a drawing starts from, not the one in the concept.
    assert.deepEqual([...drawing.rgba.subarray(4 * (room.width * 100 + 150), 4 * (room.width * 100 + 150) + 3)], [200, 200, 200]);
    const picture = files.get(variant.id)!;
    const alpha = drawing.alpha.map((_, i) => picture[i * 4 + 3]!);
    assert.deepEqual(alpha, drawing.alpha);
    assert.equal(outlineBounds(alpha, room)!.width, ops[0] === stretched ? 260 : outlineBounds(drawing.alpha, room)!.width);
    assert.ok(outlineBounds(alpha, room)!.width > 178);
    assert.deepEqual(variant.crop, { source: { width: 1600, height: 900 }, region: room, output: { width: room.width, height: room.height } });
    // It stands where the original does.
    assert.deepEqual({ x: variant.crop.region.x + variant.pivot.x, y: variant.crop.region.y + variant.pivot.y },
      { x: original.crop.region.x + original.pivot.x, y: original.crop.region.y + original.pivot.y });

    sample.controller.applyCandidate(item.currentRevision, sample.document.apply(item, true));
    await t.waitFor(() => assert.equal(live(sample), variant.id));
    await ready(t, sample);
    // The next drawing starts from the shape that was just applied.
    const next = basePicture(variant, room, files)!;
    for (let i = 0; i < alpha.length; i++) if (alpha[i] === 255) assert.equal(next.rgba[i * 4], picture[i * 4]);
    const again = await paint([{ ...brushed, points: [{ x: room.x + 20, y: 700 }, { x: base.x + 40, y: 720 }] }]);
    const wide = outlineBounds(alpha, room)!, wider = outlineBounds(alpha.map((_, i) => files.get(again.artwork.variant.id)![i * 4 + 3]!), room)!;
    assert.ok(wider.x < wide.x);
    // The prepared bronze urn has the shape it was built with, so it can't stand in for this one.
    const { id } = await ask(sample);
    await t.waitFor(() => assert.equal(job(sample, id).state, 'failed'));
    assert.deepEqual(pictures, before);
  });
}

test('the drawing tour’s opening card shows the base wider than the urn', () => {
  const { width, height, rgba } = widerUrn(quay());
  const alpha = Uint8Array.from({ length: width * height }, (_, i) => rgba[i * 4 + 3]!);
  assert.deepEqual({ width, height }, { width: room.width, height: room.height });
  assert.ok(outlineBounds(alpha, { width, height })!.width > 178 * 1.2);
});

test('the lantern is cut badly just where the tour marks it, and nowhere else', () => {
  const pictures = quay();
  const before = structuredClone(pictures);
  const { width, height, rgba } = roughLantern(pictures);
  const clean = pictures.get('right-1')!;
  const near = (list: readonly { x: number; y: number }[], x: number, y: number) => list.slice(1).some((to, i) => {
    const from = list[i]!, [dx, dy] = [to.x - from.x, to.y - from.y];
    const t = Math.max(0, Math.min(1, ((x - from.x) * dx + (y - from.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - from.x - t * dx, y - from.y - t * dy) <= 10;
  });
  const wrong = { extra: 0, missing: 0 }, marked = { extra: 0, missing: 0 };
  for (let i = 0; i < width * height; i++) {
    const [was, now] = [clean[i * 4 + 3]!, rgba[i * 4 + 3]!];
    if (was === now) {
      assert.deepEqual(rgba.subarray(i * 4, i * 4 + 4), clean.subarray(i * 4, i * 4 + 4));
      continue;
    }
    const [x, y] = [1288 + i % width, 130 + Math.floor(i / width)];
    const kind = now ? 'extra' : 'missing';
    // What came along is the concept's own.
    if (now) assert.deepEqual([...rgba.subarray(i * 4, i * 4 + 4)], [90, 90, 90, 255]);
    wrong[kind]++;
    if (near(now ? strip : corner, x, y)) marked[kind]++;
  }
  assert.ok(wrong.extra > 1500 && wrong.missing > 200, JSON.stringify(wrong));
  assert.ok(marked.extra / wrong.extra > 0.85 && marked.missing / wrong.missing > 0.85, JSON.stringify({ wrong, marked }));
  assert.deepEqual(pictures, before);
});

test('in the cutout tour any marks on the flagged lantern bring the clean one', async t => {
  const pictures = quay();
  const sample = open(t, cutoutSample(pictures));
  await ready(t, sample);
  const flag = sample.snapshot().chat.entries.find(({ message }) => message.kind === 'issue')!.message;
  assert.equal(flag.kind === 'issue' && flag.elementId, 'right');
  assert.notDeepEqual(sample.document.artwork().get('right-1'), pictures.get('right-1'));
  const mark = (elementId: string) => sample.document.send('/refinements', { requestId: 'mark-' + elementId, sourceId: 'painting', maskId: elementId + '-cutout',
    payload: { kind: 'refine', elementId, variantId: live(sample, elementId), revisionId: sample.controller.scene.revisionId,
      change: { kind: 'mask', marks: [{ mode: 'keep', radius: 4, points: [{ x: 5, y: 5 }] }] } } });
  const { id } = await mark('right');
  await t.waitFor(() => assert.equal(job(sample, id).state, 'completed'));
  assert.equal(sample.document.artwork().get(id + '-result'), pictures.get('right-1'));
  const other = await mark('left');
  await t.waitFor(() => assert.equal(job(sample, other.id).state, 'failed'));
});

// What the steps of Find earlier work see, with every control they name in reach and nothing over the urn.
const viewOf = (sample: Sample): View => ({
  scene: () => sample.controller.scene, edits: () => sample.controller.edits, jobs: () => sample.snapshot().jobs,
  usable: control => control !== 'marks' && control !== 'close-review', pressed: control => control === 'layer-urn',
  value: () => '', marks: () => 0,
});
// Steps 2, 3 and 6 are those whose controls this view can stand for.
const done = (sample: Sample) => [1, 2, 5].map(index => historySteps[index]!.done!(viewOf(sample)));
const childOf = (sample: Sample, id: string) => {
  const element = sample.controller.scene.hierarchy.elements.find(item => item.id === id)!;
  return 'children' in element ? element.children[0]! : assert.fail();
};
const move = (target: string, x: number, y: number) => ({ target, edit: { type: 'MoveElement' as const, position: { x, y } } });
const lock = (target: string) => ({ target, edit: { type: 'SetLock' as const, lock: 'all' as const } });
const unlock = (target: string) => ({ target, edit: { type: 'SetLock' as const, lock: null } });

test('the history steps go on only while the snapshot can still be restored', async t => {
  const cases: [string, (sample: Sample) => Parameters<Sample['controller']['edit']>[0][], boolean][] = [
    ['as the sample starts', () => [], true],
    ['a lock on something the restore leaves alone', () => [lock('left')], true],
    ['a lock on the urn', () => [lock('urn')], false],
    ['a lock on a child of the urn', sample => [lock(childOf(sample, 'urn'))], false],
    ['another lantern moved and locked', () => [move('left', 200, 345), lock('left')], false],
    ['a child of another prop moved and locked', sample => {
      const child = childOf(sample, 'left');
      return [move(child, 200, 345), lock(child)];
    }, false],
    ['Title sign unlocked', () => [unlock('sign')], false],
  ];
  for (const [name, edits, expected] of cases) {
    const sample = open(t, pixels());
    await ready(t, sample);
    for (const edit of edits(sample)) {
      sample.controller.edit(edit);
      await ready(t, sample);
    }
    assert.deepEqual(done(sample), [expected, expected, expected], name);
    assert.equal(historySteps[6]!.done!(viewOf(sample)), false, name);
  }
});

test('the history steps don’t go on after a restore, or with a job running or paused', async t => {
  const sample = open(t, pixels());
  await ready(t, sample);
  const { id } = await ask(sample);
  assert.equal(job(sample, id).state, 'running');
  assert.deepEqual(done(sample), [false, false, false]);
  await sample.client.control(id, { kind: 'pause' });
  assert.deepEqual(done(sample), [false, false, false]);
  await sample.client.control(id, { kind: 'cancel' });
  assert.deepEqual(done(sample), [true, true, true]);
  sample.controller.restore(await reviewOf(sample));
  await ready(t, sample);
  assert.deepEqual(done(sample), [false, false, false]);
  assert.equal(historySteps[6]!.done!(viewOf(sample)), true);
});

test('moving things back by hand doesn’t count as a restore', async t => {
  const resize = (scale: { scaleX?: number; scaleY?: number }) => ({ target: 'urn', edit: { type: 'ResizeElement' as const, ...scale } });
  for (const edits of [
    [move('urn', 1405, 750), resize({ scaleX: 1 }), move('right', 1405, 345)],
    [move('urn', 1405, 750), resize({ scaleX: 1, scaleY: 1 }), move('right', 1405, 345)],
  ]) {
    const sample = open(t, pixels());
    await ready(t, sample);
    for (const edit of edits) {
      sample.controller.edit(edit);
      await ready(t, sample);
    }
    assert.equal(historySteps[6]!.done!(viewOf(sample)), false);
  }
});

test('the history sample’s brighter sign stops at white', t => {
  const bright = new Uint8Array(432 * 112 * 4).fill(250);
  const sample = open(t, historySample(new Map([['comparison-2-flux-control-result', bronze], ['sign-1', bright]])));
  assert.deepEqual([...sample.document.artwork().get('glow-result')!.subarray(0, 4)], [255, 255, 250, 250]);
});
