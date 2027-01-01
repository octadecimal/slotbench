import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import prettier from 'prettier';
import { BuiltScene } from '@slotbench/scene';
import { z } from 'zod';
import { openApiDatabase, migrateApiDatabase } from '../api/database.ts';
import { Artwork, artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { publishResult, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { lookupModelLicense } from '../../../libs/scenaria/provider/licenses.ts';
import { exportScene } from '../../../libs/scenaria/scene/export.ts';
import { syntheticImages } from '../../../libs/scenaria/testing/images.ts';
import { approval, scene as makeScene } from '../../../libs/scenaria/testing/scenes.ts';

const execFileAsync = promisify(execFile);

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function gitInit(dir: string) {
  await execFileAsync('git', ['init', dir]);
  await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  await execFileAsync('git', ['-C', dir, 'commit', '--allow-empty', '-m', 'init']);
}

async function gitCommitAll(dir: string, message = 'commit fixture') {
  await execFileAsync('git', ['-C', dir, 'add', '-A']);
  await execFileAsync('git', ['-C', dir, 'commit', '-m', message]);
}

async function setupFixture(t: test.TestContext, describe?: (record: Artwork) => void) {
  const dir = await fs.mkdtemp(join(os.tmpdir(), 'scenaria-export-'));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artworkRoot = join(dir, 'art');
  const gameDir = join(dir, 'game');
  await fs.mkdir(gameDir, { recursive: true });
  await gitInit(gameDir);

  const db = await openApiDatabase(dbPath);
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await migrateApiDatabase(db);

  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'hash'));
  const { projectId, sceneId } = db.write(tx =>
    createProject(tx, ownerId, { name: 'Export Test', requestId: 'req-export' }).project,
  );
  const scope = { ownerId, projectId };
  const document = { ...makeScene(), projectId, sceneId, revisionId: 'rev-export-1' };
  const plan = { ...approval, projectId, sceneId };
  const store = artworkStore(db, artworkRoot);
  const images = syntheticImages();

  const seen = new Set<string>();
  for (const variant of document.variants) {
    const { id, sourceId, maskId, effects, crop } = variant;
    const files: { id: string; bytes: Buffer }[] = [];
    for (const name of [id, sourceId, maskId, effects?.shadow, effects?.glow]) {
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const size = name === sourceId ? crop.source : crop.output;
      const raw = images.get(name)!;
      const bytes = await sharp(raw, { raw: { ...size, channels: 4 } }).png().toBuffer();
      files.push({ id: name, bytes });
    }
    const record: Artwork = {
      variant,
      prompt: 'garden',
      provider: 'comfyui',
      model: variant.assetId === 'plate' ? 'flux1-dev-fp8.safetensors' : 'qwen_image_layered_fp8mixed.safetensors',
      workflow: { id: 'flux-concept', version: 'v1' },
      settings: {},
      references: [],
      derivatives: [],
    };
    describe?.(record);
    await store.publish(projectId, record, files);
  }

  const command = {
    type: 'InitializeScene' as const,
    commandId: 'build-export',
    approvalId: plan.approvalId,
    planRevision: plan.planRevision,
    document,
  };
  let revisionId = '';
  db.write(tx => {
    const job = submitJob(tx, projectId, 'build', { kind: 'build', approval: plan, references: [] });
    const now = Date.now();
    const claim = claimNext(tx, now);
    assert.equal(claim?.id, job.id);
    settle(tx, claim, { kind: 'advance', progress: 1, checkpoint: null }, {
      canPublish: () => true,
      publish() {
        const { scene } = initialize(tx, scope, plan, command, 'Build');
        revisionId = scene.revisionId;
        publishResult(tx, projectId, job.id, {
          kind: 'build',
          revisionId: scene.revisionId,
          previews: scene.variants.map(v => v.id),
        });
      },
    }, now);
  });

  return { dir, dbPath, artworkRoot, gameDir, db, ownerId, projectId, sceneId, revisionId, document };
}

const TestManifest = z.strictObject({
  images: z.record(z.string(), z.strictObject({ levels: z.array(z.strictObject({ file: z.string() })) })),
  sounds: z.record(z.string(), z.unknown()),
});

const TestGameJson = z.strictObject({
  schemaVersion: z.number(),
  title: z.string(),
  scenes: z.record(z.string(), z.strictObject({ revision: z.string(), plays: z.array(z.string()) })),
});

void test('lookupModelLicense returns known licenses and marks unknown models as not checked', () => {
  const flux = lookupModelLicense('flux1-dev-fp8.safetensors');
  assert.equal(flux.commercialUse, 'no');

  const kontext = lookupModelLicense('flux1-dev-kontext_fp8_scaled.safetensors');
  assert.equal(kontext.commercialUse, 'no');

  const qwen = lookupModelLicense('qwen_image_layered_fp8mixed.safetensors');
  assert.equal(qwen.commercialUse, 'yes');
  assert.equal(qwen.license, 'Apache-2.0');

  const biref = lookupModelLicense('BiRefNet-general');
  assert.equal(biref.commercialUse, 'yes');
  assert.equal(biref.license, 'MIT');

  const unknown = lookupModelLicense('unseen-model-v99');
  assert.equal(unknown.commercialUse, 'not checked');
  assert.equal(unknown.license, 'not checked');
});

