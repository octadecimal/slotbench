import { isLamp, isSun } from '@slotbench/scene';
import { buildSceneSymbolsAndGrid } from '../studio/symbols/types.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import { BuiltScene as FrozenBuiltScene } from '../../../libs/shared/scene/test-support/frozen-schema.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { tieSceneLight } from '../../../libs/scenaria/scene/lights.ts';
import { publishResult, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { claimNext } from '../../../libs/scenaria/queue/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase, type Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
type Db = ReturnType<typeof openDatabase>;
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { compareRevision, editScene, openScene, restore, RevisionConflict, validateHistory, WholeGameDisabled } from '../../../libs/scenaria/revisions/index.ts';
import { restorable, restoreScene, sameJson } from '../../../libs/scenaria/revisions/changes.ts';
import { applyEdit, LockError, SceneConflict, type Edit, type EditCommand } from '../../../libs/scenaria/scene/index.ts';
import { approval as legacyApproval, layerScene } from '../../../libs/scenaria/testing/index.ts';
import { syntheticScene, withDaylight } from '../tools/scene-light/synthetic.ts';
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

async function seedWholeGameDb(t: TestContext, scene = wholeGameFixture()) {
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

  scene.projectId = projectId;
  scene.sceneId = sceneId;
  if (scene.animation) scene.animation = { ...scene.animation, pictures: ['does-not-exist-in-art'] };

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

void test('Row 4: schema field coverage — every field of BuiltScene is driven through compare and restore', () => {
  const paths = collectSchemaPaths(BuiltScene);
  assert.ok(paths.size > 40, `Expected full schema walk, got ${paths.size} paths`);

  const base = wholeGameFixture();
  base.layouts.portrait!.rowScale = 1.25;
  const clone = () => structuredClone(base);
  const swapOrder = (arr: string[]) => [arr[1]!, arr[0]!, ...arr.slice(2)];

  type FieldCase =
    | { kind: 'restored'; mutate: (t: BuiltScene, from: BuiltScene) => void }
    | { kind: 'refused'; mutate: (t: BuiltScene, from: BuiltScene) => void }
    | { kind: 'kept-animation'; mutate: (t: BuiltScene, from: BuiltScene) => void }
    | { kind: 'preserved-lock'; mutate: (t: BuiltScene, from: BuiltScene) => void }
    | { kind: 'ignored-identity' }
    | { kind: 'covered-by-parent' };

  const cases: Record<string, FieldCase> = {
    projectId: { kind: 'ignored-identity' },
    sceneId: { kind: 'ignored-identity' },
    state: { kind: 'ignored-identity' },
    schemaVersion: { kind: 'ignored-identity' },
    revisionId: { kind: 'ignored-identity' },

    hierarchy: { kind: 'covered-by-parent' },
    'hierarchy.roots': { kind: 'restored', mutate: t => { t.hierarchy.roots = swapOrder(t.hierarchy.roots); } },
    'hierarchy.elements': { kind: 'covered-by-parent' },
    'hierarchy.elements[].id': { kind: 'refused', mutate: t => { t.hierarchy.elements[0]!.id = 'renamed-id'; } },
    'hierarchy.elements[].name': { kind: 'refused', mutate: t => { t.hierarchy.elements[0]!.name = 'Renamed'; } },
    'hierarchy.elements[].kind': { kind: 'refused', mutate: t => {
      const ov = t.hierarchy.elements.find(e => e.id === 'overlay')!;
      if (ov.kind === 'overlay') (ov as { kind: string }).kind = 'frame';
    } },
    'hierarchy.elements[].children': { kind: 'restored', mutate: t => {
      const g = t.hierarchy.elements.find(e => e.id === 'reels-group')!;
      if (g.kind === 'group') g.children = ['overlay', 'frame', 'reels', 'frame-shadow'];
    } },
    'hierarchy.elements[].lock': { kind: 'preserved-lock', mutate: t => { t.hierarchy.elements[0]!.lock = 'layout'; } },
    'hierarchy.elements[].assetId': { kind: 'refused', mutate: t => {
      const logo = t.hierarchy.elements.find(e => e.id === 'logo')!;
      if ('assetId' in logo) logo.assetId = 'other-asset';
    } },
    'hierarchy.elements[].variantId': { kind: 'refused', mutate: (t, from) => {
      const bg = t.hierarchy.elements.find(e => e.id === 'bg')!;
      const v = structuredClone(t.variants.find(x => x.id === 'bg-land-1')!);
      v.id = 'bg-land-2';
      from.variants.push(structuredClone(v));
      t.variants.push(v);
      if ('variantId' in bg) bg.variantId = 'bg-land-2';
    } },
    'hierarchy.elements[].pivots': { kind: 'covered-by-parent' },
    'hierarchy.elements[].pivots.*': { kind: 'covered-by-parent' },
    'hierarchy.elements[].pivots.*.x': { kind: 'restored', mutate: t => {
      const ov = t.hierarchy.elements.find(e => e.id === 'overlay')!;
      if ('variantId' in ov) ov.pivots = { [ov.variantId]: { x: 15, y: 0 } };
    } },
    'hierarchy.elements[].pivots.*.y': { kind: 'restored', mutate: t => {
      const ov = t.hierarchy.elements.find(e => e.id === 'overlay')!;
      if ('variantId' in ov) ov.pivots = { [ov.variantId]: { x: 0, y: 25 } };
    } },
    'hierarchy.elements[].tint': { kind: 'restored', mutate: t => {
      const sh = t.hierarchy.elements.find(e => e.id === 'frame-shadow')!;
      if ('tint' in sh) sh.tint = '#112233';
    } },
    'hierarchy.elements[].castBy': { kind: 'refused', mutate: t => {
      const sh = t.hierarchy.elements.find(e => e.id === 'frame-shadow')!;
      if ('castBy' in sh) sh.castBy = 'bg';
    } },

    layouts: { kind: 'covered-by-parent' },
    'layouts.landscape': { kind: 'covered-by-parent' },
    'layouts.landscape.size': { kind: 'covered-by-parent' },
    'layouts.landscape.size.width': { kind: 'refused', mutate: t => { t.layouts.landscape.size.width += 10; } },
    'layouts.landscape.size.height': { kind: 'refused', mutate: t => { t.layouts.landscape.size.height += 10; } },
    'layouts.landscape.safeArea': { kind: 'covered-by-parent' },
    'layouts.landscape.safeArea.x': { kind: 'refused', mutate: t => { t.layouts.landscape.safeArea.x += 1; } },
    'layouts.landscape.safeArea.y': { kind: 'refused', mutate: t => { t.layouts.landscape.safeArea.y += 1; } },
    'layouts.landscape.safeArea.width': { kind: 'refused', mutate: t => { t.layouts.landscape.safeArea.width -= 1; } },
    'layouts.landscape.safeArea.height': { kind: 'refused', mutate: t => { t.layouts.landscape.safeArea.height -= 1; } },
    'layouts.landscape.placements': { kind: 'covered-by-parent' },
    'layouts.landscape.placements.*': { kind: 'covered-by-parent' },
    'layouts.landscape.placements.*.position': { kind: 'covered-by-parent' },
    'layouts.landscape.placements.*.position.x': { kind: 'restored', mutate: t => { t.layouts.landscape.placements.overlay!.position.x += 7; } },
    'layouts.landscape.placements.*.position.y': { kind: 'restored', mutate: t => { t.layouts.landscape.placements.overlay!.position.y += 7; } },
    'layouts.landscape.placements.*.scaleX': { kind: 'restored', mutate: t => { t.layouts.landscape.placements['frame-shadow']!.scaleX = 1.5; } },
    'layouts.landscape.placements.*.scaleY': { kind: 'restored', mutate: t => { t.layouts.landscape.placements['frame-shadow']!.scaleY = 1.5; } },
    'layouts.landscape.placements.*.rotation': { kind: 'refused', mutate: t => { t.layouts.landscape.placements.logo!.rotation = 0.25; } },
    'layouts.landscape.placements.*.visible': { kind: 'restored', mutate: t => { t.layouts.landscape.placements.overlay!.visible = false; } },
    'layouts.landscape.placements.*.opacity': { kind: 'restored', mutate: t => { t.layouts.landscape.placements['frame-shadow']!.opacity = 0.4; } },

    'layouts.portrait': { kind: 'restored', mutate: t => {
      delete t.layouts.portrait;
      for (const look of t.looks ?? []) delete look.portraitPictures;
    } },
    'layouts.portrait.size': { kind: 'covered-by-parent' },
    'layouts.portrait.size.width': { kind: 'restored', mutate: t => { t.layouts.portrait!.size.width += 10; } },
    'layouts.portrait.size.height': { kind: 'restored', mutate: t => { t.layouts.portrait!.size.height += 10; } },
    'layouts.portrait.safeArea': { kind: 'covered-by-parent' },
    'layouts.portrait.safeArea.x': { kind: 'restored', mutate: t => { t.layouts.portrait!.safeArea.x += 1; } },
    'layouts.portrait.safeArea.y': { kind: 'restored', mutate: t => { t.layouts.portrait!.safeArea.y += 1; } },
    'layouts.portrait.safeArea.width': { kind: 'restored', mutate: t => { t.layouts.portrait!.safeArea.width -= 1; } },
    'layouts.portrait.safeArea.height': { kind: 'restored', mutate: t => { t.layouts.portrait!.safeArea.height -= 1; } },
    'layouts.portrait.placements': { kind: 'covered-by-parent' },
    'layouts.portrait.placements.*': { kind: 'covered-by-parent' },
    'layouts.portrait.placements.*.position': { kind: 'covered-by-parent' },
    'layouts.portrait.placements.*.position.x': { kind: 'restored', mutate: t => { t.layouts.portrait!.placements.logo!.position.x += 5; } },
    'layouts.portrait.placements.*.position.y': { kind: 'restored', mutate: t => { t.layouts.portrait!.placements.logo!.position.y += 5; } },
    'layouts.portrait.placements.*.scaleX': { kind: 'restored', mutate: t => { t.layouts.portrait!.placements.logo!.scaleX = 2; } },
    'layouts.portrait.placements.*.scaleY': { kind: 'restored', mutate: t => { t.layouts.portrait!.placements.logo!.scaleY = 2; } },
    'layouts.portrait.placements.*.rotation': { kind: 'restored', mutate: t => { t.layouts.portrait!.placements.logo!.rotation = 0.5; } },
    'layouts.portrait.placements.*.visible': { kind: 'restored', mutate: t => { t.layouts.portrait!.placements.logo!.visible = false; } },
    'layouts.portrait.placements.*.opacity': { kind: 'restored', mutate: t => { t.layouts.portrait!.placements['frame-shadow']!.opacity = 0.5; } },
    'layouts.portrait.pictures': { kind: 'restored', mutate: t => { t.layouts.portrait!.pictures!.bg = 'bg-land-1'; } },
    'layouts.portrait.rowScale': { kind: 'restored', mutate: t => { t.layouts.portrait!.rowScale = 0.8; } },

    grid: { kind: 'covered-by-parent' },
    'grid.columns': { kind: 'restored', mutate: t => {
      t.grid.columns = 4;
      t.grid.symbols = Array.from({ length: 12 }, (_, i) => t.grid.symbols[i % t.grid.symbols.length]!);
    } },
    'grid.rows': { kind: 'restored', mutate: t => {
      t.grid.rows = 4;
      t.grid.symbols = Array.from({ length: 12 }, (_, i) => t.grid.symbols[i % t.grid.symbols.length]!);
    } },
    'grid.opening': { kind: 'covered-by-parent' },
    'grid.opening.x': { kind: 'restored', mutate: t => { t.grid.opening.x += 2; } },
    'grid.opening.y': { kind: 'restored', mutate: t => { t.grid.opening.y += 2; } },
    'grid.opening.width': { kind: 'restored', mutate: t => { t.grid.opening.width -= 2; } },
    'grid.opening.height': { kind: 'restored', mutate: t => { t.grid.opening.height -= 2; } },
    'grid.symbols': { kind: 'restored', mutate: t => { t.grid.symbols[0] = t.grid.symbols[1]!; } },
    'grid.maskId': { kind: 'restored', mutate: t => { delete t.grid.maskId; } },
    'grid.symbolScale': { kind: 'restored', mutate: t => { t.grid.symbolScale = 0.75; } },

    variants: { kind: 'covered-by-parent' },
    'variants[].id': { kind: 'refused', mutate: t => { t.variants.push({ ...t.variants[0]!, id: 'extra-v' }); } },
    'variants[].assetId': { kind: 'refused', mutate: t => { t.variants[0]!.assetId = 'other'; } },
    'variants[].sourceId': { kind: 'refused', mutate: t => { t.variants[0]!.sourceId = 'other'; } },
    'variants[].crop': { kind: 'covered-by-parent' },
    'variants[].crop.source': { kind: 'covered-by-parent' },
    'variants[].crop.source.width': { kind: 'refused', mutate: t => { t.variants[0]!.crop.source.width += 1; } },
    'variants[].crop.source.height': { kind: 'refused', mutate: t => { t.variants[0]!.crop.source.height += 1; } },
    'variants[].crop.region': { kind: 'covered-by-parent' },
    'variants[].crop.region.x': { kind: 'refused', mutate: t => { t.variants[0]!.crop.region.x += 1; } },
    'variants[].crop.region.y': { kind: 'refused', mutate: t => { t.variants[0]!.crop.region.y += 1; } },
    'variants[].crop.region.width': { kind: 'refused', mutate: t => { t.variants[0]!.crop.region.width -= 1; } },
    'variants[].crop.region.height': { kind: 'refused', mutate: t => { t.variants[0]!.crop.region.height -= 1; } },
    'variants[].crop.output': { kind: 'covered-by-parent' },
    'variants[].crop.output.width': { kind: 'refused', mutate: t => { t.variants[0]!.crop.output.width += 1; } },
    'variants[].crop.output.height': { kind: 'refused', mutate: t => { t.variants[0]!.crop.output.height += 1; } },
    'variants[].pivot': { kind: 'covered-by-parent' },
    'variants[].pivot.x': { kind: 'refused', mutate: t => { t.variants[0]!.pivot.x += 1; } },
    'variants[].pivot.y': { kind: 'refused', mutate: t => { t.variants[0]!.pivot.y += 1; } },
    'variants[].maskId': { kind: 'refused', mutate: t => { t.variants[0]!.maskId = 'other-mask'; } },
    'variants[].effects': { kind: 'covered-by-parent' },
    'variants[].effects.shadow': { kind: 'refused', mutate: t => { t.variants.find(v => v.effects)!.effects!.shadow = 'other-sh'; } },
    'variants[].effects.glow': { kind: 'refused', mutate: t => { t.variants.find(v => v.effects)!.effects!.glow = 'other-gl'; } },

    symbols: { kind: 'restored', mutate: t => {
      delete t.symbols;
      t.grid.symbols = Array.from({ length: t.grid.columns * t.grid.rows }, () => 'sun');
      for (const look of t.looks ?? []) delete look.symbols;
      const usedAssets = new Set(t.hierarchy.elements.filter(e => 'variantId' in e).map(e => e.assetId));
      t.variants = t.variants.filter(v => usedAssets.has(v.assetId));
    } },
    'symbols[].id': { kind: 'restored', mutate: t => {
      const oldId = t.symbols![0]!.id;
      const newId = 'other_sym';
      t.symbols![0]!.id = newId;
      t.grid.symbols = t.grid.symbols.map(id => (id === oldId ? newId : id));
      for (const look of t.looks ?? []) {
        for (const entry of look.symbols ?? []) if (entry.id === oldId) entry.id = newId;
      }
    } },
    'symbols[].name': { kind: 'restored', mutate: t => { t.symbols![0]!.name = 'Other'; } },
    'symbols[].assetId': { kind: 'refused', mutate: t => {
      const oldAsset = t.symbols![0]!.assetId;
      const newAsset = 'other-asset';
      t.symbols![0]!.assetId = newAsset;
      for (const v of t.variants) if (v.assetId === oldAsset) v.assetId = newAsset;
    } },
    'symbols[].variantId': { kind: 'restored', mutate: t => {
      const sym = t.symbols![0]!;
      const base = t.variants.find(v => v.id === sym.variantId)!;
      t.variants.push({ ...structuredClone(base), id: 'other-var' });
      sym.variantId = 'other-var';
    } },
    'symbols[].shadow': { kind: 'restored', mutate: t => {
      const shAsset = t.symbols![0]!.shadow!.assetId;
      delete t.symbols![0]!.shadow;
      t.variants = t.variants.filter(v => v.assetId !== shAsset);
      for (const look of t.looks ?? []) {
        for (const entry of look.symbols ?? []) delete entry.shadowVariantId;
      }
    } },
    'symbols[].shadow.assetId': { kind: 'refused', mutate: t => {
      const oldAsset = t.symbols![0]!.shadow!.assetId;
      const newAsset = 'other-sh';
      t.symbols![0]!.shadow!.assetId = newAsset;
      for (const v of t.variants) if (v.assetId === oldAsset) v.assetId = newAsset;
    } },
    'symbols[].shadow.variantId': { kind: 'restored', mutate: t => {
      const sh = t.symbols![0]!.shadow!;
      const base = t.variants.find(v => v.id === sh.variantId)!;
      t.variants.push({ ...structuredClone(base), id: 'other-sh-v' });
      sh.variantId = 'other-sh-v';
    } },
    'symbols[].scale': { kind: 'restored', mutate: t => { t.symbols![0]!.scale = 0.5; } },
    'symbols[].material': { kind: 'restored', mutate: t => { t.symbols![0]!.material = 'heavy'; } },

    looks: { kind: 'restored', mutate: t => { delete t.looks; } },
    'looks[].id': { kind: 'restored', mutate: t => { t.looks![0]!.id = 'other-look'; } },
    'looks[].name': { kind: 'restored', mutate: t => { t.looks![0]!.name = 'Other'; } },
    'looks[].pictures': { kind: 'restored', mutate: t => { t.looks![0]!.pictures = {}; } },
    'looks[].portraitPictures': { kind: 'restored', mutate: t => { t.looks![0]!.portraitPictures = {}; } },
    'looks[].tints': { kind: 'covered-by-parent' },
    'looks[].tints.*': { kind: 'restored', mutate: t => { t.looks![0]!.tints!.bg = '#112233'; } },
    'looks[].symbols': { kind: 'restored', mutate: t => { delete t.looks![0]!.symbols; } },
    'looks[].symbols[].id': { kind: 'restored', mutate: t => { t.looks![0]!.symbols = [{ id: t.symbols![2]!.id, tint: '#223344' }]; } },
    'looks[].symbols[].variantId': { kind: 'restored', mutate: t => { t.looks![0]!.symbols![0]!.variantId = t.symbols![0]!.variantId; } },
    'looks[].symbols[].shadowVariantId': { kind: 'restored', mutate: t => { t.looks![0]!.symbols![0]!.shadowVariantId = t.symbols![0]!.shadow!.variantId; } },
    'looks[].symbols[].tint': { kind: 'restored', mutate: t => { t.looks![0]!.symbols![1]!.tint = '#112233'; } },

    animation: { kind: 'kept-animation', mutate: t => { delete t.animation; } },
    'hierarchy.elements[].lit': { kind: 'covered-by-parent' },
    'hierarchy.elements[].lit.amount': { kind: 'covered-by-parent' },
    'hierarchy.elements[].lit.feet': { kind: 'covered-by-parent' },
    'hierarchy.elements[].lit.feet.*': { kind: 'covered-by-parent' },
    'hierarchy.elements[].lit.feet.*.x': { kind: 'covered-by-parent' },
    'hierarchy.elements[].lit.feet.*.y': { kind: 'covered-by-parent' },
    'hierarchy.elements[].reach': { kind: 'covered-by-parent' },
    'hierarchy.elements[].height': { kind: 'covered-by-parent' },
    'hierarchy.elements[].sun': { kind: 'covered-by-parent' },
    'hierarchy.elements[].sun.direction': { kind: 'covered-by-parent' },
    'hierarchy.elements[].sun.rise': { kind: 'covered-by-parent' },
    'layouts.landscape.ground': { kind: 'covered-by-parent' },
    'layouts.landscape.ground.top': { kind: 'covered-by-parent' },
    'layouts.landscape.ground.depth': { kind: 'covered-by-parent' },
    'layouts.portrait.ground': { kind: 'covered-by-parent' },
    'layouts.portrait.ground.top': { kind: 'covered-by-parent' },
    'layouts.portrait.ground.depth': { kind: 'covered-by-parent' },
    'looks[].light': { kind: 'covered-by-parent' },
    'looks[].light.strength': { kind: 'covered-by-parent' },
    'looks[].light.tint': { kind: 'covered-by-parent' },
    'looks[].sun': { kind: 'covered-by-parent' },
    'looks[].sun.strength': { kind: 'covered-by-parent' },
    night: { kind: 'covered-by-parent' },
    'night.amount': { kind: 'covered-by-parent' },
    'night.tint': { kind: 'covered-by-parent' },
    'night.reels': { kind: 'covered-by-parent' },
    'animation.motion': { kind: 'kept-animation', mutate: t => { t.animation!.motion = 'c'.repeat(64); } },
    'animation.pictures': { kind: 'kept-animation', mutate: t => { t.animation!.pictures.push('p2'); } },
    'animation.fitted': { kind: 'kept-animation', mutate: t => { t.animation!.fitted = []; } },
    'animation.fitted[].target': { kind: 'covered-by-parent' },
    'animation.fitted[].target.kind': { kind: 'kept-animation', mutate: t => { t.animation!.fitted[0]!.target = { kind: 'symbol', id: 's' }; } },
    'animation.fitted[].target.id': { kind: 'kept-animation', mutate: t => { t.animation!.fitted[0]!.target.id = 'other'; } },
    'animation.fitted[].look': { kind: 'kept-animation', mutate: t => { t.animation!.fitted[0]!.look = 'bonus'; } },
    'animation.fitted[].layout': { kind: 'kept-animation', mutate: t => { t.animation!.fitted[0]!.layout = 'portrait'; } },
    'animation.fitted[].variant': { kind: 'kept-animation', mutate: t => { t.animation!.fitted[0]!.variant = 'other'; } },
    'animation.fitted[].kept': { kind: 'kept-animation', mutate: t => { t.animation!.fitted[0]!.kept = 'other'; } },
  };

  const unknown = [...paths].filter(p => !(p in cases));
  assert.deepEqual(unknown, [], `Schema has fields without a compare/restore case: ${unknown.join(', ')}`);

  for (const [path, spec] of Object.entries(cases)) {
    if (spec.kind === 'ignored-identity' || spec.kind === 'covered-by-parent') continue;
    const from = clone();
    const target = clone();
    spec.mutate(target, from);
    if (spec.kind === 'restored') {
      const { scene, changes } = restoreScene(from, target, sameJson, 'r', randomUUID);
      assert.ok(changes.length > 0, `${path}: expected restore changes`);
      assert.deepEqual(scene, { ...target, revisionId: scene.revisionId }, `${path}: restored scene mismatch`);
    } else if (spec.kind === 'refused') {
      assert.equal(restorable(from, target, sameJson), null, `${path}: restorable must be null`);
      assert.throws(() => restoreScene(from, target, sameJson, 'r', randomUUID), SceneConflict, `${path}: restoreScene must refuse`);
    } else if (spec.kind === 'kept-animation') {
      const { scene, changes } = restoreScene(from, target, sameJson, 'r', randomUUID);
      assert.equal(changes.length, 0, `${path}: animation change should produce 0 edits`);
      assert.deepEqual(scene.animation, from.animation, `${path}: restore must keep current animation`);
    } else if (spec.kind === 'preserved-lock') {
      const { scene, changes } = restoreScene(from, target, sameJson, 'r', randomUUID);
      assert.equal(changes.length, 0, `${path}: lock change should produce 0 edits`);
      assert.equal(scene.hierarchy.elements[0]!.lock, from.hierarchy.elements[0]!.lock, `${path}: lock preserved`);
    }
  }
});

void test('a symbol that gets another material, or loses it, is seen as different and restored', () => {
  const heavy = wholeGameFixture();
  heavy.symbols![0]!.material = 'heavy';
  const ringing = structuredClone(heavy);
  ringing.symbols![0]!.material = 'ringing';
  const none = structuredClone(heavy);
  delete none.symbols![0]!.material;

  for (const [from, to] of [[heavy, ringing], [ringing, heavy], [heavy, none], [none, heavy]] as const) {
    const { scene, changes } = restoreScene(from, to, sameJson, 'r', randomUUID);
    assert.ok(changes.length > 0);
    assert.equal(scene.symbols![0]!.material, to.symbols![0]!.material);
  }
});

void test('a new picture for a symbol keeps what it is made of', () => {
  const scene = wholeGameFixture();
  const [first] = scene.symbols!;
  first!.material = 'ringing';
  const picked = {
    symbolId: first!.id, name: first!.name, jobId: 'job', variantId: 'try', pieceIndex: 0,
    finishedId: 'new-art', shadowId: 'new-shadow', dimensions: { width: 10, height: 10 },
  };
  const built = buildSceneSymbolsAndGrid(scene, [first!.id], new Map([[first!.id, picked]]));
  assert.equal(built.symbols[0]!.variantId, 'new-art');
  assert.equal(built.symbols[0]!.material, 'ringing');
});

void test('a revision differing only in portrait rowScale can be compared and restored in either direction', async t => {
  const { db, scope, initial } = await seedWholeGameDb(t);
  const features = { wholeGame: true };
  const withRows = db.write(tx => editScene(tx, scope, {
    commandId: 'portrait-rows', expectedRevision: initial.revisionId, target: 'bg',
    edit: { type: 'SetPortraitLayout', layout: { ...initial.layouts.portrait!, rowScale: 1.25 } },
  }, undefined, features));
  assert.equal(withRows.scene.layouts.portrait?.rowScale, 1.25);
  assert.ok(withRows.scene.grid.maskId);

  const undone = db.write(tx => editScene(tx, scope, {
    ...withRows.inverse!, commandId: 'undo-portrait-rows', expectedRevision: withRows.scene.revisionId,
  }, undefined, features));
  assert.equal(undone.scene.layouts.portrait?.rowScale, undefined);
  const redone = db.write(tx => editScene(tx, scope, {
    ...undone.inverse!, commandId: 'redo-portrait-rows', expectedRevision: undone.scene.revisionId,
  }, undefined, features)).scene;
  assert.equal(redone.layouts.portrait?.rowScale, 1.25);

  const compared = db.read(tx => compareRevision(tx, scope, initial.revisionId, features));
  assert.equal(compared.changes?.[0]?.edit.type, 'SetPortraitLayout');
  const restored = db.write(tx => restore(tx, scope, {
    commandId: 'restore-unscaled', expectedRevision: redone.revisionId, revisionId: initial.revisionId,
  }, features)).scene;
  assert.equal(restored.layouts.portrait?.rowScale, undefined);
  const rerestored = db.write(tx => restore(tx, scope, {
    commandId: 'restore-scaled', expectedRevision: restored.revisionId, revisionId: withRows.scene.revisionId,
  }, features)).scene;
  assert.deepEqual(rerestored, { ...withRows.scene, revisionId: rerestored.revisionId });
});

void test('portrait rowScale edits and restores respect layout locks on the reels and their group', () => {
  for (const id of ['reels', 'reels-group']) {
    for (const lock of ['layout', 'all', 'artwork', undefined] as const) {
      const current = wholeGameFixture();
      const element = current.hierarchy.elements.find(e => e.id === id);
      assert.ok(element);
      if (lock) element.lock = lock;
      const target = structuredClone(current);
      assert.ok(target.layouts.portrait);
      target.layouts.portrait.rowScale = 1.25;
      const direct = { target: 'bg', edit: { type: 'SetPortraitLayout', layout: target.layouts.portrait } } as const;
      const planned = restorable(current, target, sameJson, true);
      assert.deepEqual(planned, [direct]);
      assert.ok(planned?.[0]);
      const blocked = lock === 'layout' || lock === 'all';

      for (const [path, change] of [['direct', direct], ['restore', planned[0]]] as const) {
        const label = `${path}: ${id} / ${lock ?? 'unlocked'}`;
        const command = { ...change, commandId: 'change-rows', expectedRevision: current.revisionId };
        const changeRows = (actor: 'artist' | 'director', confirmation?: string) =>
          applyEdit(current, command, { actor, revisionId: 'changed-rows', confirmation }).scene;
        if (blocked) {
          let confirmation: string | undefined;
          assert.throws(() => changeRows('artist'), (error: unknown) => {
            assert.ok(error instanceof LockError);
            assert.deepEqual(error.locks.map(entry => entry.id), [id]);
            confirmation = error.confirmation;
            return true;
          }, label);
          assert.ok(confirmation, label);
          assert.throws(() => changeRows('director', confirmation), LockError, label);
          const confirmed = changeRows('artist', confirmation);
          assert.equal(confirmed.layouts.portrait?.rowScale, 1.25, label);
          assert.equal(confirmed.hierarchy.elements.find(e => e.id === id)?.lock, lock, label);
        } else {
          for (const actor of ['artist', 'director'] as const) {
            assert.equal(changeRows(actor).layouts.portrait?.rowScale, 1.25, label);
          }
        }
      }

      const restoreRows = () => restoreScene(current, target, sameJson, 'restore-rows', randomUUID, true);
      if (blocked) assert.throws(restoreRows, LockError);
      else assert.equal(restoreRows().scene.layouts.portrait?.rowScale, 1.25);
    }
  }
});

void test('adding or removing rowScale 1 leaves reel layout locks intact', () => {
  const current = wholeGameFixture();
  const reels = current.hierarchy.elements.find(e => e.kind === 'reels');
  assert.ok(reels);
  reels.lock = 'all';
  const target = structuredClone(current);
  assert.ok(target.layouts.portrait);
  target.layouts.portrait.rowScale = 1;
  const explicit = restoreScene(current, target, sameJson, 'add-one', randomUUID, true).scene;
  assert.equal(explicit.layouts.portrait?.rowScale, 1);
  const implicit = restoreScene(explicit, current, sameJson, 'remove-one', randomUUID, true).scene;
  assert.equal(implicit.layouts.portrait?.rowScale, undefined);
  assert.equal(implicit.hierarchy.elements.find(e => e.id === reels.id)?.lock, 'all');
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

  // Comparing current (animUpdated) with initial: only landscape position differs (and animation), so restorable with wholeGame!
  const cmp = db.read(tx => compareRevision(tx, scope, initial.revisionId, { wholeGame: true }));
  assert.ok(cmp.changes !== null && cmp.changes.length === 1);
  const restored = db.write(tx => restore(tx, scope, {
    commandId: 'restore-1', expectedRevision: animUpdated.revisionId, revisionId: initial.revisionId,
  }, { wholeGame: true }));
  assert.equal(restored.scene.layouts.landscape.placements.logo!.position.x, initial.layouts.landscape.placements.logo!.position.x);
  assert.deepEqual(restored.scene.animation, animUpdated.animation, 'restore keeps current animation');

  // Now test every non-restorable new-part difference
  const base = wholeGameFixture();
  const nonRestorable: Array<[string, (s: BuiltScene) => void]> = [
    ['castBy changed', s => {
      const sh = s.hierarchy.elements.find(e => e.id === 'frame-shadow')!;
      if ('castBy' in sh) sh.castBy = 'bg';
    }],
    ['own-picture shadow vs plain shadow (one version has variantId)', s => {
      // Same element count and same variants; only host-shadow/host-glow differ in having variantId
      const idx = s.hierarchy.elements.findIndex(e => e.id === 'host-shadow');
      s.hierarchy.elements[idx] = { id: 'host-shadow', name: 'Host shadow', kind: 'shadow', tint: '#ffffff' };
      const host = s.hierarchy.elements.find(e => e.id === 'host')!;
      if (host.kind === 'prop') host.children.push('host-glow-plain');
      s.hierarchy.elements.push({ id: 'host-glow-plain', name: 'Host glow', kind: 'glow', tint: '#ffffff' });
      s.layouts.portrait!.placements['host-glow-plain'] = structuredClone(s.layouts.portrait!.placements['host-shadow']!);
      s.layouts.landscape.placements['host-glow-plain'] = structuredClone(s.layouts.landscape.placements['host-shadow']!);
      s.variants.find(v => v.id === 'host-1')!.effects = { shadow: 's', glow: 'g' };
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

  // Direct one-side-only variantId check with identical element count and variants
  const oneSideFrom = wholeGameFixture();
  const oneSideTo = wholeGameFixture();
  const shIdx = oneSideTo.hierarchy.elements.findIndex(e => e.id === 'spin-shadow');
  oneSideTo.hierarchy.elements[shIdx] = {
    id: 'spin-shadow', name: 'Spin shadow', kind: 'shadow', tint: '#081018',
    assetId: 'host-shadow', variantId: 'host-shadow-land-1',
  };
  assert.equal(restorable(oneSideFrom, oneSideTo, sameJson), null, 'one-side variantId must not be restorable');
  assert.throws(() => restoreScene(oneSideFrom, oneSideTo, sameJson, 'r', randomUUID), SceneConflict);

  // Verify DB compareRevision and restore refuse a stored non-restorable revision without mutating DB
  const badTarget = structuredClone(restored.scene);
  badTarget.revisionId = 'bad-db-target';
  const sh = badTarget.hierarchy.elements.find(e => e.id === 'frame-shadow')!;
  if ('castBy' in sh) sh.castBy = 'bg';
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
  const cmpBad = db.read(tx => compareRevision(tx, scope, badTarget.revisionId, { wholeGame: true }));
  assert.equal(cmpBad.changes, null);
  assert.throws(
    () => db.write(tx => restore(tx, scope, {
      commandId: 'bad-restore', expectedRevision: 'latest-before-bad-restore', revisionId: badTarget.revisionId,
    }, { wholeGame: true })),
    RevisionConflict,
  );
  assertUnchanged(db, project.projectId, project.sceneId, headBefore, 'refused restore');
});

void test('Row 5: backup and recovery preserve scenes with new parts and missing animation pictures', async t => {
  const scene = wholeGameFixture();
  scene.layouts.portrait!.rowScale = 1.25;
  const { db, dir, scope, project, initial } = await seedWholeGameDb(t, scene);

  // Add a second revision via editScene
  const rev2 = db.write(tx => editScene(tx, scope, {
    commandId: 'edit-before-backup', expectedRevision: initial.revisionId, target: 'logo',
    edit: { type: 'MoveElement', position: { x: 145, y: 18 } },
  })).scene;

  // Opening scene with missing animation.pictures succeeds
  const opened = db.read(tx => openScene(tx, scope)).scene;
  assert.equal(opened.state, 'built');
  assert.deepEqual(opened.animation?.pictures, ['does-not-exist-in-art']);

  const beforeRevs = db.read(tx => tx.all('SELECT id, document FROM scene_revisions WHERE scene=? ORDER BY seq', project.sceneId));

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
    const afterRevs = restoredDb.read(tx => tx.all('SELECT id, document FROM scene_revisions WHERE scene=? ORDER BY seq', project.sceneId));
    assert.deepEqual(afterRevs, beforeRevs, 'every stored revision document must match byte for byte after recovery');
  } finally {
    restoredDb.close();
  }

  // Verify the restored DB file has the exact same stored revision document
  const raw = await readFile(join(restoredDir, 'scenaria.sqlite'));
  assert.ok(raw.length > 0);
});

void test('Existing scenes without new parts are stored byte-for-byte in the database after every kind of edit, undo, and redo', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'existing-scene-bytes-'));
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'create', name: 'Existing' }).project);
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const before = FrozenBuiltScene.parse({ ...layerScene(), projectId, sceneId });
  function initialReceipt(tx: Transaction, document: BuiltScene, owner: string) {
    const { projectId, sceneId, revisionId } = document;
    const approval = { ...legacyApproval, projectId, sceneId };
    const command = { type: 'InitializeScene', commandId: 'start', approvalId: approval.approvalId,
      planRevision: approval.planRevision, document };
    tx.run('INSERT INTO scene_receipts(scene, command, revision, account, request, point) VALUES (?, ?, ?, ?, ?, ?)',
      sceneId, 'start', revisionId, owner, JSON.stringify({ approval, command, promptId: 'init' }),
      JSON.stringify({ commandId: 'start', revisionId, actor: 'director', at: 1, kind: 'prompt', promptId: 'init', changes: [] }));
  }
  function checkLegacyHistory(db: Db, projectId: string) {
    db.read(tx => {
      const projects = new Map(tx.all('SELECT id FROM scene_revisions').map(row => [String(row.id), projectId]));
      validateHistory(tx, projects);
      assert.equal(tx.get("SELECT 1 FROM scene_receipts WHERE inverse ->> '$.expected.type' = 'SceneParts'"), undefined);
    });
  }
  const store = artworkStore(db, join(dir, 'art'));
  const seen = new Set<string>();
  const altBg = { ...before.variants.find(v => v.id === 'scenery-1')!, id: 'scenery-2' };
  for (const v of [...before.variants, altBg]) {
    const files: { id: string; bytes: Buffer }[] = [{ id: v.id, bytes: await pngBytes(v.crop.output.width, v.crop.output.height) }];
    if (v.sourceId !== v.id && !seen.has(v.sourceId)) {
      seen.add(v.sourceId);
      files.push({ id: v.sourceId, bytes: await pngBytes(v.crop.source.width, v.crop.source.height) });
    }
    if (v.maskId && !seen.has(v.maskId)) {
      seen.add(v.maskId);
      files.push({ id: v.maskId, bytes: await pngBytes(v.crop.output.width, v.crop.output.height, 1) });
    }
    await store.publish(projectId, {
      variant: v, prompt: 'existing', provider: 'fixture', model: 'test',
      workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: [],
    }, files);
  }
  const { width, height } = before.layouts.landscape.size;
  await store.publish(projectId, {
    variant: {
      id: 'mask-carrier', assetId: 'mask-carrier', sourceId: 'mask-carrier',
      crop: { source: { width: 40, height: 80 }, region: { x: 0, y: 0, width: 40, height: 80 }, output: { width: 40, height: 80 } },
      pivot: { x: 20, y: 40 },
    },
    prompt: 'mask', provider: 'fixture', model: 'test',
    workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: [before.grid.maskId!],
  }, [
    { id: 'mask-carrier', bytes: await pngBytes(40, 80) },
    { id: before.grid.maskId!, bytes: await pngBytes(width, height, 1) },
  ]);

  db.write((tx: Transaction) => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)', sceneId, before.revisionId, JSON.stringify(before));
    initialReceipt(tx, before, ownerId);
  });
  const scope = { ownerId, projectId };
  let headRev = before.revisionId;
  let seq = 0;

  const checkStoredBytes = (label: string) => {
    const raw = db.read(tx => String(tx.get('SELECT document FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', sceneId)?.document));
    const parsedByFrozen = FrozenBuiltScene.parse(JSON.parse(raw));
    assert.equal(raw, JSON.stringify(parsedByFrozen), `${label}: stored JSON must match frozen schema serialization byte for byte`);
  };

  const runEdit = (label: string, target: string, edit: Edit) => {
    const res = db.write(tx => editScene(tx, scope, { commandId: `ex-${++seq}`, expectedRevision: headRev, target, edit }));
    headRev = res.scene.revisionId;
    checkStoredBytes(`${label} apply`);
    const undone = db.write(tx => editScene(tx, scope, { commandId: `ex-${++seq}`, expectedRevision: headRev, ...res.inverse! }));
    headRev = undone.scene.revisionId;
    checkStoredBytes(`${label} undo`);
    const redone = db.write(tx => editScene(tx, scope, { commandId: `ex-${++seq}`, expectedRevision: headRev, ...undone.inverse! }));
    headRev = redone.scene.revisionId;
    checkStoredBytes(`${label} redo`);
  };

  runEdit('MoveElement', 'foreground', { type: 'MoveElement', position: { x: 170, y: 95 } });
  runEdit('ResizeElement', 'frame', { type: 'ResizeElement', scaleX: 1.1 });
  runEdit('SetVisibility', 'panel', { type: 'SetVisibility', visible: false });
  runEdit('ReorderElement', 'frame', { type: 'ReorderElement', siblings: ['panel', 'reels', 'frame'] });
  runEdit('SetGridOpening', 'reels', { type: 'SetGridOpening', opening: { x: 84, y: 44, width: 152, height: 92 } });
  runEdit('SetPivot', 'scenery', { type: 'SetPivot', variantId: 'scenery-1', pivot: { x: 100, y: 60 } });
  runEdit('SetLock', 'scenery', { type: 'SetLock', lock: 'layout' });
  runEdit('SetLock', 'scenery', { type: 'SetLock', lock: null });

  // SwapSplit on a split scene of today (requires a saved split job for the target mask)
  const otherMaskId = 'other-mask-id';
  await store.publish(projectId, {
    variant: {
      id: 'mask-carrier-2', assetId: 'mask-carrier-2', sourceId: 'mask-carrier-2',
      crop: { source: { width: 40, height: 80 }, region: { x: 0, y: 0, width: 40, height: 80 }, output: { width: 40, height: 80 } },
      pivot: { x: 20, y: 40 },
    },
    prompt: 'mask2', provider: 'fixture', model: 'test',
    workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: [otherMaskId],
  }, [
    { id: 'mask-carrier-2', bytes: await pngBytes(40, 80) },
    { id: otherMaskId, bytes: await pngBytes(width, height, 1) },
  ]);
  db.write((tx: Transaction) => {
    const approval = {
      projectId, sceneId, approvalId: 'app-split', planRevision: 1, conceptId: 'concept',
      source: before.layouts.landscape.size, grid: { columns: before.grid.columns, rows: before.grid.rows, opening: before.grid.opening, symbols: before.grid.symbols },
      roots: before.hierarchy.roots,
      elements: [
        { id: 'foreground', name: 'Foreground', kind: 'foreground' as const, region: { x: 0, y: 0, width: 10, height: 10 } },
        { id: 'machine', name: 'Reels', kind: 'group' as const, children: ['reels'] },
        { id: 'reels', name: 'Runtime reels', kind: 'reels' as const },
        { id: 'scenery', name: 'Background', kind: 'background' as const, region: { x: 0, y: 0, width: 10, height: 10 } },
      ],
    };
    const job1 = submitJob(tx, projectId, 'req-split-1', { kind: 'splitAgain', approval, method: 'one-pass' });
    claimNext(tx, Date.now());
    publishResult(tx, projectId, job1.id, {
      kind: 'split',
      split: {
        id: 'split-1', conceptId: 'concept', method: 'one-pass', createdAt: '2026-12-27T00:00:00.000Z',
        input: { foreground: 'foreground-1', frame: { coverage: 'frame-coverage', fill: 'frame-1' }, panel: 'panel-1', background: 'scenery-1', panelFill: 'panel-1', reelMask: before.grid.maskId! },
        layers: { background: 'scenery-1', panel: 'panel-1', frame: 'frame-1', foreground: 'foreground-1' },
      },
    });
    const splitJob = submitJob(tx, projectId, 'req-split-2', { kind: 'splitAgain', approval, method: 'one-pass' });
    claimNext(tx, Date.now());
    publishResult(tx, projectId, splitJob.id, {
      kind: 'split',
      split: {
        id: 'split-2',
        conceptId: 'concept',
        method: 'one-pass',
        createdAt: '2026-12-27T00:00:00.000Z',
        input: { foreground: 'foreground-1', background: 'scenery-2', panelFill: 'panel-1', reelMask: otherMaskId },
        layers: { background: 'scenery-2', foreground: 'foreground-1' },
      },
    });
  });
  const vById = (id: string) => before.variants.find(v => v.id === id)!;
  runEdit('SwapSplit', 'reels', {
    type: 'SwapSplit',
    maskId: otherMaskId,
    layers: {
      background: altBg,
      foreground: vById('foreground-1'),
    },
  });

  // SelectVariant and AdjustEffect on a maskless scene of today (with a prop + plain shadow/glow)
  const masklessDir = mkdtempSync(join(tmpdir(), 'existing-maskless-bytes-'));
  const masklessDb = openDatabase(join(masklessDir, 'scenaria.sqlite'));
  masklessDb.migrate(projectMigrations);
  const mlOwner = masklessDb.write(tx => insertAccount(tx, 'artist', 'unused'));
  const mlProj = masklessDb.write(tx => createProject(tx, mlOwner, { requestId: 'create-ml', name: 'Existing Maskless' }).project);
  masklessDb.migrate(appMigrations);
  t.after(() => {
    masklessDb.close();
    rmSync(masklessDir, { recursive: true, force: true });
  });
  const propVar = {
    id: 'prop-1', assetId: 'prop', sourceId: 'prop-src',
    crop: { source: { width: 40, height: 80 }, region: { x: 0, y: 0, width: 40, height: 80 }, output: { width: 40, height: 80 } },
    pivot: { x: 20, y: 40 },
    effects: { shadow: 'prop-sh-file', glow: 'prop-gl-file' },
  };
  const propAlt = { ...propVar, id: 'prop-2' };
  const mlBase = FrozenBuiltScene.parse({
    projectId: mlProj.projectId, sceneId: mlProj.sceneId, state: 'built', schemaVersion: 1, revisionId: 'ml-v1',
    hierarchy: {
      roots: ['bg', 'reels', 'prop'],
      elements: [
        { id: 'bg', name: 'Bg', kind: 'background', assetId: 'scenery', variantId: 'scenery-1' },
        { id: 'reels', name: 'Reels', kind: 'reels' },
        { id: 'prop', name: 'Prop', kind: 'prop', assetId: 'prop', variantId: 'prop-1', children: ['prop-art', 'prop-sh', 'prop-gl'] },
        { id: 'prop-art', name: 'Prop art', kind: 'artwork' },
        { id: 'prop-sh', name: 'Prop sh', kind: 'shadow', tint: '#101010' },
        { id: 'prop-gl', name: 'Prop gl', kind: 'glow', tint: '#ffffff' },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 320, height: 180 }, safeArea: { x: 0, y: 0, width: 320, height: 180 },
        placements: {
          bg: { position: { x: 160, y: 90 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          prop: { position: { x: 50, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          'prop-art': { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          'prop-sh': { position: { x: 2, y: 2 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          'prop-gl': { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        },
      },
    },
    grid: before.grid.maskId ? { ...before.grid, maskId: undefined } : before.grid,
    variants: [before.variants.find(v => v.id === 'scenery-1')!, propVar, propAlt],
  });
  delete mlBase.grid.maskId;
  const mlStore = artworkStore(masklessDb, join(masklessDir, 'art'));
  await mlStore.publish(mlProj.projectId, {
    variant: before.variants.find(v => v.id === 'scenery-1')!, prompt: 'bg', provider: 'fixture', model: 'test',
    workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: [],
  }, [
    { id: 'scenery-1', bytes: await pngBytes(320, 180) },
    { id: 'concept', bytes: await pngBytes(320, 180) },
  ]);
  for (const [idx, pv] of [propVar, propAlt].entries()) {
    const files: { id: string; bytes: Buffer }[] = [{ id: pv.id, bytes: await pngBytes(40, 80) }];
    if (idx === 0) {
      files.push(
        { id: 'prop-src', bytes: await pngBytes(40, 80) },
        { id: 'prop-sh-file', bytes: await pngBytes(40, 80) },
        { id: 'prop-gl-file', bytes: await pngBytes(40, 80) },
      );
    }
    await mlStore.publish(mlProj.projectId, {
      variant: pv, prompt: 'prop', provider: 'fixture', model: 'test',
      workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: [],
    }, files);
  }
  masklessDb.write((tx: Transaction) => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)', mlProj.sceneId, mlBase.revisionId, JSON.stringify(mlBase));
    initialReceipt(tx, mlBase, mlOwner);
  });
  const mlScope = { ownerId: mlOwner, projectId: mlProj.projectId };
  let mlHead = mlBase.revisionId;
  const runMlEdit = (label: string, target: string, edit: Edit) => {
    const check = (stepName: string) => {
      const raw = masklessDb.read(tx => String(tx.get('SELECT document FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', mlProj.sceneId)?.document));
      assert.equal(raw, JSON.stringify(FrozenBuiltScene.parse(JSON.parse(raw))), `${label} ${stepName}: stored JSON mismatch`);
    };
    const res = masklessDb.write(tx => editScene(tx, mlScope, { commandId: `ml-${++seq}`, expectedRevision: mlHead, target, edit }));
    mlHead = res.scene.revisionId;
    check('apply');
    const undone = masklessDb.write(tx => editScene(tx, mlScope, { commandId: `ml-${++seq}`, expectedRevision: mlHead, ...res.inverse! }));
    mlHead = undone.scene.revisionId;
    check('undo');
    const redone = masklessDb.write(tx => editScene(tx, mlScope, { commandId: `ml-${++seq}`, expectedRevision: mlHead, ...undone.inverse! }));
    mlHead = redone.scene.revisionId;
    check('redo');
  };
  runMlEdit('SelectVariant', 'prop', { type: 'SelectVariant', variantId: 'prop-2' });
  runMlEdit('AdjustEffect', 'prop-sh', { type: 'AdjustEffect', opacity: 0.6, tint: '#203040' });
  checkLegacyHistory(db, projectId);
  checkLegacyHistory(masklessDb, mlProj.projectId);
});

void test('restore refuses orphan portrait pictures and removes them before dropping the layout', () => {
  const scene = wholeGameFixture();
  const target = structuredClone(scene);
  delete target.layouts.portrait;
  assert.equal(restorable(scene, target, sameJson), null);
  assert.throws(() => restoreScene(scene, target, sameJson, 'restore', randomUUID), SceneConflict);
  for (const look of target.looks ?? []) delete look.portraitPictures;
  const restored = restoreScene(scene, target, sameJson, 'restore', randomUUID);
  assert.deepEqual(restored.scene, { ...target, revisionId: restored.scene.revisionId });
  assert.ok(restored.changes.findIndex(c => c.edit.type === 'RemoveLook')
    < restored.changes.findIndex(c => c.edit.type === 'RemovePortraitLayout'));
});

void test('scene light survives move, restore, prop removal and undo, backup and recovery', async t => {
  const { db, dir, scope, initial } = await seedWholeGameDb(t, withDaylight(syntheticScene(), 1, true));
  const run = (commandId: string, expectedRevision: string, target: string, edit: Edit, wholeGame = true) =>
    db.write(tx => editScene(tx, scope, { commandId, expectedRevision, target, edit }, { actor: 'artist' }, { wholeGame, sceneLighting: true }));
  assert.throws(() => run('reorder-off', initial.revisionId, 'piece-3-art', {
    type: 'ReorderElement', siblings: ['lamp', 'piece-3-art'],
  }, false), /wholeGame.*light/);
  const move: Edit = { type: 'MoveElement', position: { x: 11, y: 18 } };
  assert.throws(() => run('off', initial.revisionId, 'lamp', move, false), /wholeGame.*light/);
  assert.throws(() => run('sun-off', initial.revisionId, 'sun', move, false), /wholeGame.*light/);
  assert.throws(() => run('carrier-off', initial.revisionId, 'piece-3', move, false), /wholeGame.*light/);
  const layout = { ...initial.layouts.portrait!, ground: { top: 0, depth: 0.5 } };
  assert.throws(() => run('new-ground', initial.revisionId, 'plate', { type: 'SetPortraitLayout', layout }), /ground/);
  assert.throws(() => run('sun-color', initial.revisionId, 'sun', { type: 'AdjustEffect', tint: '#ff0000' }), /sun.*color/i);
  assert.throws(() => run('sun-strength-off', initial.revisionId, 'sun', { type: 'AdjustEffect', opacity: 0.25 }, false), /wholeGame.*light/);
  const moved = run('move-light', initial.revisionId, 'lamp', move).scene;
  const dimmed = run('dim-sun', moved.revisionId, 'sun', { type: 'AdjustEffect', opacity: 0.25 }).scene;
  assert.equal(dimmed.layouts.landscape.placements.sun!.opacity, 0.25);
  const portrait = run('dim-upright-sun', dimmed.revisionId, 'sun', { type: 'AdjustEffect', opacity: 0.25, layout: 'portrait' }).scene;
  const comparison = db.read(tx => compareRevision(tx, scope, dimmed.revisionId, { wholeGame: true, sceneLighting: true }));
  assert.deepEqual(comparison.changes?.map(({ target, edit }) => ({ target, edit })), [
    { target: 'sun', edit: { type: 'AdjustEffect', opacity: 1, layout: 'portrait' } },
  ]);
  const original = db.write(tx => restore(tx, scope, {
    commandId: 'restore-light', expectedRevision: portrait.revisionId, revisionId: initial.revisionId,
  }, { wholeGame: true, sceneLighting: true })).scene;
  assert.deepEqual(original, { ...initial, revisionId: original.revisionId });

  const removed = run('remove-carrier', original.revisionId, 'piece-3', { type: 'SetProp', nodes: null });
  assert.ok(!removed.scene.hierarchy.elements.some(isLamp));
  assert.deepEqual(removed.scene.hierarchy.elements.find(isSun), initial.hierarchy.elements.find(isSun));
  assert.deepEqual(removed.scene.looks!.map(look => look.sun), initial.looks!.map(look => look.sun));
  assert.equal(removed.scene.looks![0]!.light, undefined);
  assert.ok(removed.inverse);
  const restored = db.write(tx => editScene(tx, scope, {
    ...removed.inverse!, commandId: 'undo-remove-carrier', expectedRevision: removed.scene.revisionId,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true })).scene;
  assert.deepEqual(restored.looks, initial.looks);
  assert.deepEqual(restored.hierarchy.elements.find(isLamp), initial.hierarchy.elements.find(isLamp));
  assert.deepEqual(restored.layouts.landscape.placements.lamp, initial.layouts.landscape.placements.lamp);
  const remote = memoryStore();
  const point = await backupPoint(dir, remote);
  const recovered = mkdtempSync(join(tmpdir(), 'light-recovered-'));
  t.after(() => rmSync(recovered, { recursive: true, force: true }));
  await restorePoint(point, recovered, remote);
  const recoveredDb = openDatabase(join(recovered, 'scenaria.sqlite'));
  try {
    assert.deepEqual(recoveredDb.read(tx => openScene(tx, scope)).scene, restored);
  } finally {
    recoveredDb.close();
  }
});

void test('restores of changed light fields are refused by name with wholeGame on and off', async t => {
  const { db, scope, project, initial } = await seedWholeGameDb(t, withDaylight(syntheticScene(), 1, true));
  const cases: { field: string; change: (scene: BuiltScene) => void }[] = [
    { field: 'reach', change: s => { s.hierarchy.elements.find(isLamp)!.reach++; } },
    { field: 'height', change: s => { s.hierarchy.elements.find(isLamp)!.height++; } },
    { field: 'lit', change: s => {
      const prop = s.hierarchy.elements.find(e => e.kind === 'prop' && e.lit)!;
      if (prop.kind === 'prop') delete prop.lit;
    } },
    { field: 'ground', change: s => { s.layouts.landscape.ground!.top++; } },
    { field: 'ground', change: s => { s.layouts.portrait!.ground!.depth = 0.6; } },
    { field: 'light in look', change: s => { s.looks![0]!.light = { strength: 0 }; } },
    { field: 'direction or rise on sun', change: s => { s.hierarchy.elements.find(isSun)!.sun.direction++; } },
    { field: 'direction or rise on sun', change: s => { s.hierarchy.elements.find(isSun)!.sun.rise++; } },
    { field: 'sun in look', change: s => { s.looks![0]!.sun = { strength: 0 }; } },
    { field: 'lit setting on gate', change: s => {
      const frame = s.hierarchy.elements.find(e => e.kind === 'frame')!;
      frame.lit!.feet['gate-1']!.y--;
    } },
  ];
  db.write(tx => {
    for (const [i, { change }] of cases.entries()) {
      const doc = structuredClone(initial);
      doc.revisionId = 'changed-' + i;
      change(doc);
      tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
        project.sceneId, doc.revisionId, JSON.stringify(BuiltScene.parse(doc)));
    }
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      project.sceneId, 'head', JSON.stringify({ ...initial, revisionId: 'head' }));
  });
  const before = dbState(db, project.projectId, project.sceneId);
  for (const [i, { field }] of cases.entries()) {
    for (const wholeGame of [true, false]) {
      assert.throws(() => db.write(tx => restore(tx, scope, {
        commandId: 'restore-' + i, expectedRevision: 'head', revisionId: 'changed-' + i,
      }, { wholeGame })), new RegExp(field));
      assertUnchanged(db, project.projectId, project.sceneId, before, field);
    }
  }
  assert.throws(() => db.write(tx => restore(tx, scope, {
    commandId: 'restore-matching-off', expectedRevision: 'head', revisionId: initial.revisionId,
  })), /wholeGame is disabled/);
});

void test('new lighting commands persist only in the isolated preview and rebase without losing other edits', async t => {
  const { db, dir, scope, initial } = await seedWholeGameDb(t);
  const preview = { wholeGame: true, sceneLighting: true };
  const placement = { position: { x: 5, y: 8 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 0.6, visible: true };
  const command = { commandId: 'new-lamp', expectedRevision: initial.revisionId, target: 'lamp', edit: {
    type: 'SetSceneLight', lightKind: 'lamp', light: {
      element: { id: 'lamp', kind: 'light', name: 'Lamp', tint: '#ffb254', reach: 100, height: 10 },
      parent: 'host', landscape: placement, portrait: placement,
    },
  } } satisfies EditCommand;
  for (const options of [{ wholeGame: false, sceneLighting: true }, { wholeGame: true }]) {
    assert.throws(() => db.write(tx => editScene(tx, scope, command, undefined, options)), WholeGameDisabled);
  }
  const lit = db.write(tx => editScene(tx, scope, command, undefined, preview)).scene;
  const remove = db.write(tx => editScene(tx, scope, {
    commandId: 'remove-lamp-with-carrier', expectedRevision: lit.revisionId, target: 'lamp',
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: null },
  }, undefined, preview));
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'stale-carrier-move', expectedRevision: lit.revisionId, target: 'host',
    edit: { type: 'MoveElement', position: { x: 12, y: 30 } },
  }, undefined, preview)), RevisionConflict);
  const withLamp = db.write(tx => editScene(tx, scope, {
    ...remove.inverse!, commandId: 'replace-carried-lamp', expectedRevision: remove.scene.revisionId,
  }, undefined, preview)).scene;
  const other = db.write(tx => editScene(tx, scope, {
    commandId: 'move-logo', expectedRevision: withLamp.revisionId, target: 'logo',
    edit: { type: 'MoveElement', position: { x: 10, y: 30 } },
  }, undefined, preview)).scene;
  const ground = db.write(tx => editScene(tx, scope, {
    commandId: 'lower-ground', expectedRevision: withLamp.revisionId, target: 'bg',
    edit: { type: 'SetSceneGround', layout: 'landscape', ground: { top: 18, depth: 0.2 } },
  }, undefined, preview));
  assert.equal(ground.rebased, true);
  assert.deepEqual(ground.scene.layouts.landscape.placements.logo, other.layouts.landscape.placements.logo);
  const carrier = db.write(tx => editScene(tx, scope, {
    commandId: 'move-carrier', expectedRevision: ground.scene.revisionId, target: 'host',
    edit: { type: 'MoveElement', position: { x: 20, y: 30 } },
  }, undefined, preview)).scene;
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    ...command, commandId: 'change-lamp', expectedRevision: ground.scene.revisionId,
  }, undefined, preview)), RevisionConflict);
  const request = { commandId: 'restore-no-light', expectedRevision: carrier.revisionId, revisionId: initial.revisionId };
  assert.throws(() => db.write(tx => restore(tx, scope, request, { wholeGame: false })), /ground|wholeGame/);
  const restored = db.write(tx => restore(tx, scope, request, preview)).scene;
  assert.deepEqual(restored, { ...initial, revisionId: restored.revisionId });
  const remote = memoryStore();
  const point = await backupPoint(dir, remote);
  const recovered = mkdtempSync(join(tmpdir(), 'light-receipts-'));
  t.after(() => rmSync(recovered, { recursive: true, force: true }));
  await restorePoint(point, recovered, remote);
  const copy = openDatabase(join(recovered, 'scenaria.sqlite'));
  try {
    assert.deepEqual(copy.read(tx => openScene(tx, scope)).scene, restored);
  } finally {
    copy.close();
  }
});

