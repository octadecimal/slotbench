import { z } from "zod";
import {
  contains,
  CropTransform,
  Dimensions,
  Grid,
  Id,
  Point,
  Region,
  SymbolId,
  Transform,
} from "./geometry.js";
import { provisionalSymbols } from "./symbols.js";

export const SceneIdentity = z.strictObject({ projectId: Id, sceneId: Id });
export type SceneIdentity = z.infer<typeof SceneIdentity>;

export const Color = z.string().regex(/^#[\da-fA-F]{6}$/);
export type Color = z.infer<typeof Color>;

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export type Sha256 = z.infer<typeof Sha256>;

function noProtoKeys(value: unknown): boolean {
  return (
    typeof value !== "object" ||
    value === null ||
    !Object.hasOwn(value, "__proto__")
  );
}

const noProto = <Output, Input>(schema: z.ZodType<Output, Input>) =>
  z.custom<Input>(noProtoKeys, "Invalid key: __proto__").pipe(schema);

export const Pictures = noProto(z.record(Id, Id));
export type Pictures = z.infer<typeof Pictures>;

const named = { id: Id, name: z.string().trim().min(1) };
const children = z.array(Id).min(1);
const group = z.strictObject({ ...named, kind: z.literal("group"), children });
const reels = z.strictObject({ ...named, kind: z.literal("reels") });

type TreeNode = { id: string; kind: string; children?: string[] };

// Walk from the ordered roots. A second visit means a cycle or a second
// parent. Checking coverage also catches cycles disconnected from every root.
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

// Every scene has one background and one set of runtime reels. A frame, props and
// the three layers of a split concept are there when the scene has them. The
// Foreground stands in front of everything, so it is a root. A Panel only makes
// sense behind the symbols it moves with, so it shares a group with them.
// An Overlay shares a group with the reels and comes before them (in front).
function validRoles({
  roots,
  elements,
}: {
  roots: string[];
  elements: TreeNode[];
}): boolean {
  const ids = (kind: string) =>
    elements.filter((e) => e.kind === kind).map((e) => e.id);
  const [reelsList, foregrounds, panels, overlays] = [
    ids("reels"),
    ids("foreground"),
    ids("panel"),
    ids("overlay"),
  ];
  const reelsId = reelsList[0]!;
  return (
    ids("background").length === 1 &&
    reelsList.length === 1 &&
    ids("frame").length <= 1 &&
    foregrounds.length <= 1 &&
    foregrounds.every((id) => roots.includes(id)) &&
    panels.length <= 1 &&
    panels.every((id) =>
      elements.some(
        (e) => e.children?.includes(id) && e.children.includes(reelsId),
      ),
    ) &&
    overlays.length <= 1 &&
    overlays.every((id) =>
      elements.some(
        (e) =>
          e.children?.includes(id) &&
          e.children.includes(reelsId) &&
          e.children.indexOf(id) < e.children.indexOf(reelsId),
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
  // Registered to the same output rectangle as the artwork.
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
const amount = z.number().min(0).max(1);

const todayElements = z.discriminatedUnion("kind", [
  group.extend(instance),
  reels.extend(instance),
  z.strictObject({
    ...instance,
    kind: z.enum(["background", "foreground", "panel", "overlay"]),
    ...binding,
  }),
  z.strictObject({
    ...instance,
    kind: z.literal("frame"),
    ...binding,
    lit: z.strictObject({ amount, feet: z.record(Id, Point) }).optional(),
  }),
  z.strictObject({
    ...instance,
    kind: z.literal("prop"),
    ...binding,
    children,
    lit: z.strictObject({ amount }).optional(),
  }),
  z.strictObject({ ...instance, kind: z.literal("artwork") }),
  z.strictObject({
    ...instance,
    kind: z.enum(["shadow", "glow"]),
    tint: Color,
  }),
]);

const ownPictureEffect = z.strictObject({
  ...instance,
  kind: z.enum(["shadow", "glow"]),
  tint: Color,
  ...binding,
  castBy: Id.optional(),
});

const light = z.strictObject({
  ...instance,
  kind: z.literal("light"),
  tint: Color,
  reach: z.number().positive(),
  height: z.number().positive(),
});

const sun = z.strictObject({
  ...instance,
  kind: z.literal("light"),
  sun: z.strictObject({
    direction: z.number().min(0).lt(360),
    rise: z.number().min(15).max(80),
  }),
});

export const Element = z.union([todayElements, ownPictureEffect, light, sun]);
export type Element = z.infer<typeof Element>;

export function isLamp(element: Element): element is z.infer<typeof light> {
  return element.kind === "light" && "reach" in element;
}

export function isSun(element: Element): element is z.infer<typeof sun> {
  return element.kind === "light" && "sun" in element;
}

export const Hierarchy = z
  .strictObject({ roots: children, elements: z.array(Element) })
  .refine(validTree, "Invalid hierarchy or references")
  .refine(
    validRoles,
    "Expected one background and reels, at most one frame, foreground and overlay before reels, and a panel only beside the reels",
  )
  .refine(({ elements }) => {
    const byId = new Map(elements.map((e) => [e.id, e]));
    const propChildren = new Set<string>();
    const props = elements.filter((e) => e.kind === "prop");
    for (const prop of props) {
      let artworks = 0;
      let shadows = 0;
      let glows = 0;
      let plainShadows = 0;
      let plainGlows = 0;
      for (const childId of prop.children) {
        propChildren.add(childId);
        const child = byId.get(childId);
        if (!child) return false;
        if (child.kind === "artwork") {
          artworks++;
        } else if (child.kind === "shadow") {
          shadows++;
          if (!("variantId" in child)) plainShadows++;
        } else if (child.kind === "glow") {
          glows++;
          if (!("variantId" in child)) plainGlows++;
        } else if (child.kind !== "light") {
          return false;
        }
      }
      if (artworks !== 1 || shadows > 1 || glows > 1) return false;
      if (plainShadows + plainGlows === 1) return false;
    }
    return elements.every(
      (e) =>
        propChildren.has(e.id) ||
        (e.kind !== "artwork" &&
          ((e.kind !== "shadow" && e.kind !== "glow") || "variantId" in e)),
    );
  }, "Each prop must own one artwork, at most one shadow and glow (with plain ones paired), and those sprites must belong to a prop")
  .superRefine(({ elements }, ctx) => {
    const byId = new Map(elements.map((e) => [e.id, e]));
    const propChildren = new Set<string>();
    for (const e of elements) {
      if (e.kind === "prop") {
        for (const childId of e.children) propChildren.add(childId);
      }
    }
    const lamps = elements.filter(isLamp);
    const suns = elements.filter(isSun);
    for (const [kind, lights] of [
      ["lamp", lamps],
      ["sun", suns],
    ] as const) {
      if (lights.length > 1) {
        ctx.addIssue({
          code: "custom",
          message: `Expected one ${kind} at most: ${lights.map((l) => l.id).join(", ")}`,
        });
      }
    }
    for (const sun of suns) {
      if (propChildren.has(sun.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Sun ${sun.id} cannot belong to a prop`,
        });
      }
    }
    for (const e of elements) {
      if (
        e.kind === "prop" &&
        e.lit &&
        lamps.some((l) => e.children.includes(l.id))
      ) {
        ctx.addIssue({
          code: "custom",
          message: `Lit prop ${e.id} cannot carry a light`,
        });
      }
    }
    const castableKinds = new Set([
      "prop",
      "background",
      "frame",
      "foreground",
      "panel",
    ]);
    for (const e of elements) {
      if (!("castBy" in e) || e.castBy === undefined) continue;
      if (propChildren.has(e.id)) {
        ctx.addIssue({
          code: "custom",
          message: `castBy cannot be set on a child of a prop (${e.id})`,
        });
      }
      const target = byId.get(e.castBy);
      if (!target || !castableKinds.has(target.kind)) {
        ctx.addIssue({
          code: "custom",
          message: `castBy on ${e.id} must name a prop, background, frame, foreground, or panel (${e.castBy})`,
        });
      }
    }
  });
export type Hierarchy = z.infer<typeof Hierarchy>;

export const Placement = Transform.extend({
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
});
export type Placement = z.infer<typeof Placement>;

const layoutBase = z.strictObject({
  size: Dimensions,
  safeArea: Region,
  placements: z.record(Id, Placement),
});
const safeAreaFits = (layout: z.infer<typeof layoutBase>) =>
  contains(layout.size, layout.safeArea);

const ground = z
  .strictObject({
    top: z.number().min(0),
    depth: z.number().min(0.1).max(1),
  })
  .optional();
const groundFits = (layout: {
  size: Dimensions;
  ground?: z.infer<typeof ground>;
}) => layout.ground === undefined || layout.ground.top <= layout.size.height;

export const Layout = layoutBase
  .extend({ ground })
  .refine(safeAreaFits, "Safe area exceeds layout")
  .refine(groundFits, {
    path: ["ground", "top"],
    message: "Ground top exceeds layout height",
  });
export type Layout = z.infer<typeof Layout>;

export const PortraitLayout = layoutBase
  .extend({
    pictures: Pictures.optional(),
    ground,
    rowScale: z.number().min(0.5).max(2).optional(),
  })
  .refine(safeAreaFits, "Safe area exceeds layout")
  .refine(groundFits, {
    path: ["ground", "top"],
    message: "Ground top exceeds layout height",
  });
export type PortraitLayout = z.infer<typeof PortraitLayout>;

/** The reel opening in landscape coordinates, before the layout's placement. */
export function gridForLayout(
  scene: BuiltScene,
  layout: "landscape" | "portrait",
): Grid {
  const { grid } = scene;
  const rowScale =
    layout === "portrait" ? (scene.layouts.portrait?.rowScale ?? 1) : 1;
  if (rowScale === 1) return grid;

  const scaled = {
    ...grid,
    opening: { ...grid.opening, height: grid.opening.height * rowScale },
  };
  delete scaled.maskId;
  return scaled;
}

/** What a symbol can be made of, which a game may use to move it. */
export const SymbolMaterial = z.enum(["light", "hanging", "heavy", "ringing"], {
  error: ({ input }) =>
    `Unknown material ${JSON.stringify(input)}. Choose "light", "hanging", "heavy" or "ringing".`,
});
export type SymbolMaterial = z.infer<typeof SymbolMaterial>;

export const SceneSymbol = z.strictObject({
  id: SymbolId,
  name: z.string().trim().min(1),
  assetId: Id,
  variantId: Id,
  shadow: z.strictObject({ assetId: Id, variantId: Id }).optional(),
  scale: z.number().positive().optional(),
  material: SymbolMaterial.optional(),
});
export type SceneSymbol = z.infer<typeof SceneSymbol>;

export const Look = z.strictObject({
  id: Id,
  name: z.string().trim().min(1),
  pictures: Pictures.optional(),
  portraitPictures: Pictures.optional(),
  tints: noProto(z.record(Id, Color)).optional(),
  symbols: z
    .array(
      z.strictObject({
        id: SymbolId,
        variantId: Id.optional(),
        shadowVariantId: Id.optional(),
        tint: Color.optional(),
      }),
    )
    .optional(),
  light: z
    .strictObject({
      strength: z.number().min(0).max(1).optional(),
      tint: Color.optional(),
    })
    .refine(
      (l) => l.strength !== undefined || l.tint !== undefined,
      "Expected light strength or tint",
    )
    .optional(),
  sun: z.strictObject({ strength: amount }).optional(),
});
export type Look = z.infer<typeof Look>;

export const SceneAnimation = z.strictObject({
  motion: Sha256,
  pictures: z.array(Id),
  fitted: z.array(
    z.strictObject({
      target: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("element"), id: Id }),
        z.strictObject({ kind: z.literal("symbol"), id: SymbolId }),
      ]),
      look: Id.optional(),
      layout: z.literal("portrait").optional(),
      variant: Id,
      kept: Id.optional(),
    }),
  ),
});
export type SceneAnimation = z.infer<typeof SceneAnimation>;

export const UnbuiltScene = SceneIdentity.extend({
  state: z.literal("unbuilt"),
});
export type UnbuiltScene = z.infer<typeof UnbuiltScene>;

const tintableKinds = new Set([
  "prop",
  "background",
  "frame",
  "foreground",
  "panel",
  "overlay",
  "reels",
]);

export const SceneNight = z.strictObject({
  amount: z.number().gt(0).max(1),
  tint: Color,
  reels: z.number().min(0).max(1),
});
export type SceneNight = z.infer<typeof SceneNight>;

export const BuiltScene = SceneIdentity.extend({
  state: z.literal("built"),
  schemaVersion: z.literal(1),
  revisionId: Id,
  hierarchy: Hierarchy,
  layouts: z.strictObject({
    landscape: Layout,
    portrait: PortraitLayout.optional(),
  }),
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
  symbols: z.array(SceneSymbol).optional(),
  looks: z.array(Look).optional(),
  animation: SceneAnimation.optional(),
  night: SceneNight.optional(),
})
  .refine(
    ({ grid, layouts }) => contains(layouts.landscape.size, grid.opening),
    "Opening exceeds layout",
  )
  .refine(({ hierarchy, layouts }) => {
    const check = (placements: Record<string, Placement>) =>
      Object.keys(placements).length === hierarchy.elements.length &&
      hierarchy.elements.every((e) => Object.hasOwn(placements, e.id));
    return (
      check(layouts.landscape.placements) &&
      (!layouts.portrait || check(layouts.portrait.placements))
    );
  }, "Expected one placement for each element")
  .refine(({ hierarchy, variants, symbols }) => {
    const byId = new Map(variants.map((v) => [v.id, v]));
    if (byId.size !== variants.length) return false;
    const elementsById = new Map(hierarchy.elements.map((e) => [e.id, e]));
    const assets = new Set<string>();
    const plainProps = new Set<string>();
    // Full pictures with their own coverage. Their light and shadow stay in their pixels.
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
      if (
        e.kind === "prop" &&
        e.children.some((childId) => {
          const child = elementsById.get(childId);
          return child && child.kind === "shadow" && !("variantId" in child);
        })
      ) {
        plainProps.add(e.assetId);
      }
      if (e.kind === "foreground" || e.kind === "panel") cutouts.add(e.assetId);
    }

    for (const sym of symbols ?? []) {
      assets.add(sym.assetId);
      if (sym.shadow) assets.add(sym.shadow.assetId);
    }

    return variants.every(
      (v) =>
        assets.has(v.assetId) &&
        (!plainProps.has(v.assetId) || v.effects !== undefined) &&
        (!cutouts.has(v.assetId) ||
          (v.maskId !== undefined && v.effects === undefined)),
    );
  }, "Invalid variant binding or masks")
  .superRefine(
    ({ hierarchy, layouts, grid, variants, symbols, looks }, ctx) => {
      const byId = new Map(variants.map((v) => [v.id, v]));
      const elementsById = new Map(hierarchy.elements.map((e) => [e.id, e]));
      const fail = (message: string) =>
        ctx.addIssue({ code: "custom", message });

      for (const frame of hierarchy.elements) {
        if (frame.kind !== "frame" || !frame.lit) continue;
        for (const [id, foot] of Object.entries(frame.lit.feet)) {
          const variant = byId.get(id);
          if (
            variant?.assetId !== frame.assetId ||
            foot.x < 0 ||
            foot.y < 0 ||
            foot.x > variant.crop.output.width ||
            foot.y > variant.crop.output.height
          ) {
            fail(
              `Frame ${frame.id} foot is outside picture ${id} or belongs to another asset`,
            );
          }
        }
      }
      const symbolsById = new Map<string, SceneSymbol>();
      if (symbols !== undefined) {
        for (const sym of symbols) {
          if (symbolsById.has(sym.id)) {
            fail(`Duplicate symbol id: ${sym.id}`);
            continue;
          }
          symbolsById.set(sym.id, sym);
          if (byId.get(sym.variantId)?.assetId !== sym.assetId) {
            fail(
              `Symbol ${sym.id} variantId ${sym.variantId} does not match assetId ${sym.assetId}`,
            );
          }
          if (
            sym.shadow &&
            byId.get(sym.shadow.variantId)?.assetId !== sym.shadow.assetId
          ) {
            fail(
              `Symbol ${sym.id} shadow variantId ${sym.shadow.variantId} does not match assetId ${sym.shadow.assetId}`,
            );
          }
        }
        for (const id of grid.symbols) {
          if (!symbolsById.has(id) && !provisionalSymbols.includes(id)) {
            fail(`Grid symbol ${id} is neither listed in symbols nor built in`);
          }
        }
      }

      const checkPictures = (pictures: Pictures | undefined, label: string) => {
        if (!pictures) return;
        for (const [elementId, variantId] of Object.entries(pictures)) {
          const el = elementsById.get(elementId);
          if (
            el === undefined ||
            !("variantId" in el) ||
            byId.get(variantId)?.assetId !== el.assetId
          ) {
            fail(
              `${label} for ${elementId} must reference a variant of its own asset`,
            );
          }
        }
      };

      checkPictures(layouts.portrait?.pictures, "Portrait picture");

      if (looks !== undefined) {
        const lookIds = new Set<string>();
        for (const look of looks) {
          if (lookIds.has(look.id)) {
            fail(`Duplicate look id: ${look.id}`);
            continue;
          }
          lookIds.add(look.id);
          if (look.light && !hierarchy.elements.some(isLamp)) {
            fail(`Look ${look.id} needs a scene light (lamp)`);
          }
          if (look.sun && !hierarchy.elements.some(isSun)) {
            fail(`Look ${look.id} needs a sun`);
          }
          checkPictures(look.pictures, `Look ${look.id} picture`);
          checkPictures(
            look.portraitPictures,
            `Look ${look.id} portrait picture`,
          );
          if (look.tints) {
            for (const elementId of Object.keys(look.tints)) {
              const el = elementsById.get(elementId);
              if (!el || !tintableKinds.has(el.kind)) {
                fail(
                  `Look ${look.id} tint target ${elementId} cannot be tinted`,
                );
              }
            }
          }
          if (look.symbols) {
            const seen = new Set<string>();
            for (const entry of look.symbols) {
              if (seen.has(entry.id)) {
                fail(`Look ${look.id} has duplicate symbol entry ${entry.id}`);
                continue;
              }
              seen.add(entry.id);
              const sym = symbolsById.get(entry.id);
              if (!sym) {
                fail(
                  `Look ${look.id} symbol ${entry.id} is not listed in symbols`,
                );
                continue;
              }
              const hasPicture =
                entry.variantId !== undefined ||
                entry.shadowVariantId !== undefined;
              if (!hasPicture && entry.tint === undefined) {
                fail(
                  `Look ${look.id} symbol ${entry.id} must have a picture or a tint`,
                );
              }
              if (hasPicture && entry.tint !== undefined) {
                fail(
                  `Look ${look.id} symbol ${entry.id} cannot have both a picture and a tint`,
                );
              }
              if (
                entry.variantId !== undefined &&
                byId.get(entry.variantId)?.assetId !== sym.assetId
              ) {
                fail(
                  `Look ${look.id} symbol ${entry.id} variantId ${entry.variantId} does not match assetId ${sym.assetId}`,
                );
              }
              if (
                entry.shadowVariantId !== undefined &&
                (!sym.shadow ||
                  byId.get(entry.shadowVariantId)?.assetId !==
                    sym.shadow.assetId)
              ) {
                fail(
                  `Look ${look.id} symbol ${entry.id} shadowVariantId ${entry.shadowVariantId} does not match shadow assetId`,
                );
              }
            }
          }
        }
      }
    },
  );
export type BuiltScene = z.infer<typeof BuiltScene>;

export const SceneDocument = z.discriminatedUnion("state", [
  UnbuiltScene,
  BuiltScene,
]);
export type SceneDocument = z.infer<typeof SceneDocument>;
