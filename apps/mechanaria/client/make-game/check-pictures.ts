import { open, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  checkPicturesList,
  symbolIds,
  type CheckedPictures,
  type PictureProblem,
  type PicturesLayout,
  type PicturesList,
} from "./pictures.ts";

interface PngInfo {
  readonly width: number;
  readonly height: number;
  readonly canBeTransparent: boolean;
  readonly colorType: number;
}

interface PictureRequirement {
  readonly at: string;
  readonly path: string;
  readonly box?: { readonly width: number; readonly height: number };
  readonly needsTransparency: boolean;
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return (
    way !== "" &&
    way !== ".." &&
    !way.startsWith(`..${sep}`) &&
    !isAbsolute(way)
  );
}

function hasCode(error: unknown, ...codes: readonly string[]): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    codes.some((code) => code === error.code)
  );
}

async function readExact(
  handle: Awaited<ReturnType<typeof open>>,
  length: number,
  position: number,
): Promise<Buffer | undefined> {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(
      buffer,
      offset,
      length - offset,
      position + offset,
    );
    if (bytesRead === 0) return undefined;
    offset += bytesRead;
  }
  return buffer;
}

async function readPngInfo(
  filePath: string,
): Promise<
  | { readonly ok: true; readonly info: PngInfo }
  | { readonly ok: false; readonly reason: string }
> {
  const handle = await open(filePath, "r");
  try {
    // 8-byte signature + 8-byte IHDR header + 13-byte IHDR data + 4-byte CRC
    const header = await readExact(handle, 33, 0);
    if (!header) {
      return { ok: false, reason: "PNG header is cut off." };
    }
    if (!header.subarray(0, 8).equals(pngSignature)) {
      return { ok: false, reason: "Not a PNG file (invalid signature)." };
    }
    const chunkLength = header.readUInt32BE(8);
    const chunkType = header.subarray(12, 16).toString("ascii");
    if (chunkType !== "IHDR" || chunkLength !== 13) {
      return {
        ok: false,
        reason: `Expected IHDR (13 bytes) as first chunk, found ${chunkType} (${chunkLength} bytes).`,
      };
    }
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    const colorType = header[25] ?? 0;
    if (width === 0 || height === 0) {
      return {
        ok: false,
        reason: `PNG dimensions must be positive, found ${width}x${height}.`,
      };
    }

    if (colorType === 4 || colorType === 6) {
      return {
        ok: true,
        info: { width, height, canBeTransparent: true, colorType },
      };
    }
    if (colorType !== 3) {
      return {
        ok: true,
        info: { width, height, canBeTransparent: false, colorType },
      };
    }

    // Palette PNG: scan chunk headers before IDAT for a tRNS chunk.
    let position = 33;
    while (true) {
      const chunkHeader = await readExact(handle, 8, position);
      if (!chunkHeader) {
        return {
          ok: false,
          reason: "PNG chunk header is cut off before IDAT.",
        };
      }
      const length = chunkHeader.readUInt32BE(0);
      const type = chunkHeader.subarray(4, 8).toString("ascii");
      if (type === "tRNS") {
        return {
          ok: true,
          info: { width, height, canBeTransparent: true, colorType },
        };
      }
      if (type === "IDAT" || type === "IEND") {
        return {
          ok: true,
          info: { width, height, canBeTransparent: false, colorType },
        };
      }
      position += 8 + length + 4;
    }
  } finally {
    await handle.close();
  }
}