void test('a database with lighting disabled refuses deleting a lit prop', async t => {
  const { db, scope, initial } = await seedWholeGameDb(t, withDaylight(syntheticScene(), 1, true));
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'delete-lit', expectedRevision: initial.revisionId, target: 'piece-0',
    edit: { type: 'SetProp', nodes: null },
  }, undefined, { wholeGame: true })), WholeGameDisabled);
});

void test('adding a standalone lamp conflicts with a concurrent sun insertion', async t => {
  const { db, scope, initial } = await seedWholeGameDb(t);
  const options = { wholeGame: true, sceneLighting: true };
  const placement = { position: { x: 5, y: 8 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 0.6, visible: true };
  const common = { index: 0, landscape: placement, portrait: placement };
  db.write(tx => editScene(tx, scope, { target: 'lamp', commandId: 'standalone-lamp', expectedRevision: initial.revisionId,
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: { ...common,
      element: { id: 'lamp', kind: 'light', name: 'Lamp', reach: 100, height: 10, tint: '#ffb254' },
    } },
  }, undefined, options));
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    target: 'sun', commandId: 'concurrent-sun', expectedRevision: initial.revisionId,
    edit: { type: 'SetSceneLight', lightKind: 'sun', light: { ...common,
      element: { id: 'sun', kind: 'light', name: 'Sun', sun: { direction: 20, rise: 45 } },
    } },
  }, undefined, options)), RevisionConflict);
});