void test('exportScene writes deterministic bytes, valid scene and manifest, and leaves DB/artwork untouched', async t => {
  const f = await setupFixture(t);
  const dbBefore = sha256(await fs.readFile(f.dbPath));

  const first = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });

  assert.equal(first.gameJsonUpdated, false);
  assert.equal(first.gameJsonStatus, 'not_found');
  assert.equal(first.revisionId, f.revisionId);
  assert.deepEqual(first.staleImages, []);

  const sceneBytes1 = await fs.readFile(join(f.gameDir, 'scene', 'scene.json'));
  const manifestBytes1 = await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'));
  const parsedScene = BuiltScene.parse(JSON.parse(sceneBytes1.toString('utf8')));
  assert.equal(parsedScene.revisionId, f.revisionId);

  const manifest = TestManifest.parse(JSON.parse(manifestBytes1.toString('utf8')));
  assert.deepEqual(manifest.sounds, {});
  assert.ok(Object.keys(manifest.images).length > 0);
  for (const [id, entry] of Object.entries(manifest.images)) {
    assert.equal(entry.levels.length, 1);
    const file = entry.levels[0]!.file;
    assert.ok(file.startsWith('images/'));
    assert.ok(await fs.stat(join(f.gameDir, 'assets', file)));
    assert.ok(id.length > 0);
  }

  assert.ok(first.provenance.some(p => p.models.includes('flux1-dev-fp8.safetensors') && p.commercialUse === 'no'));
  assert.ok(first.provenance.some(p => p.models.includes('qwen_image_layered_fp8mixed.safetensors') && p.commercialUse === 'yes'));

  // Commit first export before repeating; repeat must leave Git completely clean
  await gitCommitAll(f.gameDir, 'first export');

  const second = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.equal(second.writtenImages.length, 0);
  assert.equal(second.referencedImages.length, first.referencedImages.length);
  const sceneBytes2 = await fs.readFile(join(f.gameDir, 'scene', 'scene.json'));
  const manifestBytes2 = await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'));
  assert.ok(sceneBytes1.equals(sceneBytes2));
  assert.ok(manifestBytes1.equals(manifestBytes2));

  const { stdout: gitStatus } = await execFileAsync('git', ['-C', f.gameDir, 'status', '--porcelain']);
  assert.equal(gitStatus.trim(), '');

  assert.equal(sha256(await fs.readFile(f.dbPath)), dbBefore);
});

void test('exportScene preserves sounds and unrelated entries, lists only unused owned entries, and tracks unreferenced files', async t => {
  const f = await setupFixture(t, record => {
    if (record.variant.assetId === 'left') {
      record.model = 'garden-unknown';
    }
  });

  // Publish an unused owned artwork file that is NOT in the scene
  const staleOwnedBytes = await sharp({
    create: { width: 8, height: 8, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } },
  }).png().toBuffer();
  const staleDigest = sha256(staleOwnedBytes);
  await artworkStore(f.db, f.artworkRoot).publish(f.projectId, {
    variant: {
      id: 'stale-owned',
      assetId: 'stale',
      sourceId: 'stale-owned',
      crop: { source: { width: 8, height: 8 }, region: { x: 0, y: 0, width: 8, height: 8 }, output: { width: 8, height: 8 } },
      pivot: { x: 4, y: 4 },
    },
    prompt: 'stale',
    provider: 'local',
    model: 'none',
    workflow: { id: 'test', version: 'v1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id: 'stale-owned', bytes: staleOwnedBytes }]);

  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.mkdir(join(f.gameDir, 'assets', 'custom'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', `${staleDigest}.png`), staleOwnedBytes);
  await fs.writeFile(join(f.gameDir, 'assets', 'images', 'shared-img.png'), Buffer.from('shared'));
  await fs.writeFile(join(f.gameDir, 'assets', 'custom', 'keep.png'), Buffer.from('custom'));

  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: {
        'stale-owned': { levels: [{ file: `images/${staleDigest}.png` }] },
        'kept-shared': { levels: [{ file: 'images/shared-img.png' }] },
        'unrelated-custom': { levels: [{ file: 'custom/keep.png' }] },
      },
      sounds: {
        'reel-spin': { levels: [{ file: 'sounds/reel-spin.wav' }], seconds: 0.5 },
      },
    }, null, 2),
  );

  await fs.writeFile(
    join(f.gameDir, 'game.json'),
    JSON.stringify({
      schemaVersion: 1,
      title: 'Test Game',
      scenes: {
        [f.sceneId]: { revision: 'old-rev', plays: ['reel-spin'] },
      },
    }, null, 2),
  );
  await gitCommitAll(f.gameDir);

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.equal(res.gameJsonUpdated, true);
  assert.equal(res.gameJsonStatus, 'updated');
  assert.deepEqual(res.staleImages, ['stale-owned']);
  assert.ok(res.provenance.some(p => p.models.includes('garden-unknown') && p.commercialUse === 'not checked'));

  const gameAfter = TestGameJson.parse(JSON.parse(await fs.readFile(join(f.gameDir, 'game.json'), 'utf8')));
  assert.equal(gameAfter.title, 'Test Game');
  assert.equal(gameAfter.scenes[f.sceneId]?.revision, f.revisionId);
  assert.deepEqual(gameAfter.scenes[f.sceneId]?.plays, ['reel-spin']);

  const manifest = TestManifest.parse(JSON.parse(await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'), 'utf8')));
  assert.ok('stale-owned' in manifest.images);
  assert.ok('kept-shared' in manifest.images);
  assert.ok('unrelated-custom' in manifest.images);
  assert.ok('reel-spin' in manifest.sounds);
  assert.ok(await fs.stat(join(f.gameDir, 'assets', 'images', `${staleDigest}.png`)));
});

void test('exportScene refuses non-Git game folder and dirty/untracked/staged targets before writing', async t => {
  const f = await setupFixture(t);
  const nonGitDir = await fs.mkdtemp(join(os.tmpdir(), 'scenaria-nongit-'));
  t.after(() => fs.rm(nonGitDir, { recursive: true, force: true }));

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: nonGitDir,
    }),
    /Git repository/i,
  );
  await assert.rejects(fs.stat(join(nonGitDir, 'scene', 'scene.json')));

  // Untracked game.json is refused
  await fs.writeFile(
    join(f.gameDir, 'game.json'),
    JSON.stringify({ schemaVersion: 1, title: 'T', scenes: { [f.sceneId]: { revision: '1' } } }),
  );
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked/i,
  );
  await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));

  // Staged game.json is refused
  await execFileAsync('git', ['-C', f.gameDir, 'add', 'game.json']);
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked/i,
  );

  // Committed clean game.json succeeds, and then modified unstaged game.json is refused
  await execFileAsync('git', ['-C', f.gameDir, 'commit', '-m', 'add game.json']);
  await fs.writeFile(
    join(f.gameDir, 'game.json'),
    JSON.stringify({ schemaVersion: 1, title: 'Modified', scenes: { [f.sceneId]: { revision: '1' } } }),
  );
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked/i,
  );
});