function collectRequirements(list: PicturesList): PictureRequirement[] {
  const requirements: PictureRequirement[] = [];
  for (const id of symbolIds) {
    requirements.push({
      at: `symbols.${id}.picture`,
      path: list.symbols[id].picture,
      needsTransparency: true,
    });
  }
  const addLayout = (
    name: "landscape" | "portrait",
    layout: PicturesLayout,
  ) => {
    requirements.push({
      at: `${name}.background`,
      path: layout.background,
      box: layout.size,
      needsTransparency: false,
    });
    if (layout.secondBackground) {
      requirements.push({
        at: `${name}.secondBackground`,
        path: layout.secondBackground,
        box: layout.size,
        needsTransparency: false,
      });
    }
    requirements.push({
      at: `${name}.reels.opening`,
      path: layout.reels.opening,
      box: layout.size,
      needsTransparency: true,
    });
    requirements.push({
      at: `${name}.reels.board.picture`,
      path: layout.reels.board.picture,
      box: layout.reels.board,
      needsTransparency: false,
    });
    requirements.push({
      at: `${name}.reels.frame.picture`,
      path: layout.reels.frame.picture,
      box: layout.reels.frame,
      needsTransparency: true,
    });
    if (layout.reels.shadow) {
      requirements.push({
        at: `${name}.reels.shadow.picture`,
        path: layout.reels.shadow.picture,
        box: layout.reels.shadow,
        needsTransparency: true,
      });
    }
    for (const [index, piece] of layout.pieces.entries()) {
      requirements.push({
        at: `${name}.pieces.${index}.picture`,
        path: piece.picture,
        box: piece,
        needsTransparency: true,
      });
      if (piece.shadow) {
        requirements.push({
          at: `${name}.pieces.${index}.shadow.picture`,
          path: piece.shadow.picture,
          box: piece.shadow,
          needsTransparency: true,
        });
      }
    }
    if (layout.logo) {
      requirements.push({
        at: `${name}.logo.picture`,
        path: layout.logo.picture,
        box: layout.logo,
        needsTransparency: true,
      });
    }
    if (layout.winPose) {
      requirements.push({
        at: `${name}.winPose.picture`,
        path: layout.winPose.picture,
        box: layout.winPose,
        needsTransparency: true,
      });
      if (layout.winPose.shadow) {
        requirements.push({
          at: `${name}.winPose.shadow.picture`,
          path: layout.winPose.shadow.picture,
          box: layout.winPose.shadow,
          needsTransparency: true,
        });
      }
    }
  };
  addLayout("landscape", list.landscape);
  addLayout("portrait", list.portrait);
  return requirements;
}

function proportionsMatch(
  imgWidth: number,
  imgHeight: number,
  boxWidth: number,
  boxHeight: number,
): boolean {
  const expectedHeight = (imgWidth * boxHeight) / boxWidth;
  const expectedWidth = (imgHeight * boxWidth) / boxHeight;
  return (
    Math.abs(imgHeight - expectedHeight) <= 1 ||
    Math.abs(imgWidth - expectedWidth) <= 1
  );
}

