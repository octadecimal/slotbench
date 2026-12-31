import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { refuseWholeGameSetting, wholeGameSetting } from '../api/settings.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene, type ApprovedBreakdown, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { editScene } from '../../../libs/scenaria/revisions/index.ts';
import { LAYOUT_STANDARD, suggestPortraitLayout } from '../../../libs/scenaria/scene/index.ts';
import { exportScene } from '../../../libs/scenaria/scene/export.ts';

async function solidPng(width: number, height: number) {
  const raw = new Uint8Array(width * height * 4).fill(180);
  return sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

void test('hosted gate refuses SCENARIA_WHOLE_GAME=1 and defaults to false', () => {
  const prev = process.env.SCENARIA_WHOLE_GAME;
  try {
    delete process.env.SCENARIA_WHOLE_GAME;
    assert.equal(wholeGameSetting(), false);
    assert.doesNotThrow(() => refuseWholeGameSetting());

    process.env.SCENARIA_WHOLE_GAME = '1';
    assert.equal(wholeGameSetting(), true);
    assert.throws(() => refuseWholeGameSetting(), /only supported in the local app/);
  } finally {
    if (prev === undefined) delete process.env.SCENARIA_WHOLE_GAME;
    else process.env.SCENARIA_WHOLE_GAME = prev;
  }
});

void test('save, reload, and export both layouts without editor suggestion/guide flags', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'golem-export-'));
  const dbPath = join(dir, 'db.sqlite');
  const artDir = join(dir, 'art');
  const gameDir = join(dir, 'game');
  mkdirSync(gameDir, { recursive: true });
  execFileSync('git', ['init', gameDir]);
  execFileSync('git', ['-C', gameDir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', gameDir, 'config', 'user.name', 'Test']);
  execFileSync('git', ['-C', gameDir, 'commit', '--allow-empty', '-m', 'init']);
  const db = openDatabase(dbPath);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { requestId: 'req-1', name: 'Golem Export' }).project);
  db.migrate(appMigrations);

  const bgVar: VariantRef = {
    id: 'bg-1', assetId: 'bg', sourceId: 'bg-1',
    crop: { source: { width: 3000, height: 3000 }, region: { x: 0, y: 0, width: 3000, height: 3000 }, output: { width: 3000, height: 3000 } },
    pivot: { x: 1500, y: 1500 },
  };
  const golemVar: VariantRef = {
    id: 'golem-1', assetId: 'golem', sourceId: 'golem-1',
    crop: { source: { width: 464, height: 612 }, region: { x: 0, y: 0, width: 464, height: 612 }, output: { width: 464, height: 612 } },
    pivot: { x: 232, y: 612 },
  };

  const store = artworkStore(db, artDir);
  await store.publish(projectId, {
    variant: bgVar, prompt: 'bg', provider: 'fixture', model: 'test',
    workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: [],
  }, [{ id: 'bg-1', bytes: await solidPng(3000, 3000) }]);
  await store.publish(projectId, {
    variant: golemVar, prompt: 'golem', provider: 'fixture', model: 'test',
    workflow: { id: 'test', version: '1' }, settings: {}, references: [], derivatives: [],
  }, [{ id: 'golem-1', bytes: await solidPng(464, 612) }]);

  const landView = LAYOUT_STANDARD.landscape.view;
  const scene = BuiltScene.parse({
    projectId, sceneId, state: 'built', schemaVersion: 1, revisionId: 'rev-init',
    hierarchy: {
      roots: ['golem', 'reels', 'background'],
      elements: [
        { id: 'background', name: 'Background', kind: 'background', assetId: 'bg', variantId: 'bg-1' },
        { id: 'reels', name: 'Runtime reels', kind: 'reels' },
        { id: 'golem', name: 'Stone golem', kind: 'prop', assetId: 'golem', variantId: 'golem-1', children: ['golem-art'] },
        { id: 'golem-art', name: 'Golem art', kind: 'artwork' },
      ],
    },
    layouts: {
      landscape: {
        size: landView,
        safeArea: { x: 0, y: 0, ...landView },
        placements: {
          background: { position: { x: 1200, y: 675 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          reels: { position: { x: 1040, y: 860 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          golem: { position: { x: 260, y: 1262 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          'golem-art': { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        },
      },
    },
    grid: { columns: 5, rows: 3, opening: { x: 520, y: 530, width: 1040, height: 660 }, symbols: Array<'sun'>(15).fill('sun') },
    variants: [bgVar, golemVar],
  });

  const approval: ApprovedBreakdown = {
    projectId, sceneId, approvalId: 'app-1', planRevision: 1, conceptId: 'bg-1',
    source: scene.layouts.landscape.size,
    grid: { columns: 5, rows: 3, opening: scene.grid.opening, symbols: Array<'sun'>(15).fill('sun') },
    roots: ['background', 'reels'],
    elements: [
      { id: 'background', name: 'Background', kind: 'background', region: { x: 0, y: 0, width: 10, height: 10 } },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
    ],
  };

  db.write(tx => {
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)', sceneId, scene.revisionId, JSON.stringify(scene));
    tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    sceneId, 'init-1', scene.revisionId, ownerId,
    JSON.stringify({ approval, command: { type: 'InitializeScene', commandId: 'init-1', approvalId: 'app-1', planRevision: 1, document: scene }, promptId: 'p1' }),
    JSON.stringify({ commandId: 'init-1', revisionId: scene.revisionId, at: 1, actor: 'director', changes: [], kind: 'prompt', promptId: 'p1' }));
    appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: scene.revisionId }));
  });

  const { layout: portraitLayout } = suggestPortraitLayout(scene);
  const scope = { ownerId, projectId };
  const afterPortrait = db.write(tx => editScene(tx, scope, {
    commandId: 'cmd-port',
    expectedRevision: scene.revisionId,
    target: 'background',
    edit: { type: 'SetPortraitLayout', layout: portraitLayout },
  }, { actor: 'artist' }, { wholeGame: true }));

  const afterMove = db.write(tx => editScene(tx, scope, {
    commandId: 'cmd-move-port',
    expectedRevision: afterPortrait.scene.revisionId,
    target: 'golem',
    edit: { type: 'MoveElement', position: { x: 675, y: 1900 }, layout: 'portrait' },
  }, { actor: 'artist' }, { wholeGame: true }));

  const exported = await exportScene({ db, dbPath, artworkRoot: artDir, scope, gameDir });
  assert.equal(exported.revisionId, afterMove.scene.revisionId);

  const exportedText = readFileSync(join(gameDir, 'scene', 'scene.json'), 'utf8');
  const parsed = BuiltScene.parse(JSON.parse(exportedText));
  assert.ok(parsed.layouts.portrait);
  assert.equal(parsed.layouts.portrait.placements.golem?.position.x, 675);
  assert.equal(parsed.layouts.landscape.placements.golem?.position.x, 260);
  assert.equal(exportedText.includes('suggested'), false);
  assert.equal(exportedText.includes('guides'), false);
});
