import { execFileSync } from "node:child_process";
import { crc32 } from "node:zlib";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPicturesFolder } from "./check-pictures.ts";
import { checkPicturesList } from "./pictures.ts";

const readmePath = new URL("./README.md", import.meta.url);
const checkCommand = resolve(
  dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
  "check-pictures.ts",
);

function readReadmeExample(): Record<string, unknown> {
  const markdown = readFileSync(readmePath, "utf8");
  const match = markdown.match(/```json\r?\n([\s\S]*?)\r?\n```/);
  if (!match?.[1]) {
    throw new Error("Could not find JSON example in make-game/README.md");
  }
  return JSON.parse(match[1]) as Record<string, unknown>;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([length, body, crc]);
}

function makePng(
  width: number,
  height: number,
  colorType: 0 | 2 | 3 | 4 | 6,
  options: { withTrns?: boolean } = {},
): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  const chunks = [pngChunk("IHDR", ihdr)];
  if (colorType === 3) {
    chunks.push(pngChunk("PLTE", Buffer.from([0, 0, 0])));
    if (options.withTrns) {
      chunks.push(pngChunk("tRNS", Buffer.from([0])));
    }
  }
  chunks.push(pngChunk("IDAT", Buffer.alloc(0)));
  chunks.push(pngChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat([signature, ...chunks]);
}

