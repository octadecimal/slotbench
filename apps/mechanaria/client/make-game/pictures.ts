import { z } from "zod";

/** Why a pictures list or its files are refused. */
export interface PictureProblem {
  /** Dot-separated path in `pictures.json`, such as `landscape.pieces.1.id`. */
  readonly at: string;
  readonly message: string;
}

export type CheckedPictures<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly problems: readonly PictureProblem[] };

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
  if (value.length === 0) {
    fail("Path must not be empty.");
    return;
  }
  if (value.includes("\\")) {
    fail("Path must use / instead of \\.");
    return;
  }
  if (value.startsWith("/")) {
    fail("Path must be relative to the folder, not start with /.");
    return;
  }
  if (value.includes(":")) {
    fail("Path must not contain a drive letter.");
    return;
  }
  const parts = value.split("/");
  if (parts.some((part) => part === "")) {
    fail("Path must not contain an empty segment.");
    return;
  }
  if (parts.some((part) => part === "." || part === "..")) {
    fail("Path must not contain . or .. segments.");
    return;
  }
  if (!value.endsWith(".png")) {
    fail("Path must end with .png.");
  }
});

const sizeSchema = z.strictObject({
  width: z.number().positive(),
  height: z.number().positive(),
});

const boxSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});

const pictureBoxSchema = z.strictObject({
  picture: pngPathSchema,
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});

const pieceSchema = z.strictObject({
  id: z.string().min(1),
  picture: pngPathSchema,
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  stands: z.enum(["behind", "in front"]),
  shadow: pictureBoxSchema.optional(),
});

const winPoseSchema = z.strictObject({
  insteadOf: z.string().min(1),
  picture: pngPathSchema,
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  shadow: pictureBoxSchema.optional(),
});

const symbolSchema = z.strictObject({
  picture: pngPathSchema,
  scale: z.number().min(0.5).max(1.5).optional(),
});

const symbolsSchema = z
  .strictObject({
    "low-1": symbolSchema,
    "low-2": symbolSchema,
    "low-3": symbolSchema,
    "high-1": symbolSchema,
    "high-2": symbolSchema,
    top: symbolSchema,
  })
  .superRefine((symbols, ctx) => {
    const seen = new Map<string, string>();
    for (const id of symbolIds) {
      const picture = symbols[id].picture;
      const first = seen.get(picture);
      if (first) {
        ctx.addIssue({
          code: "custom",
          path: [id, "picture"],
          message: `Two symbols may not share a picture (${picture} is already used by ${first}).`,
        });
      } else {
        seen.set(picture, id);
      }
    }
  });

export type Box = z.infer<typeof boxSchema>;
export type Size = z.infer<typeof sizeSchema>;
export type PictureBox = z.infer<typeof pictureBoxSchema>;
export type Piece = z.infer<typeof pieceSchema>;
export type WinPose = z.infer<typeof winPoseSchema>;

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

function layoutSchema(orientation: "landscape" | "portrait") {
  return z
    .strictObject({
      size: sizeSchema,
      safeArea: boxSchema.optional(),
      background: pngPathSchema,
      secondBackground: pngPathSchema.optional(),
      reels: z.strictObject({
        opening: pngPathSchema,
        cells: boxSchema,
        board: pictureBoxSchema,
        frame: pictureBoxSchema,
        shadow: pictureBoxSchema.optional(),
      }),
      pieces: z.array(pieceSchema),
      logo: pictureBoxSchema.optional(),
      winPose: winPoseSchema.optional(),
    })
    .superRefine((layout, ctx) => {
      if (
        orientation === "landscape" &&
        layout.size.width <= layout.size.height
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["size"],
          message: "Landscape size must be wider than tall.",
        });
      }
      if (
        orientation === "portrait" &&
        layout.size.height <= layout.size.width
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["size"],
          message: "Portrait size must be taller than wide.",
        });
      }
      if (layout.safeArea && !isInsideSize(layout.safeArea, layout.size)) {
        ctx.addIssue({
          code: "custom",
          path: ["safeArea"],
          message: "safeArea must lie inside the layout size.",
        });
      }
      if (!isInsideSize(layout.reels.cells, layout.size)) {
        ctx.addIssue({
          code: "custom",
          path: ["reels", "cells"],
          message: "cells must lie inside the layout size.",
        });
      }

      const checkOverlap = (box: Box, path: readonly (string | number)[]) => {
        if (!overlapsSize(box, layout.size)) {
          ctx.addIssue({
            code: "custom",
            path: [...path],
            message: "Place must not lie completely outside the layout size.",
          });
        }
      };

      checkOverlap(layout.reels.board, ["reels", "board"]);
      checkOverlap(layout.reels.frame, ["reels", "frame"]);
      if (layout.reels.shadow) {
        checkOverlap(layout.reels.shadow, ["reels", "shadow"]);
      }
      if (layout.logo) {
        checkOverlap(layout.logo, ["logo"]);
      }
      if (layout.winPose) {
        checkOverlap(layout.winPose, ["winPose"]);
        if (layout.winPose.shadow) {
          checkOverlap(layout.winPose.shadow, ["winPose", "shadow"]);
        }
      }

      const seenIds = new Set<string>();
      for (const [index, piece] of layout.pieces.entries()) {
        checkOverlap(piece, ["pieces", index]);
        if (piece.shadow) {
          checkOverlap(piece.shadow, ["pieces", index, "shadow"]);
        }
        if (seenIds.has(piece.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["pieces", index, "id"],
            message: `Duplicate piece id "${piece.id}" in ${orientation}.`,
          });
        } else {
          seenIds.add(piece.id);
        }
      }

      if (layout.winPose && !seenIds.has(layout.winPose.insteadOf)) {
        ctx.addIssue({
          code: "custom",
          path: ["winPose", "insteadOf"],
          message: `winPose.insteadOf "${layout.winPose.insteadOf}" does not name a piece in ${orientation}.`,
        });
      }
    });
}

