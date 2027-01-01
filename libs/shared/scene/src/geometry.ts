import { z } from "zod";

export const Id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
export type Id = z.infer<typeof Id>;

export const SymbolId = z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/);
export type SymbolId = z.infer<typeof SymbolId>;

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

// Source pixels -> output pixels: subtract the region origin, then scale
// by output size / region size on each axis.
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
  symbols: z.array(SymbolId), // row major
});
const filled = (grid: z.infer<typeof cells>) =>
  grid.symbols.length === grid.columns * grid.rows;
const unfilled = "Expected one symbol per cell";
/** Where the symbols sit at rest, as the artist approves it. */
export const GridPlacement = cells.refine(filled, unfilled);
export type GridPlacement = z.infer<typeof GridPlacement>;

export const Grid = cells
  .extend({
    // Where the symbols may show, added by the build as a solid gray picture the size
    // of the concept: 255 shows them, 0 hides them and only the edge is soft. Without one, the
    // opening is the mask.
    maskId: Id.optional(),
    symbolScale: z.number().positive().optional(),
  })
  .refine(filled, unfilled);
export type Grid = z.infer<typeof Grid>;

/** Drawing can use a scaled opening. Stored openings are still whole pixels. */
export const DrawingGrid = Grid.safeExtend({
  opening: Region.extend({ height: z.number().positive() }),
});

export const Transform = z.strictObject({
  position: Point,
  scaleX: z.number().positive(),
  scaleY: z.number().positive(),
  rotation: z.number(), // radians
});
export type Transform = z.infer<typeof Transform>;
