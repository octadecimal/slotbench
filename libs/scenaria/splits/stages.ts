// The order of each method's stages, and what the app does between them. The
// worker saves the state after each stage. The trial runner keeps it in memory.
import sharp from 'sharp';
import type { Dimensions } from '../contracts/index.ts';
import {
  applyRemoval, assemblyInput, assignLayers, carriesPanel, clearOpening, dropCopies, filledSides, frameFromEdit,
  hasForegroundBoard, removeLeftoverWithMask, withoutForeground, type removalWords, type Split,
} from '../concept-layers/assembly.ts';
import { splitLayers, type Picture } from '../concept-layers/index.ts';
import type { StageRequest } from './index.ts';
import type { SplitMethod } from './saved.ts';

type Rgba = Uint8Array;
const picture = (size: Dimensions, pixels: Uint8Array): Picture => ({ ...size, pixels });

export type SplitState = {
  /** The concept with its foreground taken off so far. */
  bare: Rgba;
  /** Where the removals so far changed the picture, as 0 or 1. Step by step only. */
  gone?: Uint8Array | undefined;
  /** `bare` before Combined took a named object off it, until the reel area is found. */
  before?: Rgba | undefined;
  /** Accumulated unblurred masks of named objects removed in Combined when a separate board is in Foreground. */
  taken?: Uint8Array | undefined;
  /** Whether the split stage returned a reel board in Foreground (computed with the concept's colors). */
  hasBoard?: boolean | undefined;
  split: Split;
  /** Where the symbols may show. */
  reel?: Uint8Array | undefined;
};

/** Today's words for each edit, and the concept's own text for the splitting model. */
export type StageWords = ReturnType<typeof removalWords> & { concept: string };

/** Every stage a method can need. `stagesLeft` drops the ones a split turns out not to need. */
export function planStages(method: SplitMethod, words: StageWords): StageRequest[] {
  const split: StageRequest = { stage: 'split', kind: 'splitImage', source: 'concept', prompt: words.concept };
  const removal = { stage: 'objects', kind: 'removeForeground', source: 'bare' } as const;
  const reels: StageRequest = { stage: 'reels', kind: 'reelArea', source: 'bare' };
  const frame: StageRequest = { stage: 'frame', kind: 'removeFrame', source: 'bare', prompt: words.frame };
  switch (method) {
    // The split can have taken a part of the object already, so the edit gets the picture that shows all of it.
    case 'combined': return [split, ...words.named.map(object => ({ ...removal, source: 'concept' as const, ...object })), reels, frame];
    case 'one-pass': return [split, reels];
    case 'step-by-step': return [...words.objects.map(prompt => ({ ...removal, prompt })), reels, frame];
  }
}

/** What is left to do after the first of the planned stages gave `state`. Nothing means that the layers can be assembled. */
export function stagesLeft([finished, ...later]: readonly StageRequest[], { split, hasBoard }: SplitState) {
  const board = hasBoard ?? hasForegroundBoard(split);
  const filled = finished?.stage === 'split' && !board ? filledSides(split.foreground) : [];
  return later.filter(({ stage, side }) => stage === 'frame' ? !split.frame : !side || !filled.includes(side));
}

/**
 * What to do instead when no reel area was found, or nothing. The clean picture goes first,
 * because an object over the opening would leave a gap in the reels behind it.
 */
export function withoutReels([refused, ...later]: readonly StageRequest[], cleaned: boolean): StageRequest[] | undefined {
  return cleaned && refused?.stage === 'reels' && refused.source === 'bare' ? [{ ...refused, source: 'before' }, ...later] : undefined;
}

export function startState(concept: Rgba, size: Dimensions): SplitState {
  const none = new Uint8Array(size.width * size.height);
  return { bare: concept, gone: none, split: { foreground: picture(size, none), background: picture(size, concept) } };
}

/** The concept at the splitting model's size, where its colors are compared with the model's. */
export async function fitConcept(concept: Rgba, size: Dimensions, { width, height }: Dimensions) {
  return new Uint8Array(await sharp(concept, { raw: { ...size, channels: 4 } }).removeAlpha()
    .resize({ width, height, fit: 'fill', kernel: 'lanczos3' }).ensureAlpha().raw().toBuffer());
}

export function splitState(split: Split, concept: Rgba, size: Dimensions, keepCopies = false): SplitState {
  const bareOf = (layers: Split) => withoutForeground({ concept: picture(size, concept), ...layers });
  const bare = bareOf(split);
  const foreground = keepCopies ? split.foreground : dropCopies(concept, size, split.foreground, bare);
  if (foreground === split.foreground) return { split, bare };
  const own = { ...split, foreground };
  return { split: own, bare: bareOf(own) };
}

/**
 * The state after one stage. `pictures` are the model's, in the order its workflow
 * saves them. `older` is for a build that began before the split's pieces were sorted:
 * it keeps copies, and scenery that the model put in front of the reels.
 */
export async function applyStage(state: SplitState, { stage, side }: Pick<StageRequest, 'stage' | 'side'>, concept: Rgba, size: Dimensions,
  pictures: readonly Picture[], older = false): Promise<SplitState> {
  const [first] = pictures;
  if (!first) throw new RangeError('Expected a picture from the ' + stage + ' stage');
  const { bare, split } = state;
  switch (stage) {
    case 'split': {
      const { width, height } = first;
      const fitted = await fitConcept(concept, size, { width, height });
      const { split: assigned } = assignLayers(pictures.map(({ pixels }) => pixels), { width, height }, fitted);
      const next = splitState(assigned, concept, size, older);
      return { ...next, hasBoard: hasForegroundBoard(next.split, fitted) };
    }
    case 'objects': {
      if (!state.gone) {
        if (!side) throw new RangeError('Expected the side of the object');
        const trackBoard = state.taken !== undefined || state.hasBoard || hasForegroundBoard(split, concept);
        const { split: left, taken: mask } = removeLeftoverWithMask(size, split, concept, first.pixels, side, trackBoard);
        if (left === split) return state;
        const taken = mask
          ? (state.taken ? state.taken.map((v, i) => (v || mask[i] ? 1 : 0)) : mask)
          : state.taken;
        return { ...splitState(left, concept, size, true), before: state.before ?? bare, ...(taken && { taken }) };
      }
      const next = applyRemoval(concept, size, { bare, foreground: state.gone }, first.pixels);
      return { bare: next.bare, gone: next.foreground,
        split: { foreground: next.coverage, background: picture(size, next.bare) } };
    }
    case 'reels': {
      const reel = first.pixels.filter((_, i) => i % 4 === 0);
      const clear = older || state.gone ? split : clearOpening(split, concept, size, reel, state.before && { before: state.before, after: bare }, state.taken);
      return { ...state, ...(clear !== split && splitState(clear, concept, size, true)), before: undefined, reel, split: clear.frame
        ? { ...clear, carriesPanel: carriesPanel(picture(size, concept), clear, reel) } : clear };
    }
    case 'frame': {
      if (!state.reel) throw new RangeError('Expected the reel area before the frame');
      return { ...state, split: { ...split, ...frameFromEdit(bare, first.pixels, size, state.reel) } };
    }
  }
}

/** What `splitLayers` is given once every stage is done, and the layers it returns. */
export function assembleLayers({ bare, split, reel }: SplitState, concept: Rgba, size: Dimensions) {
  if (!reel) throw new RangeError('Expected a reel area');
  const input = assemblyInput(concept, size, split, bare, reel);
  return { input, layers: splitLayers(input) };
}