function writeAsset(root: string, relPath: string, content: Buffer): void {
  const target = join(root, ...relPath.split("/"));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function buildValidFolder(
  root: string,
  list: Record<string, unknown> = readReadmeExample(),
): void {
  writeFileSync(join(root, "pictures.json"), JSON.stringify(list, null, 2));

  const symbols = list["symbols"] as Record<string, { picture: string }>;
  for (const sym of Object.values(symbols)) {
    writeAsset(root, sym.picture, makePng(64, 48, 6));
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

    writeAsset(
      root,
      layout.background,
      makePng(layout.size.width, layout.size.height, 2),
    );
    if (layout.secondBackground) {
      writeAsset(
        root,
        layout.secondBackground,
        makePng(layout.size.width, layout.size.height, 2),
      );
    }
    writeAsset(
      root,
      layout.reels.opening,
      makePng(layout.size.width, layout.size.height, 6),
    );
    writeAsset(
      root,
      layout.reels.board.picture,
      makePng(layout.reels.board.width, layout.reels.board.height, 2),
    );
    writeAsset(
      root,
      layout.reels.frame.picture,
      makePng(layout.reels.frame.width, layout.reels.frame.height, 6),
    );
    if (layout.reels.shadow) {
      writeAsset(
        root,
        layout.reels.shadow.picture,
        makePng(layout.reels.shadow.width, layout.reels.shadow.height, 6),
      );
    }
    for (const piece of layout.pieces) {
      writeAsset(root, piece.picture, makePng(piece.width, piece.height, 6));
      if (piece.shadow) {
        writeAsset(
          root,
          piece.shadow.picture,
          makePng(piece.shadow.width, piece.shadow.height, 6),
        );
      }
    }
    if (layout.logo) {
      writeAsset(
        root,
        layout.logo.picture,
        makePng(layout.logo.width, layout.logo.height, 6),
      );
    }
    if (layout.winPose) {
      writeAsset(
        root,
        layout.winPose.picture,
        makePng(layout.winPose.width, layout.winPose.height, 6),
      );
      if (layout.winPose.shadow) {
        writeAsset(
          root,
          layout.winPose.shadow.picture,
          makePng(layout.winPose.shadow.width, layout.winPose.shadow.height, 6),
        );
      }
    }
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
  it("accepts the complete example from README.md", () => {
    const result = checkPicturesList(readReadmeExample());
    expect(result.ok).toBe(true);
  });

  it("allows cells to reach under the frame with fractional pixels", () => {
    const doc = readReadmeExample();
    const landscape = doc["landscape"] as Record<string, unknown>;
    const reels = landscape["reels"] as Record<string, unknown>;
    reels["cells"] = { x: 200.5, y: 110.25, width: 700.5, height: 420.75 };
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it("allows a placed box to reach past the edge of the picture", () => {
    const doc = readReadmeExample();
    const landscape = doc["landscape"] as Record<string, unknown>;
    const pieces = landscape["pieces"] as Record<string, unknown>[];
    pieces[0]!["x"] = -40;
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it("allows portrait frame, shadow, piece, and logo to reach past edges with negative x or y", () => {
    const doc = readReadmeExample();
    const portrait = doc["portrait"] as Record<string, unknown>;
    const reels = portrait["reels"] as Record<string, unknown>;
    const frame = reels["frame"] as Record<string, unknown>;
    const shadow = reels["shadow"] as Record<string, unknown>;
    frame["x"] = -120;
    frame["width"] = 912;
    shadow["x"] = -120;
    shadow["width"] = 912;
    const pieces = portrait["pieces"] as Record<string, unknown>[];
    pieces[0]!["x"] = -30;
    const logo = portrait["logo"] as Record<string, unknown>;
    logo["y"] = -15;
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it("allows a piece in one layout only and empty pieces when winPose is absent", () => {
    const doc = readReadmeExample();
    for (const key of ["landscape", "portrait"] as const) {
      const layout = doc[key] as Record<string, unknown>;
      delete layout["winPose"];
      layout["pieces"] =
        key === "landscape"
          ? [
              {
                id: "tree",
                picture: "landscape/tree.png",
                x: 900,
                y: 60,
                width: 240,
                height: 600,
                stands: "behind",
              },
            ]
          : [];
    }
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it("allows the same picture in both layouts with different places", () => {
    const doc = readReadmeExample();
    const portrait = doc["portrait"] as Record<string, unknown>;
    const reels = portrait["reels"] as Record<string, unknown>;
    const frame = reels["frame"] as Record<string, unknown>;
    frame["picture"] = "landscape/frame.png";
    expect(checkPicturesList(doc).ok).toBe(true);
  });

  it.each([
    [
      "unknown top-level field",
      (doc: Record<string, unknown>) => {
        doc["extra"] = true;
      },
      "",
    ],
    [
      "unknown nested field",
      (doc: Record<string, unknown>) => {
        (
          (doc["landscape"] as Record<string, unknown>)["reels"] as Record<
            string,
            unknown
          >
        )["extra"] = 1;
      },
      "landscape/reels",
    ],
    [
      "wrong version",
      (doc: Record<string, unknown>) => {
        doc["version"] = 2;
      },
      "version",
    ],
    [
      "empty title",
      (doc: Record<string, unknown>) => {
        doc["title"] = "";
      },
      "title",
    ],
    [
      "missing symbol id",
      (doc: Record<string, unknown>) => {
        delete (doc["symbols"] as Record<string, unknown>)["top"];
      },
      "symbols/top",
    ],
    [
      "extra symbol id",
      (doc: Record<string, unknown>) => {
        (doc["symbols"] as Record<string, unknown>)["wild"] = {
          picture: "symbols/wild.png",
        };
      },
      "symbols",
    ],
    [
      "symbol scale below 0.5",
      (doc: Record<string, unknown>) => {
        (
          (doc["symbols"] as Record<string, unknown>)["low-1"] as Record<
            string,
            unknown
          >
        )["scale"] = 0.4;
      },
      "symbols/low-1/scale",
    ],
    [
      "symbol scale above 1.5",
      (doc: Record<string, unknown>) => {
        (
          (doc["symbols"] as Record<string, unknown>)["low-1"] as Record<
            string,
            unknown
          >
        )["scale"] = 1.6;
      },
      "symbols/low-1/scale",
    ],
    [
      "two symbols sharing a picture",
      (doc: Record<string, unknown>) => {
        (
          (doc["symbols"] as Record<string, unknown>)["low-2"] as Record<
            string,
            unknown
          >
        )["picture"] = "symbols/low-1.png";
      },
      "symbols/low-2/picture",
    ],
    [
      "missing portrait layout",
      (doc: Record<string, unknown>) => {
        delete doc["portrait"];
      },
      "portrait",
    ],
    [
      "landscape not wider than tall",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["size"] = {
          width: 1152,
          height: 1152,
        };
      },
      "landscape/size",
    ],
    [
      "portrait not taller than wide",
      (doc: Record<string, unknown>) => {
        (doc["portrait"] as Record<string, unknown>)["size"] = {
          width: 1152,
          height: 1152,
        };
      },
      "portrait/size",
    ],
    [
      "fractional size width",
      (doc: Record<string, unknown>) => {
        (
          (doc["landscape"] as Record<string, unknown>)["size"] as Record<
            string,
            unknown
          >
        )["width"] = 1152.5;
      },
      "landscape/size/width",
    ],
    [
      "piece id not matching scene Id",
      (doc: Record<string, unknown>) => {
        const pieces = (doc["landscape"] as Record<string, unknown>)[
          "pieces"
        ] as Record<string, unknown>[];
        pieces[0]!["id"] = "-tree";
      },
      "landscape/pieces/0/id",
    ],
    [
      "safeArea outside size",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["safeArea"] = {
          x: 40,
          y: 0,
          width: 1200,
          height: 672,
        };
      },
      "landscape/safeArea",
    ],
    [
      "cells outside size",
      (doc: Record<string, unknown>) => {
        (
          (doc["landscape"] as Record<string, unknown>)["reels"] as Record<
            string,
            unknown
          >
        )["cells"] = { x: 800, y: 120, width: 560, height: 400 };
      },
      "landscape/reels/cells",
    ],
    [
      "piece completely outside size",
      (doc: Record<string, unknown>) => {
        const pieces = (doc["landscape"] as Record<string, unknown>)[
          "pieces"
        ] as Record<string, unknown>[];
        pieces[0]!["x"] = -240;
      },
      "landscape/pieces/0",
    ],
    [
      "secondBackground in only one layout",
      (doc: Record<string, unknown>) => {
        delete (doc["portrait"] as Record<string, unknown>)["secondBackground"];
      },
      "portrait/secondBackground",
    ],
    [
      "winPose in only one layout",
      (doc: Record<string, unknown>) => {
        delete (doc["portrait"] as Record<string, unknown>)["winPose"];
      },
      "portrait/winPose",
    ],
    [
      "winPose.insteadOf naming missing piece",
      (doc: Record<string, unknown>) => {
        const landscape = doc["landscape"] as Record<string, unknown>;
        const pieces = landscape["pieces"] as Record<string, unknown>[];
        landscape["pieces"] = pieces.filter((p) => p["id"] !== "figure");
      },
      "landscape/winPose/insteadOf",
    ],
    [
      "winPose.insteadOf differing across layouts",
      (doc: Record<string, unknown>) => {
        const portrait = doc["portrait"] as Record<string, unknown>;
        const pieces = portrait["pieces"] as Record<string, unknown>[];
        pieces.push({
          id: "hero",
          picture: "portrait/hero.png",
          x: 10,
          y: 10,
          width: 100,
          height: 100,
          stands: "in front",
        });
        (portrait["winPose"] as Record<string, unknown>)["insteadOf"] = "hero";
      },
      "portrait/winPose/insteadOf",
    ],
    [
      "duplicate piece id in one layout",
      (doc: Record<string, unknown>) => {
        const pieces = (doc["landscape"] as Record<string, unknown>)[
          "pieces"
        ] as Record<string, unknown>[];
        pieces.push({ ...pieces[0], id: "tree" });
      },
      "landscape/pieces/2/id",
    ],
    [
      "shared piece with different stands",
      (doc: Record<string, unknown>) => {
        const pieces = (doc["portrait"] as Record<string, unknown>)[
          "pieces"
        ] as Record<string, unknown>[];
        pieces[0]!["stands"] = "behind";
      },
      "portrait/pieces/0/stands",
    ],
    [
      "shared pieces in different order",
      (doc: Record<string, unknown>) => {
        const pieces = (doc["portrait"] as Record<string, unknown>)[
          "pieces"
        ] as Record<string, unknown>[];
        pieces.unshift({
          id: "figure",
          picture: "portrait/figure.png",
          x: 20,
          y: 720,
          width: 180,
          height: 340,
          stands: "in front",
        });
        pieces[1] = {
          id: "tree",
          picture: "portrait/tree.png",
          x: 400,
          y: 100,
          width: 120,
          height: 300,
          stands: "behind",
        };
      },
      "portrait/pieces/1/id",
    ],
    [
      "absolute path",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["background"] =
          "/landscape/plate.png";
      },
      "landscape/background",
    ],
    [
      "Windows drive path",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["background"] =
          "C:/landscape/plate.png";
      },
      "landscape/background",
    ],
    [
      "backslash in path",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["background"] =
          "landscape\\plate.png";
      },
      "landscape/background",
    ],
    [
      ".. segment in path",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["background"] =
          "../plate.png";
      },
      "landscape/background",
    ],
    [
      ". segment in path",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["background"] =
          "./landscape/plate.png";
      },
      "landscape/background",
    ],
    [
      "empty segment in path",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["background"] =
          "landscape//plate.png";
      },
      "landscape/background",
    ],
    [
      "non-png extension",
      (doc: Record<string, unknown>) => {
        (doc["landscape"] as Record<string, unknown>)["background"] =
          "landscape/plate.jpg";
      },
      "landscape/background",
    ],
  ])("refuses %s at %s", (_, mutate, expectedAt) => {
    const doc = readReadmeExample();
    mutate(doc);
    const result = checkPicturesList(doc);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]?.at).toBe(expectedAt);
    }
  });

  it("reports two mistakes at once", () => {
    const doc = readReadmeExample();
    (doc["landscape"] as Record<string, unknown>)["size"] = {
      width: 1152,
      height: 1152,
    };
    (
      (doc["symbols"] as Record<string, unknown>)["low-2"] as Record<
        string,
        unknown
      >
    )["picture"] = "symbols/low-1.png";
    const result = checkPicturesList(doc);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "symbols/low-2/picture",
        "landscape/size",
      ]);
    }
  });
});

