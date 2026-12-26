import assert from 'node:assert/strict';
import type { openApiDatabase } from '../api/database.ts';
import { publishResult, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { createProject } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { initialize, openScene } from '../../../libs/scenaria/revisions/index.ts';
import { syntheticImages } from '../../../libs/scenaria/testing/images.ts';
import { seedArtwork } from '../tests/revision-fixture.ts';

export const cropSize = { width: 40, height: 80 };
export const bronze = [116, 62, 40];

export function lanternCoverage(x: number, y: number, bottom: number) {
  return x >= 10 && x < 30 && y >= 12 && y < bottom;
}

// A registered masked prop with a visible foot and separate contact/effect files.
function baselineImages() {
  const images = syntheticImages();
  const { width, height } = cropSize;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const coverage = lanternCoverage(x, y, 73) ? 255 : 0;
    const i = 4 * (y * width + x);
    images.get('left-1')!.set([...bronze, coverage], i);
    images.get('left-cutout')!.set([255, 255, 255, coverage], i);
    const rgb = lanternCoverage(x, y, 75) ? bronze : [150, 150, 150];
    images.get('painting')!.set([...rgb, 255], 4 * ((y + 84) * 320 + x + 6));
  }
  return images;
}

export async function seedRedesignScene(database: Awaited<ReturnType<typeof openApiDatabase>>,
  path: string, ownerId: string) {
  const { projectId, sceneId } = database.write(tx => createProject(tx, ownerId, {
    name: 'Redesign baseline', requestId: 'redesign-baseline',
  }).project);
  const scope = { ownerId, projectId };
  if (database.read(tx => openScene(tx, scope).scene.state) === 'built') return scope;
  const { plan, command } = await seedArtwork(database, path, projectId, sceneId, 'left-2', baselineImages(), record => {
    if (record.variant.assetId === 'left') record.variant.pivot = { x: 20, y: 73 };
  });
  database.write(tx => {
    if (openScene(tx, scope).scene.state === 'built') return;
    const job = submitJob(tx, projectId, 'build', { kind: 'build', approval: plan, references: [] });
    const now = Date.now();
    const claim = claimNext(tx, now);
    assert.equal(claim?.id, job.id);
    settle(tx, claim!, { kind: 'advance', progress: 1, checkpoint: null }, {
      canPublish: () => true,
      publish() {
        const { scene } = initialize(tx, scope, plan, command, 'Build');
        publishResult(tx, projectId, job.id, { kind: 'build', revisionId: scene.revisionId,
          previews: scene.variants.map(variant => variant.id) });
      },
    }, now);
  });
  return scope;
}
