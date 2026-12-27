import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { splitLayers } from '../../../libs/scenaria/concept-layers/index.ts';
import { RepairSplit } from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { currentClaim, type Decision, type Job } from '../../../libs/scenaria/queue/index.ts';
import { checkReels } from '../../../libs/scenaria/scene/index.ts';
import { pictureFiles, readSplit, repairLayerText, saveSplit } from '../../../libs/scenaria/splits/index.ts';
import { repairInput } from '../../../libs/scenaria/splits/repair.ts';
import { reelAreaFault } from '../../../libs/scenaria/splits/reel-area.ts';
import { markedLayers } from '../../../libs/scenaria/splits/repair-request.ts';
import { advance, publishStep, scope } from './build-step.ts';
import type { Handler } from './runner.ts';
import { layerRecords, savedPictures } from './split-layers.ts';

/** Corrects the edge of a finished split's layer from the artist's marks. It needs no image model. */
export function repairHandler(db: ReturnType<typeof openDatabase>, root: string): Handler {
  const store = artworkStore(db, root);
  const active = (tx: Snapshot, job: Job) => !!job.claim && !!currentClaim(tx, { ...job, claim: job.claim });

  async function repair(job: Job): Promise<Decision> {
    const { projectId } = job, asked = RepairSplit.parse(job.payload), { layer, marks } = asked;
    const { of, shown, scene } = db.read(tx => markedLayers(tx, scope(tx, projectId), asked));
    const saved = await savedPictures(() => readSplit(store, projectId, shown));
    if (!saved) return { kind: 'blocked', reason: 'invalid_artwork' };
    const input = repairInput(saved.input, layer, marks);
    if (!input) return { kind: 'blocked', message: 'The marks don’t change this edge.' };
    const { grid, layouts: { landscape: { size } } } = scene;
    let fits = true;
    if (layer === 'reels') {
      const mask = input.reelMask.pixels;
      if (!mask.some(value => value >= 128)) return { kind: 'blocked', message: 'The marks leave no reel area.' };
      // Measured from the split itself, or one correction after another could take the reel area out of the frame.
      const split = db.read(tx => savedSplits(tx, projectId)).find(({ id }) => id === of)!;
      const first = shown.id === split.id ? saved : await savedPictures(() => readSplit(store, projectId, split));
      if (!first) return { kind: 'blocked', reason: 'invalid_artwork' };
      const fault = reelAreaFault(first.input, input);
      if (fault) return { kind: 'blocked', message: fault };
      const rest = checkReels({ grid, size, mask }), middle = checkReels({ grid, size, mask, offset: .5 });
      if (!rest.passes || !middle.passes) return { kind: 'blocked', message: 'The reel area wouldn’t cut the symbols cleanly there.' };
      fits = rest.fits;
    }
    const layers = splitLayers(input);
    const files = pictureFiles(saved.pictures);
    // A mask of its own, also when its pixels are the same, tells a scene with these layers from any other.
    const { reelMask } = input;
    const repaired = saveSplit(shown.method, shown.conceptId, { ...input, reelMask: { ...reelMask, pixels: reelMask.pixels.slice() } }, layers, files);
    const { publish } = await layerRecords(store, projectId, repaired, layers, files,
      name => db.read(tx => getArtwork(tx, projectId, shown.layers[name]!).variant.assetId), { repairs: of });
    return advance(null, 1, (tx, { projectId, id }) => {
      for (const insert of publish) insert(tx);
      publishResult(tx, projectId, id, { kind: 'repair', of, layer, repaired });
      appendChat(tx, projectId, id, { kind: 'summary', text: `The new edge of the ${repairLayerText[layer]} is ready. The scene hasn’t changed. `
        + `Select ${layer === 'reels' ? 'Runtime reels' : `the ${repairLayerText[layer]}`} and compare the candidate to use it.${fits ? '' : ' The grid won’t fit this reel area, so choose Fit grid after you apply it.'}` });
    });
  }

  return {
    input: job => ({ local: () => repair(job) }),
    prepare: () => Promise.resolve({ kind: 'blocked' }),
    canPublish: active,
    publish: publishStep,
    stopped(tx, job, _now, reason, message) {
      if (!active(tx, job)) return;
      const why = message ?? (reason === 'invalid_artwork' ? 'A saved picture is missing or damaged.' : '');
      appendChat(tx, job.projectId, job.id, { kind: 'summary',
        text: `The new edge of the ${repairLayerText[RepairSplit.parse(job.payload).layer]} stopped. ${why && why + ' '}The scene hasn’t changed.` });
      return 'blocked';
    },
  };
}
