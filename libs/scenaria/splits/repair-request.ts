// Asks for a corrected edge on the split that a scene shows, and finds that split again for the worker.
import type { z } from 'zod';
import type { BuiltScene, RepairSplit, SubmitRepair } from '../contracts/index.ts';
import { savedRepairs, savedSplits, submitJob } from '../jobs/index.ts';
import type { Snapshot, Transaction } from '../persistence/src/index.ts';
import { jobByRequest } from '../queue/index.ts';
import { openRevision, openScene, RevisionConflict, RevisionMissing } from '../revisions/index.ts';
import { shownSplit } from '../scene/index.ts';
import { marksFit } from './repair.ts';
import { shownLayers } from './saved.ts';

/** The marks can't be used on this scene. The message is for the artist. */
export class RepairRefused extends Error {}

type Scope = { ownerId: string; projectId: string };

/** The split that a revision belongs to, the layers it shows, and its scene. */
export function markedLayers(tx: Snapshot, scope: Scope, { revisionId, layer }: Pick<RepairSplit, 'revisionId' | 'layer'>) {
  const scene = openRevision(tx, scope, revisionId);
  const found = shownSplit(scene, {}) && shownLayers(scene.grid.maskId, savedSplits(tx, scope.projectId), savedRepairs(tx, scope.projectId));
  if (!found) throw new RepairRefused('This scene wasn’t made by splitting its concept.');
  if (layer === 'frame' && !found.shown.layers.frame) throw new RepairRefused('This split has no frame of its own.');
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