describe("checkPicturesFolder", () => {
  it("passes on a folder with valid PNGs matching the README example", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(true);
  });

  it("allows double-size pictures, 1px rounding, palette with tRNS, and shared picture in both layouts", async () => {
    const dir = makeTempDir();
    const doc = readReadmeExample();
    const portrait = doc["portrait"] as Record<string, unknown>;
    const portraitLogo = portrait["logo"] as Record<string, unknown>;
    portraitLogo["picture"] = "landscape/logo.png";
    portraitLogo["width"] = 350;
    portraitLogo["height"] = 90;
    buildValidFolder(dir, doc);
    // Double size with 1 pixel of rounding (700x181 for 350x90)
    writeAsset(
      dir,
      "landscape/logo.png",
      makePng(700, 181, 3, { withTrns: true }),
    );
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(true);
  });

  it("refuses 2 pixels of rounding", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    writeAsset(dir, "landscape/logo.png", makePng(700, 182, 6));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]?.at).toBe("landscape/logo/picture");
      expect(result.problems[0]?.message).toContain("landscape/logo.png");
    }
  });

  it("refuses a missing file", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    rmSync(join(dir, "symbols/top.png"));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]?.at).toBe("symbols/top/picture");
      expect(result.problems[0]?.message).toContain("symbols/top.png");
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

  it("refuses text named .png and cut-off PNG headers", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    writeAsset(dir, "landscape/plate.png", Buffer.from("not a png"));
    writeAsset(
      dir,
      "portrait/plate.png",
      makePng(672, 1152, 2).subarray(0, 16),
    );
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "landscape/background",
        "portrait/background",
      ]);
    }
  });

  it("refuses wrong proportions", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    writeAsset(dir, "landscape/plate.png", makePng(400, 400, 2));
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]?.at).toBe("landscape/background");
      expect(result.problems[0]?.message).toContain("1152");
      expect(result.problems[0]?.message).toContain("400");
    }
  });

  it("refuses pictures without transparency when required, including palette without tRNS", async () => {
    const dir = makeTempDir();
    buildValidFolder(dir);
    writeAsset(dir, "landscape/frame.png", makePng(1152, 672, 2));
    writeAsset(
      dir,
      "portrait/frame.png",
      makePng(672, 1152, 3, { withTrns: false }),
    );
    const result = await checkPicturesFolder(dir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems.map((p) => p.at)).toEqual([
        "landscape/reels/frame/picture",
        "portrait/reels/frame/picture",
      ]);
    }
  });

  it("runs the CLI from another working directory with a space in the folder name", () => {
    const parent = makeTempDir();
    const gameDir = join(parent, "sample six");
    mkdirSync(gameDir);
    buildValidFolder(gameDir);

    const output = execFileSync(
      process.execPath,
      [checkCommand, "sample six"],
      {
        cwd: parent,
        encoding: "utf8",
      },
    );
    expect(output).toContain("Sample Six");
    expect(output).toContain("1152x672");
    expect(output).toContain("672x1152");
    expect(output).toContain("figure");
  });
});
