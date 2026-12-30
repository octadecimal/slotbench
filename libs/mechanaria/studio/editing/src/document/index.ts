import type {
  Fields,
  ModuleDescriptor,
  Problem,
  Reference,
  ReferenceTarget,
  Setting,
  SystemDescriptor,
} from "mechanaria-engine-core/contract";
import type { Face, Game, World } from "mechanaria-engine-core/document";
import type { ResolvedGroup } from "mechanaria-engine-core/graph";
import type { MathFacts } from "mechanaria-engine-core/math";
import type { CheckedScene } from "mechanaria-engine-core/game-check";
import type { Address, Command } from "../commands/index.ts";
import type { Readable } from "../readable/index.ts";

export interface SettingRow {
  readonly name: string;
  /** Type, title, unit, limits. */
  readonly setting: Setting;
  readonly value: string | number | boolean;
  /** What it would be without this game's override. */
  readonly standard: string | number | boolean;
  readonly changed: boolean;
  /** Missing when this game cannot set it here. */
  readonly at?: Address;
}

export interface ReferenceRow {
  readonly name: string;
  readonly reference: Reference;
  readonly target?: ReferenceTarget;
  /** Who set it, or `name` when it was found by its name. */
  readonly from: "game" | "library" | "name" | "unset";
  readonly at: Address;
}

export interface ModuleNode {
  /** Unique, the core's `Place.path`. */
  readonly path: string;
  readonly kind: "game" | "group" | "module";
  readonly title: string;
  readonly about?: string;
  readonly library?: { readonly name: string; readonly version: string };
  /** Inside a linked library group. */
  readonly inside: boolean;
  readonly face: Face;
  readonly drawnByCode: ModuleDescriptor["drawnByCode"];
  readonly settings: readonly SettingRow[];
  readonly references: readonly ReferenceRow[];
  readonly orchestrations: readonly {
    readonly at: string;
    readonly title: string;
  }[];
  readonly children: readonly ModuleNode[];
}

/** What the document means. Worked out again after each change. */
export interface Reading {
  /** The game's frontend graph. */
  readonly top: ModuleNode;
  readonly systems: readonly SystemDescriptor[];
  /** Every model field, the engine's too. */
  readonly fields: Fields;
  // For the folders of editing that work out more, such as the mode map.
  readonly graph: ResolvedGroup;
  readonly world: World;
  readonly math: MathFacts;
  readonly scenes: Readonly<Record<string, CheckedScene>>;
  /** From the core's `gameCheck`. */
  readonly errors: readonly Problem[];
  readonly warnings: readonly Problem[];
}

export interface DocumentState {
  /** Read with the core's schema, defaults filled in. */
  readonly game: Game;
  readonly reading: Reading;
  readonly file: "saved" | "unsaved" | "saving" | "changed-on-disk" | "failed";
  readonly reloading?: true;
  /** Why saving or reloading failed. */
  readonly message?: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface StudioDocument extends Readable<DocumentState> {
  /** Empty when it was done. */
  run(command: Command, gesture?: string): readonly Problem[];
  undo(): void;
  redo(): void;
  /** The result is in the state. A call during a save runs one follow-up save if anything changed. */
  save(): Promise<void>;
  /** Drops unsaved changes and the undo list. */
  reload(): Promise<void>;
}
