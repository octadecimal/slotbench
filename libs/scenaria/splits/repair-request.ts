// Asks for a corrected edge on the split that a scene shows, and finds that split again for the worker.
import type { z } from 'zod';
import { DamagedFile, UnknownFile, type artworkStore } from '../artwork/index.ts';
import type { BuiltScene, RepairSplit, SubmitRepair } from '../contracts/index.ts';
import { savedRepairs, savedSplits, submitJob } from '../jobs/index.ts';
import type { openDatabase, Snapshot, Transaction } from '../persistence/src/index.ts';
import { jobByRequest } from '../queue/index.ts';
import { openRevision, openScene, RevisionConflict, RevisionMissing } from '../revisions/index.ts';
import { shownSplit } from '../scene/index.ts';
import { selectFillWorkflow } from '../provider/workflows.ts';
import { fillArea } from './fill-area.ts';
import { readPicture } from './index.ts';
import { checkWorkflows, type CheckModels } from './models.ts';
import { marksFit, paint } from './repair.ts';
import { isFillLayer, shownLayers } from './saved.ts';

/** The marks can't be used on this scene. The message is for the artist. */
export class RepairRefused extends Error {}

export const nothingHidden = 'Nothing hidden is marked. Mark a part of the layer that something in front of it covers.';

type Scope = { ownerId: string; projectId: string };

/** The split that a revision belongs to, the layers it shows, and its scene. */
export function markedLayers(tx: Snapshot, scope: Scope, { revisionId, layer }: Pick<RepairSplit, 'revisionId' | 'layer'>) {
  const scene = openRevision(tx, scope, revisionId);
  const found = shownSplit(scene, {}) && shownLayers(scene.grid.maskId, savedSplits(tx, scope.projectId), savedRepairs(tx, scope.projectId));
  if (!found) throw new RepairRefused('This scene wasn’t made by splitting its concept.');
  if ((layer === 'frame' || layer === 'panel') && !found.shown.layers[layer]) throw new RepairRefused(`This split has no ${layer} of its own.`);
  return { ...found, scene };
}

/** Queues a correction of what the scene shows now. The scene stays as it is. */
export function repairSplit(tx: Transaction, scope: Scope, { requestId, ...asked }: z.infer<typeof SubmitRepair>) {
  const payload: RepairSplit = { kind: 'repairSplit', ...asked };
  if (!jobByRequest(tx, scope.projectId, requestId)) {
    const { scene } = openScene(tx, scope);
    if (scene.state !== 'built') throw new RevisionMissing();
    const marked: BuiltScene = markedLayers(tx, scope, asked).scene;
    if (scene.grid.maskId !== marked.grid.maskId) throw new RevisionConflict(scene);
    if (!marksFit(marked.layouts.landscape.size, asked.marks)) throw new RepairRefused('These marks cover too much. Use fewer or smaller ones.');
  }
  return submitJob(tx, scope.projectId, requestId, payload);
}

/**
 * Refuses a fill whose marks are only where the scene shows the layer, or whose image model is missing. It reads
 * pictures, so it comes before the write.
 */
export async function checkFill(db: ReturnType<typeof openDatabase>, store: ReturnType<typeof artworkStore>, scope: Scope,
  { requestId, layer, marks, revisionId }: z.infer<typeof SubmitRepair>, checkModels: CheckModels) {
  const found = db.read(tx => jobByRequest(tx, scope.projectId, requestId) ? undefined : markedLayers(tx, scope, { revisionId, layer }));
  if (!found || !isFillLayer(layer)) return;
  const { shown: { layers, input }, scene: { layouts: { landscape: { size } } } } = found;
  if (!marksFit(size, marks)) return;
  const read = async (id: string) => (await readPicture(store, scope.projectId, id)).pixels;
  try {
    const hidden = fillArea(layer, { foreground: await read(layers.foreground), mask: await read(input.reelMask),
      ...layers.panel && { panel: await read(layers.panel) }, ...layers.frame && { frame: await read(layers.frame) } });
    if (!paint(size, marks).keep.some((value, i) => value && hidden[i])) throw new RepairRefused(nothingHidden);
  } catch (error) {
    if (error instanceof DamagedFile || error instanceof UnknownFile) throw new RepairRefused('A saved picture is missing or damaged.');
    throw error;
  }
  const models = await checkWorkflows([selectFillWorkflow(layer === 'frame')], checkModels);
  if (models.status === 'missing') throw new RepairRefused(models.reason);
}
