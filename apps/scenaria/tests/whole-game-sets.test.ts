import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { hash } from '@node-rs/argon2';
import 'tsx/esm';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { editScene, initialize, openScene, restore, RevisionConflict, RevisionMissing, WholeGameDisabled } from '../../../libs/scenaria/revisions/index.ts';
import { independent, restoreScene, sameJson } from '../../../libs/scenaria/revisions/changes.ts';
import { applyEdit, EditCommand, LockError, SceneConflict, type Edit } from '../../../libs/scenaria/scene/index.ts';
import { ownEffects, snapshotNodes } from '../../../libs/scenaria/scene/pieces.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { seedArtwork } from './revision-fixture.ts';
import { SessionToken } from './response.ts';

const { createApi } = await import('../api/http.ts');

const fixture = new URL(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json'));
const wholeGame = () => BuiltScene.parse(JSON.parse(readFileSync(fixture, 'utf8')));

void test('a piece and its dependent pictures change together and undo in one edit', () => {
  const before = wholeGame();
  const host = before.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(host?.kind === 'prop');
  const original = before.variants.find(v => v.id === host.variantId);
  assert.ok(original);
  const variant = { ...original, id: 'replacement-host' };
  const parsed = EditCommand.safeParse({
    commandId: 'pick-host', expectedRevision: before.revisionId, target: 'host',
    edit: {
      type: 'SetPiecePictures', variants: [variant], pictures: [
        { id: 'host', variantId: variant.id },
        { id: 'host-shadow', variantId: 'host-shadow-land-1', portraitPicture: null,
          looks: [{ lookId: 'bonus', portraitPicture: 'host-shadow-port-bonus-1' }] },
      ],
    },
  });
  assert.equal(parsed.success, true, 'the editor accepts an atomic set edit');
  assert.ok(parsed.success);
  const result = applyEdit(before, parsed.data, { actor: 'artist', revisionId: 'picked' });
  assert.equal(result.scene.hierarchy.elements.find(e => e.id === 'host' && 'variantId' in e && e.variantId === variant.id)?.id, 'host');
  assert.equal(result.scene.layouts.portrait?.pictures?.['host-shadow'], undefined);
  const restored = applyEdit(result.scene, { ...result.inverse, commandId: 'undo-pick', expectedRevision: 'picked' },
    { actor: 'artist', revisionId: before.revisionId });
  assert.ok(sameJson(restored.scene, before));
});
function run(scene: BuiltScene, target: string, edit: Edit, revisionId: string, expected?: EditCommand['expected']) {
  return applyEdit(scene, { target, edit, expected, commandId: revisionId, expectedRevision: scene.revisionId },
    { actor: 'artist', revisionId });
}

function undo(scene: BuiltScene, result: ReturnType<typeof applyEdit>, revisionId = 'undone') {
  const { target, edit, expected } = result.inverse;
  return run(scene, target, edit, revisionId, expected);
}

function assertScene(actual: BuiltScene, expected: BuiltScene) {
  const compare = (scene: BuiltScene) => ({
    ...scene, revisionId: 'compared',
    variants: scene.variants.toSorted((a, b) => a.id.localeCompare(b.id)),
    hierarchy: { ...scene.hierarchy, elements: scene.hierarchy.elements.toSorted((a, b) => a.id.localeCompare(b.id)) },
  });
  assert.ok(sameJson(compare(actual), compare(expected)));
}

function hostScene(detached: boolean) {
  const scene = wholeGame();
  const host = scene.hierarchy.elements.find(e => e.kind === 'prop' && e.id === 'host');
  const shadow = scene.hierarchy.elements.find(e => e.id === 'host-shadow');
  const group = scene.hierarchy.elements.find(e => e.id === 'reels-group');
  const shadowArt = scene.variants.find(v => v.id === 'host-shadow-land-1');
  assert.ok(host?.kind === 'prop' && shadow && group?.kind === 'group' && shadowArt);
  const glow = { ...shadow, id: 'host-glow', name: 'Host light', kind: 'glow' as const,
    assetId: 'host-glow', variantId: 'host-glow-1', tint: '#ffffff' };
  if (detached) {
    host.children = ['host-art'];
    group.children.push(shadow.id, glow.id);
    Object.assign(shadow, { castBy: host.id });
    Object.assign(glow, { castBy: host.id });
  } else {
    host.children.push(glow.id);
  }
  scene.hierarchy.elements.push(glow);
  scene.variants.push({ ...shadowArt, id: glow.variantId, assetId: glow.assetId });
  scene.layouts.landscape.placements[glow.id] = structuredClone(scene.layouts.landscape.placements[shadow.id]!);
  const portrait = scene.layouts.portrait!;
  portrait.placements[glow.id] = structuredClone(portrait.placements[shadow.id]!);
  portrait.pictures!.host = 'host-1';
  scene.looks![0]!.pictures!.host = 'host-1';
  scene.looks![0]!.tints = { host: '#888888' };
  return BuiltScene.parse(scene);
}

function hostPictures(scene: BuiltScene, background = false): Extract<Edit, { type: 'SetPiecePictures' }> {
  const ids = ['host-1', 'host-shadow-land-1', 'host-glow-1', ...(background ? ['bg-land-1'] : [])];
  const variants = ids.map(id => ({ ...scene.variants.find(v => v.id === id)!, id: id + '-next' }));
  return {
    type: 'SetPiecePictures', variants,
    pictures: [
      { id: 'host', variantId: 'host-1-next', portraitPicture: 'host-1-next', looks: [{ lookId: 'bonus', picture: 'host-1-next' }] },
      { id: 'host-shadow', variantId: 'host-shadow-land-1-next', portraitPicture: null,
        looks: [{ lookId: 'bonus', portraitPicture: null }] },
      { id: 'host-glow', variantId: 'host-glow-1-next' },
      ...(background ? [{ id: 'bg', variantId: 'bg-land-1-next', portraitPicture: 'bg-port-1',
        looks: [{ lookId: 'bonus', picture: 'bg-bonus-1' }] }] : []),
    ],
  };
}

for (const detached of [false, true]) {
  const relationship = detached ? 'detached' : 'child';
  void test(relationship + ' effects go with the host and background through edit, undo, redo and restore', () => {
    const before = hostScene(detached);
    const edit = hostPictures(before, true);
    const changed = run(before, 'host', edit, 'changed');
    assert.equal(changed.inverse.expected.type, 'SceneParts');
    assert.equal(changed.scene.layouts.portrait?.pictures?.host, 'host-1-next');
    assert.equal(changed.scene.looks?.[0]?.pictures?.host, 'host-1-next');
    assert.equal(changed.scene.looks?.[0]?.portraitPictures?.['host-shadow'], undefined);
    for (const id of ['host', 'host-shadow', 'host-glow', 'bg']) {
      const node = changed.scene.hierarchy.elements.find(e => e.id === id);
      assert.ok(node && 'variantId' in node && node.variantId.endsWith('-next'));
    }
    const back = undo(changed.scene, changed);
    assertScene(back.scene, before);
    assertScene(undo(back.scene, back, 'redone').scene, changed.scene);
    const restored = restoreScene(before, changed.scene, sameJson, 'restore-pictures', () => 'restored', true);
    assert.deepEqual(restored.changes.map(c => c.edit.type), ['SetPiecePictures']);
    assertScene(restored.scene, changed.scene);
    assert.throws(() => run(before, 'host', { type: 'SelectVariant', variantId: 'host-1' }, 'legacy'),
      /cannot change its picture on its own/);
  });

  void test(relationship + ' effects, placements, look entries and artwork return when a prop comes back', () => {
    const before = hostScene(detached);
    const removed = run(before, 'host', { type: 'SetProp', nodes: null }, 'removed');
    for (const id of ['host', 'host-art', 'host-shadow', 'host-glow']) {
      assert.ok(!removed.scene.hierarchy.elements.some(e => e.id === id));
      assert.equal(removed.scene.layouts.landscape.placements[id], undefined);
      assert.equal(removed.scene.layouts.portrait?.placements[id], undefined);
      assert.equal(removed.scene.looks?.[0]?.pictures?.[id], undefined);
      assert.equal(removed.scene.looks?.[0]?.portraitPictures?.[id], undefined);
      assert.equal(removed.scene.looks?.[0]?.tints?.[id], undefined);
      assert.ok(!removed.scene.variants.some(v => v.assetId === id));
    }
    const back = undo(removed.scene, removed);
    assertScene(back.scene, before);
    assertScene(undo(back.scene, back, 'removed-again').scene, removed.scene);
    const restored = restoreScene(removed.scene, before, sameJson, 'restore-host', () => 'restored', true);
    assert.deepEqual(restored.changes.map(c => c.edit.type), ['SetProp']);
    assertScene(restored.scene, before);
  });
}

void test('an incomplete set names its missing effect, layout picture or look', () => {
  const before = hostScene(true);
  const assertMissing = (expected: RegExp, change: (edit: ReturnType<typeof hostPictures>) => void) => {
    const edit = hostPictures(before);
    change(edit);
    assert.throws(() => run(before, 'host', edit, 'refused'), expected);
  };
  assertMissing(/host-shadow/, edit => { edit.pictures.splice(1, 1); });
  assertMissing(/host-glow/, edit => { edit.pictures.pop(); });
  assertMissing(/portrait picture.*host/, edit => { delete edit.pictures[0]!.portraitPicture; });
  assertMissing(/look bonus.*host/, edit => { delete edit.pictures[0]!.looks; });
  assertMissing(/portrait picture.*host-shadow/, edit => { delete edit.pictures[1]!.portraitPicture; });
  assertMissing(/look bonus.*host-shadow/, edit => { delete edit.pictures[1]!.looks; });
});

void test('a set cannot add an upright look picture without an upright layout', () => {
  const before = hostScene(true);
  delete before.layouts.portrait;
  delete before.looks![0]!.portraitPictures;
  const edit: Edit = { type: 'SetPiecePictures', pictures: [{
    id: 'host-shadow', variantId: 'host-shadow-land-1',
    looks: [{ lookId: 'bonus', portraitPicture: 'host-shadow-port-bonus-1' }],
  }] };
  assert.throws(() => run(before, 'host-shadow', edit, 'refused'), /bonus needs a portrait layout/);
});

void test('undo of a child effect picture detects a later move of its caster', () => {
  const before = hostScene(false);
  const edit = hostPictures(before);
  edit.pictures = edit.pictures.filter(p => p.id === 'host-glow');
  edit.variants = edit.variants?.filter(v => v.assetId === 'host-glow');
  const first = run(before, 'host-glow', edit, 'effect');
  const moved = run(first.scene, 'host', { type: 'MoveElement', position: { x: 80, y: 50 } }, 'move').scene;
  assert.throws(() => undo(moved, first), /piece host/);
});

void test('changing an effect across layouts conflicts with an intervening move of its caster', () => {
  for (const detached of [false, true]) {
    const before = hostScene(detached);
    const move = { target: 'host', edit: { type: 'MoveElement', position: { x: 70, y: 25 }, layout: 'landscape' } } as const;
    for (const id of ['host-shadow', 'host-glow']) {
      const opacity = { target: id, edit: { type: 'AdjustEffect', opacity: 0.5, layout: 'portrait' } } as const;
      assert.equal(independent(before, opacity, move), false);
    }
  }
});

void test('caster, effect and effect group locks guard picture sets and require artist confirmation', () => {
  for (const locked of ['host', 'host-shadow', 'host-glow', 'reels-group']) {
    const before = run(hostScene(true), locked, { type: 'SetLock', lock: 'artwork' }, 'locked').scene;
    const edit = hostPictures(before);
    const command = { target: 'host', edit, commandId: 'try-set', expectedRevision: before.revisionId };
    let confirmation: string | undefined;
    assert.throws(() => applyEdit(before, command, { actor: 'artist', revisionId: 'try-set' }), (error: unknown) => {
      assert.ok(error instanceof LockError);
      confirmation = error.confirmation;
      return true;
    });
    assert.ok(confirmation);
    assert.throws(() => applyEdit(before, command, { actor: 'director', revisionId: 'try-set', confirmation }), LockError);
    const changed = applyEdit(before, command, { actor: 'artist', revisionId: 'try-set', confirmation });
    assert.equal(changed.scene.hierarchy.elements.find(e => e.id === locked)?.lock, 'artwork');
    assert.throws(() => undo(changed.scene, changed), LockError, 'undo also checks the current lock');
  }
  const locked = run(hostScene(true), 'host', { type: 'SetLock', lock: 'all' }, 'locked').scene;
  for (const effect of ['host-shadow', 'host-glow']) {
    assert.throws(() => run(locked, effect, { type: 'AdjustEffect', opacity: 0.4 }, 'effect'), LockError);
    const edit = hostPictures(locked);
    edit.pictures = edit.pictures.filter(p => p.id === effect);
    edit.variants = edit.variants?.filter(v => v.assetId === effect);
    assert.throws(() => run(locked, effect, edit, 'effect-picture'), LockError);
  }
  const layoutLocked = run(hostScene(true), 'host', { type: 'SetLock', lock: 'layout' }, 'layout-locked').scene;
  const effectOnly = hostPictures(layoutLocked);
  effectOnly.pictures = effectOnly.pictures.filter(p => p.id === 'host-glow');
  effectOnly.variants = effectOnly.variants?.filter(v => v.assetId === 'host-glow');
  assert.doesNotThrow(() => run(layoutLocked, 'host-glow', effectOnly, 'new-glow'));
});

void test('fixed-seed sequences preserve unrelated edits and refuse overlapping undo without mutation', () => {
  let seed = 16809;
  const pick = (n: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return (seed >>> 16) % n;
  };
  for (let i = 0; i < 48; i++) {
    const before = hostScene(Boolean(pick(2)));
    const step = pick(3);
    const operation = step === 0 ? hostPictures(before) : { type: 'SetProp', nodes: null } as const;
    const first = run(before, 'host', operation, 'first');
    const start = step === 2 ? undo(first.scene, first, 'added') : first;
    const kind = pick(4);
    const overlapping = kind !== 0;
    const target = kind === 0 ? 'spin' : kind === 1
      ? (before.hierarchy.roots.includes('host') && before.hierarchy.elements.some(e => 'castBy' in e && e.castBy === 'host')
        ? 'reels-group' : 'host-art')
      : kind === 2 ? 'host' : 'host-glow';
    const other: Edit = kind === 0 || (kind === 3 && step !== 1)
      ? { type: 'MoveElement', position: { x: 10 + i, y: 5 } }
      : { type: 'SetLock', lock: 'layout' };
    if (step === 1 && overlapping) {
      // Removal owns the root position even while the prop is absent.
      const siblings = start.scene.hierarchy.roots.toReversed();
      const changed = run(start.scene, siblings[0]!, { type: 'ReorderElement', siblings }, 'other').scene;
      const saved = structuredClone(changed);
      assert.throws(() => undo(changed, start), SceneConflict);
      assert.deepEqual(changed, saved);
      continue;
    }
    const changed = run(start.scene, target, other, 'other').scene;
    const saved = structuredClone(changed);
    if (overlapping) {
      assert.throws(() => undo(changed, start), SceneConflict);
      assert.deepEqual(changed, saved);
    } else {
      const expected = run(step === 2 ? first.scene : before, target, other, 'expected').scene;
      assertScene(undo(changed, start).scene, expected);
    }
  }
});

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'whole-game-sets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

void test('gated piece commands conflict across tabs and their receipts pass backup and recovery', async t => {
  const dir = temporary(t);
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  let app: Awaited<ReturnType<typeof createApi>> | undefined;
  try {
    db.migrate(projectMigrations);
    const digest = await hash('test');
    const ownerId = db.write(tx => insertAccount(tx, 'artist', digest));
    const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Sets' }).project);
    const scope = { ownerId, projectId };
    db.migrate(appMigrations);
    const origin = 'http://127.0.0.1:4185';
    const server = await createApi({ db, origin, key: randomBytes(32), artworkRoot: join(dir, 'art'), wholeGame: true });
    app = server;
    const guest = await server.inject('/session');
    function headers(response: typeof guest) {
      const cookie = response.headers['set-cookie'];
      assert.equal(typeof cookie, 'string');
      return { origin, cookie: String(cookie).split(';')[0]!, 'x-csrf-token': SessionToken.parse(response.json()).csrfToken };
    }
    const signedIn = await server.inject({ method: 'POST', url: '/session', headers: headers(guest),
      payload: { username: 'artist', password: 'test' } });
    assert.equal(signedIn.statusCode, 200);
    const post = (command: EditCommand) => server.inject({ method: 'POST', url: '/projects/' + projectId + '/scene/commands',
      headers: headers(signedIn), payload: { command } });
    const seeded = await seedArtwork(db, dir, projectId, sceneId);
    const initial = db.write(tx => initialize(tx, scope, seeded.plan, seeded.command, 'prompt')).scene;
    const options = { wholeGame: true };
    const save = (base: BuiltScene, target: string, edit: Edit, commandId: string, enabled = options) =>
      db.write(tx => editScene(tx, scope, { target, edit, commandId, expectedRevision: base.revisionId },
        { actor: 'artist' }, enabled));
    const withPortrait = save(initial, 'plate', { type: 'SetPortraitLayout', layout: initial.layouts.landscape }, 'portrait').scene;
    const empty = save(withPortrait, 'plate', { type: 'SetLook', look: { id: 'bonus', name: 'Bonus' } }, 'look').scene;

    const example = hostScene(true);
    const art = artworkStore(db, join(dir, 'art'));
    const hostVariants = example.variants.filter(v => v.assetId.startsWith('host'));
    hostVariants.push({ ...hostVariants.find(v => v.id === 'host-1')!, id: 'host-pivot' });
    const replacement = hostPictures(example);
    for (const variant of [...hostVariants, ...replacement.variants ?? []]) {
      const { width, height } = variant.crop.output;
      const bytes = await sharp({ create: { width, height, channels: 4, background: '#225588' } }).png().toBuffer();
      await art.publish(projectId, {
        variant, prompt: 'Host', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
        settings: {}, references: [], derivatives: [],
      }, [{ id: variant.id, bytes }]);
    }
    const pick = (id: string) => example.hierarchy.elements.find(e => e.id === id)!;
    const ids = ['host', 'host-art', 'host-shadow', 'host-glow'];
    const add: Edit = { type: 'SetProp', variants: hostVariants.filter(v => v.id !== 'host-shadow-port-bonus-1'), nodes: ids.map((id, index) => ({
      element: id === 'host' ? { ...pick(id), pivots: { 'host-pivot': { x: 10, y: 10 } } } : pick(id),
      index: id === 'host-art' ? 0 : index === 0 ? 0 : index - 1,
      ...(id === 'host-art' && { parent: 'host' }),
      ...(id === 'host-shadow' && { portraitPicture: 'host-shadow-port-1' }),
      landscape: example.layouts.landscape.placements[id]!,
      portrait: example.layouts.portrait!.placements[id]!,
      ...(id === 'host' && { portraitPicture: 'host-1', looks: [{ lookId: 'bonus', picture: 'host-1', tint: '#888888' }] }),
    })) };
    assert.throws(() => save(empty, 'host', add, 'off', { wholeGame: false }), WholeGameDisabled);
    const neverSelected = hostVariants.find(v => v.id === 'host-shadow-port-bonus-1')!;
    const companion = await post({ target: 'host', commandId: 'reject-companion', expectedRevision: empty.revisionId,
      edit: { ...add, variants: [...add.variants ?? [], neverSelected] } });
    assert.equal(companion.statusCode, 404, companion.body);
    const added = await post({ target: 'host', edit: add, commandId: 'add', expectedRevision: empty.revisionId });
    assert.equal(added.statusCode, 201, added.body);
    const present = BuiltScene.parse(added.json<{ scene: unknown }>().scene);
    assert.throws(() => db.write(tx => {
      const pending = replacement.variants![0]!;
      const job = submitJob(tx, projectId, 'pending-test', {
        kind: 'refine', revisionId: present.revisionId, elementId: 'host', variantId: 'host-1',
        change: { kind: 'prompt', prompt: 'test' },
      });
      tx.run(`INSERT INTO refinements(job, project, request, spec, candidate, original)
        VALUES (?, ?, 'pending-test', '{}', ?, NULL)`, job.id, projectId, pending.id);
      return editScene(tx, scope, { target: 'host', edit: replacement, commandId: 'reject-pending',
        expectedRevision: present.revisionId }, { actor: 'artist' }, options);
    }), RevisionMissing);
    assert.deepEqual(db.read(tx => openScene(tx, scope)).scene, present);
    const moved = save(present, 'host', { type: 'MoveElement', position: { x: 50, y: 55 } }, 'move').scene;
    for (const id of ids.slice(2)) {
      assert.throws(() => save(present, id, { type: 'AdjustEffect', opacity: 0.5 }, 'stale-' + id), RevisionConflict);
    }
    assert.throws(() => save(present, 'host', replacement, 'stale-set'), RevisionConflict);
    assert.throws(() => save(present, 'host-shadow', { type: 'AdjustEffect', opacity: 0.5 }, 'off-stale',
      { wholeGame: false }), RevisionConflict);
    assert.throws(() => save(moved, 'host', replacement, 'off-pictures', { wholeGame: false }), WholeGameDisabled);
    assert.deepEqual(db.read(tx => openScene(tx, scope)).scene, moved);

    const effect = save(moved, 'host-shadow', { type: 'AdjustEffect', opacity: 0.5 }, 'fresh-effect', { wholeGame: false }).scene;
    const other = save(effect, 'right', { type: 'MoveElement', position: { x: 90, y: 90 } }, 'other').scene;
    const command = { target: 'host', edit: replacement, expectedRevision: effect.revisionId, commandId: 'replace' };
    const replace = () => db.write(tx => editScene(tx, scope, command, { actor: 'artist' }, options));
    const response = await post(command);
    assert.equal(response.statusCode, 201, response.body);
    const picked = replace();
    assert.equal(picked.rebased, true);
    assert.deepEqual(picked.scene.layouts.landscape.placements.right, other.layouts.landscape.placements.right);
    assert.deepEqual(replace(), picked);
    assert.ok(picked.inverse);
    const back = { ...picked.inverse, expectedRevision: picked.scene.revisionId, commandId: 'undo-set' };
    assert.throws(() => db.write(tx => editScene(tx, scope, back)), WholeGameDisabled);
    const reverted = db.write(tx => editScene(tx, scope, back, { actor: 'artist' }, options)).scene;
    assertScene(reverted, other);

    const repicked = save(reverted, 'host', replacement, 'repicked');
    assert.ok(repicked.inverse);
    const dropped = db.write(tx => editScene(tx, scope, {
      ...command, expectedRevision: repicked.scene.revisionId, commandId: 'drop-companion', expected: repicked.inverse!.expected,
      edit: { ...replacement, variants: undefined, dropVariants: ['host-shadow-port-1'] },
    }, { actor: 'artist' }, options));
    assert.ok(dropped.inverse);
    assert.equal(dropped.inverse.edit.type, 'SetPiecePictures');
    assert.deepEqual(dropped.inverse.edit.variants?.map(v => v.id), ['host-shadow-port-1']);
    const companionBack = await post({ ...dropped.inverse, expectedRevision: dropped.scene.revisionId, commandId: 'return-companion' });
    assert.equal(companionBack.statusCode, 201, companionBack.body);
    const reopened = BuiltScene.parse(companionBack.json<{ scene: unknown }>().scene);
    assertScene(reopened, repicked.scene);
    const backAgain = db.write(tx => editScene(tx, scope, {
      ...repicked.inverse!, expectedRevision: reopened.revisionId, commandId: 'undo-repick',
    }, { actor: 'artist' }, options)).scene;
    assertScene(backAgain, reverted);

    const own = save(backAgain, 'host', { type: 'SetPieceEffects', pieces: [{ caster: 'host', nodes: [] }] }, 'strip-effects');
    assert.ok(own.inverse);
    const effectsBack = await post({ ...own.inverse, expectedRevision: own.scene.revisionId, commandId: 'return-effects' });
    assert.equal(effectsBack.statusCode, 201, effectsBack.body);
    const withEffects = BuiltScene.parse(effectsBack.json<{ scene: unknown }>().scene);
    assertScene(withEffects, backAgain);

    const noLook = save(withEffects, 'plate', { type: 'RemoveLook', lookId: 'bonus' }, 'remove-look').scene;
    const noPortrait = save(noLook, 'plate', { type: 'RemovePortraitLayout' }, 'remove-layout').scene;
    assert.throws(() => db.write(tx => restore(tx, scope, {
      expectedRevision: noPortrait.revisionId, commandId: 'off-restore', revisionId: noPortrait.revisionId,
    })), WholeGameDisabled);

    const removal = save(noPortrait, 'host', { type: 'SetProp', nodes: null }, 'remove');
    const restored = db.write(tx => restore(tx, scope, {
      expectedRevision: removal.scene.revisionId, commandId: 'restore', revisionId: reverted.revisionId,
    }, options)).scene;
    assertScene(restored, reverted);
    const receipts = () => db.read(tx => tx.all('SELECT request, point, inverse FROM scene_receipts ORDER BY seq'));
    const savedReceipts = receipts();
    const objects = new Map<string, Buffer>();
    const remote: PrivateStore = {
      async put(key, source) { objects.set(key, await readFile(source)); },
      async get(key, destination) {
        const value = objects.get(key);
        assert.ok(value);
        await writeFile(destination, value);
      },
    };
    const point = await backupPoint(dir, remote);
    const recovered = temporary(t);
    await restorePoint(point, recovered, remote);
    const copy = openDatabase(join(recovered, 'scenaria.sqlite'));
    try {
      validateInventory(copy);
      const recoveredScene = copy.read(tx => openScene(tx, scope)).scene;
      assert.equal(recoveredScene.state, 'built');
      assertScene(recoveredScene, restored);
      assert.deepEqual(copy.read(tx => tx.all('SELECT request, point, inverse FROM scene_receipts ORDER BY seq')), savedReceipts);
      const request = copy.read(tx => tx.get("SELECT request FROM scene_receipts WHERE command='fresh-effect'"))!;
      copy.write(tx => tx.run("UPDATE scene_receipts SET request=json_set(request,'$.command.expectedRevision',?) WHERE command='fresh-effect'",
        present.revisionId));
      assert.throws(() => validateInventory(copy));
      copy.write(tx => tx.run("UPDATE scene_receipts SET request=? WHERE command='fresh-effect'", String(request.request)));
      validateInventory(copy);
      copy.write(tx => tx.run(`UPDATE scene_receipts SET inverse = json_set(inverse, '$.expected.parts."piece host"', 'null')
        WHERE command = 'replace'`));
      assert.throws(() => validateInventory(copy));
    } finally {
      copy.close();
    }
  } finally {
    await app?.close();
    db.close();
  }
});

void test('review: a tab cannot move the group carrying another piece’s shadow across a caster move', () => {
  const move = { type: 'MoveElement' as const, position: { x: 8, y: 10 } };
  assert.equal(independent(hostScene(true), { target: 'host', edit: move }, { target: 'reels-group', edit: move }), false);
});

void test('review: caster locks protect detached effects and changes to the lock invalidate layout undo', () => {
  const before = hostScene(true);
  const locked = run(before, 'host', { type: 'SetLock', lock: 'all' }, 'locked').scene;
  assert.throws(() => applyEdit(locked, {
    target: 'host-shadow', commandId: 'effect', expectedRevision: locked.revisionId,
    edit: { type: 'AdjustEffect', opacity: 0.4 },
  }, { actor: 'artist', revisionId: 'effect' }), LockError);
  const changed = run(before, 'host-shadow', { type: 'AdjustEffect', layout: 'portrait', opacity: 0.4 }, 'changed');
  const after = run(changed.scene, 'host', { type: 'SetLock', lock: 'artwork' }, 'late-lock').scene;
  assert.throws(() => undo(after, changed), /lock on host/);
});

void test('review: restore removes the look and portrait layout added after the chosen picture', () => {
  const before = hostScene(true);
  const portrait = before.layouts.portrait!;
  delete before.layouts.portrait;
  delete before.looks;
  const upright = run(before, 'bg', { type: 'SetPortraitLayout', layout: portrait }, 'upright').scene;
  const look = run(upright, 'bg', { type: 'SetLook', look: { id: 'bonus', name: 'Bonus', pictures: { host: 'host-1' } } }, 'look').scene;
  const picked = run(look, 'host', hostPictures(look), 'picked').scene;
  let count = 0;
  const restored = restoreScene(picked, before, sameJson, 'restore', () => 'step-' + ++count, true).scene;
  assert.equal(restored.looks, undefined);
  assert.equal(restored.layouts.portrait, undefined);
  assert.equal(restored.hierarchy.elements.find(e => e.id === 'host' && 'variantId' in e && e.variantId === 'host-1')?.id, 'host');
});

void test('review: History restores a removed prop without resurrecting historical locks', () => {
  const before = hostScene(true);
  before.hierarchy.elements.find(e => e.id === 'host')!.lock = 'layout';
  const unlocked = run(before, 'host', { type: 'SetLock', lock: null }, 'unlocked').scene;
  const removed = run(unlocked, 'host', { type: 'SetProp', nodes: null }, 'removed').scene;
  const moved = run(removed, 'spin', { type: 'MoveElement', position: { x: 10, y: 10 } }, 'moved').scene;
  let step = 0;
  assertScene(restoreScene(moved, before, sameJson, 'restore', () => 'step-' + ++step, true).scene, unlocked);
});

void test('review: one effect edit can add a logo shadow and remove the host light with one undo', () => {
  const before = hostScene(true);
  const landscape = { ...before.layouts.landscape.placements['host-shadow']!, opacity: 0.4 };
  const portrait = { ...before.layouts.portrait!.placements['host-shadow']!, scaleX: 0.7 };
  const command = EditCommand.safeParse({ commandId: 'effects', target: 'logo', expectedRevision: before.revisionId,
    edit: { type: 'SetPieceEffects', pieces: [
      { caster: 'host', nodes: [] },
      { caster: 'logo', nodes: [{
        element: { id: 'logo-shadow', name: 'Logo shadow', kind: 'shadow', tint: '#445566',
          assetId: 'host-shadow', variantId: 'host-shadow-land-1' },
        parent: 'logo', index: 1, landscape, portrait, portraitPicture: 'host-shadow-port-1',
      }] },
    ] },
  });
  assert.ok(command.success);
  const changed = applyEdit(before, command.data, { actor: 'artist', revisionId: 'effects' });
  assert.equal(changed.scene.layouts.landscape.placements['logo-shadow']?.opacity, 0.4);
  assert.equal(changed.scene.layouts.portrait?.placements['logo-shadow']?.scaleX, 0.7);
  assert.ok(!changed.scene.hierarchy.elements.some(e => e.id === 'host-glow'));
  const undone = undo(changed.scene, changed);
  assertScene(undone.scene, before);
  assertScene(undo(undone.scene, undone, 'redone').scene, changed.scene);
  let step = 0;
  assertScene(restoreScene(changed.scene, before, sameJson, 'restore', () => 'step-' + ++step, true).scene, before);
});

void test('review: picture sets refuse unrelated artwork records', () => {
  const before = hostScene(true);
  const edit = hostPictures(before);
  edit.variants!.push({ ...before.variants.find(v => v.assetId === 'logo')!, id: 'unrelated-logo' });
  assert.throws(() => run(before, 'host', edit, 'changed'), /another piece|unrelated artwork/);
});

void test('re-review: unrelated sibling locks do not block undo for a detached effect or removed prop', () => {
  const before = hostScene(true);
  const edits: Edit[] = [
    { type: 'SetProp', nodes: null },
    { type: 'SetPieceEffects', pieces: [{ caster: 'host', nodes: [] }] },
  ];
  for (const edit of edits) {
    const changed = run(before, 'host', edit, 'edited');
    for (const id of ['frame', 'reels']) {
      const lock: Edit = { type: 'SetLock', lock: 'all' };
      const unrelated = run(changed.scene, id, lock, 'locked');
      assertScene(undo(unrelated.scene, changed).scene, run(before, id, lock, 'expected').scene);
    }
  }
});

void test('re-review: portrait placement of a group respects locks on detached effects’ casters', () => {
  const before = run(hostScene(true), 'host', { type: 'SetLock', lock: 'layout' }, 'locked').scene;
  const layout = structuredClone(before.layouts.portrait!);
  layout.placements['reels-group']!.position.x += 15;
  assert.throws(() => run(before, 'bg', { type: 'SetPortraitLayout', layout }, 'move-group'), LockError);
});

void test('re-review: effect look pictures refuse a tint', () => {
  const before = hostScene(false);
  const shadow = before.hierarchy.elements.find(e => e.id === 'host-shadow')!;
  const command = EditCommand.safeParse({
    commandId: 'tint-look', expectedRevision: before.revisionId, target: 'host',
    edit: { type: 'SetPieceEffects', pieces: [{ caster: 'host', nodes: [{
      element: shadow, parent: 'host', index: 1,
      landscape: before.layouts.landscape.placements[shadow.id]!,
      portrait: before.layouts.portrait!.placements[shadow.id]!,
      looks: [{ lookId: 'bonus', tint: '#115577' }],
    }] }] },
  });
  assert.equal(command.success, false);
});

void test('re-review: prop and effect commands refuse artwork from unrelated assets', () => {
  const before = hostScene(true);
  const foreign = { ...before.variants.find(v => v.assetId === 'spin')!, id: 'extra-spin' };
  const removed = run(before, 'logo', { type: 'SetProp', nodes: null }, 'removed');
  const add = removed.inverse.edit;
  assert.equal(add.type, 'SetProp');
  assert.throws(() => run(removed.scene, 'logo', { ...add, variants: [...add.variants ?? [], foreign] }, 'rejected'),
    /artwork of another piece/);
  const nodes = snapshotNodes(before, ownEffects(before, 'host').map(e => e.id));
  assert.throws(() => run(before, 'host', { type: 'SetPieceEffects', pieces: [{ caster: 'host', nodes }], variants: [foreign] },
    'rejected'), /artwork of another piece/);
});

void test('fixed-seed effect add, removal and restyle sequences preserve sibling changes and refuse affected locks', () => {
  let seed = 864217;
  const pick = (n: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return (seed >>> 16) % n;
  };
  for (let i = 0; i < 48; i++) {
    const before = hostScene(Boolean(i % 2));
    const mode = Math.floor(i / 2) % 4;
    const hostNodes = snapshotNodes(before, ownEffects(before, 'host').map(e => e.id));
    const shadow = hostNodes.find(n => n.element.id === 'host-shadow')!;
    const logoNodes = [{
      ...shadow, element: { id: 'logo-shadow', name: 'Logo shadow', kind: 'shadow' as const, tint: '#114477',
        assetId: 'host-shadow', variantId: 'host-shadow-land-1' },
      parent: 'logo', index: 1,
    }];
    shadow.landscape = { ...shadow.landscape, opacity: (10 + pick(80)) / 100 };
    shadow.portrait = { ...shadow.portrait!, scaleY: 0.7 };
    const pieces = [
      ...(mode === 0 ? [] : [{ caster: 'host', nodes: mode === 1
        ? hostNodes.filter(n => n !== shadow).map(n => ({
          ...n, index: n.parent === shadow.parent && n.index > shadow.index ? n.index - 1 : n.index,
        })) : hostNodes }]),
      ...(mode === 0 || mode === 3 ? [{ caster: 'logo', nodes: logoNodes }] : []),
    ];
    const caster = pieces[0]!.caster;
    const edit = run(before, caster, { type: 'SetPieceEffects', pieces }, 'generated');
    const overlap = pick(2) === 0;
    const target = overlap ? caster : (pick(2) === 0 ? 'frame' : 'reels');
    const lock: Edit = { type: 'SetLock', lock: pick(2) === 0 ? 'layout' : 'artwork' };
    const changed = run(edit.scene, target, lock, 'other').scene;
    const saved = structuredClone(changed);
    if (overlap) {
      assert.throws(() => undo(changed, edit), SceneConflict);
      assert.deepEqual(changed, saved);
    } else {
      assertScene(undo(changed, edit).scene, run(before, target, lock, 'expected').scene);
    }
  }
});
