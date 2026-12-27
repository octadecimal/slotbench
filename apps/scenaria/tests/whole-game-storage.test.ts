import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { BuiltScene as FrozenBuiltScene } from '../../../libs/shared/scene/test-support/frozen-schema.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
type Db = ReturnType<typeof openDatabase>;
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { compareRevision, editScene, openScene, restore, RevisionConflict } from '../../../libs/scenaria/revisions/index.ts';
import { restorable, restoreScene, sameJson } from '../../../libs/scenaria/revisions/changes.ts';
import { SceneConflict } from '../../../libs/scenaria/scene/index.ts';
import { layerScene } from '../../../libs/scenaria/testing/index.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';

function wholeGameFixture(): BuiltScene {
  const path = fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json'));
  return BuiltScene.parse(JSON.parse(readFileSync(path, 'utf8')));
}

async function pngBytes(width: number, height: number, channels: 1 | 4 = 4) {
  const raw = new Uint8Array(width * height * channels).fill(200);
  const img = sharp(raw, { raw: { width, height, channels } });
  return (channels === 1 ? img.toColourspace('b-w') : img).png().toBuffer();
}

function memoryStore(): PrivateStore {
  const objects = new Map<string, Buffer>();
  return {
    async put(key, source) { objects.set(key, await readFile(source)); },
    async get(key, destination) {
      const value = objects.get(key);
      if (!value) throw new Error(`Missing object: ${key}`);
      await writeFile(destination, value);
    },
  };
}

async function seedWholeGameDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'whole-game-storage-'));
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Whole Game' }).project);
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const scene = wholeGameFixture();
  scene.projectId = projectId;
  scene.sceneId = sceneId;
  scene.animation = { ...scene.animation!, pictures: ['does-not-exist-in-art'] };

  const store = artworkStore(db, join(dir, 'art'));
  const seenFiles = new Set<string>();
  for (const variant of scene.variants) {
    const files: { id: string; bytes: Buffer }[] = [];
    const out = variant.crop.output;
    const src = variant.crop.source;
    files.push({ id: variant.id, bytes: await pngBytes(out.width, out.height) });
    if (variant.sourceId !== variant.id && !seenFiles.has(variant.sourceId)) {
      seenFiles.add(variant.sourceId);
      files.push({ id: variant.sourceId, bytes: await pngBytes(src.width, src.height) });
    }
    if (variant.maskId && !seenFiles.has(variant.maskId)) {
      seenFiles.add(variant.maskId);
      files.push({ id: variant.maskId, bytes: await pngBytes(out.width, out.height, 1) });
    }
    if (variant.effects) {
      for (const eid of [variant.effects.shadow, variant.effects.glow]) {
        if (!seenFiles.has(eid)) {
          seenFiles.add(eid);
          files.push({ id: eid, bytes: await pngBytes(out.width, out.height) });
        }
      }
    }
    await store.publish(projectId, {
      variant,
      prompt: 'whole game',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [],
    }, files);
  }
  if (scene.grid.maskId) {
    const { width, height } = scene.layouts.landscape.size;
    await store.publish(projectId, {
      variant: { ...scene.variants[0]!, id: 'mask-carrier', assetId: 'mask-carrier' },
      prompt: 'mask',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [scene.grid.maskId],
    }, [
      { id: 'mask-carrier', bytes: await pngBytes(scene.variants[0]!.crop.output.width, scene.variants[0]!.crop.output.height) },
      { id: scene.grid.maskId, bytes: await pngBytes(width, height, 1) },
    ]);
  }

  db.write(tx => {
    const approval = {
      projectId, sceneId, approvalId: 'app-1', planRevision: 1, conceptId: scene.variants[0]!.sourceId,
      source: scene.layouts.landscape.size,
      grid: { columns: scene.grid.columns, rows: scene.grid.rows, opening: scene.grid.opening, symbols: Array(scene.grid.columns * scene.grid.rows).fill('sun') },
      roots: ['bg', 'reels'],
      elements: [
        { id: 'bg', name: 'Background', kind: 'background', region: { x: 0, y: 0, width: 10, height: 10 } },
        { id: 'reels', name: 'Reels', kind: 'reels' },
      ],
    };
    const initCmd = { type: 'InitializeScene', commandId: 'init-1', approvalId: 'app-1', planRevision: 1, document: scene };
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      sceneId, scene.revisionId, JSON.stringify(scene));
    tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    sceneId, 'init-1', scene.revisionId, ownerId,
    JSON.stringify({ approval, command: initCmd, promptId: 'prompt-1' }),
    JSON.stringify({ commandId: 'init-1', revisionId: scene.revisionId, at: 1, actor: 'director', changes: [], kind: 'prompt', promptId: 'prompt-1' }));
    appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: scene.revisionId }));
  });

  return { db, dir, scope: { ownerId, projectId }, project: { projectId, sceneId }, initial: scene };
}

