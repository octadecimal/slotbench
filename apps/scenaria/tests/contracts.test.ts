import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApprovedBreakdown, BuiltScene, EventEnvelope, OperationInput, SceneDocument,
} from '../../../libs/scenaria/contracts/index.ts';
import { approval, scene, unbuilt } from '../../../libs/scenaria/testing/scenes.ts';

test('round trips the identity, five roles and nested hierarchy without dropping fields', () => {
  for (const document of [unbuilt, scene(), scene(true)]) {
    assert.deepEqual(SceneDocument.parse(JSON.parse(JSON.stringify(document))), document);
  }
  assert.deepEqual(ApprovedBreakdown.parse(JSON.parse(JSON.stringify(approval))), approval);
  assert.equal(SceneDocument.safeParse({ ...unbuilt, revisionId: 'v1' }).success, false);
  assert.equal(SceneDocument.safeParse({ ...scene(), schemaVersion: 2 }).success, false);
});

test('rejects contradictory dimensions only for variants of the same source', () => {
  const doc = scene();
  const left = doc.variants[0]!;
  left.crop.source.width = 500;
  assert.equal(doc.variants[1]!.crop.source.width, 320);
  assert.equal(SceneDocument.safeParse(doc).success, false);

  left.sourceId = 'other-painting';
  assert.deepEqual(SceneDocument.parse(doc), doc);
});

const invalid: Record<string, (doc: BuiltScene) => void> = {
  'zero dimensions': d => { d.layouts.landscape.size.width = 0; },
  'negative scale': d => { d.layouts.landscape.placements.left!.scaleX = -1; },
  'invalid opacity': d => { d.layouts.landscape.placements.left!.opacity = 2; },
  'wrong symbol count': d => { d.grid.symbols.pop(); },
  'grid outside canvas': d => { d.grid.opening.x = 122; },
  'safe area outside canvas': d => { d.layouts.landscape.safeArea.y = 1; },
  'crop outside source': d => { d.variants[0]!.crop.region.y = 101; },
  'conflicting source heights': d => {
    d.variants[1]!.crop.source = { width: 320, height: 200 };
  },
  'missing placement': d => { delete d.layouts.landscape.placements.left; },
  'orphan placement': d => { d.layouts.landscape.placements.stray = d.layouts.landscape.placements.left!; },
  'duplicate element': d => { d.hierarchy.elements.push(d.hierarchy.elements[0]!); },
  'duplicate variant': d => { d.variants.push(d.variants[0]!); },
  'dangling binding': d => { d.variants.shift(); },
  'wrong asset': d => { d.variants[0]!.assetId = 'right'; },
  'missing registered masks': d => { delete d.variants[0]!.effects; },
  'unknown root': d => { d.hierarchy.roots.push('missing'); },
  'multiple parents': d => { d.hierarchy.roots.push('left'); },
  'unreachable child': d => { d.hierarchy.roots.pop(); },
  'disconnected cycle': d => {
    d.hierarchy.roots.shift();
    const pair = d.hierarchy.elements.find(e => e.kind === 'group')!;
    pair.children.push('pair');
  },
  'effect attached outside prop': d => {
    const prop = d.hierarchy.elements.find(e => e.kind === 'prop')!;
    d.hierarchy.roots.push(prop.children.pop()!);
  },
};
for (const [name, mutate] of Object.entries(invalid)) {
  test('rejects ' + name, () => {
    const doc = scene(true);
    mutate(doc);
    assert.equal(SceneDocument.safeParse(doc).success, false);
  });
}

test('checks required roles, tree and source bounds before approval', () => {
  const missing = structuredClone(approval);
  missing.elements = missing.elements.filter(e => e.kind !== 'reels');
  missing.roots = missing.roots.filter(id => id !== 'reels');
  assert.equal(ApprovedBreakdown.safeParse(missing).success, false);
  assert.equal(ApprovedBreakdown.safeParse({ ...approval, roots: ['left'] }).success, false);
  assert.equal(ApprovedBreakdown.safeParse({ ...approval, source: { width: 300, height: 180 } }).success, false);
});

test('a built scene can carry a reel mask, which an approved plan cannot', () => {
  const doc = scene();
  doc.grid.maskId = 'reel-mask';
  assert.deepEqual(SceneDocument.parse(JSON.parse(JSON.stringify(doc))), doc);
  assert.equal(SceneDocument.safeParse({ ...doc, grid: { ...doc.grid, maskId: 'not an id' } }).success, false);
  assert.equal(ApprovedBreakdown.safeParse({ ...approval, grid: doc.grid }).success, false);
});

test('rejects malformed event payloads even inside a valid journal envelope', () => {
  const event = { type: 'job', jobId: 'j1', state: 'waiting', progress: 0.25 };
  const valid = { projectId: 'p', sequence: 7, event };
  assert.deepEqual(EventEnvelope.parse(valid), valid);
  for (const patch of [{ progress: 2 }, { state: 'unknown' }, { type: 'bogus' }, { ownerId: 'p' }, { jobId: '' }]) {
    assert.equal(EventEnvelope.safeParse({ ...valid, event: { ...event, ...patch } }).success, false);
  }
  assert.equal(EventEnvelope.safeParse({ ...valid, sequence: 0 }).success, false);
});

test('checks extraction regions and correction points in full source pixels', () => {
  const source = { sourceId: 'concept', dimensions: { width: 20, height: 20 } };
  const input = { requestId: 'r', workflow: { id: 'demo', version: 'v1' } };
  const extract = { ...source, kind: 'extract', region: { x: 1, y: 0, ...source.dimensions } };
  const marks = [{ mode: 'keep', radius: 3, points: [{ x: 20, y: 2 }] }];
  const refine = { ...source, kind: 'refine', maskId: 'mask', marks };
  for (const operation of [extract, refine]) {
    assert.equal(OperationInput.safeParse({ ...input, operation }).success, false);
  }
});
