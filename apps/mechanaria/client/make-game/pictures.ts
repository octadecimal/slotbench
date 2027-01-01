import { Id } from "@slotbench/scene";
import {
  check,
  type Checked,
  type Problem,
} from "mechanaria-engine-core/contract";
import { z } from "zod";
import { winRules } from "./wins.ts";

export const symbolIds = [
  "low-1",
  "low-2",
  "low-3",
  "high-1",
  "high-2",
  "top",
] as const;

const pngPathSchema = z.string().superRefine((value, ctx) => {
  const fail = (message: string) => {
    ctx.addIssue({ code: "custom", message });
  };
  if (value.length === 0) return fail("Path must not be empty.");
  if (value.includes("\\")) return fail("Path must use / instead of \\.");
  if (value.startsWith("/")) {
    return fail("Path must be relative to the folder, not start with /.");
  }
  if (value.includes(":")) return fail("Path must not contain a drive letter.");
  const parts = value.split("/");
  if (parts.some((part) => part === "")) {
    return fail("Path must not contain an empty segment.");
  }
  if (parts.some((part) => part === "." || part === "..")) {
    return fail("Path must not contain . or .. segments.");
  }
  if (!value.endsWith(".png")) fail("Path must end with .png.");
});

const sizeSchema = z.strictObject({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const boxSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});

const pictureBoxSchema = boxSchema.extend({
  picture: pngPathSchema,
});

const pictureWithSecondSchema = pictureBoxSchema.extend({
  secondPicture: pngPathSchema.optional(),
});

const pieceSchema = pictureWithSecondSchema.extend({
  id: Id,
  stands: z.enum(["behind", "in front"]),
  shadow: pictureBoxSchema.optional(),
});

const winPoseSchema = pictureBoxSchema.extend({
  insteadOf: Id,
  shadow: pictureBoxSchema.optional(),
});

const symbolSchema = z.strictObject({
  picture: pngPathSchema,
  scale: z.number().min(0.5).max(1.5).optional(),
});

const layoutSchema = z.strictObject({
  size: sizeSchema,
  safeArea: boxSchema.optional(),
  background: pngPathSchema,
  secondBackground: pngPathSchema.optional(),
  reels: z.strictObject({
    opening: pngPathSchema,
    cells: boxSchema,
    board: pictureBoxSchema,
    frame: pictureWithSecondSchema,
    shadow: pictureBoxSchema.optional(),
  }),
  pieces: z.array(pieceSchema),
  logo: pictureBoxSchema.optional(),
  winPose: winPoseSchema.optional(),
});

const winsSchema = z.strictObject({
  style: z.enum(["boxes", "symbols"]).optional(),
  quiet: z
    .enum(["box", "amount"], {
      error: ({ input }) =>
        `Unknown wins.quiet ${JSON.stringify(input)}. Choose "box" or "amount".`,
    })
    .optional(),
  strength: z.number().min(0).max(1).optional(),
  mediumLimit: z.number().positive().optional(),
  bigLimit: z.number().positive().optional(),
  boxKind: z.enum(["gilded", "corners", "plain"]).optional(),
  boxColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color must be #rrggbb.")
    .optional(),
  dim: z.number().min(0.2).max(0.7).optional(),
  grow: z.number().min(0).max(0.2).optional(),
  easeMs: z.number().min(100).max(400).optional(),
  particle: pngPathSchema.optional(),
});

const mathSchema = z.enum(["sample-six", "falling-six", "opening-six"], {
  error: ({ input }) =>
    `Unknown math ${JSON.stringify(input)}. Choose "sample-six", "falling-six" or "opening-six".`,
});

export const picturesSchema = z.strictObject({
  version: z.literal(1),
  title: z.string().regex(/\S/, "Title must contain a non-space character."),
  math: mathSchema.optional(),
  figure: Id.optional(),
  wins: winsSchema.optional(),
  symbols: z.strictObject({
    "low-1": symbolSchema,
    "low-2": symbolSchema,
    "low-3": symbolSchema,
    "high-1": symbolSchema,
    "high-2": symbolSchema,
    top: symbolSchema,
  }),
  landscape: layoutSchema,
  portrait: layoutSchema,
});

export type Box = z.infer<typeof boxSchema>;
export type Size = z.infer<typeof sizeSchema>;
export type PictureBox = z.infer<typeof pictureBoxSchema>;
export type PictureWithSecond = z.infer<typeof pictureWithSecondSchema>;
export type PicturesList = z.infer<typeof picturesSchema>;
export type PicturesLayout = PicturesList["landscape"];

