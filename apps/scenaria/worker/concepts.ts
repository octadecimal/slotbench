import { randomUUID } from 'node:crypto';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { conceptWorkflow, publishDirection } from '../../../libs/scenaria/concepts/index.ts';
import { ConceptDraft, ConceptRequest, Id, type Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import type { Advance } from '../../../libs/scenaria/queue/index.ts';
import { provisionalSymbols } from '../../../libs/scenaria/scene/symbols.ts';
import type { Handler } from './runner.ts';

const instructions = 'Landscape game painting, straight-on view. Center a large ornate rectangular frame ' +
  'around a 5 by 3 reel opening. Put one distinct foreground object at each lower side. No text.';

// Estimates in source pixels. The artist can correct every inferred placement before building.
function proposal(source: Dimensions, layers: boolean) {
  const { width, height } = source;
  function region(left: number, top: number, right: number, bottom: number) {
    const x = Math.floor(left * width), y = Math.floor(top * height);
    return { x, y, width: Math.ceil(right * width) - x, height: Math.ceil(bottom * height) - y };
  }
  const grid = { opening: region(.21, .2, .79, .8), columns: 5, rows: 3,
    symbols: Array.from({ length: 15 }, (_, i) => provisionalSymbols[i % provisionalSymbols.length]!) };
  const whole = { x: 0, y: 0, ...source };
  // A split finds the objects and the frame itself, so only the grid is an estimate.
  if (layers) return {
    grid, uncertain: ['reels'], roots: ['foreground', 'machine', 'plate'],
    elements: [
      { id: 'foreground', name: 'Foreground', kind: 'foreground', region: whole },
      { id: 'machine', name: 'Reels', kind: 'group', children: ['reels'] },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      { id: 'plate', name: 'Background', kind: 'background', region: whole },
    ],
  };
  return {
    grid, uncertain: ['reels', 'frame', 'left', 'right'],
    roots: ['left', 'right', 'frame', 'reels', 'plate'],
    elements: [
      { id: 'left', name: 'Left subject', kind: 'prop', region: region(0, .4, .2, 1) },
      { id: 'right', name: 'Right subject', kind: 'prop', region: region(.8, .4, 1, 1) },
      { id: 'frame', name: 'Reel frame', kind: 'frame', region: region(.14, .1, .86, .9) },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      { id: 'plate', name: 'Background', kind: 'background', region: whole },
    ],
  };
}

/** `layers` proposes the three layers of a split, which only the local app can build. */
export function conceptHandler(db: ReturnType<typeof openDatabase>, artworkRoot: string, layers = false): Handler {
  const store = artworkStore(db, artworkRoot);
  // Keep staged file handles out of the serializable queue checkpoint.
  const staged = new WeakMap<Advance, (tx: Transaction) => void>();
  return {
    input(job) {
      const operation = ConceptRequest.parse(job.payload);
      return { workflow: db.read(tx => conceptWorkflow(tx, job.id)),
        operation: { ...operation, instructions } };
    },
    async prepare(job, { dimensions: source, png, provenance }) {
      if (!png || !provenance) return { kind: 'reject' };
      const conceptId = randomUUID();
      const { projectId } = job;
      const sceneId = db.read(tx => Id.parse(tx.get('SELECT id FROM scenes WHERE project_id = ?', projectId)?.id));
      const { prompt, provider, model, workflow, references, seed, settings, requestId } = provenance;
      const { uncertain, ...proposed } = proposal(source, layers);
      const draft = ConceptDraft.parse({ jobId: job.id, references, uncertain,
        plan: { projectId, sceneId, conceptId, source, approvalId: randomUUID(), planRevision: 1, ...proposed } });
      const register = await store.stagePublication(projectId, {
        variant: { id: conceptId, assetId: conceptId, sourceId: conceptId, pivot: { x: 0, y: 0 },
          crop: { source, output: source, region: { x: 0, y: 0, ...source } } },
        prompt, provider, model, workflow, references, derivatives: [],
        settings: { requestId, seed, instructions, settings },
      }, [{ id: conceptId, bytes: png }]);
      const step: Advance = { kind: 'advance', progress: 1, checkpoint: { conceptId } };
      staged.set(step, tx => {
        register(tx);
        publishDirection(tx, draft);
      });
      return step;
    },
    canPublish(_tx, _job, step) { return staged.has(step); },
    publish(tx, _job, step) { staged.get(step)!(tx); },
  };
}
