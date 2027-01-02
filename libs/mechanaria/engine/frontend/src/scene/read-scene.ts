import type { MotionDocument } from "@slotbench/motion";
import {
  BuiltScene,
  drawScene,
  gridForLayout,
  gridSprites,
  sceneWarnings,
  type Clip,
  type DrawnCell,
  type Element,
  type Matrix,
  type Look,
  type Placement,
  type SceneNode,
  type Sprite,
} from "@slotbench/scene";
import { check, mustPass } from "mechanaria-engine-core/contract";
import type {
  Box,
  ClipFact,
  SymbolMaterial,
} from "mechanaria-engine-core/systems/frontend/stage";
import { boxThrough, relative } from "./matrix.ts";
import { reelStripPadding } from "./geometry.ts";

/** Where an element is at rest, from its parent. */
export type { Placement };

/** An image as an element shows it. */
export interface SceneImage {
  readonly id: string;
  /** In pixels of the image. */
  readonly width: number;
  readonly height: number;
  /** What it covers, in the element's own coordinates. */
  readonly box: Box;
  readonly tint: string;
}

export interface SceneSymbolImage {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly tint: string;
  /** From the cell's center to the image's top-left, in landscape scene pixels. */
  readonly transform: Matrix;
}

export interface SceneSymbolLook {
  readonly id: string;
  readonly symbol: SceneSymbolImage;
  readonly shadow?: SceneSymbolImage;
  readonly material?: SymbolMaterial;
}

export interface SceneElement {
  readonly id: string;
  readonly name: string;
  readonly kind: Element["kind"];
  readonly placement: Placement;
  readonly image?: SceneImage;
  /** Front first. */
  readonly children: readonly SceneElement[];
}

/** A scene as plain data, validated and drawn at rest by `@slotbench/scene`. */
export interface SceneLayout {
  readonly id: string;
  readonly revision: string;
  readonly size: { readonly width: number; readonly height: number };
  /** Where 0, 0 of the outermost elements is. */
  readonly origin: { readonly x: number; readonly y: number };
  readonly safeArea: Box;
  /** In scene pixels. */
  readonly grid: {
    readonly opening: Box;
    readonly columns: number;
    readonly rows: number;
    /** The scene's grid at rest: a list for each reel, from the top. Empty when the scene lists no symbols. */
    readonly rest: readonly (readonly string[])[];
  };
  /** Listed symbol pictures and their shadows, by symbol id. */
  readonly symbols: ReadonlyMap<string, SceneSymbolLook>;
  /** Front first. */
  readonly elements: readonly SceneElement[];
  /** World transforms, opacity and visibility from `drawScene`. */
  readonly nodes: ReadonlyMap<string, SceneNode>;
  /** Visible sprites at rest in back-to-front order, from `drawScene`. */
  readonly sprites: readonly Sprite[];
  /** Each drawable element's rest sprite, including ones hidden at rest. */
  readonly elementSprites: ReadonlyMap<string, Sprite>;
  /** Rest reel cell sprites from `drawScene`, in row-major order. */
  readonly reelSprites: readonly Sprite[];
  /** Grid cells from `drawScene`, in row-major order. */
  readonly cells: readonly DrawnCell[];
  /** Whether the scene is drawn smoothly. */
  readonly smooth: boolean;
  /** Reel mask clip from `drawScene` when the grid carries a `maskId`. */
  readonly reelClip?: Clip;
}

export interface SceneAnimationWarning {
  readonly kind: "animation";
  readonly message: string;
  readonly file?: string;
  readonly path?: readonly (string | number)[];
  readonly code?: string;
}

export type SceneWarning =
  ReturnType<typeof sceneWarnings>[number] | SceneAnimationWarning;

export interface SceneMotion {
  readonly document: MotionDocument;
  readonly checksum: string;
  readonly clips: readonly ClipFact[];
  readonly pictures: readonly string[];
}

export interface Scene extends SceneLayout {
  readonly document: BuiltScene;
  readonly portrait?: SceneLayout;
  readonly portraitRowsScaled?: boolean;
  readonly looks?: ReadonlyMap<
    string,
    { readonly landscape: SceneLayout; readonly portrait?: SceneLayout }
  >;
  readonly clips?: readonly ClipFact[];
  readonly motion?: SceneMotion;
  readonly warnings?: readonly SceneWarning[];
  /** The rows beyond the reel opening that the pictures of the symbols need. */
  readonly reelPadding?: ReturnType<typeof reelStripPadding>;
}

