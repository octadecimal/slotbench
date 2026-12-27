import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { BuiltScene } from '@slotbench/scene';
import { z } from 'zod';
import { openApiDatabase, migrateApiDatabase } from '../api/database.ts';
import { artworkStore, type Artwork } from '../../../libs/scenaria/artwork/index.ts';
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

async function setupFixture(t: test.TestContext, describe?: (record: Artwork) => void) {
  const dir = await fs.mkdtemp(join(os.tmpdir(), 'scenaria-export-'));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artworkRoot = join(dir, 'art');
  const gameDir = join(dir, 'game');
  await fs.mkdir(gameDir, { recursive: true });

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

  // Provenance report includes models, workflows, and commercial-use status
  assert.ok(first.provenance.some(p => p.model === 'flux1-dev-fp8.safetensors' && p.commercialUse === 'no'));
  assert.ok(first.provenance.some(p => p.model === 'qwen_image_layered_fp8mixed.safetensors' && p.commercialUse === 'yes'));

  // Copying twice produces identical bytes
  await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  const sceneBytes2 = await fs.readFile(join(f.gameDir, 'scene', 'scene.json'));
  const manifestBytes2 = await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'));
  assert.ok(sceneBytes1.equals(sceneBytes2));
  assert.ok(manifestBytes1.equals(manifestBytes2));

  // DB was not mutated
  assert.equal(sha256(await fs.readFile(f.dbPath)), dbBefore);
});

void test('exportScene preserves sounds and unrelated entries, updates game.json, and removes stale owned files only when asked', async t => {
  const f = await setupFixture(t, record => {
    if (record.variant.assetId === 'left') {
      record.model = 'garden-unknown';
    }
  });

  await fs.mkdir(join(f.gameDir, 'assets', 'images'), { recursive: true });
  await fs.mkdir(join(f.gameDir, 'assets', 'custom'), { recursive: true });
  await fs.writeFile(join(f.gameDir, 'assets', 'images', 'stale-owned.png'), Buffer.from('stale'));
  await fs.writeFile(join(f.gameDir, 'assets', 'images', 'shared-img.png'), Buffer.from('shared'));
  await fs.writeFile(join(f.gameDir, 'assets', 'custom', 'keep.png'), Buffer.from('custom'));

  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: {
        'stale-owned': { levels: [{ file: 'images/stale-owned.png' }] },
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

  // First export without removeStale keeps all existing entries and lists stale ones
  const res1 = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
  });
  assert.equal(res1.gameJsonUpdated, true);
  assert.ok(res1.staleImages.includes('stale-owned'));
  assert.deepEqual(res1.removedStaleImages, []);
  assert.ok(res1.provenance.some(p => p.model === 'garden-unknown' && p.commercialUse === 'not checked'));

  const gameAfter = TestGameJson.parse(JSON.parse(await fs.readFile(join(f.gameDir, 'game.json'), 'utf8')));
  assert.equal(gameAfter.title, 'Test Game');
  assert.equal(gameAfter.scenes[f.sceneId]?.revision, f.revisionId);
  assert.deepEqual(gameAfter.scenes[f.sceneId]?.plays, ['reel-spin']);

  const manifest1 = TestManifest.parse(JSON.parse(await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'), 'utf8')));
  assert.ok('stale-owned' in manifest1.images);
  assert.ok('unrelated-custom' in manifest1.images);
  assert.ok('reel-spin' in manifest1.sounds);
  assert.ok(await fs.stat(join(f.gameDir, 'assets', 'images', 'stale-owned.png')));

  // Second export with removeStale: true removes only owned stale images under images/
  const res2 = await exportScene({
    db: f.db,
    artworkRoot: f.artworkRoot,
    scope: { ownerId: f.ownerId, projectId: f.projectId },
    gameDir: f.gameDir,
    removeStale: true,
  });
  assert.ok(res2.removedStaleImages.includes('stale-owned'));
  assert.ok(!res2.removedStaleImages.includes('unrelated-custom'));

  const manifest2 = TestManifest.parse(JSON.parse(await fs.readFile(join(f.gameDir, 'assets', 'manifest.json'), 'utf8')));
  assert.ok(!('stale-owned' in manifest2.images));
  assert.ok('unrelated-custom' in manifest2.images);
  assert.ok('reel-spin' in manifest2.sounds);
  await assert.rejects(fs.stat(join(f.gameDir, 'assets', 'images', 'stale-owned.png')));
  assert.ok(await fs.stat(join(f.gameDir, 'assets', 'custom', 'keep.png')));
});

void test('exportScene stops before modifying gameDir on missing or damaged artwork', async t => {
  const f = await setupFixture(t);
  const sentinel = join(f.gameDir, 'keep.txt');
  await fs.writeFile(sentinel, 'untouched');

  // Corrupt one artwork file on disk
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

  // Missing artwork file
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

void test('exportScene rejects name collisions, path traversal, and symlink escapes before modifying gameDir', async t => {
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

  // 2. Path traversal in existing manifest entry
  await fs.writeFile(
    join(f.gameDir, 'assets', 'manifest.json'),
    JSON.stringify({
      images: {
        evil: { levels: [{ file: '../outside.png' }] },
      },
      sounds: {},
    }),
  );
  await assert.rejects(
    exportScene({
      db: f.db,
      artworkRoot: f.artworkRoot,
      scope: { ownerId: f.ownerId, projectId: f.projectId },
      gameDir: f.gameDir,
      removeStale: true,
    }),
  );
  await assert.rejects(fs.stat(join(f.gameDir, 'scene', 'scene.json')));

  // 3. Symlink escape (when OS permits symlinks; skip symlink subcheck if EPERM on Windows)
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
