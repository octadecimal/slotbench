import { z } from "zod";
import {
  BuiltScene,
  Dimensions,
  Id,
  Pictures,
  Placement,
  Region,
  contains,
} from "../src/index.js";

// PortraitLayout as of e266c7ebb, before rowScale was added.
const PortraitLayout = z
  .strictObject({
    size: Dimensions,
    safeArea: Region,
    placements: z.record(Id, Placement),
    pictures: Pictures.optional(),
    ground: z
      .strictObject({
        top: z.number().min(0),
        depth: z.number().min(0.1).max(1),
      })
      .optional(),
  })
  .refine(
    ({ size, safeArea }) => contains(size, safeArea),
    "Safe area exceeds layout",
  )
  .refine(
    ({ size, ground }) => ground === undefined || ground.top <= size.height,
    {
      path: ["ground", "top"],
      message: "Ground top exceeds layout height",
    },
  );

export const PrePortraitRowsScene = BuiltScene.safeExtend({
  layouts: BuiltScene.shape.layouts.extend({
    portrait: PortraitLayout.optional(),
  }),
});
