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
  joint: Point,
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
const part = z.strictObject({
  id: Id,
  pictureId: Id,
  region: Region, // cut picture's placement in the variant's output pixels
  packed: packed.optional(),
  effects: z.strictObject({ shadow: Id, glow: Id }).optional(),
  mesh: z.strictObject({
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

export const Rig = z.strictObject({
  target: RigTarget,
  variant: VariantRef,
  bones: z.array(bone).min(1),
  parts: z.array(part).min(1),
});
export type Rig = z.infer<typeof Rig>;

export {
  boneOrder,
  normalized,
  rigPictureKey,
  targetKey,
} from "./rig-sample.js";