function isInsideSize(box: Box, size: Size): boolean {
  return (
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= size.width &&
    box.y + box.height <= size.height
  );
}

function overlapsSize(box: Box, size: Size): boolean {
  return (
    box.x + box.width > 0 &&
    box.x < size.width &&
    box.y + box.height > 0 &&
    box.y < size.height
  );
}

function picturesRules(doc: PicturesList): Problem[] {
  const problems: Problem[] = [];
  const fail = (at: string, message: string) => {
    problems.push({ rule: "schema", at, message });
  };

  if (doc.wins) {
    const medium = doc.wins.mediumLimit ?? winRules.limits.medium;
    const big = doc.wins.bigLimit ?? winRules.limits.big;
    if (medium <= 1) {
      fail(
        "wins/mediumLimit",
        `mediumLimit (${medium}) must be greater than 1.`,
      );
    }
    if (medium >= big) {
      fail(
        "wins/bigLimit",
        `bigLimit (${big}) must be greater than mediumLimit (${medium}).`,
      );
    }
    if (doc.wins.style !== "symbols" && doc.wins.dim !== undefined) {
      fail("wins/dim", 'dim is only for wins.style "symbols".');
    }
    for (const name of ["grow", "easeMs"] as const) {
      if (doc.wins[name] === undefined) continue;
      if (doc.wins.style !== "symbols") {
        fail(`wins/${name}`, `${name} is only for wins.style "symbols".`);
      } else if (doc.wins.dim === undefined) {
        fail(`wins/${name}`, `${name} cannot be set without wins.dim.`);
      }
    }
    if (doc.wins.style === "symbols") {
      if (doc.wins.boxKind !== undefined) {
        fail(
          "wins/boxKind",
          'boxKind cannot be set when wins.style is "symbols".',
        );
      }
      if (doc.wins.boxColor !== undefined) {
        fail(
          "wins/boxColor",
          'boxColor cannot be set when wins.style is "symbols".',
        );
      }
    }
  }

  const seenSymbols = new Map<string, string>();
  for (const id of symbolIds) {
    const picture = doc.symbols[id].picture;
    const first = seenSymbols.get(picture);
    if (first) {
      fail(
        `symbols/${id}/picture`,
        `Two symbols may not share a picture (${picture} is already used by ${first}).`,
      );
    } else {
      seenSymbols.set(picture, id);
    }
  }

  for (const orientation of ["landscape", "portrait"] as const) {
    const layout = doc[orientation];
    if (
      orientation === "landscape" &&
      layout.size.width <= layout.size.height
    ) {
      fail(`${orientation}/size`, "Landscape size must be wider than tall.");
    }
    if (orientation === "portrait" && layout.size.height <= layout.size.width) {
      fail(`${orientation}/size`, "Portrait size must be taller than wide.");
    }
    if (layout.safeArea && !isInsideSize(layout.safeArea, layout.size)) {
      fail(
        `${orientation}/safeArea`,
        "safeArea must lie inside the layout size.",
      );
    }
    if (!isInsideSize(layout.reels.cells, layout.size)) {
      fail(
        `${orientation}/reels/cells`,
        "cells must lie inside the layout size.",
      );
    }

    const checkOverlap = (box: Box, at: string) => {
      if (!overlapsSize(box, layout.size)) {
        fail(at, "Place must not lie completely outside the layout size.");
      }
    };
    checkOverlap(layout.reels.board, `${orientation}/reels/board`);
    checkOverlap(layout.reels.frame, `${orientation}/reels/frame`);
    if (layout.reels.shadow) {
      checkOverlap(layout.reels.shadow, `${orientation}/reels/shadow`);
    }
    if (layout.logo) checkOverlap(layout.logo, `${orientation}/logo`);
    if (layout.winPose) {
      checkOverlap(layout.winPose, `${orientation}/winPose`);
      if (layout.winPose.shadow) {
        checkOverlap(layout.winPose.shadow, `${orientation}/winPose/shadow`);
      }
    }

    const seenIds = new Set<string>();
    for (const [index, piece] of layout.pieces.entries()) {
      checkOverlap(piece, `${orientation}/pieces/${index}`);
      if (piece.shadow) {
        checkOverlap(piece.shadow, `${orientation}/pieces/${index}/shadow`);
      }
      if (seenIds.has(piece.id)) {
        fail(
          `${orientation}/pieces/${index}/id`,
          `Duplicate piece id "${piece.id}" in ${orientation}.`,
        );
      } else {
        seenIds.add(piece.id);
      }
    }

    if (layout.winPose && !seenIds.has(layout.winPose.insteadOf)) {
      fail(
        `${orientation}/winPose/insteadOf`,
        `winPose.insteadOf "${layout.winPose.insteadOf}" does not name a piece in ${orientation}.`,
      );
    }
  }

  if (doc.landscape.secondBackground && !doc.portrait.secondBackground) {
    fail(
      "portrait/secondBackground",
      "secondBackground must be in both layouts or in neither.",
    );
  } else if (!doc.landscape.secondBackground && doc.portrait.secondBackground) {
    fail(
      "landscape/secondBackground",
      "secondBackground must be in both layouts or in neither.",
    );
  }

  if (doc.landscape.winPose && !doc.portrait.winPose) {
    fail("portrait/winPose", "winPose must be in both layouts or in neither.");
  } else if (!doc.landscape.winPose && doc.portrait.winPose) {
    fail("landscape/winPose", "winPose must be in both layouts or in neither.");
  } else if (
    doc.landscape.winPose &&
    doc.portrait.winPose &&
    doc.landscape.winPose.insteadOf !== doc.portrait.winPose.insteadOf
  ) {
    fail(
      "portrait/winPose/insteadOf",
      `winPose.insteadOf must be "${doc.landscape.winPose.insteadOf}" in both layouts.`,
    );
  }

  const landscapePieces = new Map<
    string,
    { readonly stands: string; readonly index: number }
  >();
  for (const [index, piece] of doc.landscape.pieces.entries()) {
    if (!landscapePieces.has(piece.id)) {
      landscapePieces.set(piece.id, { stands: piece.stands, index });
    }
  }
  const portraitPieceIds = new Set(doc.portrait.pieces.map((p) => p.id));
  if (doc.figure !== undefined) {
    if (!landscapePieces.has(doc.figure) || !portraitPieceIds.has(doc.figure)) {
      fail(
        "figure",
        `figure "${doc.figure}" must name a piece present in both layouts.`,
      );
    }
    if (
      doc.landscape.winPose &&
      doc.landscape.winPose.insteadOf !== doc.figure
    ) {
      fail(
        "figure",
        `figure "${doc.figure}" must match winPose.insteadOf "${doc.landscape.winPose.insteadOf}".`,
      );
    }
  }
  const seenPortrait = new Set<string>();
  let lastLandscapeIndex = -1;
  for (const [index, piece] of doc.portrait.pieces.entries()) {
    if (seenPortrait.has(piece.id)) continue;
    seenPortrait.add(piece.id);
    const match = landscapePieces.get(piece.id);
    if (!match) continue;
    if (match.stands !== piece.stands) {
      fail(
        `portrait/pieces/${index}/stands`,
        `Piece "${piece.id}" stands "${piece.stands}" in portrait but "${match.stands}" in landscape.`,
      );
    }
    if (match.index < lastLandscapeIndex) {
      fail(
        `portrait/pieces/${index}/id`,
        `Shared piece "${piece.id}" is out of order relative to landscape.`,
      );
    } else {
      lastLandscapeIndex = match.index;
    }
  }

  const lCells = doc.landscape.reels.cells;
  const pCells = doc.portrait.reels.cells;
  const sMinW = (pCells.width - 4) / lCells.width;
  const sMaxW = (pCells.width + 4) / lCells.width;
  const sMinH = (pCells.height * (59 / 60)) / lCells.height;
  const sMaxH = (pCells.height * (61 / 60)) / lCells.height;
  if (Math.max(sMinW, sMinH) > Math.min(sMaxW, sMaxH)) {
    fail(
      "portrait/reels/cells",
      `Portrait cells (${pCells.width}x${pCells.height}) must match landscape cells (${lCells.width}x${lCells.height}) proportions (width within 4 px, height within 5% of a row).`,
    );
  }

  return problems;
}

/** Checks a parsed `pictures.json` value against the schema and cross-layout rules. */
export function checkPicturesList(json: unknown): Checked<PicturesList> {
  return check(picturesSchema, json, picturesRules);
}
