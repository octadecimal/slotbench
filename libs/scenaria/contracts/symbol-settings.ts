import { Region } from '@slotbench/scene';
import { z } from 'zod';

export const SYMBOL_SETTINGS_VERSION = 'v2';
export const CONCEPT_MAX_FILE_BYTES = 8 * 1024 * 1024;

export function validateSymbolShape(
  raw: string,
  symbolLabel: string,
): { ok: true; value: string } | { ok: false; message: string } {
  if (/[\r\n\v\f\u0085\u2028\u2029]/.test(raw)) {
    return { ok: false, message: `Shape for "${symbolLabel}" must be one line without line breaks` };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: `Shape for "${symbolLabel}" cannot be empty` };
  }
  if (trimmed.length > 120) {
    return { ok: false, message: `Shape for "${symbolLabel}" must be at most 120 characters` };
  }
  if (/[,;:.]/.test(trimmed)) {
    return { ok: false, message: `Shape for "${symbolLabel}" cannot contain commas, semicolons, colons, or full stops` };
  }
  return { ok: true, value: trimmed };
}

const lookText = z.string().trim().min(1, 'Required').max(240);
export const SymbolLook = z.strictObject({
  style: lookText,
  line: lookText.refine(
    value => value.toLowerCase() !== 'none',
    'Line must be a descriptive phrase (for example "no outline around any symbol"), not bare "none"',
  ),
  form: lookText,
  material: lookText,
  light: lookText,
});
export type SymbolLook = z.infer<typeof SymbolLook>;

export const DEFAULT_SYMBOL_BOARD_OPENING = Object.freeze({
  x: 312, y: 166, width: 528, height: 328,
} as const);

export function regionContains(outer: Region, inner: Region): boolean {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

export function referenceContainsOpening(
  referenceRegion: Region,
  opening: Region,
  requireLarger = true,
): boolean {
  return regionContains(referenceRegion, opening)
    && (!requireLarger || referenceRegion.width > opening.width || referenceRegion.height > opening.height);
}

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

export interface SheetPromptInput {
  readonly symbolNames: readonly string[];
  readonly symbolShapes?: readonly (string | null | undefined)[] | undefined;
  readonly look: SymbolLook;
  readonly boardState: 'with_symbols' | 'empty_reels';
  readonly hasFigure?: boolean;
}

export interface SymbolConceptPlanInput {
  readonly placeAndMood: string;
  readonly artStyle?: string | undefined;
  readonly colors?: string | undefined;
  readonly host?: string | undefined;
  readonly sidePiece?: string | undefined;
  readonly frame?: string | undefined;
  readonly grid: { readonly columns: number; readonly rows: number };
  readonly symbols: readonly { readonly id: string; readonly name: string; readonly shape?: string | undefined }[];
  readonly conceptSymbols?: readonly string[] | undefined;
}

function formatSymbolWithShape(name: string, shape?: string | null): string {
  const trimmed = shape?.trim();
  return trimmed ? `${name} shaped like ${trimmed}` : name;
}

export function formatSymbolSheetPrompt(input: SheetPromptInput): string {
  if (input.symbolNames.length !== 6) {
    throw new RangeError('Expected exactly 6 symbol names for a symbol sheet');
  }
  const look = SymbolLook.parse(input.look);
  const hasFigure = input.hasFigure ?? true;
  const follow = input.boardState === 'with_symbols'
    ? (hasFigure ? 'the symbols and the character' : 'the symbols and the frame')
    : (hasFigure ? 'the character' : 'the frame');
  const formattedNames = input.symbolNames.map((name, i) => formatSymbolWithShape(name, input.symbolShapes?.[i]));

  return `A sheet of six large game symbols in two rows of three on a plain flat dark ground, evenly spaced and not touching: ${formattedNames.join(', ')}. `
    + `Draw them in exactly the same ${look.style} as ${follow} in this picture: ${look.form}, ${look.material}, ${look.light}, and ${look.line}. `
    + 'Each symbol is large and complete. No frame, no board, no scenery, no text.';
}

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six',
  'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
] as const;

function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

export function buildSymbolConceptInstructions(plan: SymbolConceptPlanInput, lookInput: SymbolLook): string {
  const look = SymbolLook.parse(lookInput);
  if (!plan.host?.trim()) {
    throw new Error('GamePlan.host is required for symbol concept instructions');
  }
  if (!plan.sidePiece?.trim()) {
    throw new Error('GamePlan.sidePiece is required for symbol concept instructions');
  }
  const symbolById = new Map(plan.symbols.map(s => [s.id, s]));
  const conceptIds = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
  const distinctNames = new Set(conceptIds.map(id => (symbolById.get(id)?.name ?? id).trim().toLowerCase()));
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
  const sixKinds = conceptIds.map(id => {
    const sym = symbolById.get(id);
    return sym ? formatSymbolWithShape(sym.name, sym.shape) : id;
  }).join(', ');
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

export const SymbolSettings = z.strictObject({
  version: z.string().min(1),
  defaultSource: z.enum(['sheet', 'lifted']),
  defaultFinish: z.enum(['matched', 'none']),
  defaultBoardOpening: Region,
  finishLimits: FinishLimits,
});
export type SymbolSettingsData = z.infer<typeof SymbolSettings>;

export interface VersionedSymbolSettings extends SymbolSettingsData {
  readonly sheetPrompt: (input: SheetPromptInput) => string;
  readonly conceptInstructions: (plan: SymbolConceptPlanInput, look: SymbolLook) => string;
}

export function createSymbolSettings(
  overrides: Partial<VersionedSymbolSettings> = {},
): VersionedSymbolSettings {
  const base = SymbolSettings.parse({
    version: overrides.version ?? SYMBOL_SETTINGS_VERSION,
    defaultSource: overrides.defaultSource ?? DEFAULT_SYMBOL_SOURCE,
    defaultFinish: overrides.defaultFinish ?? DEFAULT_SYMBOL_FINISH,
    defaultBoardOpening: overrides.defaultBoardOpening ?? DEFAULT_SYMBOL_BOARD_OPENING,
    finishLimits: overrides.finishLimits ?? DEFAULT_FINISH_LIMITS,
  });
  return Object.freeze({
    ...base,
    sheetPrompt: overrides.sheetPrompt ?? formatSymbolSheetPrompt,
    conceptInstructions: overrides.conceptInstructions ?? buildSymbolConceptInstructions,
  });
}

export const defaultSymbolSettings: VersionedSymbolSettings = createSymbolSettings();

export interface ExecutableSymbolSheetCheck {
  readonly promptVersion: string;
  readonly prompt: string;
  readonly symbolNames: readonly string[];
  readonly symbolShapes?: readonly (string | null | undefined)[] | undefined;
  readonly look: SymbolLook;
  readonly boardState: 'with_symbols' | 'empty_reels';
  readonly hasFigure?: boolean;
  readonly referenceRegion?: Region | undefined;
  readonly boardOpening?: Region | undefined;
}

export function validExecutableSymbolSheet(
  operation: ExecutableSymbolSheetCheck,
  settings: VersionedSymbolSettings = defaultSymbolSettings,
): boolean {
  if (operation.symbolNames.length !== 6 || !SymbolLook.safeParse(operation.look).success) {
    return false;
  }
  const opening = operation.boardOpening ?? settings.defaultBoardOpening;
  return operation.promptVersion === settings.version
    && operation.prompt === settings.sheetPrompt(operation)
    && (!operation.referenceRegion || referenceContainsOpening(operation.referenceRegion, opening, operation.hasFigure ?? true));
}