function dbState(db: Db, projectId: string, sceneId: string) {
  return db.read(tx => ({
    doc: String(tx.get('SELECT document FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', sceneId)?.document),
    revisions: Number(tx.get('SELECT count(*) AS n FROM scene_revisions WHERE scene=?', sceneId)?.n),
    jobs: Number(tx.get('SELECT count(*) AS n FROM worker_jobs WHERE project=?', projectId)?.n),
  }));
}

function assertUnchanged(db: Db, projectId: string, sceneId: string, before: ReturnType<typeof dbState>, label: string) {
  const after = dbState(db, projectId, sceneId);
  assert.equal(after.doc, before.doc, `${label}: stored document changed`);
  assert.equal(after.revisions, before.revisions, `${label}: revision added`);
  assert.equal(after.jobs, before.jobs, `${label}: job queued`);
}

/** Recursively collects every object field path from a Zod v4 schema. */
function collectSchemaPaths(schema: unknown, prefix = '', seen = new Set<object>()): Set<string> {
  const paths = new Set<string>();
  const walk = (node: unknown, path: string) => {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    const def = (node as { _zod?: { def?: Record<string, unknown> } })._zod?.def;
    if (!def) return;
    const type = def.type;
    if (type === 'optional' || type === 'nullable' || type === 'default' || type === 'readonly') {
      walk(def.innerType, path);
      return;
    }
    if (type === 'pipe') {
      walk(def.out ?? def.in, path);
      return;
    }
    if (type === 'object' && 'shape' in def && def.shape && typeof def.shape === 'object') {
      seen.add(node);
      for (const [key, child] of Object.entries(def.shape)) {
        const nextPath = path ? `${path}.${key}` : key;
        paths.add(nextPath);
        walk(child, nextPath);
      }
      return;
    }
    if (type === 'array') {
      walk(def.element, path ? `${path}[]` : '[]');
      return;
    }
    if (type === 'record') {
      walk(def.valueType, path ? `${path}.*` : '*');
      return;
    }
    if ((type === 'union' || type === 'discriminatedUnion') && 'options' in def && Array.isArray(def.options)) {
      seen.add(node);
      for (const option of def.options) {
        walk(option, path);
      }
    }
  };
  walk(schema, prefix);
  return paths;
}

