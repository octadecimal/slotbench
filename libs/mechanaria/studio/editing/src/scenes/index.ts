import type { CheckedScene } from "mechanaria-engine-core/game-check";

export interface StudioScene extends CheckedScene {
  readonly id: string;
  readonly revision: string;
  readonly grid: { readonly columns: number; readonly rows: number };
  /** The ids of the symbols that have a picture. */
  readonly symbols: readonly string[];
  /** Front first. */
  readonly elements: readonly StudioElement[];
}

export interface StudioElement {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly children: readonly StudioElement[];
}
