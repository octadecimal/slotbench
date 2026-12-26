import assert from 'node:assert/strict';
import test from 'node:test';
import { approval } from '../../../libs/scenaria/testing/index.ts';
import { adjust, group, setRegion, stillCurrent, ungroup, validated } from '../studio/concept/plan.ts';

test('a pending confirmation cannot follow a new concept, revision or corrected opening', () => {
  const draft = structuredClone(approval);
  const reviewed = validated(draft)!;
  assert.ok(stillCurrent(reviewed, validated(draft)));
  assert.ok(!stillCurrent(reviewed, validated({ ...draft, conceptId: 'other' })));
  assert.ok(!stillCurrent(reviewed, validated({ ...draft, planRevision: 2 })));
  draft.grid.opening.x++;
  assert.ok(!stillCurrent(reviewed, validated(draft)));
  assert.ok(!stillCurrent(reviewed, null));
});

test('approval accepts different prop counts and rejects missing roles, malformed regions and unknown symbols', () => {
  const draft = structuredClone(approval);
  draft.elements.push({ id: 'third', kind: 'prop', name: 'Lamp', region: { x: 1, y: 1, width: 12, height: 15 } });
  draft.roots.push('third');
  assert.deepEqual(validated(draft), draft);
  const without = (kind: string) => ({ ...draft, elements: draft.elements.filter(item => item.kind !== kind),
    roots: draft.roots.filter(id => draft.elements.find(item => item.id === id)!.kind !== kind) });
  for (const kind of ['background', 'reels']) assert.equal(validated(without(kind)), null);
  // A split concept's plan has no frame.
  assert.deepEqual(validated(without('frame'), true), without('frame'));
  const grid = structuredClone(draft.grid);
  grid.opening.x = -1;
  assert.equal(validated({ ...draft, grid }), null);
  grid.opening.x = 60;
  grid.symbols[1] = 'unknown';
  assert.equal(validated({ ...draft, grid }), null);
});

test('an opening can touch the frame edges but cannot cross them or miss the frame', () => {
  const draft = structuredClone(approval);
  const exact = { x: 52, y: 22, width: 216, height: 136 };
  draft.grid.opening = exact;
  assert.ok(validated(draft));
  for (const change of [{ x: 51 }, { y: 21 }, { width: 217 }, { height: 137 }, { x: 0, y: 0, width: 5, height: 3 }]) {
    draft.grid.opening = { ...exact, ...change };
    assert.equal(validated(draft), null);
  }
});

test('grouping cannot silently raise the background over intervening subjects', () => {
  const draft = structuredClone(approval);
  assert.throws(() => group(draft, ['left', 'plate']), /adjacent/i);
  assert.deepEqual(draft, approval);
});

test('nested groups retain individual subject identity and can be ungrouped in order', () => {
  const draft = structuredClone(approval);
  const pair = group(draft, ['right', 'left']);
  const assembly = group(draft, ['frame', pair]);
  setRegion('left', { x: 9, y: 84, width: 40, height: 80 })(draft);
  const snapshot = validated(draft)!;
  assert.deepEqual(snapshot.roots, [assembly, 'reels', 'plate']);
  assert.equal(snapshot.elements.find(item => item.id === 'left' && 'region' in item && item.region.x === 9)?.id, 'left');
  const nested = draft.elements.find(item => item.id === pair);
  assert.ok(nested?.kind === 'group');
  ungroup(draft, nested);
  assert.deepEqual(validated(draft)?.elements.at(-1), {
    id: assembly, name: 'Group 2', kind: 'group', children: ['left', 'right', 'frame'],
  });
  assert.equal(snapshot.elements.length, 7);
});

test('source-pixel gestures round once and clamp the moved or resized edge', () => {
  const start = { x: 52, y: 20, width: 101, height: 84 };
  const source = { width: 320, height: 180 };
  assert.deepEqual(adjust(start, source, false, 2.7, -2.3), { ...start, x: 55, y: 18 });
  assert.deepEqual(adjust(start, source, false, -90, 300), { ...start, x: 0, y: 96 });
  assert.deepEqual(adjust(start, source, true, 300, -100), { ...start, width: 268, height: 1 });
});
