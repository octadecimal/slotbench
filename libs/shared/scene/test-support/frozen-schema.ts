// Frozen copy of @slotbench/scene's schema from commit 8872d06f (test-only; never shipped).
import { z } from "zod";

export const Id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
export type Id = z.infer<typeof Id>;

export const Point = z.strictObject({ x: z.number(), y: z.number() });
export type Point = z.infer<typeof Point>;

export const Dimensions = z.strictObject({
  width: z.int().positive(),
  height: z.int().positive(),
});
export type Dimensions = z.infer<typeof Dimensions>;

export const Region = Dimensions.extend({
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
});
export type Region = z.infer<typeof Region>;

export function contains(size: Dimensions, region: Region): boolean {
  return (
    region.x + region.width <= size.width &&
    region.y + region.height <= size.height
  );
}

export const CropTransform = z
  .strictObject({
    source: Dimensions,
    region: Region,
    output: Dimensions,
  })
  .refine(
    (crop) => contains(crop.source, crop.region),
    "Crop exceeds source dimensions",
  );
export type CropTransform = z.infer<typeof CropTransform>;

const cells = z.strictObject({
  opening: Region,
  columns: z.int().positive(),
  rows: z.int().positive(),
  symbols: z.array(Id),
});
const filled = (grid: z.infer<typeof cells>) =>
  grid.symbols.length === grid.columns * grid.rows;
const unfilled = "Expected one symbol per cell";

export const GridPlacement = cells.refine(filled, unfilled);
export type GridPlacement = z.infer<typeof GridPlacement>;

export const Grid = cells
  .extend({
    maskId: Id.optional(),
  })
  .refine(filled, unfilled);
export type Grid = z.infer<typeof Grid>;

export const Transform = z.strictObject({
  position: Point,
  scaleX: z.number().positive(),
  scaleY: z.number().positive(),
  rotation: z.number(),
});
export type Transform = z.infer<typeof Transform>;

export const SceneIdentity = z.strictObject({ projectId: Id, sceneId: Id });
export type SceneIdentity = z.infer<typeof SceneIdentity>;

const named = { id: Id, name: z.string().trim().min(1) };
const children = z.array(Id).min(1);
const group = z.strictObject({ ...named, kind: z.literal("group"), children });
const reels = z.strictObject({ ...named, kind: z.literal("reels") });

type TreeNode = { id: string; kind: string; children?: string[] };

function validTree({
  roots,
  elements,
}: {
  roots: string[];
  elements: TreeNode[];
}): boolean {
  const nodes = new Map(elements.map((node) => [node.id, node]));
  if (nodes.size !== elements.length) return false;
  const pending = [...roots];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    const node = nodes.get(id);
    if (!node || visited.has(id)) return false;
    visited.add(id);
    for (const child of node.children ?? []) pending.push(child);
  }
  return visited.size === elements.length;
}

function validRoles({
  roots,
  elements,
}: {
  roots: string[];
  elements: TreeNode[];
}): boolean {
  const ids = (kind: string) =>
    elements.filter((e) => e.kind === kind).map((e) => e.id);
  const [reelsList, foregrounds, panels] = [
    ids("reels"),
    ids("foreground"),
    ids("panel"),
  ];
  return (
    ids("background").length === 1 &&
    reelsList.length === 1 &&
    ids("frame").length <= 1 &&
    foregrounds.length <= 1 &&
    foregrounds.every((id) => roots.includes(id)) &&
    panels.length <= 1 &&
    panels.every((id) =>
      elements.some(
        (e) => e.children?.includes(id) && e.children.includes(reelsList[0]!),
      ),
    )
  );
}

export const VariantRef = z.strictObject({
  id: Id,
  assetId: Id,
  sourceId: Id,
  crop: CropTransform,
  pivot: Point,
  maskId: Id.optional(),
  effects: z.strictObject({ shadow: Id, glow: Id }).optional(),
});
export type VariantRef = z.infer<typeof VariantRef>;

export const Lock = z.enum(["layout", "artwork", "all"]);
export type Lock = z.infer<typeof Lock>;

