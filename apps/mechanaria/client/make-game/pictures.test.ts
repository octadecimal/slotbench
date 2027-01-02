import { execFileSync, spawnSync } from "node:child_process";
import { crc32 } from "node:zlib";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPicturesFolder } from "./check-pictures.ts";
import { checkPicturesList } from "./pictures.ts";

import { pictureListFixture } from "./pictures.test-support.ts";
const checkCommand = resolve(
  dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
  "check-pictures.ts",
);

function pictureListExample(): Record<string, unknown> {
  return structuredClone(pictureListFixture);
}

function setAt(
  root: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const parts = path.split("/");
  let current: unknown = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    current = Array.isArray(current)
      ? current[Number(key)]
      : (current as Record<string, unknown>)[key];
  }
  const last = parts[parts.length - 1]!;
  if (Array.isArray(current)) current[Number(last)] = value;
  else (current as Record<string, unknown>)[last] = value;
  return root;
}

function deleteAt(
  root: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const parts = path.split("/");
  let current: unknown = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    current = Array.isArray(current)
      ? current[Number(key)]
      : (current as Record<string, unknown>)[key];
  }
  const last = parts[parts.length - 1]!;
  delete (current as Record<string, unknown>)[last];
  return root;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([length, body, crc]);
}

function makePng(
  width: number,
  height: number,
  colorType: number,
  options: {
    withTrns?: boolean;
    trnsAfterIdat?: boolean;
    extraChunksBeforeIdat?: number;
  } = {},
): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const chunks = [pngChunk("IHDR", ihdr)];
  if (colorType === 3) {
    chunks.push(pngChunk("PLTE", Buffer.from([0, 0, 0])));
    if (options.withTrns && !options.trnsAfterIdat) {
      chunks.push(pngChunk("tRNS", Buffer.from([0])));
    }
  }
  for (let i = 0; i < (options.extraChunksBeforeIdat ?? 0); i++) {
    chunks.push(pngChunk("tEXt", Buffer.from("a")));
  }
  chunks.push(pngChunk("IDAT", Buffer.alloc(0)));
  if (colorType === 3 && options.withTrns && options.trnsAfterIdat) {
    chunks.push(pngChunk("tRNS", Buffer.from([0])));
  }
  chunks.push(pngChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat([signature, ...chunks]);
}