void test('exportScene stops before modifying gameDir on missing or damaged artwork', async t => {
  const f = await setupFixture(t);
  const sentinel = join(f.gameDir, 'keep.txt');
  await fs.writeFile(sentinel, 'untouched');

  const row = f.db.read(tx => tx.get('SELECT batch, slot FROM artwork_files WHERE project = ? LIMIT 1', f.projectId))!;
  const artFile = join(f.artworkRoot, String(row.batch), String(row.slot));
  await fs.writeFile(artFile, Buffer.from('corrupted'));

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
  );

  await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));
  await assert.rejects(fs.stat(join(f.gameDir, 'assets', 'manifest.json')));
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'untouched');

  await fs.unlink(artFile);
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
  );
  await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));
});

void test('exportScene rejects name collisions, unmanifested files, path traversal, and symlink escapes', async t => {
  const f = await setupFixture(t);

  // 1. Name collision: existing manifest entry with same id pointing elsewhere
  await fs.mkdir(join(f.gameDir, 'assets'), { recursive: true });
  const firstVariantId = f.document.variants[0]!.id;
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: {
        [firstVariantId]: { levels: [{ file: 'custom/elsewhere.png' }] },
      },
      sounds: {},
    }),
  );
  await gitCommitAll(f.gameDir, 'manifest collision');

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /collision|elsewhere/i,
  );
  await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));

  // 2. Content-named file already on disk with different bytes is never overwritten
  const plateStored = await artworkStore(f.db, f.artworkRoot).read(f.projectId, 'plate-1');
  const plateDigest = sha256(plateStored.bytes);
  await fs.writeFile(join(f.gameDir, 'assets', 'manifest.json'), JSON.stringify({ images: {}, sounds: {} }));
  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', `${plateDigest}.png`), Buffer.from('other-bytes'));
  await gitCommitAll(f.gameDir, 'colliding content file');

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /different contents/i,
  );
  await fs.unlink(join(f.gameDir, 'assets', 'images', `${plateDigest}.png`));

  // 3. Path traversal in existing manifest entry
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: {
        evil: { levels: [{ file: '../outside.png' }] },
      },
      sounds: {},
    }),
  );
  await gitCommitAll(f.gameDir, 'traversal');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
  );
  await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));

  // 4. Symlink escape
  await fs.rm(join(f.gameDir, 'assets'), { recursive: true, force: true });
  const outsideDir = join(f.dir, 'outside');
  await fs.mkdir(outsideDir, { recursive: true });
  let symlinkCreated = false;
  try {
    await fs.symlink(outsideDir, join(f.gameDir, 'assets'), 'junction');
    symlinkCreated = true;
  } catch {
    // Symlink creation may require elevation on some Windows setups
  }
  if (symlinkCreated) {
    await assert.rejects(
      exportScene({
        db: f.db,
        artworkRoot: f.artworkRoot,
        scope: { ownerId: f.ownerId, projectId: f.projectId },
        gameDir: f.gameDir,
      }),
      /symlink/i,
    );
    await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));
  }
});

void test('export-scene CLI smoke test writes files and prints provenance table', async t => {
  const f = await setupFixture(t);
  const { stdout } = await execFileAsync(process.execPath, [
    'tools/export-scene.ts',
    '--db', f.dbPath,
    '--artwork', f.artworkRoot,
    '--owner', f.ownerId,
    '--project', f.projectId,
    '--game', f.gameDir,
  ], { cwd: join(import.meta.dirname, '..') });

  assert.match(stdout, new RegExp(f.revisionId));
  assert.match(stdout, /flux1-dev-fp8\.safetensors/);
  assert.match(stdout, /qwen_image_layered_fp8mixed\.safetensors/);
  assert.ok(await fs.stat(join(f.gameDir, 'scene', 'scene.json')));
  assert.ok(await fs.stat(join(f.gameDir, 'assets', 'manifest.json')));
});