void test('tying a lamp to a lit prop persists, conflicts with concurrent prop move, and is refused with lighting off', async t => {
  const { db, scope, initial } = await seedWholeGameDb(t);
  const options = { wholeGame: true, sceneLighting: true };
  const placement = { position: { x: 5, y: 8 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 0.6, visible: true };
  const common = { index: 0, landscape: placement, portrait: placement };
  const added = db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'add-lamp', expectedRevision: initial.revisionId,
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: { ...common,
      element: { id: 'lamp', kind: 'light', name: 'Lamp', reach: 100, height: 10, tint: '#ffb254' },
    } },
  }, undefined, options));
  const lit = db.write(tx => editScene(tx, scope, {
    target: 'host', commandId: 'lit-host', expectedRevision: added.scene.revisionId,
    edit: { type: 'SetLightShadows', pieces: [{ id: 'host', amount: 0.5 }] },
  }, undefined, options));
  const tie = tieSceneLight(lit.scene, 'lamp', 'host');
  assert.equal(tie.ok, true);
  if (!tie.ok) return;

  // Refused when wholeGame / sceneLighting is off.
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'tie-off', expectedRevision: lit.scene.revisionId, edit: tie.edit,
  }, undefined, { wholeGame: false, sceneLighting: false })), WholeGameDisabled);

  // Persists when enabled, and conflicts with a concurrent MoveElement on host.
  const tied = db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'tie-host', expectedRevision: lit.scene.revisionId, edit: tie.edit,
  }, undefined, options));
  const tiedHost = tied.scene.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(tiedHost?.kind === 'prop' && tiedHost.children.includes('lamp') && !tiedHost.lit);
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    target: 'host', commandId: 'concurrent-move', expectedRevision: lit.scene.revisionId,
    edit: { type: 'MoveElement', position: { x: 40, y: 50 } },
  }, undefined, options)), RevisionConflict);
});