function writeAsset(root: string, relPath: string, content: Buffer): void {
  const target = join(root, ...relPath.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function collectPictureTargets(
  list: Record<string, unknown>,
): { at: string; path: string; width?: number; height?: number }[] {
  const targets: {
    at: string;
    path: string;
    width?: number;
    height?: number;
  }[] = [];
  const symbols = list["symbols"] as Record<string, { picture: string }>;
  for (const [id, sym] of Object.entries(symbols)) {
    targets.push({ at: `symbols/${id}/picture`, path: sym.picture });
  }
  for (const key of ["landscape", "portrait"] as const) {
    const layout = list[key] as {
      size: { width: number; height: number };
      background: string;
      secondBackground?: string;
      reels: {
        opening: string;
        board: { picture: string; width: number; height: number };
        frame: { picture: string; width: number; height: number };
        shadow?: { picture: string; width: number; height: number };
      };
      pieces: {
        picture: string;
        width: number;
        height: number;
        shadow?: { picture: string; width: number; height: number };
      }[];
      logo?: { picture: string; width: number; height: number };
      winPose?: {
        picture: string;
        width: number;
        height: number;
        shadow?: { picture: string; width: number; height: number };
      };
    };
    targets.push({
      at: `${key}/background`,
      path: layout.background,
      width: layout.size.width,
      height: layout.size.height,
    });
    if (layout.secondBackground) {
      targets.push({
        at: `${key}/secondBackground`,
        path: layout.secondBackground,
        width: layout.size.width,
        height: layout.size.height,
      });
    }
    targets.push({
      at: `${key}/reels/opening`,
      path: layout.reels.opening,
      width: layout.size.width,
      height: layout.size.height,
    });
    targets.push({
      at: `${key}/reels/board/picture`,
      path: layout.reels.board.picture,
      width: layout.reels.board.width,
      height: layout.reels.board.height,
    });
    targets.push({
      at: `${key}/reels/frame/picture`,
      path: layout.reels.frame.picture,
      width: layout.reels.frame.width,
      height: layout.reels.frame.height,
    });
    if (layout.reels.shadow) {
      targets.push({
        at: `${key}/reels/shadow/picture`,
        path: layout.reels.shadow.picture,
        width: layout.reels.shadow.width,
        height: layout.reels.shadow.height,
      });
    }
    for (const [i, piece] of layout.pieces.entries()) {
      targets.push({
        at: `${key}/pieces/${i}/picture`,
        path: piece.picture,
        width: piece.width,
        height: piece.height,
      });
      if (piece.shadow) {
        targets.push({
          at: `${key}/pieces/${i}/shadow/picture`,
          path: piece.shadow.picture,
          width: piece.shadow.width,
          height: piece.shadow.height,
        });
      }
    }
    if (layout.logo) {
      targets.push({
        at: `${key}/logo/picture`,
        path: layout.logo.picture,
        width: layout.logo.width,
        height: layout.logo.height,
      });
    }
    if (layout.winPose) {
      targets.push({
        at: `${key}/winPose/picture`,
        path: layout.winPose.picture,
        width: layout.winPose.width,
        height: layout.winPose.height,
      });
      if (layout.winPose.shadow) {
        targets.push({
          at: `${key}/winPose/shadow/picture`,
          path: layout.winPose.shadow.picture,
          width: layout.winPose.shadow.width,
          height: layout.winPose.shadow.height,
        });
      }
    }
  }
  return targets;
}

function buildValidFolder(
  root: string,
  list: Record<string, unknown> = pictureListExample(),
): void {
  writeFileSync(join(root, "pictures.json"), JSON.stringify(list, null, 2));
  for (const target of collectPictureTargets(list)) {
    const noAlpha =
      target.at.endsWith("/background") ||
      target.at.endsWith("/secondBackground") ||
      target.at.endsWith("/board/picture");
    writeAsset(
      root,
      target.path,
      makePng(target.width ?? 64, target.height ?? 48, noAlpha ? 2 : 6),
    );
  }
}

const tempDirs: string[] = [];
function makeTempDir(prefix = "mechanaria-pictures-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("checkPicturesList", () => {
  it("accepts the complete picture-list fixture", () => {
    expect(checkPicturesList(pictureListExample()).ok).toBe(true);
  });

  it("allows cells to reach under the frame with fractional pixels", () => {
    const doc = pictureListExample();
    setAt(doc, "landscape/reels/cells", {
      x: 200.5,
      y: 110.25,
      width: 700.5,
      height: 420.75,
    });
    setAt(doc, "portrait/reels/cells", {
      x: 10.5,
      y: 300.25,
      width: 650,
      height: 390.34,
    });
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it("allows portrait frame, shadow, piece, and logo to reach past edges with negative x or y", () => {
    const doc = pictureListExample();
    setAt(doc, "portrait/reels/frame/x", -120);
    setAt(doc, "portrait/reels/frame/width", 912);
    setAt(doc, "portrait/reels/shadow/x", -120);
    setAt(doc, "portrait/reels/shadow/width", 912);
    setAt(doc, "portrait/pieces/0/x", -30);
    setAt(doc, "portrait/logo/y", -15);
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it("allows a piece in one layout only and empty pieces when winPose is absent", () => {
    const doc = pictureListExample();
    deleteAt(doc, "landscape/winPose");
    deleteAt(doc, "portrait/winPose");
    setAt(doc, "landscape/pieces", [
      {
        id: "tree",
        picture: "landscape/tree.png",
        x: 900,
        y: 60,
        width: 240,
        height: 600,
        stands: "behind",
      },
    ]);
    setAt(doc, "portrait/pieces", []);
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it("allows the same picture in both layouts with different places", () => {
    const doc = pictureListExample();
    setAt(doc, "portrait/reels/frame/picture", "landscape/frame.png");
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  describe("cells proportions across layouts", () => {
    it.each([
      ["exact same proportions", 560, 400, true],
      ["width just inside (+4 px, 573x400)", 573, 400, true],
      ["width just outside (574x400)", 574, 400, false],
      ["height just inside (560x409)", 560, 409, true],
      ["height just outside (560x410)", 560, 410, false],
    ])("%s", (_, width, height, expected) => {
      const doc = pictureListExample();
      setAt(doc, "landscape/reels/cells", {
        x: 300,
        y: 120,
        width: 560,
        height: 400,
      });
      setAt(doc, "portrait/reels/cells", { x: 40, y: 320, width, height });
      const result = checkPicturesList(doc);
      expect(result.ok).toBe(expected);
      if (!result.ok) {
        expect(result.problems).toHaveLength(1);
        expect(result.problems[0]?.at).toBe("portrait/reels/cells");
      }
    });
  });

  it("does not report a false order error when a piece id is duplicated", () => {
    const doc = pictureListExample();
    const pieces = (doc["landscape"] as Record<string, unknown>)[
      "pieces"
    ] as Record<string, unknown>[];
    pieces.push({ ...pieces[0], id: "tree" });
    setAt(doc, "portrait/pieces", [
      {
        id: "tree",
        picture: "portrait/tree.png",
        x: 400,
        y: 100,
        width: 120,
        height: 300,
        stands: "behind",
      },
      pieces[1],
    ]);
    const result = checkPicturesList(doc);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]?.at).toBe("landscape/pieces/2/id");
    }
  });

  it.each<[string, (doc: Record<string, unknown>) => void, string]>([
    ["unknown top-level field", (d) => setAt(d, "extra", true), ""],
    [
      "unknown nested field",
      (d) => setAt(d, "landscape/reels/extra", 1),
      "landscape/reels",
    ],
    ["wrong version", (d) => setAt(d, "version", 2), "version"],
    ["empty title", (d) => setAt(d, "title", ""), "title"],
    ["whitespace-only title", (d) => setAt(d, "title", "   \t"), "title"],
    ["missing symbol id", (d) => deleteAt(d, "symbols/top"), "symbols/top"],
    [
      "extra symbol id",
      (d) => setAt(d, "symbols/wild", { picture: "symbols/wild.png" }),
      "symbols",
    ],
    [
      "symbol scale below 0.5",
      (d) => setAt(d, "symbols/low-1/scale", 0.4),
      "symbols/low-1/scale",
    ],
    [
      "symbol scale above 1.5",
      (d) => setAt(d, "symbols/low-1/scale", 1.6),
      "symbols/low-1/scale",
    ],
    [
      "two symbols sharing a picture",
      (d) => setAt(d, "symbols/low-2/picture", "symbols/low-1.png"),
      "symbols/low-2/picture",
    ],
    ["missing portrait layout", (d) => deleteAt(d, "portrait"), "portrait"],
    [
      "landscape not wider than tall",
      (d) => setAt(d, "landscape/size", { width: 1152, height: 1152 }),
      "landscape/size",
    ],
    [
      "portrait not taller than wide",
      (d) => setAt(d, "portrait/size", { width: 1152, height: 1152 }),
      "portrait/size",
    ],
    [
      "fractional size width",
      (d) => setAt(d, "landscape/size/width", 1152.5),
      "landscape/size/width",
    ],
    [
      "fractional size height",
      (d) => setAt(d, "landscape/size/height", 672.5),
      "landscape/size/height",
    ],
    [
      "size width of 0",
      (d) => setAt(d, "landscape/size/width", 0),
      "landscape/size/width",
    ],
    [
      "size height of 0",
      (d) => setAt(d, "landscape/size/height", 0),
      "landscape/size/height",
    ],
    [
      "piece id not matching scene Id",
      (d) => setAt(d, "landscape/pieces/0/id", "-tree"),
      "landscape/pieces/0/id",
    ],
    [
      "wrong piece stands",
      (d) => setAt(d, "landscape/pieces/0/stands", "side"),
      "landscape/pieces/0/stands",
    ],
    [
      "winPose.insteadOf not matching scene Id",
      (d) => setAt(d, "landscape/winPose/insteadOf", "-figure"),
      "landscape/winPose/insteadOf",
    ],
    [
      "safeArea with negative x",
      (d) => setAt(d, "landscape/safeArea/x", -1),
      "landscape/safeArea",
    ],
    [
      "safeArea with negative y",
      (d) => setAt(d, "landscape/safeArea/y", -1),
      "landscape/safeArea",
    ],
    [
      "safeArea width of 0",
      (d) => setAt(d, "landscape/safeArea/width", 0),
      "landscape/safeArea/width",
    ],
    [
      "safeArea height of 0",
      (d) => setAt(d, "landscape/safeArea/height", 0),
      "landscape/safeArea/height",
    ],
    [
      "safeArea outside size",
      (d) =>
        setAt(d, "landscape/safeArea", {
          x: 40,
          y: 0,
          width: 1200,
          height: 672,
        }),
      "landscape/safeArea",
    ],
    [
      "cells with negative x",
      (d) => setAt(d, "landscape/reels/cells/x", -1),
      "landscape/reels/cells",
    ],
    [
      "cells with negative y",
      (d) => setAt(d, "landscape/reels/cells/y", -1),
      "landscape/reels/cells",
    ],
    [
      "cells width of 0",
      (d) => setAt(d, "landscape/reels/cells/width", 0),
      "landscape/reels/cells/width",
    ],
    [
      "cells height of 0",
      (d) => setAt(d, "landscape/reels/cells/height", 0),
      "landscape/reels/cells/height",
    ],
    [
      "cells outside size",
      (d) =>
        setAt(d, "landscape/reels/cells", {
          x: 800,
          y: 120,
          width: 560,
          height: 400,
        }),
      "landscape/reels/cells",
    ],
    [
      "secondBackground in landscape only",
      (d) => deleteAt(d, "portrait/secondBackground"),
      "portrait/secondBackground",
    ],
    [
      "secondBackground in portrait only",
      (d) => deleteAt(d, "landscape/secondBackground"),
      "landscape/secondBackground",
    ],
    [
      "winPose in landscape only",
      (d) => deleteAt(d, "portrait/winPose"),
      "portrait/winPose",
    ],
    [
      "winPose in portrait only",
      (d) => deleteAt(d, "landscape/winPose"),
      "landscape/winPose",
    ],
    [
      "winPose.insteadOf naming missing piece",
      (d) =>
        setAt(
          d,
          "landscape/pieces",
          (
            (d["landscape"] as Record<string, unknown>)["pieces"] as Record<
              string,
              unknown
            >[]
          ).filter((p) => p["id"] !== "figure"),
        ),
      "landscape/winPose/insteadOf",
    ],
    [
      "winPose.insteadOf differing across layouts",
      (d) => {
        const pieces = (d["portrait"] as Record<string, unknown>)[
          "pieces"
        ] as Record<string, unknown>[];
        pieces.push({
          id: "hero",
          picture: "portrait/hero.png",
          x: 10,
          y: 10,
          width: 100,
          height: 100,
          stands: "in front",
        });
        setAt(d, "portrait/winPose/insteadOf", "hero");
      },
      "portrait/winPose/insteadOf",
    ],
    [
      "shared piece with different stands",
      (d) => setAt(d, "portrait/pieces/0/stands", "behind"),
      "portrait/pieces/0/stands",
    ],
    [
      "shared pieces in different order",
      (d) => {
        setAt(d, "portrait/pieces", [
          {
            id: "figure",
            picture: "portrait/figure.png",
            x: 20,
            y: 720,
            width: 180,
            height: 340,
            stands: "in front",
          },
          {
            id: "tree",
            picture: "portrait/tree.png",
            x: 400,
            y: 100,
            width: 120,
            height: 300,
            stands: "behind",
          },
        ]);
      },
      "portrait/pieces/1/id",
    ],
    [
      "absolute path",
      (d) => setAt(d, "landscape/background", "/landscape/plate.png"),
      "landscape/background",
    ],
    [
      "Windows drive path",
      (d) => setAt(d, "landscape/background", "C:/landscape/plate.png"),
      "landscape/background",
    ],
    [
      "backslash in path",
      (d) => setAt(d, "landscape/background", "landscape\\plate.png"),
      "landscape/background",
    ],
    [
      ".. segment in path",
      (d) => setAt(d, "landscape/background", "../plate.png"),
      "landscape/background",
    ],
    [
      ". segment in path",
      (d) => setAt(d, "landscape/background", "./landscape/plate.png"),
      "landscape/background",
    ],
    [
      "empty segment in path",
      (d) => setAt(d, "landscape/background", "landscape//plate.png"),
      "landscape/background",
    ],
    [
      "non-png extension",
      (d) => setAt(d, "landscape/background", "landscape/plate.jpg"),
      "landscape/background",
    ],
  ])("refuses %s", (_, mutate, expectedAt) => {
    const doc = pictureListExample();
    mutate(doc);
    const result = checkPicturesList(doc);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]?.at).toBe(expectedAt);
    }
  });

  describe("completely outside at all four edges for every placed box", () => {
    it.each([
      "landscape/reels/board",
      "landscape/reels/frame",
      "landscape/reels/shadow",
      "landscape/pieces/0",
      "landscape/pieces/0/shadow",
      "landscape/logo",
      "landscape/winPose",
      "landscape/winPose/shadow",
    ])("refuses %s outside left, right, top, and bottom", (boxPath) => {
      for (const [field, value] of [
        ["x", -2000],
        ["x", 1152],
        ["y", -2000],
        ["y", 672],
      ] as const) {
        const doc = pictureListExample();
        setAt(doc, `${boxPath}/${field}`, value);
        const result = checkPicturesList(doc);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.problems).toHaveLength(1);
          expect(result.problems[0]?.at).toBe(boxPath);
        }
      }
    });
  });

  it("reports two mistakes at once", () => {
    const doc = pictureListExample();
    setAt(doc, "landscape/size", { width: 1152, height: 1152 });
    setAt(doc, "symbols/low-2/picture", "symbols/low-1.png");
    const result = checkPicturesList(doc);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "symbols/low-2/picture",
        "landscape/size",
      ]);
    }
  });

  it("accepts wins.style boxes or symbols and refuses boxKind or boxColor beside symbols by name", () => {
    const boxesDoc = pictureListExample();
    boxesDoc["wins"] = {
      style: "boxes",
      boxKind: "corners",
      boxColor: "#ffaa00",
    };
    expect(checkPicturesList(boxesDoc).ok).toBe(true);

    const symbolsDoc = pictureListExample();
    symbolsDoc["wins"] = { style: "symbols", strength: 0.8 };
    expect(checkPicturesList(symbolsDoc).ok).toBe(true);

    const badKind = pictureListExample();
    badKind["wins"] = { style: "symbols", boxKind: "gilded" };
    const badKindRes = checkPicturesList(badKind);
    expect(badKindRes.ok).toBe(false);
    if (!badKindRes.ok) {
      expect(badKindRes.problems.map((p) => p.at)).toEqual(["wins/boxKind"]);
    }

    const badColor = pictureListExample();
    badColor["wins"] = { style: "symbols", boxColor: "#ffc64a" };
    const badColorRes = checkPicturesList(badColor);
    expect(badColorRes.ok).toBe(false);
    if (!badColorRes.ok) {
      expect(badColorRes.problems.map((p) => p.at)).toEqual(["wins/boxColor"]);
    }

    const badBoth = pictureListExample();
    badBoth["wins"] = {
      style: "symbols",
      boxKind: "corners",
      boxColor: "#ffc64a",
    };
    const badBothRes = checkPicturesList(badBoth);
    expect(badBothRes.ok).toBe(false);
    if (!badBothRes.ok) {
      expect(badBothRes.problems.map((p) => p.at)).toEqual([
        "wins/boxKind",
        "wins/boxColor",
      ]);
    }
  });

  it("accepts wins.dim, grow and easeMs beside symbols, and refuses them by name elsewhere", () => {
    const refused = (wins: Record<string, unknown>) => {
      const doc = pictureListExample();
      doc["wins"] = wins;
      const result = checkPicturesList(doc);
      return result.ok ? [] : result.problems.map((p) => p.at);
    };
    const symbols = { style: "symbols", dim: 0.5 };
    expect(refused(symbols)).toEqual([]);
    expect(refused({ ...symbols, grow: 0, easeMs: 100 })).toEqual([]);
    expect(refused({ ...symbols, dim: 0.2, grow: 0.2, easeMs: 400 })).toEqual(
      [],
    );

    // The symbols are dimmed by default, so neither needs dim beside it.
    expect(refused({ style: "symbols", grow: 0.1 })).toEqual([]);
    expect(refused({ easeMs: 200 })).toEqual([]);
    // Left out, the style is symbols, which has no boxes to set.
    expect(refused({ boxKind: "plain", boxColor: "#112233" })).toEqual([
      "wins/boxKind",
      "wins/boxColor",
    ]);
    expect(
      refused({ style: "boxes", dim: 0.5, grow: 0.1, easeMs: 200 }),
    ).toEqual(["wins/dim", "wins/grow", "wins/easeMs"]);
    for (const [name, value] of [
      ["dim", 0.19],
      ["dim", 0.71],
      ["grow", -0.01],
      ["grow", 0.21],
      ["easeMs", 99],
      ["easeMs", 401],
    ] as const) {
      expect(
        refused({ ...symbols, [name]: value }),
        `${name} ${value}`,
      ).toEqual([`wins/${name}`]);
    }
  });

  it("accepts wins.quiet box or amount, in both styles, and refuses another word by name", () => {
    for (const style of ["boxes", "symbols"]) {
      for (const quiet of ["box", "amount"]) {
        const doc = pictureListExample();
        doc["wins"] = { style, quiet };
        expect(checkPicturesList(doc).ok, `${style} ${quiet}`).toBe(true);
      }
    }

    const bad = pictureListExample();
    bad["wins"] = { quiet: "glow" };
    const result = checkPicturesList(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual(["wins/quiet"]);
      expect(result.problems[0]?.message).toContain('"glow"');
    }
  });

  it("accepts the three sample math packages and refuses an unknown math by name", () => {
    for (const math of ["sample-six", "falling-six", "opening-six"]) {
      const doc = pictureListExample();
      doc["math"] = math;
      expect(checkPicturesList(doc).ok).toBe(true);
    }
    const bad = pictureListExample();
    bad["math"] = "unknown-math";
    const res = checkPicturesList(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.problems[0]?.at).toBe("math");
      expect(res.problems[0]?.message).toContain("unknown-math");
    }
  });
});