void test('provenance walks full lineage including split siblings, settings.fill, nested aux models, and ignores unused recolors', async t => {
  const f = await setupFixture(t);
  const img16 = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
  }).png().toBuffer();
  const img320 = await sharp({
    create: { width: 320, height: 180, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
  }).png().toBuffer();
  const img40 = await sharp({
    create: { width: 40, height: 80, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
  }).png().toBuffer();

  const store = artworkStore(f.db, f.artworkRoot);
  await store.publish(f.projectId, {
    variant: {
      id: 'concept-flux-1',
      assetId: 'concept',
      sourceId: 'concept-flux-1',
      crop: { source: { width: 16, height: 16 }, region: { x: 0, y: 0, width: 16, height: 16 }, output: { width: 16, height: 16 } },
      pivot: { x: 8, y: 8 },
    },
    prompt: 'garden',
    provider: 'comfyui',
    model: 'flux1-dev-fp8.safetensors',
    workflow: { id: 'flux-concept', version: 'v1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id: 'concept-flux-1', bytes: img16 }]);

  await store.publish(f.projectId, {
    variant: {
      id: 'fill-kontext-1',
      assetId: 'split-fill',
      sourceId: 'fill-kontext-1',
      crop: { source: { width: 16, height: 16 }, region: { x: 0, y: 0, width: 16, height: 16 }, output: { width: 16, height: 16 } },
      pivot: { x: 8, y: 8 },
    },
    prompt: 'fill frame',
    provider: 'comfyui',
    model: 'flux1-dev-kontext_fp8_scaled.safetensors',
    workflow: { id: 'flux-frame-fill', version: 'v1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id: 'fill-kontext-1', bytes: img16 }]);

  const leftVariant = f.document.variants.find(v => v.id === 'left-1')!;
  await store.publish(f.projectId, {
    variant: {
      ...leftVariant,
      id: 'left-recolor-unused',
      sourceId: 'left-recolor-unused-src',
    },
    prompt: 'recolor',
    provider: 'local',
    model: 'none',
    workflow: { id: 'recolor', version: 'v1' },
    settings: {},
    references: ['left-1'],
    derivatives: [],
  }, [
    { id: 'left-recolor-unused', bytes: img40 },
    { id: 'left-recolor-unused-src', bytes: img320 },
  ]);

  f.db.write(tx => {
    const plateRow = tx.get('SELECT record FROM artwork_variants WHERE project = ? AND id = ?', f.projectId, 'plate-1')!;
    const plateRec = Artwork.parse(JSON.parse(String(plateRow.record)));
    tx.run('UPDATE artwork_variants SET record = ? WHERE project = ? AND id = ?', JSON.stringify({
      ...plateRec,
      model: 'none',
      workflow: { id: 'concept-layers', version: 'v1' },
      references: ['concept-flux-1'],
      settings: { split: 'split-1', layer: 'background' },
    }), f.projectId, 'plate-1');

    const frameRow = tx.get('SELECT record FROM artwork_variants WHERE project = ? AND id = ?', f.projectId, 'frame-1')!;
    const frameRec = Artwork.parse(JSON.parse(String(frameRow.record)));
    tx.run('UPDATE artwork_variants SET record = ? WHERE project = ? AND id = ?', JSON.stringify({
      ...frameRec,
      model: 'flux1-dev-fp8.safetensors',
      workflow: { id: 'flux-control', version: 'v1' },
      settings: {
        fill: 'fill-kontext-1',
        segmenter: 'BiRefNet-general',
        settings: { controlNet: 'flux1-dev-controlnet-union-pro-2.0.safetensors' },
      },
    }), f.projectId, 'frame-1');
  });

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });

  const plateProv = res.provenance.find(p => p.id === 'plate-1')!;
  assert.equal(plateProv.commercialUse, 'no');
  assert.ok(plateProv.models.includes('flux1-dev-fp8.safetensors'));

  const frameProv = res.provenance.find(p => p.id === 'frame-1')!;
  assert.equal(frameProv.commercialUse, 'no');
  assert.ok(frameProv.models.includes('flux1-dev-kontext_fp8_scaled.safetensors'));
  assert.ok(frameProv.models.includes('flux1-dev-controlnet-union-pro-2.0.safetensors'));
  assert.ok(frameProv.models.includes('BiRefNet-general'));
  assert.ok(frameProv.workflows.includes('flux-frame-fill/v1'));

  const leftProv = res.provenance.find(p => p.id === 'left-1')!;
  assert.ok(!leftProv.workflows.includes('recolor/v1'));
  assert.ok(!leftProv.models.includes('none'));
});

void test('hardlinked target does not corrupt outside file and overlapping artwork/..game dir is refused', async t => {
  const f = await setupFixture(t);
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.artworkRoot,
    }),
    /overlap|artwork/i,
  );

  const trickyDir = join(f.artworkRoot, '..game');
  await fs.mkdir(trickyDir, { recursive: true });
  await gitInit(trickyDir);
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: trickyDir,
    }),
    /overlap|artwork/i,
  );

  const outsideManifest = join(f.dir, 'outside-manifest.json');
  const originalContent = JSON.stringify({ images: {}, sounds: {} });
  await fs.writeFile(outsideManifest, originalContent);
  await fs.mkdir(join(f.gameDir, 'assets'), { recursive: true });
  await fs.link(outsideManifest, join(f.gameDir, 'assets', 'manifest.json'));
  await gitCommitAll(f.gameDir, 'hardlinked manifest');

  await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });

  assert.equal(await fs.readFile(outsideManifest, 'utf8'), originalContent);
});

void test('same id and path with different bytes is rejected', async t => {
  const f = await setupFixture(t);
  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', 'plate-1.png'), Buffer.from('hand-painted'));
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: { 'plate-1': { levels: [{ file: 'images/plate-1.png' }] } },
      sounds: {},
    }),
  );
  await gitCommitAll(f.gameDir);

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /collision|different/i,
  );
});

