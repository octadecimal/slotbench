import {
  contains,
  Dimensions,
  Id,
  Point,
  Region,
  SymbolId,
  VariantRef,
} from "@slotbench/scene";
import { z } from "zod";

export const RigTarget = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("element"), id: Id }),
  z.strictObject({ kind: z.literal("symbol"), id: SymbolId }),
]);
export type RigTarget = z.infer<typeof RigTarget>;

const bone = z.strictObject({
  id: Id,
  name: z.string().trim().min(1),
  parentId: Id.optional(),
  /** In element output pixels, or cutting-picture pixels when `stance` is set. */
  joint: Point,
  /** In element output pixels, or cutting-picture pixels when `stance` is set. */
  tip: Point.optional(),
});

const weight = z.tuple([Id, z.number().min(0).max(1)]);
const vertex = z.tuple([z.number(), z.number(), z.array(weight).min(1).max(4)]);
// Original pixel coordinates are shared by the artwork, shadow and glow.
const packed = z
  .strictObject({ size: Dimensions, region: Region })
  .refine(({ size, region }) => contains(size, region), {
    path: ["region"],
    message: "Region exceeds packed picture dimensions",
  });
const partPicture = z.strictObject({
  pictureId: Id,
  packed: packed.optional(),
});
const part = z.strictObject({
  id: Id,
  pictureId: Id,
  /** Placement in element output pixels, or cutting-picture pixels when `stance` is set. */
  region: Region,
  packed: packed.optional(),
  effects: z.strictObject({ shadow: Id, glow: Id }).optional(),
  /** Bone ID whose soft-joint weight band this part uses (blending from its parent bone). */
  softJoint: Id.optional(),
  /** Optional named alternate pictures sharing this part's region, mesh, weights and joints. */
  pictures: z.record(Id, partPicture).optional(),
  mesh: z.strictObject({
    /** `[x, y, weights]` in element output pixels, or cutting-picture pixels when `stance` is set. */
    vertices: z.array(vertex).min(3),
    indices: z
      .array(z.int().nonnegative())
      .min(3)
      .refine(
        (indices) => indices.length % 3 === 0,
        "Expected triangle indices",
      ),
  }),
});

/**
 * Rest stance for a rig built from a picture made for cutting.
 * Regions, joints and meshes are in `size` (cutting) pixels, while `variant.pivot`
 * stays in element output pixels.
 */
const stance = z.strictObject({
  /** Dimensions of the picture made for cutting. */
  size: Dimensions,
  /** Offset in element output pixels where the cutting picture's (0, 0) sits. */
  offset: Point,
  /** Uniform scale from cutting pixels to element output pixels. */
  scale: z.number().positive(),
  /** Rest turn per bone ID (radians) around each bone's joint in cutting pixels. */
  turns: z.record(Id, z.number()),
});

export const Rig = z.strictObject({
  target: RigTarget,
  /** Variant record in element output pixels (including `pivot`). */
  variant: VariantRef,
  bones: z.array(bone).min(1),
  parts: z.array(part).min(1),
  stance: stance.optional(),
});
export type Rig = z.infer<typeof Rig>;

export {
  boneOrder,
  normalized,
  rigPictureKey,
  targetKey,
} from "./rig-sample.js";