void test('non-reparent 6a lamp add, same-parent edit and remove on grouped prop keep 6a projection and recover through backup', async t => {
  const custom = wholeGameFixture();
  const host = custom.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(host?.kind === 'prop');
  const hostArt = custom.hierarchy.elements.find(e => e.id === host.children[0]);
  assert.ok(hostArt?.kind === 'artwork');
  const lanternArt = { ...hostArt, id: 'lantern-art', name: 'Lantern art' };
  const second = { ...host, id: 'lantern-prop', name: 'Lantern prop', children: ['lantern-art'] };
  const group = { kind: 'group' as const, id: 'prop-group', name: 'Prop group', children: ['lantern-prop'] };
  custom.hierarchy.elements.push(lanternArt, second, group);
  custom.hierarchy.roots.push('prop-group');
  const p = { position: { x: 10, y: 12 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, visible: true };
  custom.layouts.landscape.placements['prop-group'] = p;
  custom.layouts.landscape.placements['lantern-prop'] = p;
  custom.layouts.landscape.placements['lantern-art'] = custom.layouts.landscape.placements[hostArt.id]!;
  custom.layouts.portrait!.placements['prop-group'] = p;
  custom.layouts.portrait!.placements['lantern-prop'] = p;
  custom.layouts.portrait!.placements['lantern-art'] = custom.layouts.portrait!.placements[hostArt.id]!;

  const { db, dir, scope, initial } = await seedWholeGameDb(t, custom);
  const options = { wholeGame: true, sceneLighting: true };
  const placement = { position: { x: 5, y: 8 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 0.6, visible: true };
  const lampDef = { id: 'lamp', kind: 'light' as const, name: 'Lamp', reach: 100, height: 10, tint: '#ffb254' };
  const addRes = db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'add-grouped-lamp', expectedRevision: initial.revisionId,
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: {
      element: lampDef, parent: 'lantern-prop', index: 1, landscape: placement, portrait: placement,
    } },
  }, undefined, options));
  const tweakRes = db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'tweak-grouped-lamp', expectedRevision: addRes.scene.revisionId,
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: {
      element: { ...lampDef, reach: 120 }, parent: 'lantern-prop', index: 1, landscape: placement, portrait: placement,
    } },
  }, undefined, options));
  const removeRes = db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'remove-grouped-lamp', expectedRevision: tweakRes.scene.revisionId,
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: null },
  }, undefined, options));

  for (const res of [addRes, tweakRes, removeRes]) {
    const expected = res.inverse?.expected;
    assert.ok(expected?.type === 'SceneParts');
    assert.equal(JSON.stringify(expected).includes('carrier ancestor '), false);
  }

  // Backup and recovery pass validateReplay on all 6a grouped-prop receipts.
  const remote = memoryStore();
  const point = await backupPoint(dir, remote);
  const recovered = mkdtempSync(join(tmpdir(), 'wg-6a-backup-'));
  t.after(() => rmSync(recovered, { recursive: true, force: true }));
  await restorePoint(point, recovered, remote);
  const recoveredDb = openDatabase(join(recovered, 'scenaria.sqlite'));
  try {
    assert.deepEqual(recoveredDb.read(tx => openScene(tx, scope)).scene, removeRes.scene);
  } finally {
    recoveredDb.close();
  }
});