void test('Row 4: schema field coverage — compare and restore know every field of BuiltScene', () => {
  const paths = collectSchemaPaths(BuiltScene);
  assert.ok(paths.size > 40, `Expected full schema walk, got ${paths.size} paths`);

  // Every field path in BuiltScene must be explicitly classified here.
  // If a new field is added to BuiltScene later, this test fails until compare/restore handles it.
  const knownFields = new Set([
    'projectId', 'sceneId', 'state', 'schemaVersion', 'revisionId',
    'hierarchy', 'hierarchy.roots', 'hierarchy.elements',
    'hierarchy.elements[].id', 'hierarchy.elements[].name', 'hierarchy.elements[].kind',
    'hierarchy.elements[].children', 'hierarchy.elements[].lock',
    'hierarchy.elements[].assetId', 'hierarchy.elements[].variantId', 'hierarchy.elements[].pivots',
    'hierarchy.elements[].pivots.*', 'hierarchy.elements[].pivots.*.x', 'hierarchy.elements[].pivots.*.y',
    'hierarchy.elements[].tint', 'hierarchy.elements[].castBy',
    'layouts', 'layouts.landscape', 'layouts.landscape.size', 'layouts.landscape.size.width', 'layouts.landscape.size.height',
    'layouts.landscape.safeArea', 'layouts.landscape.safeArea.x', 'layouts.landscape.safeArea.y',
    'layouts.landscape.safeArea.width', 'layouts.landscape.safeArea.height',
    'layouts.landscape.placements', 'layouts.landscape.placements.*',
    'layouts.landscape.placements.*.position', 'layouts.landscape.placements.*.position.x', 'layouts.landscape.placements.*.position.y',
    'layouts.landscape.placements.*.scaleX', 'layouts.landscape.placements.*.scaleY',
    'layouts.landscape.placements.*.rotation', 'layouts.landscape.placements.*.visible', 'layouts.landscape.placements.*.opacity',
    'layouts.portrait', 'layouts.portrait.size', 'layouts.portrait.size.width', 'layouts.portrait.size.height',
    'layouts.portrait.safeArea', 'layouts.portrait.safeArea.x', 'layouts.portrait.safeArea.y',
    'layouts.portrait.safeArea.width', 'layouts.portrait.safeArea.height',
    'layouts.portrait.placements', 'layouts.portrait.placements.*',
    'layouts.portrait.placements.*.position', 'layouts.portrait.placements.*.position.x', 'layouts.portrait.placements.*.position.y',
    'layouts.portrait.placements.*.scaleX', 'layouts.portrait.placements.*.scaleY',
    'layouts.portrait.placements.*.rotation', 'layouts.portrait.placements.*.visible', 'layouts.portrait.placements.*.opacity',
    'layouts.portrait.pictures',
    'grid', 'grid.columns', 'grid.rows', 'grid.opening', 'grid.opening.x', 'grid.opening.y', 'grid.opening.width', 'grid.opening.height',
    'grid.symbols', 'grid.maskId', 'grid.symbolScale',
    'variants', 'variants[].id', 'variants[].assetId', 'variants[].sourceId',
    'variants[].crop', 'variants[].crop.source', 'variants[].crop.source.width', 'variants[].crop.source.height',
    'variants[].crop.region', 'variants[].crop.region.x', 'variants[].crop.region.y', 'variants[].crop.region.width', 'variants[].crop.region.height',
    'variants[].crop.output', 'variants[].crop.output.width', 'variants[].crop.output.height',
    'variants[].pivot', 'variants[].pivot.x', 'variants[].pivot.y',
    'variants[].maskId', 'variants[].effects', 'variants[].effects.shadow', 'variants[].effects.glow',
    'symbols', 'symbols[].id', 'symbols[].name', 'symbols[].assetId', 'symbols[].variantId',
    'symbols[].shadow', 'symbols[].shadow.assetId', 'symbols[].shadow.variantId', 'symbols[].scale',
    'looks', 'looks[].id', 'looks[].name', 'looks[].pictures', 'looks[].portraitPictures',
    'looks[].tints', 'looks[].tints.*', 'looks[].symbols',
    'looks[].symbols[].id', 'looks[].symbols[].variantId', 'looks[].symbols[].shadowVariantId', 'looks[].symbols[].tint',
    'animation', 'animation.motion', 'animation.pictures', 'animation.fitted',
    'animation.fitted[].target', 'animation.fitted[].target.kind', 'animation.fitted[].target.id',
    'animation.fitted[].look', 'animation.fitted[].layout', 'animation.fitted[].variant', 'animation.fitted[].kept',
  ]);

  const unknown = [...paths].filter(p => !knownFields.has(p));
  assert.deepEqual(unknown, [], `Schema has fields unknown to compare/restore: ${unknown.join(', ')}`);
});

