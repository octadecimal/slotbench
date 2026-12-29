import { z } from 'zod';
import { SymbolLook } from '../contracts/operations.ts';
import type { GamePlan } from '../contracts/tries.ts';

export const SYMBOL_SETTINGS_VERSION = 'v1';
export { SymbolLook };

export const FinishLimits = z.strictObject({
  saturation: z.tuple([z.number().positive(), z.number().positive()]),
  contrast: z.tuple([z.number().positive(), z.number().positive()]),
  gain: z.tuple([z.number().positive(), z.number().positive()]),
  gainSceneFloor: z.number().min(0).max(255),
  sideLightAmount: z.number().min(0).max(0.5),
  sideLightThreshold: z.number().min(0),
  tintStrength: z.number().min(0).max(1),
  alphaThreshold: z.int().min(0).max(255),
  sceneSampleStep: z.int().min(1),
  setSampleStep: z.int().min(1),
});
export type FinishLimits = z.infer<typeof FinishLimits>;

export const DEFAULT_FINISH_LIMITS: FinishLimits = Object.freeze({
  saturation: [0.85, 1.08] satisfies [number, number],
  contrast: [0.88, 1.08] satisfies [number, number],
  gain: [0.9, 1.15] satisfies [number, number],
  gainSceneFloor: 105,
  sideLightAmount: 0.07,
  sideLightThreshold: 4,
  tintStrength: 0.3,
  alphaThreshold: 200,
  sceneSampleStep: 2,
  setSampleStep: 3,
});

export type SymbolSource = 'sheet' | 'lifted';
export type SymbolFinishMode = 'matched' | 'none';

export const DEFAULT_SYMBOL_SOURCE: SymbolSource = 'sheet';
export const DEFAULT_SYMBOL_FINISH: SymbolFinishMode = 'matched';

export const SymbolSettings = z.strictObject({
  version: z.string().min(1),
  defaultSource: z.enum(['sheet', 'lifted']),
  defaultFinish: z.enum(['matched', 'none']),
  finishLimits: FinishLimits,
});
export type SymbolSettings = z.infer<typeof SymbolSettings>;

export const defaultSymbolSettings: SymbolSettings = Object.freeze({
  version: SYMBOL_SETTINGS_VERSION,
  defaultSource: DEFAULT_SYMBOL_SOURCE,
  defaultFinish: DEFAULT_SYMBOL_FINISH,
  finishLimits: DEFAULT_FINISH_LIMITS,
});

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six',
  'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
] as const;

function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

/**
 * Format the prompt for a 6-symbol sheet following the scene's concept.
 * Uses the exact wording from Slice 13 of the whole-game plan.
 */
export function buildSymbolSheetPrompt(input: {
  symbolNames: readonly string[];
  look: SymbolLook;
  boardState: 'with_symbols' | 'empty_reels';
  hasFigure?: boolean;
}): string {
  if (input.symbolNames.length !== 6) {
    throw new RangeError('Expected exactly 6 symbol names for a symbol sheet');
  }
  const look = SymbolLook.parse(input.look);
  const hasFigure = input.hasFigure ?? true;
  const follow = input.boardState === 'with_symbols'
    ? (hasFigure ? 'the symbols and the character' : 'the symbols and the frame')
    : (hasFigure ? 'the character' : 'the frame');

  return `A sheet of six large game symbols in two rows of three on a plain flat dark ground, evenly spaced and not touching: ${input.symbolNames.join(', ')}. `
    + `Draw them in exactly the same ${look.style} as ${follow} in this picture: ${look.form}, ${look.material}, ${look.light}, and ${look.line}. `
    + 'Each symbol is large and complete. No frame, no board, no scenery, no text.';
}

/**
 * Format the concept instructions for a concept with named symbols on reels.
 * Uses the exact wording from "Words that worked" + Slice 13.
 */
export function buildSymbolConceptInstructions(plan: GamePlan, lookInput: SymbolLook): string {
  const look = SymbolLook.parse(lookInput);
  const prefix = [plan.placeAndMood, plan.artStyle, plan.colors].filter(Boolean).join(', ');
  const leftPiece = plan.host ?? 'a small figure standing on the ground';
  const rightPiece = plan.sidePiece ?? 'a separate solid object';
  const rawFrame = (plan.frame ?? 'ornate surround').trim();
  const frame = rawFrame.toLowerCase().startsWith('the ') ? rawFrame.slice(4) : rawFrame;
  const columnsWord = countWord(plan.grid.columns);
  const rowsWord = countWord(plan.grid.rows);

  const symbolById = new Map(plan.symbols.map(s => [s.id, s.name]));
  const conceptIds = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
  const sixKinds = conceptIds.map(id => symbolById.get(id) ?? id).join(', ');
  const target = plan.host ? 'the character' : 'the frame';

  return `${prefix}. Straight-on landscape slot game illustration. `
    + 'Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. '
    + 'Nothing overlaps them or obscures their feet or edges. '
    + 'The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. '
    + `Place ${leftPiece} on the left, the ${frame} in the center, and ${rightPiece} on the right. `
    + `The center is a wide flat dark reel window holding exactly ${columnsWord} tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers and no boxes around the symbols. `
    + `Each reel shows ${rowsWord} symbols stacked one above another with even spacing, so the symbols line up in ${rowsWord} even rows: ${columnsWord} symbols across and ${rowsWord} down. `
    + `The symbols repeat ${sixKinds}. `
    + 'Every symbol is bright and clearly lit against the dark reel behind it. '
    + `Every symbol is drawn in the same ${look.style} as ${target}: ${look.form}, ${look.material}, ${look.light}, and ${look.line}. `
    + 'Leave clear open scenery above the board. No logo, text, letters or numbers anywhere.';
}
