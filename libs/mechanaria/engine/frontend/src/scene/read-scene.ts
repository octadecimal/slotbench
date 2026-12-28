import {
  BuiltScene,
  drawScene,
  type Clip,
  type DrawnCell,
  type Element,
  type Matrix,
  type Placement,
  type SceneNode,
  type Sprite,
} from "@slotbench/scene";
import { check, mustPass } from "mechanaria-engine-core/contract";
import type { Box } from "mechanaria-engine-core/systems/frontend/stage";
import { boxThrough, relative } from "./matrix.ts";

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
  };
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

export interface Scene extends SceneLayout {
  readonly portrait?: SceneLayout;
}

/** Reads a scene document through `@slotbench/scene`. Throws when it cannot be drawn. */
export function readScene(json: unknown): Scene {
  const document = mustPass("The scene", check(BuiltScene, json));
  const lights = document.hierarchy.elements.filter((e) => e.kind === "light");
  if (lights.length)
    throw new RangeError(
      `Mechanaria cannot draw scene light ${lights.map((e) => `"${e.id}"`).join(", ")}`,
    );
  const { landscape: wide, portrait: upright } = document.layouts;
  const landscape = readLayout(document, "landscape", wide);
  return upright
    ? { ...landscape, portrait: readLayout(document, "portrait", upright) }
    : landscape;
}

function readLayout(
  document: BuiltScene,
  name: "landscape" | "portrait",
  layout: BuiltScene["layouts"]["landscape"],
): SceneLayout {
  const { hierarchy, layouts, grid } = document;
  const { size, safeArea, placements } = layout;
  const drawn = drawScene(document, 0, { layout: name });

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
      { layout: name },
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

  return {
    id: document.sceneId,
    revision: document.revisionId,
    size,
    origin: { x: safeArea.x, y: safeArea.y },
    safeArea,
    grid: { opening: grid.opening, columns: grid.columns, rows: grid.rows },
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
