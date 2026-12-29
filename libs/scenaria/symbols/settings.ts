import { z } from 'zod';
import { DEFAULT_SYMBOL_BOARD_OPENING, formatSymbolSheetPrompt, SymbolLook } from '../contracts/operations.ts';
import { Region } from '@slotbench/scene';
import type { GamePlan } from '../contracts/tries.ts';

export const SYMBOL_SETTINGS_VERSION = 'v1';
export { SymbolLook };
export const buildSymbolSheetPrompt = formatSymbolSheetPrompt;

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
  defaultBoardOpening: Region,
  finishLimits: FinishLimits,
});
export type SymbolSettings = z.infer<typeof SymbolSettings>;

export const defaultSymbolSettings: SymbolSettings = Object.freeze({
  version: SYMBOL_SETTINGS_VERSION,
  defaultSource: DEFAULT_SYMBOL_SOURCE,
  defaultFinish: DEFAULT_SYMBOL_FINISH,
  defaultBoardOpening: DEFAULT_SYMBOL_BOARD_OPENING,
  finishLimits: DEFAULT_FINISH_LIMITS,
});

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six',
  'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
] as const;

function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

export function buildSymbolConceptInstructions(plan: GamePlan, lookInput: SymbolLook): string {
  const look = SymbolLook.parse(lookInput);
  if (!plan.host?.trim()) {
    throw new Error('GamePlan.host is required for symbol concept instructions');
  }
  if (!plan.sidePiece?.trim()) {
    throw new Error('GamePlan.sidePiece is required for symbol concept instructions');
  }
  const symbolById = new Map(plan.symbols.map(s => [s.id, s.name]));
  const conceptIds = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
  const distinctNames = new Set(conceptIds.map(id => (symbolById.get(id) ?? id).trim().toLowerCase()));
  if (conceptIds.length !== 6 || distinctNames.size !== 6) {
    throw new Error('Expected 6 distinct concept symbols for symbol concept instructions');
  }
  const prefix = [plan.placeAndMood, plan.artStyle, plan.colors].filter(Boolean).join(', ');
  const leftPiece = plan.host.trim();
  const rightPiece = plan.sidePiece.trim();
  const rawFrame = (plan.frame ?? 'ornate surround').trim();
  const frame = rawFrame.toLowerCase().startsWith('the ') ? rawFrame.slice(4) : rawFrame;
  const columnsWord = countWord(plan.grid.columns);
  const rowsWord = countWord(plan.grid.rows);
  const sixKinds = conceptIds.map(id => symbolById.get(id) ?? id).join(', ');
  const target = 'the character';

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
