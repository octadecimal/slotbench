import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { openApiDatabase, migrateApiDatabase } from '../api/database.ts';
import { Artwork, artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { publishResult, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { editScene, initialize } from '../../../libs/scenaria/revisions/index.ts';
import { exportScene } from '../../../libs/scenaria/scene/export.ts';
import { syntheticImages } from '../../../libs/scenaria/testing/images.ts';
import { approval, scene as makeScene } from '../../../libs/scenaria/testing/scenes.ts';

const execFileAsync = promisify(execFile);

async function gitInit(dir: string) {
  await execFileAsync('git', ['init', dir]);
  await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  await execFileAsync('git', ['-C', dir, 'commit', '--allow-empty', '-m', 'init']);
}

void test('exportScene rejects Night scenes before writing anything with an actionable message', async t => {
  const dir = await fs.mkdtemp(join(os.tmpdir(), 'scenaria-export-night-'));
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
    createProject(tx, ownerId, { name: 'Export Night Test', requestId: 'req-export-night' }).project,
  );
  const scope = { ownerId, projectId };
  const document = { ...makeScene(), projectId, sceneId, revisionId: 'rev-export-night-1' };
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
    await store.publish(projectId, record, files);
  }

  const command = {
    type: 'InitializeScene' as const,
    commandId: 'build-export-night',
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

  const bg = document.hierarchy.elements.find(e => e.kind === 'background')!;
  db.write(tx =>
    editScene(
      tx,
      scope,
      {
        commandId: 'set-night',
        expectedRevision: revisionId,
        target: bg.id,
        edit: { type: 'SetSceneNight', night: { amount: 0.6, tint: '#263666', reels: 0 } },
      },
      { actor: 'artist' },
      { wholeGame: true, sceneLighting: true },
    ),
  );

  const writes: string[] = [];
  await assert.rejects(
    () =>
      exportScene({
        db,
        dbPath,
        artworkRoot,
        scope,
        gameDir,
        onBeforeWrite: target => {
          writes.push(target);
        },
      }),
    error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /night/i);
      assert.match(error.message, /day/i);
      return true;
    },
  );
  assert.deepEqual(writes, [], 'must reject before writing anything');
  const entries = await fs.readdir(gameDir);
  assert.deepEqual(entries, ['.git']);
});