void test('legacy 6a grouped reparent receipt missing carrier ancestor parts recovers through backup', async t => {
  const custom = wholeGameFixture();
  const host = custom.hierarchy.elements.find(e => e.id === 'host');
  assert.ok(host?.kind === 'prop');
  const hostArt = custom.hierarchy.elements.find(e => e.id === host.children[0]);
  assert.ok(hostArt?.kind === 'artwork');
  const lanternArt = { ...hostArt, id: 'lantern-art', name: 'Lantern art' };
  const second = { ...host, id: 'lantern-prop', name: 'Lantern prop', children: ['lantern-art'] };
  const group = { kind: 'group' as const, id: 'prop-group', name: 'Prop group', children: ['lantern-prop'] };
  custom.hierarchy.elements.push(lanternArt, second, group);
  custom.hierarchy.roots.push('prop-group');
  const p = { position: { x: 10, y: 12 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, visible: true };
  custom.layouts.landscape.placements['prop-group'] = p;
  custom.layouts.landscape.placements['lantern-prop'] = p;
  custom.layouts.landscape.placements['lantern-art'] = custom.layouts.landscape.placements[hostArt.id]!;
  custom.layouts.portrait!.placements['prop-group'] = p;
  custom.layouts.portrait!.placements['lantern-prop'] = p;
  custom.layouts.portrait!.placements['lantern-art'] = custom.layouts.portrait!.placements[hostArt.id]!;

  const { db, dir, scope, initial } = await seedWholeGameDb(t, custom);
  const options = { wholeGame: true, sceneLighting: true };
  const placement = { position: { x: 5, y: 8 }, rotation: 0, scaleX: 1, scaleY: 1, opacity: 0.6, visible: true };
  const lampDef = { id: 'lamp', kind: 'light' as const, name: 'Lamp', reach: 100, height: 10, tint: '#ffb254' };
  const added = db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'add-lamp', expectedRevision: initial.revisionId,
    edit: { type: 'SetSceneLight', lightKind: 'lamp', light: {
      element: lampDef, landscape: placement, portrait: placement,
    } },
  }, undefined, options));
  const tie = tieSceneLight(added.scene, 'lamp', 'lantern-prop');
  assert.equal(tie.ok, true);
  if (!tie.ok) return;
  const tied = db.write(tx => editScene(tx, scope, {
    target: 'lamp', commandId: 'tie-grouped', expectedRevision: added.scene.revisionId, edit: tie.edit,
  }, undefined, options));
  const untied = db.write(tx => editScene(tx, scope, {
    ...tied.inverse!, commandId: 'untie-grouped-undo', expectedRevision: tied.scene.revisionId,
  }, undefined, options));
  const retied = db.write(tx => editScene(tx, scope, {
    ...untied.inverse!, commandId: 'retie-grouped-redo', expectedRevision: untied.scene.revisionId,
  }, undefined, options));

  // Simulate historical 6a tie, undo and redo receipts whose request.expected and inverse.expected lack 'carrier ancestor ...'.
  db.write(tx => {
    const stripAncestors = (parts: Record<string, string>) => {
      for (const key of Object.keys(parts)) {
        if (key.startsWith('carrier ancestor ')) delete parts[key];
      }
    };
    for (const cmdId of ['tie-grouped', 'untie-grouped-undo', 'retie-grouped-redo']) {
      const row = z.object({ seq: z.number(), request: z.string(), inverse: z.string() }).parse(
        tx.get('SELECT seq, request, inverse FROM scene_receipts WHERE command=?', cmdId),
      );
      const req = z.object({
        kind: z.literal('manual'),
        actor: z.string(),
        command: z.object({
          target: z.string(),
          commandId: z.string(),
          expectedRevision: z.string(),
          edit: z.unknown(),
          expected: z.object({ type: z.literal('SceneParts'), parts: z.record(z.string(), z.string()) }).optional(),
        }),
      }).parse(JSON.parse(row.request));
      if (req.command.expected) stripAncestors(req.command.expected.parts);
      const inv = z.object({
        target: z.string(),
        edit: z.unknown(),
        expected: z.object({ type: z.literal('SceneParts'), parts: z.record(z.string(), z.string()) }),
      }).parse(JSON.parse(row.inverse));
      stripAncestors(inv.expected.parts);
      tx.run('UPDATE scene_receipts SET request=?, inverse=? WHERE seq=?', JSON.stringify(req), JSON.stringify(inv), row.seq);
    }
  });

  const remote = memoryStore();
  const point = await backupPoint(dir, remote);
  const recovered = mkdtempSync(join(tmpdir(), 'wg-6a-reparent-'));
  t.after(() => rmSync(recovered, { recursive: true, force: true }));
  await restorePoint(point, recovered, remote);
  const recoveredDb = openDatabase(join(recovered, 'scenaria.sqlite'));
  try {
    assert.deepEqual(recoveredDb.read(tx => openScene(tx, scope)).scene, retied.scene);
  } finally {
    recoveredDb.close();
  }

  // Tampering with an unrelated part in request.command.expected must still fail recovery.
  db.write(tx => {
    const row = z.object({ seq: z.number(), request: z.string() }).parse(
      tx.get('SELECT seq, request FROM scene_receipts WHERE command=?', 'untie-grouped-undo'),
    );
    const req = z.object({
      kind: z.literal('manual'),
      actor: z.string(),
      command: z.object({
        target: z.string(),
        commandId: z.string(),
        expectedRevision: z.string(),
        edit: z.unknown(),
        expected: z.object({ type: z.literal('SceneParts'), parts: z.record(z.string(), z.string()) }),
      }),
    }).parse(JSON.parse(row.request));
    req.command.expected.parts['tampered'] = 'bad';
    tx.run('UPDATE scene_receipts SET request=? WHERE seq=?', JSON.stringify(req), row.seq);
  });
  const tamperedRemote = memoryStore();
  const tamperedRecovered = mkdtempSync(join(tmpdir(), 'wg-6a-tamper-'));
  t.after(() => rmSync(tamperedRecovered, { recursive: true, force: true }));
  await assert.rejects(async () => {
    const tamperedPoint = await backupPoint(dir, tamperedRemote);
    await restorePoint(tamperedPoint, tamperedRecovered, tamperedRemote);
  });
});