void test('game.json updates only scoped scenes[key].revision, rejects malformed entry, and reports unresolved key', async t => {
  const f = await setupFixture(t);
  const rawGame = [
    '{',
    '  "schemaVersion": 1,',
    '  "title": "T",',
    '  "text": {',
    '    "en": { "revision": "1", "title": "English" }',
    '  },',
    '  "scenes": {',
    '    "en": { "revision": "1" }',
    '  }',
    '}',
    '',
  ].join('\n');
  await fs.writeFile(join(f.gameDir, 'game.json'), rawGame);
  await gitCommitAll(f.gameDir, 'scoped game.json');

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
    sceneName: 'en',
  });

  assert.equal(res.gameJsonUpdated, true);
  assert.equal(res.gameJsonStatus, 'updated');
  assert.equal(res.sceneName, 'en');
  const parsed = z.strictObject({
    schemaVersion: z.number(),
    title: z.string(),
    text: z.strictObject({ en: z.strictObject({ revision: z.string(), title: z.string() }) }),
    scenes: z.strictObject({ en: z.strictObject({ revision: z.string() }) }),
  }).parse(JSON.parse(await fs.readFile(join(f.gameDir, 'game.json'), 'utf8')));
  assert.equal(parsed.text.en.revision, '1');
  assert.equal(parsed.scenes.en.revision, f.revisionId);

  // Malformed scene entry is rejected
  const malformed = JSON.stringify({
    schemaVersion: 1,
    title: 'T',
    scenes: { en: ['preserve me'] },
  });
  await fs.writeFile(join(f.gameDir, 'game.json'), malformed);
  await gitCommitAll(f.gameDir, 'malformed');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
      sceneName: 'en',
    }),
    /Expected object|scenes/i,
  );

  // Unresolved scene key prints --scene-name guidance
  await fs.writeFile(
    join(f.gameDir, 'game.json'),
    JSON.stringify({ schemaVersion: 1, title: 'Two', scenes: { first: { revision: '1' }, second: { revision: '1' } } }),
  );
  await gitCommitAll(f.gameDir, 'two scenes');
  const { stdout } = await execFileAsync(process.execPath, [
    'tools/export-scene.ts',
    '--db', f.dbPath,
    '--artwork', f.artworkRoot,
    '--owner', f.ownerId,
    '--project', f.projectId,
    '--game', f.gameDir,
  ], { cwd: join(import.meta.dirname, '..') });
  assert.doesNotMatch(stdout, /game\.json not found/);
  assert.match(stdout, /--scene-name/);
});

void test('unused variant in scene.variants is not exported', async t => {
  const f = await setupFixture(t);
  const extraBytes = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
  }).png().toBuffer();
  const unusedVariant = {
    ...f.document.variants[0]!,
    id: 'unused-frame-2',
    assetId: 'frame',
    sourceId: 'unused-frame-2',
    crop: { source: { width: 16, height: 16 }, region: { x: 0, y: 0, width: 16, height: 16 }, output: { width: 16, height: 16 } },
  };
  delete unusedVariant.maskId;
  delete unusedVariant.effects;
  await artworkStore(f.db, f.artworkRoot).publish(f.projectId, {
    variant: unusedVariant,
    prompt: 'unused',
    provider: 'comfyui',
    model: 'flux1-dev-fp8.safetensors',
    workflow: { id: 'flux-concept', version: 'v1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id: 'unused-frame-2', bytes: extraBytes }]);

  const withUnused = { ...f.document, variants: [...f.document.variants, unusedVariant] };
  f.db.write(tx => {
    tx.run('UPDATE scene_revisions SET document = ? WHERE scene = ?', JSON.stringify(withUnused), f.sceneId);
  });

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });

  assert.ok(!res.writtenImages.some(f => f.includes('unused-frame-2')));
  assert.equal(res.referencedImages.length, 6);
});

void test('case-insensitive path collision and directory target are rejected', async t => {
  const f = await setupFixture(t);
  const plateStored = await artworkStore(f.db, f.artworkRoot).read(f.projectId, 'plate-1');
  const plateDigestUpper = sha256(plateStored.bytes).toUpperCase();
  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', `${plateDigestUpper}.png`), Buffer.from('other'));
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: { 'Other-Entry': { levels: [{ file: `images/${plateDigestUpper}.png` }] } },
      sounds: {},
    }),
  );
  await gitCommitAll(f.gameDir, 'case collision');

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /case|collision/i,
  );

  // Directory at target path stops export
  const f2 = await setupFixture(t);
  await fs.mkdir(join(f2.gameDir, 'scene', 'scene.json'), { recursive: true });
  await assert.rejects(
    exportScene({
      db: f2.db,
      artworkRoot: f2.artworkRoot,
      scope: { ownerId: f2.ownerId, projectId: f2.projectId },
      gameDir: f2.gameDir,
    }),
  );
  await assert.rejects(fs.stat(join(f2.gameDir, 'assets', 'manifest.json')));
});