/** Checks `pictures.json` and all referenced PNG files inside `folder`. */
export async function checkPicturesFolder(
  folder: string,
): Promise<CheckedPictures<PicturesList>> {
  let folderReal: string;
  try {
    folderReal = await realpath(folder);
    const folderStat = await stat(folderReal);
    if (!folderStat.isDirectory()) {
      return {
        ok: false,
        problems: [{ at: "", message: `${folder} is not a folder.` }],
      };
    }
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) {
      return {
        ok: false,
        problems: [{ at: "", message: `Folder ${folder} does not exist.` }],
      };
    }
    throw error;
  }

  const listPath = join(folderReal, "pictures.json");
  let listReal: string;
  try {
    listReal = await realpath(listPath);
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) {
      return {
        ok: false,
        problems: [
          { at: "pictures.json", message: "pictures.json is missing." },
        ],
      };
    }
    throw error;
  }
  if (!isInside(folderReal, listReal)) {
    return {
      ok: false,
      problems: [
        {
          at: "pictures.json",
          message: "pictures.json links outside the folder.",
        },
      ],
    };
  }

  let rawText: string;
  try {
    const bytes = await readFile(listReal);
    rawText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch (error) {
    if (error instanceof TypeError) {
      return {
        ok: false,
        problems: [
          { at: "pictures.json", message: "pictures.json is not valid UTF-8." },
        ],
      };
    }
    throw error;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return {
        ok: false,
        problems: [
          {
            at: "pictures.json",
            message: `pictures.json is not valid JSON: ${error.message}`,
          },
        ],
      };
    }
    throw error;
  }

  const listResult = checkPicturesList(parsedJson);
  if (!listResult.ok) return listResult;

  const list = listResult.value;
  const problems: PictureProblem[] = [];

  for (const req of collectRequirements(list)) {
    const candidate = join(folderReal, ...req.path.split("/"));
    let real: string;
    try {
      real = await realpath(candidate);
    } catch (error) {
      if (hasCode(error, "ENOENT", "ENOTDIR")) {
        problems.push({
          at: req.at,
          message: `${req.path}: expected an existing PNG file, found missing file.`,
        });
        continue;
      }
      throw error;
    }

    if (!isInside(folderReal, real)) {
      problems.push({
        at: req.at,
        message: `${req.path}: expected a file inside the folder, found a link leading outside the folder.`,
      });
      continue;
    }

    const fileStat = await stat(real);
    if (!fileStat.isFile()) {
      problems.push({
        at: req.at,
        message: `${req.path}: expected a file, found a folder or non-file.`,
      });
      continue;
    }

    const png = await readPngInfo(real);
    if (!png.ok) {
      problems.push({
        at: req.at,
        message: `${req.path}: expected a valid PNG, found: ${png.reason}`,
      });
      continue;
    }

    if (req.needsTransparency && !png.info.canBeTransparent) {
      problems.push({
        at: req.at,
        message: `${req.path}: expected a PNG that can hold transparency (color type 4 or 6, or palette 3 with tRNS), found color type ${png.info.colorType}.`,
      });
    }

    if (
      req.box &&
      !proportionsMatch(
        png.info.width,
        png.info.height,
        req.box.width,
        req.box.height,
      )
    ) {
      problems.push({
        at: req.at,
        message: `${req.path}: expected proportions of ${req.box.width}x${req.box.height} (within 1 px), found ${png.info.width}x${png.info.height}.`,
      });
    }
  }

  return problems.length === 0
    ? { ok: true, value: list }
    : { ok: false, problems };
}

function summarize(list: PicturesList): string {
  const describeLayout = (
    name: "landscape" | "portrait",
    layout: PicturesLayout,
  ) => {
    const pieces =
      layout.pieces.length === 0
        ? "none"
        : layout.pieces.map((p) => `${p.id} (${p.stands})`).join(", ");
    const optional: string[] = [];
    if (layout.safeArea) optional.push("safeArea");
    if (layout.secondBackground) optional.push("secondBackground");
    if (layout.reels.shadow) optional.push("reels.shadow");
    if (layout.pieces.some((p) => p.shadow)) optional.push("piece.shadow");
    if (layout.logo) optional.push("logo");
    if (layout.winPose) optional.push("winPose");
    if (layout.winPose?.shadow) optional.push("winPose.shadow");
    return [
      `  ${name}: ${layout.size.width}x${layout.size.height}`,
      `    pieces: ${pieces}`,
      `    optional: ${optional.length > 0 ? optional.join(", ") : "none"}`,
    ].join("\n");
  };

  return [
    `pictures.json is valid: "${list.title}"`,
    describeLayout("landscape", list.landscape),
    describeLayout("portrait", list.portrait),
  ].join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !args[0]) {
    console.error(
      "Usage: node apps/mechanaria/client/make-game/check-pictures.ts <folder>",
    );
    process.exitCode = 1;
  } else {
    const folder = resolve(process.cwd(), args[0]);
    const result = await checkPicturesFolder(folder);
    if (result.ok) {
      console.log(summarize(result.value));
    } else {
      for (const problem of result.problems) {
        console.error(`${problem.at || "pictures.json"}: ${problem.message}`);
      }
      process.exitCode = 1;
    }
  }
}