describe("checkPicturesFolder", () => {
  it("passes on a folder with valid PNGs matching the picture-list fixture", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    expect((await checkPicturesFolder(dir)).ok).toBe(true);
  });

  it("reports every missing picture kind when deleted one by one", async () => {
    const targets = collectPictureTargets(pictureListExample());
    for (const target of targets) {
      const dir = makeTempDir();
      buildValidFolder(dir);
      rmSync(join(dir, ...target.path.split("/")));
      const result = await checkPicturesFolder(dir);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.problems).toHaveLength(1);
        expect(result.problems[0]?.at).toBe(target.at);
        expect(result.problems[0]?.message).toContain(target.path);
      }
    }
  });

  it("requires transparency for every kind except background, secondBackground, and board", async () => {
    const dir = makeTempDir();
    const doc = pictureListExample();
    buildValidFolder(dir, doc);
    const targets = collectPictureTargets(doc);
    const needsAlpha = targets.filter(
      (t) =>
        !t.at.endsWith("/background") &&
        !t.at.endsWith("/secondBackground") &&
        !t.at.endsWith("/board/picture"),
    );
    for (const target of needsAlpha) {
      writeAsset(
        dir,
        target.path,
        makePng(target.width ?? 64, target.height ?? 48, 2),
      );
    }
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual(
        needsAlpha.map((t) => t.at),
      );
    }
  });

  it("allows double-size pictures, 1px rounding in both directions, palette with tRNS, and shared picture in both layouts", async () => {
    const dir = makeTempDir();
    const doc = pictureListExample();
    setAt(doc, "portrait/logo/picture", "landscape/logo.png");
    setAt(doc, "portrait/logo/width", 350);
    setAt(doc, "portrait/logo/height", 90);
    buildValidFolder(dir, doc);
    writeAsset(
      dir,
      "landscape/logo.png",
      makePng(700, 181, 3, { withTrns: true }),
    );
    writeAsset(dir, "landscape/tree.png", makePng(481, 1200, 6));
    expect((await checkPicturesFolder(dir)).ok).toBe(true);
  });

  it("refuses 2 pixels of rounding in either direction", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    writeAsset(dir, "landscape/logo.png", makePng(700, 182, 6));
    writeAsset(dir, "landscape/tree.png", makePng(482, 1200, 6));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "landscape/pieces/0/picture",
        "landscape/logo/picture",
      ]);
    }
  });

  it("checks proportions of opening and secondBackground", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    writeAsset(dir, "landscape/opening.png", makePng(400, 400, 6));
    writeAsset(dir, "landscape/plate-night.png", makePng(400, 400, 2));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "landscape/secondBackground",
        "landscape/reels/opening",
      ]);
    }
  });

  it("refuses wrong case on disk for file or folder", async () => {
    const dir = makeTempDir();
    const doc = pictureListExample();
    buildValidFolder(dir, doc);
    setAt(doc, "symbols/low-1/picture", "symbols/LOW-1.png");
    writeFileSync(join(dir, "pictures.json"), JSON.stringify(doc, null, 2));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.problems.some((p) => p.at === "symbols/low-1/picture"),
      ).toBe(true);
    }
  });

  it("refuses a folder instead of a file", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    rmSync(join(dir, "symbols/top.png"));
    mkdirSync(join(dir, "symbols/top.png"));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]?.at).toBe("symbols/top/picture");
    }
  });

  it("refuses a link that leads out of the folder", async () => {
    const dir = makeTempDir();
    const outside = makeTempDir("mechanaria-outside-");
    for (const name of [
      "low-1.png",
      "low-2.png",
      "low-3.png",
      "high-1.png",
      "high-2.png",
      "top.png",
    ]) {
      writeAsset(outside, name, makePng(64, 48, 6));
    }
    buildValidFolder(dir);
    rmSync(join(dir, "symbols"), { recursive: true });
    symlinkSync(outside, join(dir, "symbols"), "junction");
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(6);
      expect(result.problems[0]?.message).toContain("outside");
    }
  });

  it("handles bad pictures.json inputs without throwing", async () => {
    const dir1 = makeTempDir();
    mkdirSync(join(dir1, "pictures.json"));
    const folderRes = await checkPicturesFolder(dir1);
    expect(folderRes.ok).toBe(false);
    if (!folderRes.ok) {
      expect(folderRes.problems[0]?.message).toContain("regular file");
    }

    const dirCase = makeTempDir();
    buildValidFolder(dirCase);
    rmSync(join(dirCase, "pictures.json"));
    writeFileSync(
      join(dirCase, "Pictures.JSON"),
      JSON.stringify(pictureListExample()),
    );
    const caseRes = await checkPicturesFolder(dirCase);
    expect(caseRes.ok).toBe(false);
    if (!caseRes.ok) {
      expect(caseRes.problems[0]?.at).toBe("pictures.json");
      expect(caseRes.problems[0]?.message).toContain("exact case");
    }

    const dir2 = makeTempDir();
    const outside = makeTempDir();
    writeFileSync(
      join(outside, "pictures.json"),
      JSON.stringify(pictureListExample()),
    );
    let linkedFile = false;
    try {
      symlinkSync(
        join(outside, "pictures.json"),
        join(dir2, "pictures.json"),
        "file",
      );
      linkedFile = true;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EPERM"
      )) {
        throw error;
      }
    }
    if (linkedFile) {
      const linkRes = await checkPicturesFolder(dir2);
      expect(linkRes.ok).toBe(false);
      if (!linkRes.ok) {
        expect(linkRes.problems[0]?.message).toContain("outside");
      }
    }

    const dir3 = makeTempDir();
    const validJson = JSON.stringify(pictureListExample());
    const badUtf8 = Buffer.from(
      validJson.replace("Sample Six", "Sample\u0000Six"),
    );
    badUtf8[badUtf8.indexOf(0)] = 0xff;
    writeFileSync(join(dir3, "pictures.json"), badUtf8);
    const utf8Res = await checkPicturesFolder(dir3);
    expect(utf8Res.ok).toBe(false);
    if (!utf8Res.ok) {
      expect(utf8Res.problems[0]?.message).toContain("UTF-8");
    }

    const dir4 = makeTempDir();
    writeFileSync(join(dir4, "pictures.json"), "{bad json");
    expect((await checkPicturesFolder(dir4)).ok).toBe(false);

    const dir5 = makeTempDir();
    const bom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(JSON.stringify(pictureListExample())),
    ]);
    writeFileSync(join(dir5, "pictures.json"), bom);
    const bomRes = await checkPicturesFolder(dir5);
    expect(bomRes.ok).toBe(false);
    if (!bomRes.ok) {
      expect(bomRes.problems[0]?.message.toLowerCase()).toContain(
        "byte order mark",
      );
    }
  });

  it("handles filesystem errors on paths without throwing and still checks others", async () => {
    const dir = makeTempDir();
    const doc = pictureListExample();
    buildValidFolder(dir, doc);
    setAt(doc, "symbols/low-1/picture", "symbols/a\0b.png");
    setAt(doc, "symbols/low-2/picture", `symbols/${"x".repeat(400)}.png`);
    writeFileSync(join(dir, "pictures.json"), JSON.stringify(doc, null, 2));
    rmSync(join(dir, "symbols/top.png"));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "symbols/low-1/picture",
        "symbols/low-2/picture",
        "symbols/top/picture",
      ]);
    }
  });

  it("refuses broken PNGs: text, cut-off, wrong first block, bad CRC, 0 size, unknown color type, tRNS after IDAT, >1000 chunks", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    writeAsset(dir, "landscape/plate.png", Buffer.from("not a png"));
    writeAsset(
      dir,
      "portrait/plate.png",
      makePng(672, 1152, 2).subarray(0, 16),
    );
    const wrongBlock = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      pngChunk("tEXt", Buffer.alloc(13)),
    ]);
    writeAsset(dir, "landscape/plate-night.png", wrongBlock);

    const badCrc = makePng(672, 1152, 2);
    badCrc.writeUInt8((badCrc[30] ?? 0) ^ 0xff, 30);
    writeAsset(dir, "portrait/plate-night.png", badCrc);

    writeAsset(dir, "symbols/low-1.png", makePng(0, 48, 6));
    writeAsset(dir, "landscape/empty-reels.png", makePng(576, 416, 5));
    writeAsset(
      dir,
      "symbols/low-3.png",
      makePng(64, 48, 3, { withTrns: true, trnsAfterIdat: true }),
    );
    writeAsset(
      dir,
      "symbols/high-1.png",
      makePng(64, 48, 3, { extraChunksBeforeIdat: 1001 }),
    );

    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "symbols/low-1/picture",
        "symbols/low-3/picture",
        "symbols/high-1/picture",
        "landscape/background",
        "landscape/secondBackground",
        "landscape/reels/board/picture",
        "portrait/background",
        "portrait/secondBackground",
      ]);
      const byAt = new Map(result.problems.map((p) => [p.at, p.message]));
      expect(byAt.get("landscape/secondBackground")).toContain("IHDR");
      expect(byAt.get("landscape/reels/board/picture")).toContain(
        "Unknown PNG color type",
      );
      expect(byAt.get("symbols/high-1/picture")).toContain("1,000");
    }
  });

  it("runs the CLI from another working directory with a space in the folder name and exits 1 on errors", () => {
    const parent = makeTempDir();
    const gameDir = join(parent, "sample six");
    mkdirSync(gameDir);
    buildValidFolder(gameDir);

    const output = execFileSync(
      process.execPath,
      [checkCommand, "sample six"],
      { cwd: parent, encoding: "utf8" },
    );
    expect(output).toContain("Sample Six");
    expect(output).toContain("1152x672");
    expect(output).toContain("672x1152");
    expect(output).toContain("figure");

    rmSync(join(gameDir, "symbols/top.png"));
    rmSync(join(gameDir, "landscape/logo.png"));
    const failed = spawnSync(process.execPath, [checkCommand, "sample six"], {
      cwd: parent,
      encoding: "utf8",
    });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("symbols/top/picture");
    expect(failed.stderr).toContain("landscape/logo/picture");
  });
});