/** Reads a scene document through `@slotbench/scene`. Throws when it cannot be drawn. */
export function readScene(json: unknown): Scene {
  const document = mustPass("The scene", check(BuiltScene, json));
  const portraitRowsScaled = (document.layouts.portrait?.rowScale ?? 1) !== 1;
  if (portraitRowsScaled) {
    const { maskId, symbols } = document.grid;
    if (maskId !== undefined) {
      throw new RangeError(
        `Mechanaria cannot draw layouts.portrait.rowScale with reel mask "${maskId}"`,
      );
    }
    const pictured = new Set(document.symbols?.map(({ id }) => id));
    const missing = symbols.find((id) => !pictured.has(id));
    if (missing !== undefined) {
      throw new RangeError(
        `Mechanaria cannot draw layouts.portrait.rowScale because symbol "${missing}" has no picture`,
      );
    }
  }
  const lights = document.hierarchy.elements.filter((e) => e.kind === "light");
  if (lights.length)
    throw new RangeError(
      `Mechanaria cannot draw scene light ${lights.map((e) => `"${e.id}"`).join(", ")}`,
    );
  if (document.night !== undefined)
    throw new RangeError("Mechanaria cannot draw scene night");
  const { landscape: wide, portrait: upright } = document.layouts;
  const portraitGrid = gridForLayout(document, "portrait");
  const forLook = (look?: Look) => {
    const symbols = readSymbols(document, document.grid, look);
    return {
      landscape: readLayout(document, "landscape", wide, symbols, look),
      ...(upright && {
        portrait: readLayout(
          document,
          "portrait",
          upright,
          portraitGrid === document.grid
            ? symbols
            : readSymbols(document, portraitGrid, look),
          look,
        ),
      }),
    };
  };
  const { landscape, portrait } = forLook();
  const warnings = sceneWarnings(document);
  const scene: Scene = {
    ...landscape,
    document,
    ...(portrait && { portrait }),
    ...(portraitRowsScaled && { portraitRowsScaled }),
    ...(document.looks?.length && {
      looks: new Map(document.looks.map((look) => [look.id, forLook(look)])),
    }),
    ...(warnings.length && { warnings }),
  };
  return { ...scene, reelPadding: reelStripPadding(scene) };
}