const instance = { ...named, lock: Lock.optional() };
const binding = {
  assetId: Id,
  variantId: Id,
  pivots: z.record(Id, Point).optional(),
};
export const Element = z.discriminatedUnion("kind", [
  group.extend(instance),
  reels.extend(instance),
  z.strictObject({
    ...instance,
    kind: z.enum(["background", "frame", "foreground", "panel"]),
    ...binding,
  }),
  z.strictObject({
    ...instance,
    kind: z.literal("prop"),
    ...binding,
    children,
  }),
  z.strictObject({ ...instance, kind: z.literal("artwork") }),
  z.strictObject({
    ...instance,
    kind: z.enum(["shadow", "glow"]),
    tint: z.string().regex(/^#[\da-fA-F]{6}$/),
  }),
]);
export type Element = z.infer<typeof Element>;

export const Hierarchy = z
  .strictObject({ roots: children, elements: z.array(Element) })
  .refine(validTree, "Invalid hierarchy or references")
  .refine(
    validRoles,
    "Expected one background and reels, at most one frame and foreground, and a panel only beside the reels",
  )
  .refine(({ elements }) => {
    const kinds = new Map(elements.map((e) => [e.id, e.kind]));
    const spriteKinds = ["artwork", "glow", "shadow"];
    const sprites = elements.filter((e) => spriteKinds.includes(e.kind));
    const props = elements.filter((e) => e.kind === "prop");
    return (
      sprites.length === props.length * spriteKinds.length &&
      props.every((prop) => {
        const actual = prop.children.map((id) => kinds.get(id));
        return (
          actual.length === spriteKinds.length &&
          spriteKinds.every((kind) => actual.some((k) => k === kind))
        );
      })
    );
  }, "Each prop must own one artwork, glow and shadow sprite");
export type Hierarchy = z.infer<typeof Hierarchy>;

export const Placement = Transform.extend({
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
});
export type Placement = z.infer<typeof Placement>;

export const Layout = z
  .strictObject({
    size: Dimensions,
    safeArea: Region,
    placements: z.record(Id, Placement),
  })
  .refine(
    (layout) => contains(layout.size, layout.safeArea),
    "Safe area exceeds layout",
  );
export type Layout = z.infer<typeof Layout>;

export const UnbuiltScene = SceneIdentity.extend({
  state: z.literal("unbuilt"),
});
export type UnbuiltScene = z.infer<typeof UnbuiltScene>;

export const BuiltScene = SceneIdentity.extend({
  state: z.literal("built"),
  schemaVersion: z.literal(1),
  revisionId: Id,
  hierarchy: Hierarchy,
  layouts: z.strictObject({ landscape: Layout }),
  grid: Grid,
  variants: z.array(VariantRef).refine((variants) => {
    const sizes = new Map<string, Dimensions>();
    for (const {
      sourceId,
      crop: { source },
    } of variants) {
      const known = sizes.get(sourceId);
      if (
        known &&
        (known.width !== source.width || known.height !== source.height)
      ) {
        return false;
      }
      sizes.set(sourceId, source);
    }
    return true;
  }, "Variants of the same source must agree on its dimensions"),
})
  .refine(
    ({ grid, layouts }) => contains(layouts.landscape.size, grid.opening),
    "Opening exceeds layout",
  )
  .refine(({ hierarchy, layouts }) => {
    const { placements } = layouts.landscape;
    return (
      Object.keys(placements).length === hierarchy.elements.length &&
      hierarchy.elements.every((e) => Object.hasOwn(placements, e.id))
    );
  }, "Expected one placement for each element")
  .refine(({ hierarchy, variants }) => {
    const byId = new Map(variants.map((v) => [v.id, v]));
    const assets = new Set<string>();
    const props = new Set<string>();
    const cutouts = new Set<string>();
    for (const e of hierarchy.elements) {
      if (!("variantId" in e)) continue;
      if (byId.get(e.variantId)?.assetId !== e.assetId) return false;
      if (
        Object.keys(e.pivots ?? {}).some(
          (id) => byId.get(id)?.assetId !== e.assetId,
        )
      ) {
        return false;
      }
      assets.add(e.assetId);
      if (e.kind === "prop") props.add(e.assetId);
      if (e.kind === "foreground" || e.kind === "panel") cutouts.add(e.assetId);
    }
    return (
      byId.size === variants.length &&
      variants.every(
        (v) =>
          assets.has(v.assetId) &&
          (!props.has(v.assetId) || v.effects !== undefined) &&
          (!cutouts.has(v.assetId) ||
            (v.maskId !== undefined && v.effects === undefined)),
      )
    );
  }, "Invalid variant binding or masks");
export type BuiltScene = z.infer<typeof BuiltScene>;

export const SceneDocument = z.discriminatedUnion("state", [
  UnbuiltScene,
  BuiltScene,
]);
export type SceneDocument = z.infer<typeof SceneDocument>;
