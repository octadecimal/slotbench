import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { concepts, confirm, startConcept } from '../../../libs/scenaria/concepts/index.ts';
import type { BuiltScene, Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import { readJob, snapshot } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { openScene } from '../../../libs/scenaria/revisions/index.ts';
import type { SplitMethod } from '../../../libs/scenaria/splits/saved.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';
import { splitModel, type SplitModelOptions } from './split-model.ts';

export const splitSize = { width: 576, height: 336 };
const prompt = 'Moonlit harbor at night, hand-painted gouache style. A weathered driftwood frame bound with rope. '
  + 'On the left, a brass diving bell. On the right, a coil of rope.';

/** A concept made and confirmed the way the app does it. */
export async function splitSetup(t: TestContext, options: SplitModelOptions & { method?: SplitMethod; text?: string; size?: Dimensions } = {}) {
  const { method = 'combined', text = prompt, size = splitSize, ...model } = options;
  const directory = mkdtempSync(join(tmpdir(), 'split-'));
  const root = join(directory, 'art');
  const db = openDatabase(join(directory, 'scenaria.sqlite'));
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  db.migrate(appMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'fixture'));
  const worker = creativeWorker(db, root, { localMaterialRouting: true });
  const fixture = splitModel(db, worker.resolve, model);
  const turn = (active = worker) => runTurn(db, fixture.provider, active.handler);
  const { project } = db.write(tx => startConcept(tx, ownerId, { requestId: 'concept',
    payload: { kind: 'concept', prompt: text, dimensions: size, references: [] } }));
  assert.ok(await turn());
  const { projectId } = project;
  const { plan } = db.read(tx => concepts(tx, projectId)).directions[0]!;
  const approved = db.write(tx => confirm(tx, project, { requestId: 'build', conceptId: plan.conceptId,
    planRevision: plan.planRevision, source: plan.source, method }, true, true));
  const id = approved.job!.id;
  const job = () => db.read(tx => getJob(tx, projectId, id))!;
  const view = () => db.read(tx => readJob(tx, projectId, id));
  const chat = () => db.read(tx => snapshot(tx, projectId)).chat.entries.map(entry => entry.message);
  const said = () => chat().flatMap(message => message.kind === 'summary' ? [message.text] : []).at(-1);
  const scene = () => db.read(tx => openScene(tx, { ownerId, projectId })).scene;
  async function until(done: () => boolean) {
    for (let i = 0; i < 24 && !done(); i++) assert.ok(await turn(), job().state);
    assert.ok(done());
  }
  return { ...fixture, db, root, directory, store: artworkStore(db, root), project, projectId, ownerId, plan, worker, turn, until, job, view, chat, said, scene };
}
export type SplitSetup = Awaited<ReturnType<typeof splitSetup>>;

export function builtScene(f: SplitSetup): BuiltScene {
  const scene = f.scene();
  assert.ok(scene.state === 'built');
  return scene;
}
