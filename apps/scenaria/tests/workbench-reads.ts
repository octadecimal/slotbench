import { BuiltScene, OperationInput } from '../../../libs/scenaria/contracts/index.ts';
import type { Entry, Review } from '../studio/scene/revisions.ts';
import { workbenchStory } from './workbench-fixture.ts';

export function workbenchReads(story = workbenchStory()) {
  const { scene } = story;
  const project = { projectId: scene.projectId, sceneId: scene.sceneId, name: 'Saffron Quay' };
  const prefix = '/projects/' + project.projectId;
  const before = BuiltScene.parse(structuredClone(scene));
  before.revisionId = 'v1';
  const urn = before.hierarchy.elements.find(layer => layer.id === 'urn' && layer.kind === 'prop');
  if (!urn || urn.kind !== 'prop') throw new Error('Missing fixture urn');
  urn.variantId = 'urn-1';
  const history: Entry[] = [{ commandId: 'before-bronze', revisionId: before.revisionId,
    at: Date.UTC(2026, 11, 21), changes: [], kind: 'named', name: 'Stone urn bronze finish' }];
  const review: Review = { current: scene, target: before, changes: null };
  const reads = new Map<string, object>([
    [prefix, project],
    [prefix + '/scene', { scene }],
    [prefix + '/scene/history', history],
    [prefix + '/scene/history/' + before.revisionId, review],
  ]);
  for (const [id, candidate] of story.candidates) reads.set(prefix + '/candidates/' + id, candidate);
  for (const pair of story.snapshot.comparisons ?? []) {
    const { elementId, variantId, prompt } = pair.request;
    const original = scene.variants.find(variant => variant.id === variantId);
    if (!original) continue;
    for (const member of pair.members) {
      if (!story.snapshot.jobs.some(job => job.id === member.jobId && job.state === 'blocked')) continue;
      const { operation } = OperationInput.parse({ requestId: member.requestId, workflow: member.workflow,
        operation: { kind: 'regenerate', sourceId: original.sourceId, dimensions: original.crop.source,
          region: original.crop.region, prompt } });
      reads.set(prefix + '/refinements/' + member.jobId, {
        workflow: member.workflow, operation, elementId, warning: 'The local worker could not run this method.',
        blockedReason: 'dependency_unavailable', canUpgrade: false, retry: null, upgradedBy: null,
      });
    }
  }
  return { prefix, get: (path: string) => reads.get(path) };
}