void test('handles __proto__ and constructor image keys safely', async t => {
  const f = await setupFixture(t);
  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', 'proto.png'), Buffer.from('proto'));
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    '{\n  "images": {\n    "__proto__": { "levels": [{ "file": "images/proto.png" }] }\n  },\n  "sounds": {}\n}\n',
  );
  await gitCommitAll(f.gameDir, 'proto manifest');

  const ctorBytes = await sharp({
    create: { width: 16, height: 16, channels: 4, background: { r: 5, g: 6, b: 7, alpha: 1 } },
  }).png().toBuffer();
  await artworkStore(f.db, f.artworkRoot).publish(f.projectId, {
    variant: {
      id: 'constructor',
      assetId: 'frame',
      sourceId: 'constructor',
      crop: { source: { width: 16, height: 16 }, region: { x: 0, y: 0, width: 16, height: 16 }, output: { width: 16, height: 16 } },
      pivot: { x: 8, y: 8 },
    },
    prompt: 'ctor',
    provider: 'comfyui',
    model: 'qwen_image_layered_fp8mixed.safetensors',
    workflow: { id: 'qwen-image-layered', version: 'v1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id: 'constructor', bytes: ctorBytes }]);

  const doc = structuredClone(f.document);
  const frameEl = doc.hierarchy.elements.find(e => e.id === 'frame')!;
  if ('variantId' in frameEl) frameEl.variantId = 'constructor';
  doc.variants = doc.variants.map(v => v.id === 'frame-1'
    ? {
        id: 'constructor',
        assetId: 'frame',
        sourceId: 'constructor',
        crop: { source: { width: 16, height: 16 }, region: { x: 0, y: 0, width: 16, height: 16 }, output: { width: 16, height: 16 } },
        pivot: { x: 8, y: 8 },
      }
    : v);
  f.db.write(tx => {
    tx.run('UPDATE scene_revisions SET document = ? WHERE scene = ?', JSON.stringify(doc), f.sceneId);
  });

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  const ctorStored = await artworkStore(f.db, f.artworkRoot).read(f.projectId, 'constructor');
  assert.ok(res.writtenImages.includes(`images/${sha256(ctorStored.bytes)}.png`));
  const rawManifest = await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'), 'utf8');
  assert.match(rawManifest, /"__proto__"/);
});

void test('write failure stops, names failed file and Git undo, and leaves prior manifest intact', async t => {
  const f = await setupFixture(t);
  await fs.mkdir(join(f.gameDir, 'assets'), { recursive: true });
  const priorManifest = JSON.stringify({ images: {}, sounds: {} });
  await fs.writeFile(join(f.gameDir, 'assets', 'manifest.json'), priorManifest);
  await fs.writeFile(
    join(f.gameDir, 'game.json'),
    JSON.stringify({ schemaVersion: 1, title: 'T', scenes: { [f.sceneId]: { revision: '1' } } }),
  );
  await gitCommitAll(f.gameDir, 'prior');

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
      onBeforeWrite: target => {
        if (target.endsWith('game.json')) {
          throw new Error('Induced write failure');
        }
      },
    }),
    /game\.json.*already written.*Git/i,
  );
  assert.equal(await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'), 'utf8'), priorManifest);

  // Directory creation failure also reports written paths and Git undo
  await gitCommitAll(f.gameDir, 'clean after partial');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
      onBeforeWrite: target => {
        if (target.endsWith(`${join('game', 'scene')}`)) {
          throw new Error('EACCES mkdir');
        }
      },
    }),
    /scene.*already written.*Git/i,
  );
});

void test('CLI opens database read-only and does not create missing DB', async t => {
  const dir = await fs.mkdtemp(join(os.tmpdir(), 'scenaria-cli-ro-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const missingDb = join(dir, 'missing.sqlite');
  await assert.rejects(
    execFileAsync(process.execPath, [
      'tools/export-scene.ts',
      '--db', missingDb,
      '--artwork', dir,
      '--owner', 'o',
      '--project', 'p',
      '--game', dir,
    ], { cwd: join(import.meta.dirname, '..') }),
  );
  await assert.rejects(fs.stat(missingDb));
});

void test('exports whole-game.json fixture with portrait rowScale, looks, symbols, and animations', async t => {
  const dir = await fs.mkdtemp(join(os.tmpdir(), 'scenaria-wg-'));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artworkRoot = join(dir, 'art');
  const gameDir = join(dir, 'game');
  await fs.mkdir(gameDir, { recursive: true });
  await gitInit(gameDir);

  const db = await openApiDatabase(dbPath);
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await migrateApiDatabase(db);

  const fixtureDir = join(import.meta.dirname, '..', '..', '..', 'libs', 'shared', 'scene', 'fixtures');
  const wgDoc = BuiltScene.parse(JSON.parse(await fs.readFile(join(fixtureDir, 'whole-game.json'), 'utf8')));
  wgDoc.layouts.portrait!.rowScale = 1.25;
  const wgImages = z.record(z.string(), z.string()).parse(
    JSON.parse(await fs.readFile(join(fixtureDir, 'whole-game-images.json'), 'utf8')),
  );

  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'hash'));
  const { projectId, sceneId } = db.write(tx =>
    createProject(tx, ownerId, { name: 'Whole Game', requestId: 'req-wg' }).project,
  );
  const store = artworkStore(db, artworkRoot);
  const doc = { ...wgDoc, projectId, sceneId };
  const publishedFiles = new Set<string>();
  for (const variant of doc.variants) {
    const files: { id: string; bytes: Buffer }[] = [];
    for (const id of [variant.id, variant.sourceId, variant.maskId, variant.effects?.shadow, variant.effects?.glow]) {
      if (!id || publishedFiles.has(id)) continue;
      publishedFiles.add(id);
      const rel = wgImages[id] ?? wgImages[variant.id];
      assert.ok(rel, `Missing fixture image mapping for ${id}`);
      files.push({ id, bytes: await fs.readFile(join(fixtureDir, rel)) });
    }
    await store.publish(projectId, {
      variant,
      prompt: 'whole-game',
      provider: 'comfyui',
      model: 'qwen_image_layered_fp8mixed.safetensors',
      workflow: { id: 'qwen-image-layered', version: 'v1' },
      settings: {},
      references: [],
      derivatives: [],
    }, files);
  }
  if (doc.grid.maskId && !publishedFiles.has(doc.grid.maskId)) {
    const maskRel = wgImages[doc.grid.maskId]!;
    await store.publish(projectId, {
      variant: {
        id: doc.grid.maskId,
        assetId: 'reel-mask',
        sourceId: doc.grid.maskId,
        crop: { source: doc.layouts.landscape.size, region: { x: 0, y: 0, ...doc.layouts.landscape.size }, output: doc.layouts.landscape.size },
        pivot: { x: 0, y: 0 },
      },
      prompt: 'mask',
      provider: 'local',
      model: 'none',
      workflow: { id: 'reel-mask', version: 'v1' },
      settings: {},
      references: [],
      derivatives: [],
    }, [{ id: doc.grid.maskId, bytes: await fs.readFile(join(fixtureDir, maskRel)) }]);
  }

  db.write(tx => {
    tx.run('INSERT INTO scene_revisions(seq, scene, id, document) VALUES(1, ?, ?, ?)',
      sceneId, doc.revisionId, JSON.stringify(doc));
  });

  const res = await exportScene({
    db,
    artworkRoot,
    scope: { ownerId, projectId },
    gameDir,
  });
  assert.equal(res.writtenImages.length, Object.keys(wgImages).length);
  const exported = BuiltScene.parse(JSON.parse(await fs.readFile(join(gameDir, 'scene', 'scene.json'), 'utf8')));
  assert.equal(exported.looks?.length, doc.looks?.length);
  assert.equal(exported.symbols?.length, doc.symbols?.length);
  assert.deepEqual(exported.layouts.portrait, doc.layouts.portrait);
});