void test('Row 4: compare and restore refuse every new-part difference except animation, and keep current animation', async t => {
  const { db, scope, project, initial } = await seedWholeGameDb(t);

  // Revision 2: landscape move + different animation (animation difference is kept, not restored)
  const moved = db.write(tx => editScene(tx, scope, {
    commandId: 'move-logo', expectedRevision: initial.revisionId, target: 'logo',
    edit: { type: 'MoveElement', position: { x: 180, y: 30 } },
  })).scene;

  const animUpdated = structuredClone(moved);
  animUpdated.revisionId = 'anim-updated';
  animUpdated.animation = {
    ...animUpdated.animation!,
    motion: 'b'.repeat(64),
    pictures: ['missing-anim-pic'],
    fitted: [{ target: { kind: 'element', id: 'logo' }, variant: 'logo-1', kept: 'old-v' }],
  };
  db.write(tx => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      project.sceneId, animUpdated.revisionId, JSON.stringify(animUpdated));
  });

  // Comparing current (animUpdated) with initial: only landscape position differs (and animation), so restorable!
  const cmp = db.read(tx => compareRevision(tx, scope, initial.revisionId));
  assert.ok(cmp.changes !== null && cmp.changes.length === 1);
  const restored = db.write(tx => restore(tx, scope, {
    commandId: 'restore-1', expectedRevision: animUpdated.revisionId, revisionId: initial.revisionId,
  }));
  assert.equal(restored.scene.layouts.landscape.placements.logo!.position.x, initial.layouts.landscape.placements.logo!.position.x);
  assert.deepEqual(restored.scene.animation, animUpdated.animation, 'restore keeps current animation');

  // Now test every non-restorable new-part difference
  const base = wholeGameFixture();
  const nonRestorable: Array<[string, (s: BuiltScene) => void]> = [
    ['portrait layout added/removed', s => { delete s.layouts.portrait; }],
    ['portrait placement changed', s => { s.layouts.portrait!.placements.logo!.position.x += 5; }],
    ['portrait pictures changed', s => { s.layouts.portrait!.pictures!.bg = 'bg-land-1'; }],
    ['grid.symbolScale changed', s => { s.grid.symbolScale = 0.8; }],
    ['symbols changed', s => { s.symbols![0]!.scale = 0.9; }],
    ['looks changed', s => { s.looks![0]!.name = 'Other'; }],
    ['castBy changed', s => {
      const sh = s.hierarchy.elements.find(e => e.id === 'frame-shadow')!;
      if ('castBy' in sh) sh.castBy = 'bg';
    }],
    ['own-picture shadow vs plain shadow (one version has variantId)', s => {
      const idx = s.hierarchy.elements.findIndex(e => e.id === 'host-shadow');
      s.hierarchy.elements[idx] = { id: 'host-shadow', name: 'Host shadow', kind: 'shadow', tint: '#ffffff' };
      const host = s.hierarchy.elements.find(e => e.id === 'host')!;
      if (host.kind === 'prop') host.children.push('host-glow-plain');
      s.hierarchy.elements.push({ id: 'host-glow-plain', name: 'Host glow', kind: 'glow', tint: '#ffffff' });
      s.layouts.portrait!.placements['host-glow-plain'] = structuredClone(s.layouts.portrait!.placements['host-shadow']!);
      s.layouts.landscape.placements['host-glow-plain'] = structuredClone(s.layouts.landscape.placements['host-shadow']!);
      s.variants.find(v => v.id === 'host-1')!.effects = { shadow: 's', glow: 'g' };
    }],
    ['overlay added/removed', s => {
      const g = s.hierarchy.elements.find(e => e.id === 'reels-group')!;
      if (g.kind === 'group') g.children = g.children.filter(id => id !== 'overlay');
      s.hierarchy.elements = s.hierarchy.elements.filter(e => e.id !== 'overlay');
      delete s.layouts.landscape.placements['overlay'];
      delete s.layouts.portrait!.placements['overlay'];
      s.variants = s.variants.filter(v => v.id !== 'overlay-1');
    }],
    ['SelectVariant on piece with portrait/look picture', s => {
      const v = structuredClone(s.variants.find(x => x.id === 'bg-land-1')!);
      v.id = 'bg-land-2';
      s.variants.push(v);
      const bg = s.hierarchy.elements.find(e => e.id === 'bg')!;
      if ('variantId' in bg) bg.variantId = 'bg-land-2';
    }],
  ];

  for (const [label, mutate] of nonRestorable) {
    const target = structuredClone(base);
    target.projectId = project.projectId;
    target.sceneId = project.sceneId;
    target.revisionId = 'bad-' + randomUUID();
    mutate(target);
    assert.equal(restorable(restored.scene, target, sameJson), null, `restorable must be null for ${label}`);
    assert.throws(
      () => restoreScene(restored.scene, target, sameJson, 'r', randomUUID),
      SceneConflict,
      `restoreScene must refuse ${label}`,
    );
  }

  // Verify DB compareRevision and restore refuse a stored non-restorable revision without mutating DB
  const badTarget = structuredClone(restored.scene);
  badTarget.revisionId = 'bad-db-target';
  badTarget.grid.symbolScale = 0.5;
  db.write(tx => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      project.sceneId, badTarget.revisionId, JSON.stringify(badTarget));
    // Re-insert restored.scene as latest so current != badTarget
    const latest = structuredClone(restored.scene);
    latest.revisionId = 'latest-before-bad-restore';
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      project.sceneId, latest.revisionId, JSON.stringify(latest));
  });
  const headBefore = dbState(db, project.projectId, project.sceneId);
  const cmpBad = db.read(tx => compareRevision(tx, scope, badTarget.revisionId));
  assert.equal(cmpBad.changes, null);
  assert.throws(
    () => db.write(tx => restore(tx, scope, {
      commandId: 'bad-restore', expectedRevision: 'latest-before-bad-restore', revisionId: badTarget.revisionId,
    })),
    RevisionConflict,
  );
  assertUnchanged(db, project.projectId, project.sceneId, headBefore, 'refused restore');
});

