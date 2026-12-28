import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { splitLayers } from '../../../libs/scenaria/concept-layers/index.ts';
import { concepts, confirm, startConcept } from '../../../libs/scenaria/concepts/index.ts';
import type { BuiltScene, Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import { readJob, snapshot } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { openScene } from '../../../libs/scenaria/revisions/index.ts';
import { readPicture, readSplit, splitFiles, type SplitMethod } from '../../../libs/scenaria/splits/index.ts';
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
  const worker = creativeWorker(db, root, { localMaterialRouting: true, splitConcepts: true });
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

/** The file of a picture that the app saved. */
export function savedFile(f: SplitSetup, id: string) {
  const row = f.db.read(tx => tx.get('SELECT batch, slot FROM artwork_files WHERE project=? AND id=?', f.projectId, id))!;
  return join(f.root, String(row.batch), String(row.slot));
}

export function builtScene(f: SplitSetup): BuiltScene {
  const scene = f.scene();
  assert.ok(scene.state === 'built');
  return scene;
}

/** The saved split gives exactly the layers the scene shows. */
export async function checkSaved(f: SplitSetup) {
  const { result } = f.view();
  assert.ok(result?.kind === 'build' && result.split);
  const { split } = result;
  assert.equal(split.conceptId, f.plan.conceptId);
  assert.ok(splitFiles(split).includes(split.conceptId));
  assert.ok(Math.abs(Date.now() - Date.parse(split.createdAt)) < 60_000);
  const again = splitLayers((await readSplit(f.store, f.projectId, split)).input);
  const scene = builtScene(f);
  assert.equal(again.measures.atRest.faults, 0);
  for (const name of ['background', 'panel', 'frame', 'foreground'] as const) {
    const id = split.layers[name], element = scene.hierarchy.elements.find(e => e.kind === name);
    assert.equal(!!id, !!again[name], name);
    if (!id) {
      assert.equal(element, undefined);
      continue;
    }
    assert.ok(element && 'variantId' in element);
    assert.equal(element.variantId, id);
    const saved = await readPicture(f.store, f.projectId, id);
    assert.deepEqual([saved.width, saved.height], [splitSize.width, splitSize.height]);
    assert.ok(Buffer.from(saved.pixels).equals(Buffer.from(again[name]!)), name);
    const record = f.db.read(tx => getArtwork(tx, f.projectId, id));
    assert.equal(record.settings.split, split.id);
    assert.equal(record.settings.method, split.method);
  }
  assert.equal(scene.variants.length, Object.keys(split.layers).length);
  assert.equal(scene.grid.maskId, split.input.reelMask);
  assert.deepEqual(
    { ...scene.grid, maskId: undefined, opening: undefined },
    { ...f.plan.grid, maskId: undefined, opening: undefined },
  );
  assert.equal(new Set(splitFiles(split)).size, splitFiles(split).length);
  return split;
}