function readSymbols(
  document: BuiltScene,
  grid: BuiltScene["grid"],
  look?: Look,
): ReadonlyMap<string, SceneSymbolLook> {
  const { hierarchy, layouts, variants, symbols } = document;
  if (!symbols || symbols.length === 0) return new Map();
  const reelsElement = hierarchy.elements.find((e) => e.kind === "reels");
  if (!reelsElement) return new Map();
  const cellWidth = grid.opening.width / grid.columns;
  const cellHeight = grid.opening.height / grid.rows;
  const cx = grid.opening.x + cellWidth / 2;
  const cy = grid.opening.y + cellHeight / 2;
  const fromCenter = (sprite: Sprite): SceneSymbolImage => ({
    id: sprite.imageId,
    width: sprite.size.width,
    height: sprite.size.height,
    tint: sprite.tint,
    transform: {
      ...sprite.transform,
      tx: sprite.transform.tx - cx,
      ty: sprite.transform.ty - cy,
    },
  });
  const result = new Map<string, SceneSymbolLook>();
  for (const sym of symbols) {
    const sprites = gridSprites(
      {
        ...grid,
        symbols: Array.from({ length: grid.columns * grid.rows }, () => sym.id),
      },
      layouts.landscape.size,
      reelsElement.id,
      0,
      { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      1,
      { symbols, variants, ...(look && { look }) },
    );
    const symbolSprite = sprites.find((s) => s.kind === "reels" && !s.extra);
    if (!symbolSprite) continue;
    const shadowSprite = sprites.find(
      (s) => s.kind === "symbolShadow" && !s.extra,
    );
    result.set(sym.id, {
      id: sym.id,
      symbol: fromCenter(symbolSprite),
      ...(shadowSprite && { shadow: fromCenter(shadowSprite) }),
      ...(sym.material && { material: sym.material }),
    });
  }
  return result;
}

function readLayout(
  document: BuiltScene,
  name: "landscape" | "portrait",
  layout: BuiltScene["layouts"]["landscape"],
  symbols: ReadonlyMap<string, SceneSymbolLook>,
  look?: Look,
): SceneLayout {
  const { hierarchy, layouts } = document;
  const grid = gridForLayout(document, name);
  const { size, safeArea, placements } = layout;
  const options = { layout: name, ...(look && { look: look.id }) };
  const drawn = drawScene(document, 0, options);

  const elementSprites = new Map<string, Sprite>();
  for (const sprite of drawn.sprites) {
    if (sprite.kind !== "reels" && sprite.kind !== "symbolShadow") {
      elementSprites.set(sprite.elementId, sprite);
    }
  }
  let reelSprites = drawn.sprites.filter(
    (sprite) => sprite.kind === "reels" && !sprite.extra,
  );

  // `drawScene` omits hidden elements. Draw once with every element visible only to
  // collect sprites for elements that a module may reveal later.
  const hasHidden = Object.values(placements).some(
    (placement) => !placement.visible,
  );
  if (hasHidden) {
    const visiblePlacements = Object.fromEntries(
      Object.entries(placements).map(([id, placement]) => [
        id,
        { ...placement, visible: true },
      ]),
    );
    const allVisible = drawScene(
      {
        ...document,
        layouts: {
          ...layouts,
          [name]: { ...layout, placements: visiblePlacements },
        },
      },
      0,
      options,
    );
    for (const sprite of allVisible.sprites) {
      if (
        sprite.kind !== "reels" &&
        sprite.kind !== "symbolShadow" &&
        !elementSprites.has(sprite.elementId)
      ) {
        elementSprites.set(sprite.elementId, sprite);
      }
    }
    if (reelSprites.length === 0) {
      reelSprites = allVisible.sprites.filter(
        (sprite) => sprite.kind === "reels" && !sprite.extra,
      );
    }
  }

  const records = new Map(
    hierarchy.elements.map((element) => [element.id, element]),
  );

  const imageOf = (id: string): SceneImage | undefined => {
    const sprite = elementSprites.get(id);
    if (!sprite) return undefined;
    const node = drawn.nodes.get(id);
    if (!node) throw new Error(`"${id}" was not drawn.`);
    const local: Matrix = relative(node.world, sprite.transform);
    return {
      id: sprite.imageId,
      width: sprite.size.width,
      height: sprite.size.height,
      box: boxThrough(local, {
        x: 0,
        y: 0,
        width: sprite.size.width,
        height: sprite.size.height,
      }),
      tint: sprite.tint,
    };
  };

  const read = (id: string): SceneElement => {
    const record = records.get(id);
    const placement = placements[id];
    if (!record || !placement) {
      throw new Error(`The scene has no element or no place for "${id}".`);
    }
    const image = imageOf(id);
    const inside = "children" in record ? record.children : [];
    return {
      id,
      name: record.name,
      kind: record.kind,
      placement,
      ...(image && { image }),
      children: inside.map(read),
    };
  };

  const reelClip = reelSprites[0]?.clip;
  const rest =
    symbols.size > 0
      ? Array.from({ length: grid.columns }, (_, column) =>
          Array.from(
            { length: grid.rows },
            (_, row) => grid.symbols[row * grid.columns + column]!,
          ),
        )
      : [];

  return {
    id: document.sceneId,
    revision: document.revisionId,
    size,
    origin: { x: safeArea.x, y: safeArea.y },
    safeArea,
    grid: {
      opening: grid.opening,
      columns: grid.columns,
      rows: grid.rows,
      rest,
    },
    symbols,
    elements: hierarchy.roots.map(read),
    nodes: drawn.nodes,
    sprites: drawn.sprites,
    elementSprites,
    reelSprites,
    cells: drawn.cells,
    smooth: drawn.smooth,
    ...(reelClip?.imageId !== undefined && { reelClip }),
  };
}

/** Image ids required by the resting scene itself (variants, masks, and grid mask). */
export function requiredSceneImages(document: BuiltScene): Set<string> {
  const ids = new Set<string>();
  for (const { id, maskId, effects } of document.variants) {
    ids.add(id);
    if (maskId) ids.add(maskId);
    if (effects) {
      ids.add(effects.shadow);
      ids.add(effects.glow);
    }
  }
  if (document.grid.maskId) ids.add(document.grid.maskId);
  return ids;
}

/** Image ids referenced only by a scene's animations and not by the resting scene. */
export function animationOnlyImages(scene: Scene): Set<string> {
  const required = requiredSceneImages(scene.document);
  const ids = new Set<string>();
  for (const id of scene.document.animation?.pictures ?? []) {
    if (!required.has(id)) ids.add(id);
  }
  for (const id of scene.motion?.pictures ?? []) {
    if (!required.has(id)) ids.add(id);
  }
  return ids;
}

/**
 * Lazily loads `@slotbench/motion` only when a scene declares `animation`, reads the
 * motion document returned by `fetchMotion`, validates it, and attaches it to `scene`.
 * A scene without `animation` returns immediately without loading any motion code.
 * Any fetch, import, or validation failure leaves the scene resting with one warning.
 */
export async function attachSceneMotion(
  scene: Scene,
  fetchMotion: (motionFile: string) => Promise<{
    readonly raw?: unknown;
    readonly readProblem?: string;
  }>,
): Promise<Scene> {
  const checksum = scene.document.animation?.motion;
  if (checksum === undefined) return scene;
  const motionFile = `scene/motion-${checksum.slice(0, 8)}.json`;
  try {
    const { raw, readProblem } = await fetchMotion(motionFile);
    if (readProblem !== undefined) {
      return {
        ...scene,
        warnings: [
          ...(scene.warnings ?? []),
          {
            kind: "animation",
            file: motionFile,
            message: `${motionFile}: ${readProblem}`,
          },
        ],
      };
    }
    const { loadSceneMotion } = await import("../motion/index.ts");
    return await loadSceneMotion(scene, raw, motionFile);
  } catch (error) {
    return {
      ...scene,
      warnings: [
        ...(scene.warnings ?? []),
        {
          kind: "animation",
          file: motionFile,
          message: `${motionFile}: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
}