void test('Rule 1: updates existing ID when current file inside game folder matches stored project artwork under any ID', async t => {
  const f = await setupFixture(t);
  const leftStored = await artworkStore(f.db, f.artworkRoot).read(f.projectId, 'left-1');
  await fs.mkdir(join(f.gameDir, 'assets', 'legacy'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'legacy', 'old-left.png'), leftStored.bytes);
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: { 'plate-1': { levels: [{ file: 'legacy/old-left.png' }] } },
      sounds: {},
    }),
  );
  await gitCommitAll(f.gameDir, 'prior owned file under different ID');

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.ok(res.unreferencedFiles.includes('legacy/old-left.png'));
});

void test('Rule 2: does not list file as unused if another retained live entry shares its bytes', async t => {
  const f = await setupFixture(t);
  const plateStored = await artworkStore(f.db, f.artworkRoot).read(f.projectId, 'plate-1');
  const plateDigest = sha256(plateStored.bytes);
  // Publish an unused owned ID that has the exact same bytes as plate-1
  await artworkStore(f.db, f.artworkRoot).publish(f.projectId, {
    variant: {
      id: 'shared-bytes-old',
      assetId: 'old',
      sourceId: 'shared-bytes-old',
      crop: { source: { width: 320, height: 180 }, region: { x: 0, y: 0, width: 320, height: 180 }, output: { width: 320, height: 180 } },
      pivot: { x: 160, y: 90 },
    },
    prompt: 'shared',
    provider: 'local',
    model: 'none',
    workflow: { id: 'test', version: 'v1' },
    settings: {},
    references: [],
    derivatives: [],
  }, [{ id: 'shared-bytes-old', bytes: plateStored.bytes }]);

  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', `${plateDigest}.png`), plateStored.bytes);
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: { 'shared-bytes-old': { levels: [{ file: `images/${plateDigest}.png` }] } },
      sounds: {},
    }),
  );
  await gitCommitAll(f.gameDir, 'shared bytes');

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.ok(res.staleImages.includes('shared-bytes-old'));
  assert.ok(!res.unreferencedFiles.includes(`images/${plateDigest}.png`));
});

void test('Rule 3: refuses uncommitted identical picture in Git game folder', async t => {
  const f = await setupFixture(t);
  const plateStored = await artworkStore(f.db, f.artworkRoot).read(f.projectId, 'plate-1');
  const plateDigest = sha256(plateStored.bytes);
  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', `${plateDigest}.png`), plateStored.bytes);

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked/i,
  );
});

void test('Review4 Finding 1: refuses ignored destinations and staged-deleted destinations', async t => {
  const f = await setupFixture(t);
  await fs.writeFile(join(f.gameDir, '.gitignore'), 'assets/images/\nscene/\n');
  await gitCommitAll(f.gameDir, 'gitignore');

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /ignored by Git/i,
  );

  // Staged deletion of scene/scene.json is refused even when absent from working tree
  await fs.unlink(join(f.gameDir, '.gitignore'));
  await fs.mkdir(join(f.gameDir, 'scene'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'scene', 'scene.json'), '{}');
  await gitCommitAll(f.gameDir, 'add scene');
  await execFileAsync('git', ['-C', f.gameDir, 'rm', 'scene/scene.json']);

  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked|staged Git changes/i,
  );
});

void test('Review4 Finding 2 & 3: no sole-key fallback in game.json and CLI rejects db inside artworkRoot', async t => {
  const f = await setupFixture(t);
  const rawGame = JSON.stringify({
    schemaVersion: 1,
    title: 'Other',
    scenes: { other: { revision: 'keep-this' } },
  });
  await fs.writeFile(join(f.gameDir, 'game.json'), rawGame);
  await gitCommitAll(f.gameDir, 'other scene');

  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.equal(res.gameJsonUpdated, false);
  assert.equal(res.gameJsonStatus, 'unresolved_key');
  assert.equal(await fs.readFile(join(f.gameDir, 'game.json'), 'utf8'), rawGame);

  // CLI rejects db inside artworkRoot before opening SQLite (no -wal/-shm created)
  const dbInArt = join(f.artworkRoot, 'inside.sqlite');
  await assert.rejects(
    execFileAsync(process.execPath, [
      'tools/export-scene.ts',
      '--db', dbInArt,
      '--artwork', f.artworkRoot,
      '--owner', f.ownerId,
      '--project', f.projectId,
      '--game', f.gameDir,
    ], { cwd: join(import.meta.dirname, '..') }),
    /overlaps/i,
  );
  await assert.rejects(fs.stat(`${dbInArt}-wal`));
});

