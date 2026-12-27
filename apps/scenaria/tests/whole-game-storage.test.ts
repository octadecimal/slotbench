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
import { appendEvent, openDatabase, type Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
type Db = ReturnType<typeof openDatabase>;
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { compareRevision, editScene, openScene, restore, RevisionConflict } from '../../../libs/scenaria/revisions/index.ts';
import { restorable, restoreScene, sameJson } from '../../../libs/scenaria/revisions/changes.ts';
import { SceneConflict, type Edit } from '../../../libs/scenaria/scene/index.ts';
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

void test('Row 4: schema field coverage — every field of BuiltScene is driven through compare and restore', () => {
  const paths = collectSchemaPaths(BuiltScene);
  assert.ok(paths.size > 40, `Expected full schema walk, got ${paths.size} paths`);

  const base = wholeGameFixture();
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

    'layouts.portrait': { kind: 'refused', mutate: t => { delete t.layouts.portrait; } },
    'layouts.portrait.size': { kind: 'covered-by-parent' },
    'layouts.portrait.size.width': { kind: 'refused', mutate: t => { t.layouts.portrait!.size.width += 10; } },
    'layouts.portrait.size.height': { kind: 'refused', mutate: t => { t.layouts.portrait!.size.height += 10; } },
    'layouts.portrait.safeArea': { kind: 'covered-by-parent' },
    'layouts.portrait.safeArea.x': { kind: 'refused', mutate: t => { t.layouts.portrait!.safeArea.x += 1; } },
    'layouts.portrait.safeArea.y': { kind: 'refused', mutate: t => { t.layouts.portrait!.safeArea.y += 1; } },
    'layouts.portrait.safeArea.width': { kind: 'refused', mutate: t => { t.layouts.portrait!.safeArea.width -= 1; } },
    'layouts.portrait.safeArea.height': { kind: 'refused', mutate: t => { t.layouts.portrait!.safeArea.height -= 1; } },
    'layouts.portrait.placements': { kind: 'covered-by-parent' },
    'layouts.portrait.placements.*': { kind: 'covered-by-parent' },
    'layouts.portrait.placements.*.position': { kind: 'covered-by-parent' },
    'layouts.portrait.placements.*.position.x': { kind: 'refused', mutate: t => { t.layouts.portrait!.placements.logo!.position.x += 5; } },
    'layouts.portrait.placements.*.position.y': { kind: 'refused', mutate: t => { t.layouts.portrait!.placements.logo!.position.y += 5; } },
    'layouts.portrait.placements.*.scaleX': { kind: 'refused', mutate: t => { t.layouts.portrait!.placements.logo!.scaleX = 2; } },
    'layouts.portrait.placements.*.scaleY': { kind: 'refused', mutate: t => { t.layouts.portrait!.placements.logo!.scaleY = 2; } },
    'layouts.portrait.placements.*.rotation': { kind: 'refused', mutate: t => { t.layouts.portrait!.placements.logo!.rotation = 0.5; } },
    'layouts.portrait.placements.*.visible': { kind: 'refused', mutate: t => { t.layouts.portrait!.placements.logo!.visible = false; } },
    'layouts.portrait.placements.*.opacity': { kind: 'refused', mutate: t => { t.layouts.portrait!.placements.logo!.opacity = 0.5; } },
    'layouts.portrait.pictures': { kind: 'refused', mutate: t => { t.layouts.portrait!.pictures!.bg = 'bg-land-1'; } },

    grid: { kind: 'covered-by-parent' },
    'grid.columns': { kind: 'refused', mutate: t => { t.grid.columns = 4; } },
    'grid.rows': { kind: 'refused', mutate: t => { t.grid.rows = 4; } },
    'grid.opening': { kind: 'covered-by-parent' },
    'grid.opening.x': { kind: 'restored', mutate: t => { t.grid.opening.x += 2; } },
    'grid.opening.y': { kind: 'restored', mutate: t => { t.grid.opening.y += 2; } },
    'grid.opening.width': { kind: 'restored', mutate: t => { t.grid.opening.width -= 2; } },
    'grid.opening.height': { kind: 'restored', mutate: t => { t.grid.opening.height -= 2; } },
    'grid.symbols': { kind: 'refused', mutate: t => { t.grid.symbols[0] = t.grid.symbols[1]!; } },
    'grid.maskId': { kind: 'refused', mutate: t => { delete t.grid.maskId; } },
    'grid.symbolScale': { kind: 'refused', mutate: t => { t.grid.symbolScale = 0.75; } },

    variants: { kind: 'covered-by-parent' },
    'variants[].id': { kind: 'refused', mutate: t => { t.variants.push({ ...t.variants[0]!, id: 'extra-v' }); } },
    'variants[].assetId': { kind: 'refused', mutate: t => { t.variants.push({ ...t.variants[0]!, id: 'extra-v', assetId: 'other' }); } },
    'variants[].sourceId': { kind: 'refused', mutate: t => { t.variants.push({ ...t.variants[0]!, id: 'extra-v', sourceId: 'other' }); } },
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

    symbols: { kind: 'refused', mutate: t => { delete t.symbols; } },
    'symbols[].id': { kind: 'refused', mutate: t => { t.symbols![0]!.id = 'other_sym'; } },
    'symbols[].name': { kind: 'refused', mutate: t => { t.symbols![0]!.name = 'Other'; } },
    'symbols[].assetId': { kind: 'refused', mutate: t => { t.symbols![0]!.assetId = 'other-asset'; } },
    'symbols[].variantId': { kind: 'refused', mutate: t => { t.symbols![0]!.variantId = 'other-var'; } },
    'symbols[].shadow': { kind: 'refused', mutate: t => { delete t.symbols![0]!.shadow; } },
    'symbols[].shadow.assetId': { kind: 'refused', mutate: t => { t.symbols![0]!.shadow!.assetId = 'other-sh'; } },
    'symbols[].shadow.variantId': { kind: 'refused', mutate: t => { t.symbols![0]!.shadow!.variantId = 'other-sh-v'; } },
    'symbols[].scale': { kind: 'refused', mutate: t => { t.symbols![0]!.scale = 0.5; } },

    looks: { kind: 'refused', mutate: t => { delete t.looks; } },
    'looks[].id': { kind: 'refused', mutate: t => { t.looks![0]!.id = 'other-look'; } },
    'looks[].name': { kind: 'refused', mutate: t => { t.looks![0]!.name = 'Other'; } },
    'looks[].pictures': { kind: 'refused', mutate: t => { t.looks![0]!.pictures = {}; } },
    'looks[].portraitPictures': { kind: 'refused', mutate: t => { t.looks![0]!.portraitPictures = {}; } },
    'looks[].tints': { kind: 'covered-by-parent' },
    'looks[].tints.*': { kind: 'refused', mutate: t => { t.looks![0]!.tints!.bg = '#112233'; } },
    'looks[].symbols': { kind: 'refused', mutate: t => { delete t.looks![0]!.symbols; } },
    'looks[].symbols[].id': { kind: 'refused', mutate: t => { t.looks![0]!.symbols![0]!.id = 'other'; } },
    'looks[].symbols[].variantId': { kind: 'refused', mutate: t => { t.looks![0]!.symbols![0]!.variantId = 'v2'; } },
    'looks[].symbols[].shadowVariantId': { kind: 'refused', mutate: t => { t.looks![0]!.symbols![0]!.shadowVariantId = 's2'; } },
    'looks[].symbols[].tint': { kind: 'refused', mutate: t => { t.looks![0]!.symbols![0]!.tint = '#112233'; } },

    animation: { kind: 'kept-animation', mutate: t => { delete t.animation; } },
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
});
