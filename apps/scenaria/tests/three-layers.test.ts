import assert from 'node:assert/strict';
import test from 'node:test';
import { ApprovedBreakdown, BuiltScene, ConceptDraft, frameOpeningFits, SceneDocument } from '../../../libs/scenaria/contracts/index.ts';
import { splitLayers } from '../../../libs/scenaria/concept-layers/index.ts';
import { sceneView } from '../../../libs/scenaria/renderer/views.ts';
import { applyEdit, composite, drawScene, initializeScene, LockError, SceneConflict, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { approval, layerApproval, layerImages, layerMaskId, layerPicture, layerScene, scene } from '../../../libs/scenaria/testing/index.ts';

const images = layerImages();
const size = layerApproval.source;
const draw = (doc: BuiltScene, offset = 0) => composite(size, drawScene(doc, offset).sprites, images);
function assertSame(actual: Uint8Array, expected: Uint8Array, name: string) {
  let worst = 0;
  for (let i = 0; i < expected.length; i++) worst = Math.max(worst, Math.abs(actual[i]! - expected[i]!));
  assert.ok(actual.length === expected.length && worst <= 1, `${name} is off by ${worst}`);
}
type Node = { region?: unknown; id: string; name: string; kind: string; children?: string[] };
const nodes = (doc: { hierarchy: { elements: unknown[] } }) => doc.hierarchy.elements as Node[];

test('a three-layer plan and scene keep every field', () => {
  assert.deepEqual(ApprovedBreakdown.parse(JSON.parse(JSON.stringify(layerApproval))), layerApproval);
  for (const parts of [{}, { frame: false }, { panel: false }, { frame: false, panel: false }]) {
    const doc = layerScene(parts);
    assert.deepEqual(SceneDocument.parse(JSON.parse(JSON.stringify(doc))), doc);
  }
});

test('a frame and props are optional, wherever the frame stands', () => {
  const inside = scene();
  nodes(inside).push({ id: 'machine', name: 'Machine', kind: 'group', children: ['frame', 'reels'] });
  inside.hierarchy.roots = ['left', 'right', 'machine', 'plate'];
  inside.layouts.landscape.placements.machine = structuredClone(inside.layouts.landscape.placements.reels!);
  assert.deepEqual(BuiltScene.parse(inside), inside);

  const bare = scene();
  const gone = ['left', 'right', 'frame'].flatMap(id => [id, id + '-art', id + '-glow', id + '-shadow']);
  bare.hierarchy.roots = ['reels', 'plate'];
  bare.hierarchy.elements = bare.hierarchy.elements.filter(({ id }) => !gone.includes(id));
  bare.variants = bare.variants.filter(({ assetId }) => assetId === 'plate');
  for (const id of gone) delete bare.layouts.landscape.placements[id];
  assert.deepEqual(BuiltScene.parse(bare), bare);

  const plan = structuredClone(approval);
  plan.roots = ['reels', 'plate'];
  plan.elements = plan.elements.filter(({ id }) => plan.roots.includes(id));
  assert.deepEqual(ApprovedBreakdown.parse(plan), plan);
});

const refused: Record<string, (doc: BuiltScene) => void> = {
  'no background': d => { drop(d, 'scenery'); },
  'no runtime reels': d => { drop(d, 'reels'); },
  'two backgrounds': d => { copy(d, 'scenery'); },
  'two sets of runtime reels': d => { copy(d, 'reels'); },
  'two frames': d => { copy(d, 'frame'); },
  'two foregrounds': d => { copy(d, 'foreground'); },
  'two panels': d => { copy(d, 'panel'); },
  'a panel beside the Reels group': d => { move(d, 'panel', d.hierarchy.roots); },
  'a panel in a group without the runtime reels': d => { move(d, 'panel', wrap(d, 'machine')); },
  'a panel beside runtime reels that stand alone': d => {
    move(d, 'reels', d.hierarchy.roots);
    move(d, 'panel', d.hierarchy.roots);
  },
  'a foreground inside the Reels group': d => { move(d, 'foreground', children(d, 'machine')); },
  'a foreground inside another group': d => { wrap(d, 'foreground'); },
  'a foreground without a mask': d => { delete variant(d, 'foreground').maskId; },
  'a panel without a mask': d => { delete variant(d, 'panel').maskId; },
  'a foreground with a glow and shadow': d => { variant(d, 'foreground').effects = { glow: 'glow', shadow: 'shadow' }; },
  'a panel with a glow and shadow': d => { variant(d, 'panel').effects = { glow: 'glow', shadow: 'shadow' }; },
  'an unused foreground variant without a mask': d => {
    const { maskId: _, ...spare } = variant(d, 'foreground');
    d.variants.push({ ...spare, id: 'spare' });
  },
  'a foreground with children': d => { Object.assign(nodes(d).find(({ id }) => id === 'foreground')!, { children: ['frame'] }); },
  'an unknown kind': d => { nodes(d).find(({ id }) => id === 'foreground')!.kind = 'overlay'; },
};
function children(d: BuiltScene, id: string) { return nodes(d).find(node => node.id === id)!.children!; }
function variant(d: BuiltScene, id: string) { return d.variants.find(({ assetId }) => assetId === id)!; }
function lists(d: BuiltScene) { return [d.hierarchy.roots, ...nodes(d).flatMap(node => node.children ? [node.children] : [])]; }
function take(d: BuiltScene, id: string) {
  const list = lists(d).find(ids => ids.includes(id))!;
  const at = list.indexOf(id);
  list.splice(at, 1);
  return { list, at };
}
function move(d: BuiltScene, id: string, to: string[]) { take(d, id); to.push(id); }
function drop(d: BuiltScene, id: string) {
  take(d, id);
  d.hierarchy.elements = d.hierarchy.elements.filter(node => node.id !== id);
  d.variants = d.variants.filter(({ assetId }) => assetId !== id);
  delete d.layouts.landscape.placements[id];
}
function copy(d: BuiltScene, id: string) {
  lists(d).find(ids => ids.includes(id))!.push('second');
  nodes(d).push({ ...nodes(d).find(node => node.id === id)!, id: 'second' });
  d.layouts.landscape.placements.second = structuredClone(d.layouts.landscape.placements[id]!);
}
function wrap(d: BuiltScene, id: string) {
  const { list, at } = take(d, id);
  list.splice(at, 0, 'wrapper');
  const inside = [id];
  nodes(d).push({ id: 'wrapper', name: 'Group', kind: 'group', children: inside });
  d.layouts.landscape.placements.wrapper = structuredClone(d.layouts.landscape.placements.machine!);
  return inside;
}
for (const [name, mutate] of Object.entries(refused)) {
  test('a scene is still refused with ' + name, () => {
    const doc = layerScene();
    mutate(doc);
    assert.equal(SceneDocument.safeParse(doc).success, false);
  });
}

test('a plan is refused with two foregrounds, one inside a group, two frames or a panel', () => {
  const plan = (mutate: (elements: Node[], roots: string[]) => void) => {
    const next = structuredClone(layerApproval);
    mutate(next.elements, next.roots);
    return ApprovedBreakdown.safeParse(next).success;
  };
  const region = { x: 0, y: 0, ...size };
  const add = (kind: string, inside?: string) => plan((elements, roots) => {
    elements.push({ id: 'extra', name: 'Extra', kind, region });
    (inside ? elements.find(({ id }) => id === inside)!.children! : roots).push('extra');
  });
  assert.equal(add('frame'), true);
  assert.equal(add('frame', 'machine'), true);
  assert.equal(add('prop'), true);
  assert.equal(add('foreground'), false);
  assert.equal(add('panel', 'machine'), false);
  assert.equal(add('panel'), false);
  assert.equal(plan((elements, roots) => {
    roots.shift();
    elements.find(({ id }) => id === 'machine')!.children!.push('foreground');
  }), false);
  assert.equal(plan(elements => { elements.splice(0, 1); }), false);
  const framed = structuredClone(approval);
  framed.elements.push({ id: 'second', name: 'Second', kind: 'frame', region: { x: 52, y: 22, width: 216, height: 136 } });
  framed.roots.push('second');
  assert.equal(ApprovedBreakdown.safeParse(framed).success, false);
});

test('a plan without a frame is checked by its grid placement alone', () => {
  const draft = { jobId: 'job', plan: structuredClone(layerApproval), references: [], uncertain: ['reels'] };
  assert.equal(frameOpeningFits(draft.plan, 1), true);
  assert.deepEqual(ConceptDraft.parse(draft), draft);
  // The placement can reach the picture's edge, but not cross it.
  draft.plan.grid.opening = { x: 0, y: 0, ...size };
  assert.equal(ConceptDraft.safeParse(draft).success, true);
  draft.plan.grid.opening.x = 1;
  assert.equal(ConceptDraft.safeParse(draft).success, false);
  // Rails still have to fit wherever the plan has a frame.
  const framed = structuredClone(approval);
  framed.grid.opening.x = 51;
  assert.equal(frameOpeningFits(framed), false);
  assert.equal(ConceptDraft.safeParse({ ...draft, plan: framed }).success, false);
});

test('the build adds its Frame and Panel to the approved Reels group and nothing else', () => {
  const { projectId, sceneId, approvalId, planRevision } = layerApproval;
  const start = (document: BuiltScene, plan = layerApproval) => initializeScene({ projectId, sceneId, state: 'unbuilt' }, plan,
    { type: 'InitializeScene', commandId: 'build', approvalId, planRevision, document }, { actor: 'director', revisionId: 'first' }).scene;
  for (const parts of [{}, { frame: false }, { panel: false }, { frame: false, panel: false }]) {
    assert.deepEqual(start(layerScene(parts)), { ...layerScene(parts), revisionId: 'first' });
  }
  const changes: Record<string, (doc: BuiltScene) => void> = {
    'the Frame behind the symbols': d => { children(d, 'machine').splice(0, 3, 'reels', 'frame', 'panel'); },
    'the Panel in front of the symbols': d => { children(d, 'machine').splice(0, 3, 'frame', 'panel', 'reels'); },
    'the Frame beside the group': d => { move(d, 'frame', d.hierarchy.roots); },
    'a second group': d => { wrap(d, 'reels'); },
    'a group around the background': d => { wrap(d, 'scenery'); },
    'a missing foreground': d => { drop(d, 'foreground'); },
    'another name': d => { nodes(d).find(({ id }) => id === 'machine')!.name = 'Machine'; },
    'a prop': d => {
      const extra = scene();
      const ids = ['left', 'left-art', 'left-glow', 'left-shadow'];
      nodes(d).push(...nodes(extra).filter(({ id }) => ids.includes(id)));
      for (const id of ids) d.layouts.landscape.placements[id] = extra.layouts.landscape.placements[id]!;
      d.variants.push({ ...variant(extra, 'left'), sourceId: 'left-source' });
      children(d, 'machine').push('left');
      BuiltScene.parse(d);
    },
  };
  for (const [name, mutate] of Object.entries(changes)) {
    const doc = layerScene();
    mutate(doc);
    assert.throws(() => start(doc), name);
  }
  // Without an approved group there is nowhere to add them.
  const flat = structuredClone(layerApproval);
  flat.roots = ['foreground', 'reels', 'scenery'];
  flat.elements = flat.elements.filter(({ id }) => id !== 'machine');
  assert.throws(() => start(layerScene(), flat), SceneConflict);
  // A frame that was approved is not an addition, so the build can't leave it out.
  const framed = structuredClone(layerApproval);
  framed.elements.push({ id: 'frame', name: 'Frame', kind: 'frame', region: { x: 0, y: 0, ...size } });
  framed.elements.find((node): node is Extract<typeof node, { children: string[] }> => node.id === 'machine')!.children.unshift('frame');
  assert.ok(start(layerScene(), framed));
  assert.throws(() => start(layerScene({ frame: false }), framed), SceneConflict);
});

test('the worker draws the known picture, with the symbols between Panel and Frame', () => {
  assert.deepEqual(drawScene(layerScene()).sprites.map(({ kind }) => kind).filter((kind, i, all) => kind !== all[i - 1]),
    ['background', 'panel', 'reels', 'frame', 'foreground']);
  for (const offset of [0, 0.5, 0.75]) assertSame(draw(layerScene(), offset), layerPicture({ offset }), 'at ' + offset);
});

test('hiding a layer shows the ones behind it', () => {
  const layers = { foreground: ['foreground'], frame: ['frame'], panel: ['panel'], reels: ['reels'], scenery: ['scenery'],
    machine: ['frame', 'reels', 'panel'] } as const;
  for (const [id, hidden] of Object.entries(layers)) {
    if (id === 'scenery') continue;
    const doc = layerScene();
    doc.layouts.landscape.placements[id]!.visible = false;
    assertSame(draw(doc), layerPicture({ hidden }), id + ' hidden');
  }
  // What a split could not separate is simply not there, and the symbols still draw.
  assertSame(draw(layerScene({ frame: false })), layerPicture({ hidden: ['frame'] }), 'no Frame');
  assertSame(draw(layerScene({ frame: false, panel: false })), layerPicture({ hidden: ['frame', 'panel'] }), 'neither');
});

test('moving or enlarging Reels takes its Frame, symbols, mask and Panel along', () => {
  for (const reels of [{ x: 17, y: -9, scale: 1 }, { x: -150, y: -80, scale: 2 }]) {
    const doc = layerScene();
    Object.assign(doc.layouts.landscape.placements.machine!, { position: { x: reels.x, y: reels.y }, scaleX: reels.scale, scaleY: reels.scale });
    for (const offset of [0, 0.5]) assertSame(draw(doc, offset), layerPicture({ reels, offset }), JSON.stringify(reels));
  }
  const drifted = layerScene();
  drifted.layouts.landscape.placements.foreground!.position.x += 12;
  assertSame(draw(drifted), layerPicture({ front: { x: 12, y: 0 } }), 'Foreground moved');
});

const artist = (revisionId: string) => ({ actor: 'artist' as const, revisionId });
test('each layer can be hidden, moved, enlarged, locked and undone', () => {
  for (const target of ['foreground', 'machine', 'frame', 'reels', 'panel', 'scenery']) {
    const original = layerScene();
    const edits: Edit[] = [{ type: 'SetVisibility', visible: false }, { type: 'MoveElement', position: { x: 5, y: 6 } },
      { type: 'ResizeElement', scaleX: 1.2, scaleY: 1.2 }, { type: 'SetLock', lock: 'all' }];
    for (const edit of edits) {
      const done = applyEdit(original, { commandId: 'do', expectedRevision: 'v1', target, edit }, artist('v2'));
      assert.notDeepEqual(done.scene, { ...original, revisionId: 'v2' });
      const undone = applyEdit(done.scene, { ...done.inverse, commandId: 'undo', expectedRevision: 'v2' }, artist('v3'));
      assert.deepEqual(undone.scene, { ...original, revisionId: 'v3' });
    }
    const locked = applyEdit(original, { commandId: 'lock', expectedRevision: 'v1', target, edit: edits[3]! }, artist('v2')).scene;
    assert.deepEqual(draw(locked), draw(original));
    assert.throws(() => applyEdit(locked, { commandId: 'go', expectedRevision: 'v2', target, edit: edits[1]! }, artist('v3')), LockError);
  }
  // A lock on one part of the machine also holds the whole machine, and the other way round.
  const part = layerScene();
  part.hierarchy.elements.find(({ id }) => id === 'panel')!.lock = 'layout';
  const nudge = (target: string) => ({ commandId: 'go', expectedRevision: 'v1', target, edit: { type: 'MoveElement' as const, position: { x: 1, y: 1 } } });
  assert.throws(() => applyEdit(part, nudge('machine'), artist('v2')), LockError);
  assert.doesNotThrow(() => applyEdit(part, nudge('frame'), artist('v2')));
  const whole = layerScene();
  whole.hierarchy.elements.find(({ id }) => id === 'machine')!.lock = 'layout';
  for (const id of ['frame', 'reels', 'panel']) assert.throws(() => applyEdit(whole, nudge(id), artist('v2')), LockError);
  assert.doesNotThrow(() => applyEdit(whole, nudge('foreground'), artist('v2')));
});

test('the tree alone sets the order, so the artist can reorder the machine and undo it', () => {
  const original = layerScene();
  const lowered = applyEdit(original, { commandId: 'lower', expectedRevision: 'v1', target: 'frame',
    edit: { type: 'ReorderElement', siblings: ['reels', 'panel', 'frame'] } }, artist('v2'));
  assert.equal(drawScene(lowered.scene).sprites[1]!.kind, 'frame');
  const back = applyEdit(lowered.scene, { ...lowered.inverse, commandId: 'undo', expectedRevision: 'v2' }, artist('v3'));
  assert.deepEqual(back.scene, { ...original, revisionId: 'v3' });
  // Reordering never takes a layer out of its group.
  assert.throws(() => applyEdit(original, { commandId: 'out', expectedRevision: 'v1', target: 'panel',
    edit: { type: 'ReorderElement', siblings: ['foreground', 'machine', 'scenery', 'panel'] } }, artist('v2')), SceneConflict);
});

test('Solo shows one layer, or the whole machine, in place', () => {
  assert.deepEqual(new Set(sceneView(layerScene(), 'machine').sprites.map(({ elementId }) => elementId)), new Set(['panel', 'reels', 'frame']));
  assert.deepEqual(sceneView(layerScene(), 'foreground').sprites.map(({ imageId }) => imageId), ['foreground-1']);
});

test('the layers a concept splits into fit this scene and give the concept back at rest', () => {
  const concept = layerPicture({ hidden: ['reels'] });
  const picture = (pixels: Uint8Array) => ({ ...size, pixels });
  const channel = (id: string) => picture(images.get(id)!.filter((_, i) => i % 4 === 0));
  const mask = channel(layerMaskId);
  const split = splitLayers({ concept: picture(concept), foreground: channel('foreground-coverage'),
    background: picture(images.get('scenery-1')!), frame: { coverage: channel('frame-coverage'), fill: picture(images.get('frame-1')!) },
    panel: channel('panel-coverage'), panelFill: picture(images.get('panel-1')!), reelMask: mask });
  assert.deepEqual([split.measures.atRest.faults, split.measures.frameInReelArea], [0, 0]);
  const made = new Map([['foreground-1', split.foreground], ['frame-1', split.frame!], ['panel-1', split.panel!],
    ['scenery-1', split.background], [layerMaskId, images.get(layerMaskId)!]]);
  const built = composite(size, drawScene(layerScene()).sprites, made);
  for (let i = 0; i < mask.pixels.length; i++) {
    if (mask.pixels[i]) continue;
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(built[i * 4 + c]! - concept[i * 4 + c]!) <= 1);
  }
});