void test('atomic carrier move persists, undoes, redoes, rejects with lighting off, and recovers through backup', async t => {
  const { db, dir, scope, initial } = await seedWholeGameDb(t, syntheticScene());
  const lamp = initial.hierarchy.elements.find(isLamp)!;
  const saved = {
    element: lamp,
    parent: 'piece-3',
    index: 0,
    landscape: initial.layouts.landscape.placements[lamp.id]!,
    portrait: initial.layouts.portrait!.placements[lamp.id]!,
    ...(initial.looks?.some(l => l.light) && {
      looks: initial.looks.filter(l => l.light).map(l => ({ id: l.id, light: l.light! })),
    }),
  };
  const oldPos = initial.layouts.landscape.placements['piece-3']!.position;
  const nextPos = { x: oldPos.x + 10, y: oldPos.y - 14 };
  const nextHeight = lamp.height + 14;
  const moveEdit: Edit = {
    type: 'SetSceneLight',
    lightKind: 'lamp',
    light: { ...saved, element: { ...lamp, height: nextHeight } },
    carrier: { id: 'piece-3', position: nextPos },
  };
  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'carrier-move-off', expectedRevision: initial.revisionId, target: lamp.id, edit: moveEdit,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: false })), /wholeGame.*light|lighting/);

  const moved = db.write(tx => editScene(tx, scope, {
    commandId: 'carrier-move-on', expectedRevision: initial.revisionId, target: lamp.id, edit: moveEdit,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true }));
  assert.deepEqual(moved.scene.layouts.landscape.placements['piece-3']!.position, nextPos);
  assert.equal(moved.scene.hierarchy.elements.find(isLamp)!.height, nextHeight);

  const undone = db.write(tx => editScene(tx, scope, {
    ...moved.inverse!, commandId: 'carrier-move-undo', expectedRevision: moved.scene.revisionId,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true }));
  assert.deepEqual(undone.scene.layouts.landscape.placements['piece-3']!.position, oldPos);
  assert.equal(undone.scene.hierarchy.elements.find(isLamp)!.height, lamp.height);

  const redone = db.write(tx => editScene(tx, scope, {
    ...undone.inverse!, commandId: 'carrier-move-redo', expectedRevision: undone.scene.revisionId,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true }));
  assert.deepEqual(redone.scene, { ...moved.scene, revisionId: redone.scene.revisionId });

  const remote = memoryStore();
  const point = await backupPoint(dir, remote);
  const recovered = mkdtempSync(join(tmpdir(), 'wg-6c-carrier-'));
  t.after(() => rmSync(recovered, { recursive: true, force: true }));
  await restorePoint(point, recovered, remote);
  const recoveredDb = openDatabase(join(recovered, 'scenaria.sqlite'));
  try {
    assert.deepEqual(recoveredDb.read(tx => openScene(tx, scope)).scene, redone.scene);
  } finally {
    recoveredDb.close();
  }
});

