import { randomUUID } from 'node:crypto';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { conceptWorkflow, publishDirection } from '../../../libs/scenaria/concepts/index.ts';
import { proposal } from '../../../libs/scenaria/concepts/proposal.ts';
import { missingReelEdges } from '../../../libs/scenaria/concepts/reel-edge.ts';
import { ConceptDraft, ConceptRequest, Id } from '../../../libs/scenaria/contracts/index.ts';
import { appendChat } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { conceptGuideSpec, conceptGuideSpecFor, conceptInstructions, isGuidedConcept } from '../../../libs/scenaria/provider/workflows.ts';
import type { Advance } from '../../../libs/scenaria/queue/index.ts';
import type { Handler } from './runner.ts';

/** `layers` proposes the three layers of a split when splitting is enabled. */
export function conceptHandler(db: ReturnType<typeof openDatabase>, artworkRoot: string, layers = false): Handler {
  const store = artworkStore(db, artworkRoot);
  // Keep staged file handles out of the serializable queue checkpoint.
  const staged = new WeakMap<Advance, (tx: Transaction) => void>();
  return {
    input(job) {
      const operation = ConceptRequest.parse(job.payload);
      const workflow = db.read(tx => conceptWorkflow(tx, job.id));
      if (isGuidedConcept(workflow)
        && (operation.dimensions.width !== conceptGuideSpec.width || operation.dimensions.height !== conceptGuideSpec.height)) {
        return { local: () => Promise.resolve({ kind: 'blocked', reason: 'invalid_artwork',
          message: `Guided concepts require ${conceptGuideSpec.width} by ${conceptGuideSpec.height} dimensions.` }) };
      }
      return { workflow, operation: { ...operation, instructions: conceptInstructions(workflow) } };
    },
    async prepare(job, { dimensions: source, rgba, png, provenance }) {
      if (!png || !provenance) return { kind: 'reject' };
      const conceptId = randomUUID();
      const { projectId } = job;
      const sceneId = db.read(tx => Id.parse(tx.get('SELECT id FROM scenes WHERE project_id = ?', projectId)?.id));
      const { prompt, provider, model, workflow, references, seed, settings, requestId } = provenance;
      const instructions = provenance.instructions ?? conceptInstructions(workflow);
      const guide = isGuidedConcept(workflow) ? conceptGuideSpecFor(workflow) : undefined;
      const missing = guide ? missingReelEdges(rgba, source, guide.opening, guide) : [];
      const { uncertain, ...proposed } = proposal(source, layers);
      const draft = ConceptDraft.parse({ jobId: job.id, references, uncertain,
        plan: { projectId, sceneId, conceptId, source, approvalId: randomUUID(), planRevision: 1, ...proposed } });
      const register = await store.stagePublication(projectId, {
        variant: { id: conceptId, assetId: conceptId, sourceId: conceptId, pivot: { x: 0, y: 0 },
          crop: { source, output: source, region: { x: 0, y: 0, ...source } } },
        prompt, provider, model, workflow, references, derivatives: [],
        settings: { requestId, seed, instructions, ...(guide && { guide }), settings },
      }, [{ id: conceptId, bytes: png }]);
      const step: Advance = { kind: 'advance', progress: 1, checkpoint: { conceptId } };
      staged.set(step, tx => {
        register(tx);
        publishDirection(tx, draft);
        if (missing.length) {
          const sides = new Intl.ListFormat('en').format(missing);
          const edge = missing.length === 1 ? 'edge' : 'edges';
          appendChat(tx, projectId, job.id, { kind: 'summary', text: `Look at the ${sides} ${edge} of the reels.` });
        }
      });
      return step;
    },
    canPublish(_tx, _job, step) { return staged.has(step); },
    publish(tx, _job, step) { staged.get(step)!(tx); },
    stopped(tx, job, _now, reason, message) {
      if (reason && message) appendChat(tx, job.projectId, job.id, { kind: 'summary', text: message });
    },
  };
}
