import assert from 'node:assert/strict';
import sharp from 'sharp';
import { join } from 'node:path';
import { artworkStore, findArtwork, type Artwork } from '../../../libs/scenaria/artwork/index.ts';
import { approval, scene } from '../../../libs/scenaria/testing/scenes.ts';
import { syntheticImages } from '../../../libs/scenaria/testing/images.ts';
import { appendEvent, type openDatabase, type Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';

// Model a retained prior catalog without rewriting any committed revision.
// Initialization requires an empty scene, so record the earlier event first
// and insert its document and receipt at seq 0 after initialization.
export function archivedBuild(ownerId: string, { plan, command, alternate }: Awaited<ReturnType<typeof seedArtwork>>) {
  const { projectId, sceneId } = plan;
  const archived = structuredClone(command.document);
  archived.revisionId = 'older';
  archived.variants[0] = alternate;
  const left = archived.hierarchy.elements.find(e => e.id === 'left')!;
  if (!('variantId' in left)) throw new Error('Missing left lantern');
  left.variantId = alternate.id;
  const prior = { kind: 'prompt', commandId: 'older-build', revisionId: archived.revisionId,
    actor: 'director', promptId: 'older-prompt', at: Date.now(), changes: [] };
  const request = { approval: plan, command: { ...command, commandId: prior.commandId, document: archived },
    promptId: prior.promptId };
  function start(tx: Transaction) {
    appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: prior.revisionId }));
    const result = initialize(tx, { ownerId, projectId }, plan, command, 'prompt');
    tx.run('INSERT INTO scene_revisions(seq,scene,id,document) VALUES(0,?,?,?)',
      sceneId, archived.revisionId, JSON.stringify(archived));
    tx.run(`INSERT INTO scene_receipts(seq,scene,command,revision,account,request,point)
      VALUES(0,?,?,?,?,?,?)`, sceneId, prior.commandId, prior.revisionId, ownerId,
    JSON.stringify(request), JSON.stringify(prior));
    return result;
  }
  return { archived, start };
}

export async function seedArtwork(db: ReturnType<typeof openDatabase>, dir: string,
  projectId: string, sceneId: string, alternateId = 'left-2', images = syntheticImages(),
  describe?: (record: Artwork) => void) {
  const store = artworkStore(db, join(dir, 'art'));
  const document = { ...scene(), projectId, sceneId };
  const plan = { ...approval, projectId, sceneId };
  const alternate = { ...document.variants[0]!, id: alternateId };
  const seen = new Set<string>();
  for (const variant of [...document.variants, alternate]) {
    const { id, sourceId, maskId, effects, crop } = variant;
    const files = [];
    for (const name of [id, sourceId, maskId, effects?.shadow, effects?.glow]) {
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const size = name === sourceId ? crop.source : crop.output;
      const raw = images.get(name === alternate.id && !images.has(name) ? 'left-1' : name)!;
      const bytes = await sharp(raw, { raw: { ...size, channels: 4 } }).png().toBuffer();
      files.push({ id: name, bytes });
    }
    const record: Artwork = {
      variant, prompt: 'garden', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
      settings: {}, references: [], derivatives: [],
    };
    describe?.(record);
    const committed = db.read(tx => findArtwork(tx, projectId, id));
    if (committed) {
      // A previous trial startup may have committed this fixture batch before it stopped.
      assert.deepEqual(committed, record, 'Saved fixture metadata differs');
      for (const file of files) {
        assert.deepEqual((await store.read(projectId, file.id)).bytes, file.bytes, 'Saved fixture bytes differ');
      }
    } else await store.publish(projectId, record, files);
  }
  const command = { type: 'InitializeScene' as const, commandId: 'build', approvalId: plan.approvalId,
    planRevision: plan.planRevision, document };
  return { plan, command, alternate };
}