void test('SetSceneNight persists, rebases across concurrent piece move, rejects with lighting off, and recovers through backup', async t => {
  const { db, dir, scope, initial } = await seedWholeGameDb(t);
  const night = { amount: 0.75, tint: '#263666', reels: 0.5 };
  const nightEdit = { type: 'SetSceneNight' as const, night };

  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'night-off', expectedRevision: initial.revisionId, target: 'bg', edit: nightEdit,
  }, { actor: 'artist' }, { wholeGame: false, sceneLighting: true })), WholeGameDisabled);

  assert.throws(() => db.write(tx => editScene(tx, scope, {
    commandId: 'night-no-lighting', expectedRevision: initial.revisionId, target: 'bg', edit: nightEdit,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: false })), /wholeGame.*light|lighting/);

  // Finding 5 regression: replaying an enabled SetSceneNight receipt with lighting disabled must still be refused.
  const enabledNight = db.write(tx => editScene(tx, scope, {
    commandId: 'night-replay-check', expectedRevision: initial.revisionId, target: 'bg', edit: nightEdit,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true }));
  for (const opts of [{ wholeGame: true, sceneLighting: false }, { wholeGame: false, sceneLighting: false }]) {
    assert.throws(() => db.write(tx => editScene(tx, scope, {
      commandId: 'night-replay-check', expectedRevision: initial.revisionId, target: 'bg', edit: nightEdit,
    }, { actor: 'artist' }, opts)), WholeGameDisabled);
  }
  // Reset back to initial so the concurrent move/rebase test below starts from initial.
  db.write(tx => editScene(tx, scope, {
    ...enabledNight.inverse!, commandId: 'night-replay-undo', expectedRevision: enabledNight.scene.revisionId,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true }));
  const afterReset = db.read(tx => openScene(tx, scope)).scene;
  assert.equal(afterReset.state, 'built');
  if (afterReset.state !== 'built') throw new Error('expected built');

  db.write(tx => editScene(tx, scope, {
    commandId: 'move-piece', expectedRevision: afterReset.revisionId, target: 'host',
    edit: { type: 'MoveElement', position: { x: 111, y: 122 } },
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true }));

  const rebased = db.write(tx => editScene(tx, scope, {
    commandId: 'night-rebase', expectedRevision: afterReset.revisionId, target: 'bg', edit: nightEdit,
  }, { actor: 'artist' }, { wholeGame: true, sceneLighting: true }));
  assert.equal(rebased.rebased, true);
  assert.deepEqual(rebased.scene.night, night);
  assert.deepEqual(rebased.scene.layouts.landscape.placements.host!.position, { x: 111, y: 122 });

  const compared = db.read(tx => compareRevision(tx, scope, initial.revisionId, { wholeGame: true, sceneLighting: false }));
  assert.equal(compared.changes, null);
  assert.throws(() => db.write(tx => restore(tx, scope, {
    commandId: 'restore-off', expectedRevision: rebased.scene.revisionId, revisionId: initial.revisionId,
  }, { wholeGame: true, sceneLighting: false })), /night|lighting/i);

  // Restore while enabled succeeds, idempotent replay while enabled succeeds, replay with lighting off is refused.
  const restoreReq = {
    commandId: 'restore-night-on', expectedRevision: rebased.scene.revisionId, revisionId: initial.revisionId,
  };
  const restoredDay = db.write(tx => restore(tx, scope, restoreReq, { wholeGame: true, sceneLighting: true }));
  assert.equal(restoredDay.scene.night, undefined);
  const replayedOn = db.write(tx => restore(tx, scope, restoreReq, { wholeGame: true, sceneLighting: true }));
  assert.equal(replayedOn.scene.revisionId, restoredDay.scene.revisionId);
  assert.throws(() => db.write(tx => restore(tx, scope, restoreReq, { wholeGame: true, sceneLighting: false })), /night|lighting|wholeGame/i);
  assert.throws(() => db.write(tx => restore(tx, scope, restoreReq, { wholeGame: false, sceneLighting: false })), /night|lighting|wholeGame/i);

  // Restore back to Night so backup/recovery below still exercises a stored Night scene.
  const restoredNight = db.write(tx => restore(tx, scope, {
    commandId: 'restore-back-to-night', expectedRevision: restoredDay.scene.revisionId, revisionId: rebased.scene.revisionId,
  }, { wholeGame: true, sceneLighting: true }));
  assert.deepEqual(restoredNight.scene.night, night);

  const remote = memoryStore();
  const point = await backupPoint(dir, remote);
  const recovered = mkdtempSync(join(tmpdir(), 'wg-6d-night-'));
  t.after(() => rmSync(recovered, { recursive: true, force: true }));
  await restorePoint(point, recovered, remote);
  const recoveredDb = openDatabase(join(recovered, 'scenaria.sqlite'));
  try {
    assert.deepEqual(recoveredDb.read(tx => openScene(tx, scope)).scene, restoredNight.scene);
  } finally {
    recoveredDb.close();
  }
});