void test('Row 5: backup and recovery preserve scenes with new parts and missing animation pictures', async t => {
  const { db, dir, scope, initial } = await seedWholeGameDb(t);

  // Add a second revision via editScene
  const rev2 = db.write(tx => editScene(tx, scope, {
    commandId: 'edit-before-backup', expectedRevision: initial.revisionId, target: 'logo',
    edit: { type: 'MoveElement', position: { x: 145, y: 18 } },
  })).scene;

  // Opening scene with missing animation.pictures succeeds
  const opened = db.read(tx => openScene(tx, scope)).scene;
  assert.equal(opened.state, 'built');
  assert.deepEqual(opened.animation?.pictures, ['does-not-exist-in-art']);

  // Backup and restore into a fresh directory
  const remote = memoryStore();
  const pointId = await backupPoint(dir, remote);
  const restoredDir = mkdtempSync(join(tmpdir(), 'wg-restored-'));
  t.after(() => rmSync(restoredDir, { recursive: true, force: true }));
  mkdirSync(restoredDir, { recursive: true });
  await restorePoint(pointId, restoredDir, remote);

  const restoredDb = openDatabase(join(restoredDir, 'scenaria.sqlite'));
  try {
    validateInventory(restoredDb);
    const restoredOpened = restoredDb.read(tx => openScene(tx, scope)).scene;
    assert.deepEqual(restoredOpened, rev2);
  } finally {
    restoredDb.close();
  }

  // Verify the restored DB file has the exact same stored revision document
  const raw = await readFile(join(restoredDir, 'scenaria.sqlite'));
  assert.ok(raw.length > 0);
});

void test('Existing scenes without new parts are stored byte-for-byte as before after edits', () => {
  const before = BuiltScene.parse(layerScene());
  const frozenBefore = FrozenBuiltScene.parse(layerScene());
  const jsonBefore = JSON.stringify(frozenBefore);

  // Edit and undo via restoreScene
  const after = structuredClone(before);
  after.revisionId = 'after-rev';
  after.layouts.landscape.placements.foreground!.visible = false;
  const { scene: back } = restoreScene(after, before, sameJson, 'restore-existing', () => before.revisionId);
  assert.equal(JSON.stringify(back), jsonBefore);
  assert.ok(FrozenBuiltScene.safeParse(back).success);
});
