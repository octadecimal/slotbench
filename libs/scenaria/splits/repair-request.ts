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
import { brushed, marksFit } from './repair.ts';
import { isFillLayer, shownLayers } from './saved.ts';

/** The marks can't be used on this scene. The message is for the artist. */
export class RepairRefused extends Error {}

export const nothingHidden = 'Nothing hidden is marked. Mark a part of the layer that something in front of it covers.';

type Scope = { ownerId: string; projectId: string };

const splitNotKept = 'This scene has parts made for the layers on screen, so its layers can’t be corrected.';
function refuseLight(scene: BuiltScene) {
  const lights = scene.hierarchy.elements.filter(e => e.kind === 'light');
  if (lights.length) throw new RepairRefused(`This scene has a light (${lights.map(e => e.id).join(', ')}), so its split can’t be corrected.`);
  if (scene.night !== undefined) throw new RepairRefused('This scene has a night, so its split can’t be corrected.');
}

const notASplit = 'This scene wasn’t made by splitting its concept.';

function hasUnkeptSplitParts(scene: BuiltScene): boolean {
  return scene.layouts.landscape.ground !== undefined
    || scene.layouts.portrait !== undefined
    || Boolean(scene.looks?.length)
    || scene.hierarchy.elements.some(e =>
      e.kind === 'overlay' || (e.kind === 'frame' && e.lit)
      || ((e.kind === 'shadow' || e.kind === 'glow') && 'variantId' in e));
}

/** The split that a revision belongs to, the layers it shows, and its scene. */
export function markedLayers(tx: Snapshot, scope: Scope, { revisionId, layer }: Pick<RepairSplit, 'revisionId' | 'layer'>) {
  const scene = openRevision(tx, scope, revisionId);
  refuseLight(scene);
  const found = shownSplit(scene, {}) && shownLayers(scene.grid.maskId, savedSplits(tx, scope.projectId), savedRepairs(tx, scope.projectId));
  if (!found) {
    throw new RepairRefused(scene.grid.maskId && hasUnkeptSplitParts(scene) ? splitNotKept : notASplit);
  }
  if ((layer === 'frame' || layer === 'panel') && !found.shown.layers[layer]) throw new RepairRefused(`This split has no ${layer} of its own.`);
  return { ...found, scene };
}

/** The same for a new request. Its marks must be on the layers that the scene shows now. */
function openLayers(tx: Snapshot, scope: Scope, asked: Pick<RepairSplit, 'revisionId' | 'layer'>) {
  const { scene } = openScene(tx, scope);
  if (scene.state !== 'built') throw new RevisionMissing();
  if (scene.grid.maskId !== openRevision(tx, scope, asked.revisionId).grid.maskId) throw new RevisionConflict(scene);
  refuseLight(scene);
  if (!shownSplit(scene, {})) {
    throw new RepairRefused(scene.grid.maskId && hasUnkeptSplitParts(scene) ? splitNotKept : notASplit);
  }
  return markedLayers(tx, scope, asked);
}

/** Queues a correction of what the scene shows now. The scene stays as it is. */
export function repairSplit(tx: Transaction, scope: Scope, { requestId, ...asked }: z.infer<typeof SubmitRepair>) {
  const payload: RepairSplit = { kind: 'repairSplit', ...asked };
  if (!jobByRequest(tx, scope.projectId, requestId)) {
    const { scene } = openLayers(tx, scope, asked);
    if (asked.marks && !marksFit(scene.layouts.landscape.size, asked.marks)) {
      throw new RepairRefused('These marks cover too much. Use fewer or smaller ones.');
    }
  }
  return submitJob(tx, scope.projectId, requestId, payload);
}

/**
 * Refuses a fill whose marks are only where the scene shows the layer, or whose image model is missing. It reads
 * pictures, so it comes before the write.
 */
export async function checkFill(db: ReturnType<typeof openDatabase>, store: ReturnType<typeof artworkStore>, scope: Scope,
  { requestId, layer, revisionId, marks }: z.infer<typeof SubmitRepair>, checkModels?: CheckModels) {
  const found = db.read(tx => jobByRequest(tx, scope.projectId, requestId) ? undefined : openLayers(tx, scope, { revisionId, layer }));
  if (!found || !isFillLayer(layer) || !marks) return;
  const { shown: { layers, input }, scene: { layouts: { landscape: { size } } } } = found;
  if (!marksFit(size, marks)) return;
  const read = async (id: string) => (await readPicture(store, scope.projectId, id)).pixels;
  try {
    const hidden = fillArea(layer, { foreground: await read(layers.foreground), mask: await read(input.reelMask),
      ...layers.panel && { panel: await read(layers.panel) }, ...layers.frame && { frame: await read(layers.frame) } });
    if (!brushed(size, marks).keep.some((value, i) => value && hidden[i])) throw new RepairRefused(nothingHidden);
  } catch (error) {
    if (error instanceof DamagedFile || error instanceof UnknownFile) throw new RepairRefused('A saved picture is missing or damaged.');
    throw error;
  }
  if (!checkModels) return;
  const models = await checkWorkflows([selectFillWorkflow(layer === 'frame')], checkModels);
  if (models.status === 'missing') throw new RepairRefused(models.reason);
}
