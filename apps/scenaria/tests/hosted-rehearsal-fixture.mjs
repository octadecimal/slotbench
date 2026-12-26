import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import { backupPoint, restorePoint } from '../dist/node/apps/scenaria/hosted/recovery.js';
import { runTurn } from '../worker/runner.ts';
import { publishResult } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { enqueue, getJob } from '../../../libs/scenaria/queue/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { syntheticImages } from '../../../libs/scenaria/testing/images.ts';
import { seedArtwork } from './revision-fixture.ts';

const [phase, source, target, metadata] = process.argv.slice(2);
const database = root => join(root, 'scenaria.sqlite');
if (phase === 'seed') {
  await mkdir(source);
  const db = openDatabase(database(source));
  try {
    db.migrate(appMigrations);
    const digest = await hash('test');
    const ownerId = db.write(tx => insertAccount(tx, 'artist', digest));
    db.write(tx => insertAccount(tx, 'other', digest));
    const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
      requestId: 'rehearsal', name: 'Recovery Garden',
    }).project);
    const images = syntheticImages();
    images.set('archived', images.get('left-1').map((value, i) => i % 4 === 3 ? value : 255 - value));
    const { plan, command, alternate } = await seedArtwork(db, source, projectId, sceneId, 'archived', images);
    // Match the retained pre-initialization catalog in hosted.test.ts.
    const archived = structuredClone(command.document);
    archived.revisionId = 'older';
    archived.variants[0] = alternate;
    archived.hierarchy.elements.find(element => element.id === 'left').variantId = alternate.id;
    const point = { kind: 'prompt', commandId: 'older-build', revisionId: archived.revisionId,
      actor: 'director', promptId: 'older-prompt', at: Date.now(), changes: [] };
    const build = db.write(tx => enqueue(tx, projectId, 'build', { kind: 'build', approval: plan, references: [] }));
    await runTurn(db, undefined, {
      input: () => ({ local: async () => ({ kind: 'advance', progress: 1, checkpoint: {} }) }),
      async prepare() { throw new Error('unexpected provider'); },
      canPublish: () => true,
      publish(tx) {
        appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: archived.revisionId }));
        const { scene } = initialize(tx, { ownerId, projectId }, plan, command, 'prompt');
        const request = { approval: plan, command: { ...command, commandId: point.commandId, document: archived },
          promptId: point.promptId };
        tx.run('INSERT INTO scene_revisions(seq,scene,id,document) VALUES(0,?,?,?)',
          sceneId, archived.revisionId, JSON.stringify(archived));
        tx.run('INSERT INTO scene_receipts(seq,scene,command,revision,account,request,point) VALUES(0,?,?,?,?,?,?)',
          sceneId, point.commandId, archived.revisionId, ownerId, JSON.stringify(request), JSON.stringify(point));
        publishResult(tx, projectId, build.id, { kind: 'build', revisionId: scene.revisionId, previews: ['left-1'] });
      },
    });
    await writeFile(metadata, JSON.stringify({ projectId, revisionId: archived.revisionId }), { mode: 0o644 });
  } finally {
    db.close();
  }
} else if (phase === 'restore') {
  const { projectId } = JSON.parse(await readFile(metadata, 'utf8'));
  const db = openDatabase(database(source));
  try {
    const pending = db.write(tx => enqueue(tx, projectId, 'pending', {}));
    const objects = new Map();
    const store = {
      async put(key, file) { objects.set(key, await readFile(file)); },
      async get(key, file) { await writeFile(file, objects.get(key), { flag: 'wx' }); },
    };
    await mkdir(target, { mode: 0o700 });
    const point = await backupPoint(source, store);
    await restorePoint(point, target, store);
    assert.equal(await readFile(join(target, 'jobs.disabled'), 'utf8'), point);
    const restored = openDatabase(database(target));
    try {
      assert.equal(restored.read(tx => getJob(tx, projectId, pending.id)).state, 'paused');
    } finally {
      restored.close();
    }
  } finally {
    db.close();
  }
} else {
  throw new Error('Expected seed or restore');
}