export const picturesSchema = z
  .strictObject({
    version: z.literal(1),
    title: z.string().min(1),
    symbols: symbolsSchema,
    landscape: layoutSchema("landscape"),
    portrait: layoutSchema("portrait"),
  })
  .superRefine((doc, ctx) => {
    if (doc.landscape.secondBackground && !doc.portrait.secondBackground) {
      ctx.addIssue({
        code: "custom",
        path: ["portrait", "secondBackground"],
        message: "secondBackground must be in both layouts or in neither.",
      });
    } else if (
      !doc.landscape.secondBackground &&
      doc.portrait.secondBackground
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["landscape", "secondBackground"],
        message: "secondBackground must be in both layouts or in neither.",
      });
    }

    if (doc.landscape.winPose && !doc.portrait.winPose) {
      ctx.addIssue({
        code: "custom",
        path: ["portrait", "winPose"],
        message: "winPose must be in both layouts or in neither.",
      });
    } else if (!doc.landscape.winPose && doc.portrait.winPose) {
      ctx.addIssue({
        code: "custom",
        path: ["landscape", "winPose"],
        message: "winPose must be in both layouts or in neither.",
      });
    } else if (
      doc.landscape.winPose &&
      doc.portrait.winPose &&
      doc.landscape.winPose.insteadOf !== doc.portrait.winPose.insteadOf
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["portrait", "winPose", "insteadOf"],
        message: `winPose.insteadOf must be "${doc.landscape.winPose.insteadOf}" in both layouts.`,
      });
    }

    const landscapePieces = new Map(
      doc.landscape.pieces.map((piece, index) => [
        piece.id,
        { stands: piece.stands, index },
      ]),
    );
    let lastLandscapeIndex = -1;
    for (const [index, piece] of doc.portrait.pieces.entries()) {
      const match = landscapePieces.get(piece.id);
      if (!match) continue;
      if (match.stands !== piece.stands) {
        ctx.addIssue({
          code: "custom",
          path: ["portrait", "pieces", index, "stands"],
          message: `Piece "${piece.id}" stands "${piece.stands}" in portrait but "${match.stands}" in landscape.`,
        });
      }
      if (match.index < lastLandscapeIndex) {
        ctx.addIssue({
          code: "custom",
          path: ["portrait", "pieces", index, "id"],
          message: `Shared piece "${piece.id}" is out of order relative to landscape.`,
        });
      } else {
        lastLandscapeIndex = match.index;
      }
    }
  });

export type PicturesList = z.infer<typeof picturesSchema>;
export type PicturesLayout = PicturesList["landscape"];

const deepest = 200;

function unreadableParts(
  json: unknown,
  path: readonly string[] = [],
): PictureProblem[] {
  if (typeof json !== "object" || json === null) return [];
  if (path.length >= deepest) {
    return [{ at: path.join("."), message: "This is nested too deeply." }];
  }
  return Object.entries(json).flatMap(([key, value]) => {
    const here = [...path, key];
    return key === "__proto__"
      ? [
          {
            at: here.join("."),
            message: "JavaScript loses a key with this name.",
          },
        ]
      : unreadableParts(value, here);
  });
}

/** Checks a parsed `pictures.json` value against the schema and cross-layout rules. */
export function checkPicturesList(
  json: unknown,
): CheckedPictures<PicturesList> {
  const unreadable = unreadableParts(json);
  if (unreadable.length > 0) return { ok: false, problems: unreadable };
  const parsed = picturesSchema.safeParse(json);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    problems: parsed.error.issues.map(({ path, message }) => ({
      at: path.join("."),
      message,
    })),
  };
}
