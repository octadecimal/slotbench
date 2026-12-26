// The order of each method's stages, and what the app does between them. The
// worker saves the state after each stage. The trial runner keeps it in memory.
import sharp from 'sharp';
import type { Dimensions } from '../contracts/index.ts';
import {
  applyRemoval, assemblyInput, assignLayers, carriesPanel, frameFromEdit, withoutForeground,
  type removalWords, type Split,
} from '../concept-layers/assembly.ts';
import { splitLayers, type Picture } from '../concept-layers/index.ts';
import type { SplitMethod, SplitStage } from './saved.ts';

type Rgba = Uint8Array;
const picture = (size: Dimensions, pixels: Uint8Array): Picture => ({ ...size, pixels });

export type SplitState = {
  /** The concept with its foreground taken off so far. */
  bare: Rgba;
  /** Where the removals so far changed the picture, as 0 or 1. Step by step only. */
  gone?: Uint8Array | undefined;
  split: Split;
  /** Where the symbols may show. */
  reel?: Uint8Array | undefined;
};

export type StageRequest = {
  stage: SplitStage;
  kind: 'splitImage' | 'removeForeground' | 'reelArea' | 'removeFrame';
  /** The picture the model gets. */
  source: 'concept' | 'bare';
  prompt?: string;
};

/** Today's words for each edit, and the concept's own text for the splitting model. */
export type StageWords = ReturnType<typeof removalWords> & { concept: string };

function opening(method: SplitMethod, words: StageWords): StageRequest[] {
  const reels: StageRequest = { stage: 'reels', kind: 'reelArea', source: 'bare' };
  if (method !== 'step-by-step') {
    return [{ stage: 'split', kind: 'splitImage', source: 'concept', prompt: words.concept }, reels];
  }
  return [...words.objects.map((prompt): StageRequest => ({ stage: 'objects', kind: 'removeForeground', source: 'bare', prompt })), reels];
}

/** The stage after `done` finished ones, or undefined when the layers can be assembled. */
export function nextStage(method: SplitMethod, words: StageWords, done: number, separated: boolean): StageRequest | undefined {
  const stages = opening(method, words);
  if (done === stages.length && method !== 'one-pass' && !separated) {
    return { stage: 'frame', kind: 'removeFrame', source: 'bare', prompt: words.frame };
  }
  return stages[done];
}

export function stageCount(method: SplitMethod, words: StageWords) {
  return opening(method, words).length + (method === 'one-pass' ? 0 : 1);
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

export function splitState(split: Split, concept: Rgba, size: Dimensions): SplitState {
  return { split, bare: withoutForeground({ concept: picture(size, concept), ...split }) };
}

/** The state after one stage. `pictures` are the model's, in the order its workflow saves them. */
export async function applyStage(state: SplitState, stage: SplitStage, concept: Rgba, size: Dimensions,
  pictures: readonly Picture[]): Promise<SplitState> {
  const [first] = pictures;
  if (!first) throw new RangeError('Expected a picture from the ' + stage + ' stage');
  const { bare, split } = state;
  switch (stage) {
    case 'split': {
      const { width, height } = first;
      const { split: assigned } = assignLayers(pictures.map(({ pixels }) => pixels), { width, height },
        await fitConcept(concept, size, { width, height }));
      return splitState(assigned, concept, size);
    }
    case 'objects': {
      if (!state.gone) throw new RangeError('Expected the areas removed before');
      const next = applyRemoval(concept, size, { bare, foreground: state.gone }, first.pixels);
      return { bare: next.bare, gone: next.foreground,
        split: { foreground: next.coverage, background: picture(size, next.bare) } };
    }
    case 'reels': {
      const reel = first.pixels.filter((_, i) => i % 4 === 0);
      return { ...state, reel, split: split.frame
        ? { ...split, carriesPanel: carriesPanel(picture(size, concept), split, reel) } : split };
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
