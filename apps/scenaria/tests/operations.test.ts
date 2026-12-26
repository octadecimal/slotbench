import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { OperationResult } from '../../../libs/scenaria/contracts/index.ts';
import { OperationInput } from '../api/index.ts';
import { runOperation } from '../worker/index.ts';
import { approval, scene, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import { fakeOperations } from '../../../libs/scenaria/testing/operations.ts';

test('rejects a truncated operation result before passing pixels to a consumer', () => {
  const result = {
    requestId: 'r', workflow: { id: 'fake', version: 'v1' }, provider: 'fake', model: 'test',
    dimensions: { width: 2, height: 1 }, rgba: new Uint8Array(4),
  };
  assert.equal(OperationResult.safeParse(result).success, false);
});

test('validates a synthetic request through both boundaries and correlates its response', async () => {
  const request = {
    requestId: 'req', workflow: { id: 'garden', version: 'v1' },
    operation: { kind: 'concept', prompt: '  twilight  ', dimensions: approval.source, references: [] },
  };
  const input = OperationInput.parse(request);
  assert.deepEqual(input, request);
  const { signal } = new AbortController();
  const result = await runOperation(fakeOperations, input, signal);
  assert.equal(result.requestId, 'req');
  assert.deepEqual(result.rgba, syntheticImages().get('painting'));
  assert.equal(await fakeOperations.available({ id: 'garden', version: 'v2' }), false);
  await assert.rejects(runOperation(fakeOperations, input, AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(runOperation(fakeOperations, { ...request, endpoint: 'forbidden' }, signal));
  for (const patch of [{ requestId: 'other' }, { workflow: { id: 'garden', version: 'v2' } }]) {
    const wrong = { ...fakeOperations, run: async () => ({ ...result, ...patch }) };
    await assert.rejects(runOperation(wrong, input, signal), /mismatch/);
  }
});

test('resolves every synthetic source, layer, cutout and effect to registered RGBA bytes', () => {
  const images = syntheticImages();
  for (const variant of scene().variants) {
    const { source, output } = variant.crop;
    assert.equal(images.get(variant.sourceId)?.length, source.width * source.height * 4);
    for (const id of [variant.id, variant.maskId, ...Object.values(variant.effects ?? {})]) {
      if (id) assert.equal(images.get(id)?.length, output.width * output.height * 4);
    }
  }
  assert.notDeepEqual(images.get('painting'), images.get('plate-1'));
});

test('the fake concept carries matching provenance and its original through the worker', async () => {
  const request = {
    requestId: 'evidence', workflow: { id: 'garden', version: 'v1' }, seed: 42,
    operation: { kind: 'concept', prompt: '  twilight  ', dimensions: approval.source, references: [] },
  };
  const { signal } = new AbortController();
  const result = await runOperation(fakeOperations, request, signal);
  assert.equal(result.provenance?.seed, 42);
  assert.equal(result.provenance?.prompt, '  twilight  ');
  assert.ok(result.png);
  const decoded = await sharp(result.png).ensureAlpha().raw().toBuffer();
  assert.deepEqual(new Uint8Array(decoded), result.rgba);
  for (const patch of [
    { png: undefined }, { provenance: undefined }, { png: new Uint8Array([1]) },
    { provenance: { ...result.provenance, model: 'other' } },
    { provenance: { ...result.provenance, seed: -1 } },
    { provenance: { ...result.provenance, settings: null } },
  ]) {
    assert.equal(OperationResult.safeParse({ ...result, ...patch }).success, false);
  }
  for (const patch of [{ seed: 73 }, { operation: { ...request.operation, prompt: 'other' } }]) {
    await assert.rejects(runOperation({ ...fakeOperations, run: async () => result }, { ...request, ...patch }, signal),
      /mismatch/);
  }
  const regenerate = {
    ...request,
    operation: {
      kind: 'regenerate', prompt: request.operation.prompt, dimensions: approval.source,
      sourceId: 'painting', region: { x: 0, y: 0, ...approval.source },
    },
  };
  await assert.rejects(runOperation({ ...fakeOperations, run: async () => result }, regenerate, signal), /mismatch/);
});

test('all synthetic layer operations carry correlated evidence and reject bare results', async () => {
  const { signal } = new AbortController();
  const base = { sourceId: 'painting', dimensions: approval.source };
  const region = { x: 10, y: 20, width: 32, height: 16 };
  const workflow = { id: 'garden', version: 'v1' };
  for (const operation of [
    { ...base, kind: 'extract', region },
    { ...base, kind: 'inpaint', regions: [region], prompt: 'pond' },
    { ...base, kind: 'refine', maskId: 'mask', marks: [{ mode: 'keep', radius: 1, points: [{ x: 4, y: 4 }] }] },
    { ...base, kind: 'regenerate', region, prompt: 'gold' },
  ]) {
    const request = { requestId: 'layer', workflow, seed: 42, operation };
    const result = await runOperation(fakeOperations, request, signal);
    const replay = { ...fakeOperations, run: async () => result };
    const bare = { ...fakeOperations, run: async () => ({ ...result, layer: undefined }) };
    await assert.rejects(runOperation(bare, request, signal), /Layer evidence mismatch/);
    assert.deepEqual(result.layer?.operation, operation);
    assert.ok(result.layer?.original.length);
    await assert.rejects(runOperation(replay, {
      ...request, operation: { ...operation, sourceId: 'other' },
    }, signal), /Layer evidence mismatch/);
    if ('prompt' in operation) {
      assert.equal(result.layer.seed, 42);
      await assert.rejects(runOperation(replay, { ...request, seed: 43 }, signal), /Layer evidence mismatch/);
    }
    if (operation.kind !== 'inpaint') {
      assert.ok(result.layer.variant?.effects);
      assert.equal(result.layer.variant.effects.shadow.length, result.rgba.length);
    }
  }
});