void test('Review4 Finding 5 & 6: rejects malformed sibling/UTF-8/__proto__ sound and formats with prettier', async t => {
  const f = await setupFixture(t);
  await fs.mkdir(join(f.gameDir, 'assets'), { recursive: true });
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: { 'very-long-unrelated-image-identifier-for-prettier': { levels: [{ file: 'images/long.png' }] } },
      sounds: { 'reel-spin': { levels: [{ file: 'sounds/reel-spin.wav' }], seconds: 0.5 } },
    }),
  );
  await fs.writeFile(
    join(f.gameDir, 'game.json'),
    JSON.stringify({
      schemaVersion: 1,
      title: 'T',
      scenes: { [f.sceneId]: { revision: '1', plays: ['reel-spin'] } },
    }),
  );
  await gitCommitAll(f.gameDir, 'sounds and long key');

  await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });

  const sceneText = await fs.readFile(join(f.gameDir, 'scene', 'scene.json'), 'utf8');
  const manifestText = await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'), 'utf8');
  assert.equal(await prettier.check(sceneText, { parser: 'json', endOfLine: 'auto' }), true);
  assert.equal(await prettier.check(manifestText, { parser: 'json', endOfLine: 'auto' }), true);

  // Invalid UTF-8 in game.json is rejected
  await fs.writeFile(join(f.gameDir, 'game.json'), Buffer.from([0x7b, 0xff, 0x7d]));
  await gitCommitAll(f.gameDir, 'bad utf8');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
  );

  // __proto__ sound in manifest.json is rejected
  await fs.writeFile(join(f.gameDir, 'game.json'), JSON.stringify({
    schemaVersion: 1,
    title: 'T',
    scenes: { [f.sceneId]: { revision: '1' } },
  }));
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    '{"images":{},"sounds":{"__proto__":{"levels":[{"file":"sounds/a.wav"}],"seconds":1}}}',
  );
  await gitCommitAll(f.gameDir, 'proto sound');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /__proto__/i,
  );
});

void test('Review5 Critical: core.ignorecase=true refuses mixed-case untracked, modified, and staged-deleted destinations', async t => {
  const f = await setupFixture(t);
  await execFileAsync('git', ['-C', f.gameDir, 'config', 'core.ignorecase', 'true']);

  // 1. Untracked Game.json (only when the underlying filesystem is case-insensitive)
  await fs.writeFile(
    join(f.gameDir, 'Game.json'),
    JSON.stringify({ schemaVersion: 1, title: 'T', scenes: { [f.sceneId]: { revision: '1' } } }),
  );
  const caseInsensitiveFs = await fs.stat(join(f.gameDir, 'game.json')).then(() => true, () => false);
  if (caseInsensitiveFs) {
    await assert.rejects(
      exportScene({
        db: f.db,
        artworkRoot: f.artworkRoot,
        scope: { ownerId: f.ownerId, projectId: f.projectId },
        gameDir: f.gameDir,
      }),
      /dirty, staged, or untracked/i,
    );
  }
  await fs.unlink(join(f.gameDir, 'Game.json'));

  // 2. Untracked Scene/scene.json
  await fs.mkdir(join(f.gameDir, 'Scene'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'Scene', 'scene.json'), '{"hand":true}');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked/i,
  );

  // 3. Modified tracked Scene/scene.json
  await gitCommitAll(f.gameDir, 'add Scene/scene.json');
  await fs.writeFile(join(f.gameDir, 'Scene', 'scene.json'), '{"modified":true}');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked/i,
  );

  // 4. Staged deletion of Scene/scene.json
  await execFileAsync('git', ['-C', f.gameDir, 'checkout', '--', 'Scene/scene.json']);
  await execFileAsync('git', ['-C', f.gameDir, 'rm', 'Scene/scene.json']);
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /dirty, staged, or untracked|staged Git changes/i,
  );
});

void test('Review5 Planner decision: checks schemaVersion, scenes object, and chosen revision while preserving other fields', async t => {
  const f = await setupFixture(t);

  // 1. schemaVersion: 0 is refused before writing
  await fs.writeFile(join(f.gameDir, 'game.json'), JSON.stringify({
    schemaVersion: 0,
    scenes: { [f.sceneId]: { revision: '1' } },
  }));
  await gitCommitAll(f.gameDir, 'bad schemaVersion');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /schemaVersion/i,
  );
  await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));

  // 2. scenes as array is refused before writing
  await fs.writeFile(join(f.gameDir, 'game.json'), JSON.stringify({
    schemaVersion: 1,
    scenes: [],
  }));
  await gitCommitAll(f.gameDir, 'scenes array');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
    /scenes object/i,
  );

  // 3. numeric revision is refused before writing
  await fs.writeFile(join(f.gameDir, 'game.json'), JSON.stringify({
    schemaVersion: 1,
    scenes: { [f.sceneId]: { revision: 123 } },
  }));
  await gitCommitAll(f.gameDir, 'numeric revision');
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
    }),
  );

  // 4. title: 77 and stage: 42 are accepted and preserved byte-for-byte except revision
  const rawWeird = `{\n  "schemaVersion": 1,\n  "title": 77,\n  "stage": 42,\n  "scenes": {\n    "${f.sceneId}": { "revision": "1" }\n  }\n}\n`;
  await fs.writeFile(join(f.gameDir, 'game.json'), rawWeird);
  await gitCommitAll(f.gameDir, 'weird title and stage');
  const res = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.equal(res.gameJsonUpdated, true);
  assert.equal(
    await fs.readFile(join(f.gameDir, 'game.json'), 'utf8'),
    rawWeird.replace('"revision": "1"', `"revision": "${f.revisionId}"`),
  );

  // 5. Preserves UTF-8 BOM and unrelated __proto__ sibling in game.json
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const bomText = `{"schemaVersion":1,"scenes":{"__proto__":null,"${f.sceneId}":{"revision":"1"}}}`;
  await fs.writeFile(join(f.gameDir, 'game.json'), Buffer.concat([bom, Buffer.from(bomText, 'utf8')]));
  await gitCommitAll(f.gameDir, 'bom and proto sibling');
  const bomRes = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.equal(bomRes.gameJsonUpdated, true);
  const afterBomBytes = await fs.readFile(join(f.gameDir, 'game.json'));
  assert.ok(afterBomBytes.subarray(0, 3).equals(bom));
  assert.equal(
    afterBomBytes.subarray(3).toString('utf8'),
    bomText.replace('"revision":"1"', `"revision":"${f.revisionId}"`),
  );
});
