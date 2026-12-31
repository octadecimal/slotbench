import {
  copyFile,
  cp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  motionChecksum,
  readMotion,
  type MotionDocument,
  type Rig,
} from "mechanaria-engine-frontend/motion";
import {
  BuiltScene,
  sceneWarnings,
  type Element,
  type Look,
  type Placement,
  type Point,
  type SceneSymbol,
  type VariantRef,
} from "@slotbench/scene";
import { mustPass } from "mechanaria-engine-core/contract";
import { formatMoney } from "mechanaria-engine-core/money";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import { readGameFolder } from "mechanaria-game-folder";
import pocketGame from "mechanaria-pocket-lines/game.json" with { type: "json" };
import { format } from "prettier";
import sharp from "sharp";
import { checkBudget } from "../src/check-budget.ts";
import { checkCelebration } from "../src/check-celebration.ts";
import { checkFrontend } from "../src/check-frontend.ts";
import { scenesOf } from "../src/game-parts.ts";
import { readGameImageInfo } from "./budget-images.ts";
import { checkPicturesFolder } from "./check-pictures.ts";
import {
  buildFigureClips,
  buildFigureRig,
  buildLogoClip,
  buildLogoRig,
  buildParticleClips,
} from "./figure-motion.ts";
import {
  symbolIds,
  type Box,
  type PictureBox,
  type PictureWithSecond,
  type PicturesList,
  type Size,
} from "./pictures.ts";
import {
  changedFrameHole,
  checkRest,
  makeMask,
  measureLayout,
  png,
  raster,
  reelTransform,
  roundCells,
  type LayoutName,
} from "./reel-pictures.ts";
import { filesIn, replaceTarget } from "./target.ts";
import {
  placeControls,
  placeSpecialWin,
  readoutHeight,
  readouts,
  type Obstacle,
} from "./controls.ts";
import { featurePlate, featureSeconds, featureSound } from "./feature.ts";
import { winRules } from "./wins.ts";

const games = join(import.meta.dirname, "../../../../libs/mechanaria/games");
const sample = join(games, "sample-six");
const pocket = join(games, "pocket-lines");
const sceneId = "pocket-table";
const maskId = "reel-mask";
const betLevels = "100 200 500 1000";
const amounts = {
  bet: formatMoney(betLevels.split(" ").at(-1)!, {
    language: "en",
    currency: "EUR",
  }),
  win: "€100.00",
};
const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, "utf8"));
const writeJson = async (path: string, data: unknown) =>
  writeFile(path, await format(JSON.stringify(data), { parser: "json" }));
const placement = (
  x = 0,
  y = 0,
  scaleX = 1,
  scaleY = scaleX,
  visible = true,
): Placement => ({
  position: { x, y },
  scaleX,
  scaleY,
  visible,
  opacity: 1,
  rotation: 0,
});

function variant(
  id: string,
  assetId: string,
  { width, height }: Size,
  x = 0,
  y = 0,
): VariantRef {
  const size = { width, height };
  return {
    id,
    assetId,
    sourceId: id,
    crop: { source: size, region: { ...size, x: 0, y: 0 }, output: size },
    pivot: { x, y },
  };
}

interface CropBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly trimmed: boolean;
}

const maxOverscale = 2.5;

/** Finds the tightest union bounding box of non-transparent pixels across same-sized rasters. */
function cropBoxFor(
  rasters: readonly Awaited<ReturnType<typeof raster>>[],
): CropBox {
  const first = rasters[0]!;
  const { width, height } = first;
  if (rasters.some((img) => img.width !== width || img.height !== height)) {
    return { x: 0, y: 0, width, height, trimmed: false };
  }
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (const img of rasters) {
    const { data } = img;
    for (let y = 0; y < height; y++) {
      const row = y * width * 4;
      for (let x = 0; x < width; x++) {
        if (data[row + x * 4 + 3]! > 0) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, width, height, trimmed: false };
  }
  // Keep 1 px transparent border inside image bounds so linear texture filtering never clips edges.
  const x = Math.max(0, minX - 1);
  const y = Math.max(0, minY - 1);
  const w = Math.min(width, maxX + 2) - x;
  const h = Math.min(height, maxY + 2) - y;
  if (w * h >= width * height * 0.98 || (w === width && h === height)) {
    return { x: 0, y: 0, width, height, trimmed: false };
  }
  return { x, y, width: w, height: h, trimmed: true };
}

function fitToBudgetSize(
  cropW: number,
  cropH: number,
  drawnBoxes: readonly Size[],
): Size & { readonly resized: boolean } {
  let maxW = 0;
  let maxH = 0;
  for (const box of drawnBoxes) {
    if (box.width > maxW) maxW = box.width;
    if (box.height > maxH) maxH = box.height;
  }
  if (
    maxW <= 0 ||
    maxH <= 0 ||
    (cropW <= maxW * maxOverscale && cropH <= maxH * maxOverscale)
  ) {
    return { width: cropW, height: cropH, resized: false };
  }
  const factor = Math.min(
    (maxW * maxOverscale) / cropW,
    (maxH * maxOverscale) / cropH,
  );
  return {
    width: Math.max(1, Math.floor(cropW * factor)),
    height: Math.max(1, Math.floor(cropH * factor)),
    resized: true,
  };
}

async function shadow(
  image: Awaited<ReturnType<typeof raster>>,
  scale: number,
) {
  const sigma = Math.max(0.3, 4 / scale);
  const drop = Math.round(4 / scale);
  const edge = Math.ceil(4 * sigma) + drop;
  const width = image.width + edge * 2;
  const height = image.height + edge * 2;
  const alpha = Buffer.alloc(width * height);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      alpha[(y + edge + drop) * width + x + edge] = Math.round(
        image.data[(y * image.width + x) * 4 + 3]! * 0.55,
      );
    }
  }
  const softened = await sharp(alpha, { raw: { width, height, channels: 1 } })
    .blur(sigma)
    .greyscale()
    .raw()
    .toBuffer();
  const rgba = Buffer.alloc(width * height * 4);
  for (const [i, value] of softened.entries()) rgba[i * 4 + 3] = value;
  const crop = cropBoxFor([{ data: rgba, width, height }]);
  const pipeline = sharp(rgba, { raw: { width, height, channels: 4 } });
  const bytes = await (
    crop.trimmed
      ? pipeline.extract({
          left: crop.x,
          top: crop.y,
          width: crop.width,
          height: crop.height,
        })
      : pipeline
  )
    .png(png)
    .toBuffer();
  return {
    edge,
    offsetX: crop.x,
    offsetY: crop.y,
    width: crop.width,
    height: crop.height,
    bytes,
  };
}

function combinedPieces(list: PicturesList, stands: "behind" | "in front") {
  const land = list.landscape.pieces.filter((p) => p.stands === stands);
  const port = list.portrait.pieces.filter((p) => p.stands === stands);
  const ids: string[] = [];
  let position = 0;
  for (const piece of port) {
    const index = land.findIndex(({ id }) => id === piece.id);
    if (index < 0) ids.push(piece.id);
    else {
      ids.push(...land.slice(position, index + 1).map(({ id }) => id));
      position = index + 1;
    }
  }
  ids.push(...land.slice(position).map(({ id }) => id));
  return ids.map(
    (id) =>
      [
        land.find((piece) => piece.id === id),
        port.find((piece) => piece.id === id),
      ] as const,
  );
}

async function writeGame(
  input: string,
  folder: string,
  list: PicturesList,
  inSample: boolean,
  warn: (message: string) => void,
) {
  const original = BuiltScene.parse(
    await readJson(join(pocket, "scene/scene.json")),
  );
  const originalAssets = assetManifestSchema.parse(
    await readJson(join(pocket, "assets/manifest.json")),
  );
  const mathSource = join(games, list.math ?? "sample-six");
  const mathIdentity = (
    (await readJson(join(mathSource, "math/identity.json"))) as {
      readonly mathHash: string;
    }
  ).mathHash;
  const loss = mustPass(
    "Sample Six loss",
    checkRecordedRound(await readJson(join(sample, "math/rounds/loss.json"))),
  );
  const revealed = loss.events.find(
    ({ payload }) => payload.kind === "grid-revealed",
  )?.payload;
  if (revealed?.kind !== "grid-revealed" || loss.total !== "0")
    throw new Error("Sample Six has no recorded losing grid.");
  const symbolsAtRest = [0, 1, 2].flatMap((row) =>
    revealed.columns.map((column) => column[row]!),
  );
  if (!symbolIds.every((id) => symbolsAtRest.includes(id)))
    throw new Error("The losing grid must show all six symbols.");
  const grid = { ...roundCells(list.landscape.reels.cells) };
  const land = reelTransform(grid, list.landscape, 1);
  const port = reelTransform(
    grid,
    list.portrait,
    list.portrait.reels.cells.width / grid.width,
  );
  const decoded = new Map<string, ReturnType<typeof raster>>();
  const read = (path: string) => {
    let image = decoded.get(path);
    if (!image) {
      image = raster(join(input, path));
      decoded.set(path, image);
    }
    return image;
  };
  async function checkSecond(box: PictureWithSecond, at: string, board?: Box) {
    const second = box.secondPicture;
    if (!second) return;
    const [normal, alternate] = await Promise.all([
      read(box.picture),
      read(second),
    ]);
    if (
      normal.width !== alternate.width ||
      normal.height !== alternate.height
    ) {
      throw new Error(
        `${at}: "${second}" is ${alternate.width} × ${alternate.height} px, while "${box.picture}" is ${normal.width} × ${normal.height} px. Both use the ${box.width} × ${box.height} box at (${box.x}, ${box.y}). Export the second picture at the first picture's pixel size.`,
      );
    }
    const changed = board && changedFrameHole(normal, alternate, box, board);
    if (changed) {
      throw new Error(
        `${at}: "${second}" has a different opening from "${box.picture}" at picture pixel (${changed.x}, ${changed.y}). Copy the first frame's cutout into the second.`,
      );
    }
  }
  for (const name of ["landscape", "portrait"] as const) {
    const { reels, pieces } = list[name];
    await checkSecond(
      reels.frame,
      `${name}/reels/frame/secondPicture`,
      reels.board,
    );
    for (const [index, piece] of pieces.entries()) {
      await checkSecond(
        piece,
        `${name}/pieces/${index}/secondPicture (${piece.id})`,
      );
    }
  }
  const measured = {
    landscape: await measureLayout(
      "landscape",
      list.landscape,
      grid,
      land,
      read,
      warn,
    ),
    portrait: await measureLayout(
      "portrait",
      list.portrait,
      grid,
      port,
      read,
      warn,
    ),
  };
  const mask = await makeMask(list.landscape.size, measured, {
    landscape: land,
    portrait: port,
  });
  await mkdir(join(folder, "assets/images"), { recursive: true });
  await mkdir(join(folder, "assets/sounds"), { recursive: true });
  await mkdir(join(folder, "scene"));

  const images: typeof originalAssets.images = {};
  const files = new Set<string>();
  const elements = original.hierarchy.elements.filter(
    ({ id }) =>
      id !== "table" &&
      id !== "reel-frame" &&
      !readouts.some(
        (name) =>
          id === name + "-readout" ||
          id.startsWith(name + "-label") ||
          id.startsWith(name + "-value"),
      ),
  );
  const bound = new Set(
    elements.flatMap((element) =>
      "variantId" in element && element.variantId ? [element.variantId] : [],
    ),
  );
  const variants = original.variants.filter(({ id }) => bound.has(id));
  for (const id of [
    ...variants.map((v) => v.id),
    ...variants.flatMap((v) =>
      v.effects ? [v.effects.shadow, v.effects.glow] : [],
    ),
  ]) {
    const image = originalAssets.images[id];
    if (!image) throw new Error("Missing Pocket Lines picture " + id);
    images[id] = image;
    for (const { file } of image.levels) files.add(file);
  }
  for (const sound of Object.values(originalAssets.sounds)) {
    for (const { file } of sound.levels) files.add(file);
  }
  for (const file of files)
    await copyFile(join(pocket, "assets", file), join(folder, "assets", file));
  images[maskId] = { levels: [{ file: "images/reel-mask.png" }] };
  await writeFile(join(folder, "assets/images/reel-mask.png"), mask);
  const copied = new Map<string, string>();
  async function picture(
    path: string,
    id: string,
    assetId: string,
    options?: {
      readonly crop?: CropBox | undefined;
      readonly outSize?: (Size & { readonly resized: boolean }) | undefined;
      readonly pivot?: { readonly x: number; readonly y: number } | undefined;
    },
  ) {
    const src = await read(path);
    const crop = options?.crop ?? {
      x: 0,
      y: 0,
      width: src.width,
      height: src.height,
      trimmed: false,
    };
    const outSize = options?.outSize ?? {
      width: crop.width,
      height: crop.height,
      resized: false,
    };
    const cacheKey = `${path}@${crop.x},${crop.y},${crop.width}x${crop.height}->${outSize.width}x${outSize.height}`;
    let file = copied.get(cacheKey);
    if (!file) {
      const portable = path
        .split("/")
        .map((segment) =>
          /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(segment)
            ? segment
            : Buffer.from(segment).toString("hex"),
        )
        .join("/");
      file = "images/pictures/" + portable;
      if (file.length > 120 || files.has(file.toLowerCase()))
        file = `images/imported/${id}.png`;
      files.add(file.toLowerCase());
      copied.set(cacheKey, file);
      const dest = join(folder, "assets", file);
      await mkdir(dirname(dest), { recursive: true });
      if (!crop.trimmed && !outSize.resized) {
        await copyFile(join(input, path), dest);
      } else {
        let pipeline = sharp(join(input, path)).ensureAlpha();
        if (crop.trimmed) {
          pipeline = pipeline.extract({
            left: crop.x,
            top: crop.y,
            width: crop.width,
            height: crop.height,
          });
        }
        if (outSize.resized) {
          pipeline = pipeline.resize(outSize.width, outSize.height, {
            fit: "fill",
            kernel: sharp.kernel.lanczos3,
          });
        }
        await pipeline.png(png).toFile(dest);
      }
    }
    images[id] = { levels: [{ file }] };
    const made = variant(
      id,
      assetId,
      outSize,
      options?.pivot?.x ?? 0,
      options?.pivot?.y ?? 0,
    );
    variants.push(made);
    return made;
  }

  const landscape = {
    size: list.landscape.size,
    safeArea: measured.landscape.area,
    placements: {} as Record<string, Placement>,
  };
  const portrait = {
    size: list.portrait.size,
    safeArea: measured.portrait.area,
    placements: {} as Record<string, Placement>,
    pictures: {} as Record<string, string>,
  };
  const sceneLayouts = { landscape, portrait };
  for (const { id } of elements) {
    landscape.placements[id] = original.layouts.landscape.placements[id]!;
    portrait.placements[id] = original.layouts.landscape.placements[id]!;
  }
  const add = (element: Element, l: Placement, p: Placement) => {
    elements.push(element);
    landscape.placements[element.id] = l;
    portrait.placements[element.id] = p;
  };
  const clear = originalAssets.images["label-slot-1"]!;
  const slot = (id: string, assetId: string, size: Size) => {
    const v = variant(id, assetId, size, 0.5, 0.5);
    v.crop.output = { width: 1, height: 1 };
    images[id] = clear;
    variants.push(v);
    return v;
  };
  const plate = await raster(join(pocket, "assets/images/plate.png"));
  async function readoutPart(
    id: string,
    part: "plate" | "label" | "value",
    widths: readonly [number, number],
  ) {
    const element = id + "-" + part;
    const picture = async (layout: LayoutName, width: number) => {
      const key = element + "-" + layout;
      const size = {
        // Text gets two pixels of room at each side after the module's margin.
        width: 2 * (width + (part === "value" ? 8 : 0)),
        height: part === "plate" ? 2 * readoutHeight[layout] : 40,
      };
      if (part !== "plate") return slot(key, element, size);
      const file = `images/${key}.png`;
      const v = variant(key, element, size, size.width / 2, size.height / 2);
      variants.push(v);
      images[key] = { levels: [{ file }] };
      // Keep the original corners and repeat the flat center to fit the two lines.
      const sampleAt = (pixel: number, output: number, input: number) =>
        pixel < output / 2
          ? Math.min(pixel, input / 2 - 1)
          : Math.max(input - output + pixel, input / 2);
      const data = Buffer.alloc(size.width * size.height * 4);
      for (let y = 0; y < size.height; y++) {
        for (let x = 0; x < size.width; x++) {
          const u = sampleAt(x, size.width, plate.width);
          const v = sampleAt(y, size.height, plate.height);
          const at = 4 * (v * plate.width + u);
          plate.data.copy(data, 4 * (y * size.width + x), at, at + 4);
        }
      }
      await sharp(data, { raw: { ...size, channels: 4 } })
        .png(png)
        .toFile(join(folder, "assets", file));
      return v;
    };
    const main = await picture("landscape", widths[0]);
    const portraitPic = await picture("portrait", widths[1]);
    portrait.pictures[element] = portraitPic.id;
    const art = element + "-art";
    add(
      { kind: "artwork", id: art, name: "artwork" },
      placement(),
      placement(),
    );
    const at = placement(0, part === "label" ? -18 : part === "value" ? 18 : 0);
    add(
      {
        kind: "prop",
        id: element,
        name: part,
        assetId: main.assetId,
        variantId: main.id,
        children: [art],
      },
      at,
      at,
    );
    return element;
  }
  for (const id of ["bet-minus", "bet-plus"]) {
    const hit = id + "-hit";
    const size = original.variants.find(({ id }) => id === "arrow-1")!.crop
      .output;
    const v = slot(hit, hit, size);
    const art = hit + "-art";
    add(
      { kind: "artwork", id: art, name: "artwork" },
      placement(),
      placement(),
    );
    add(
      {
        kind: "prop",
        id: hit,
        name: "hit box",
        assetId: v.assetId,
        variantId: v.id,
        children: [art],
      },
      placement(),
      placement(),
    );
    const root = elements.find((element) => element.id === id);
    if (root?.kind === "group") root.children = [...root.children, hit];
  }
  function visibleBounds(
    { data, width, height }: Awaited<ReturnType<typeof raster>>,
    box: Box,
    half?: "left" | "right",
  ) {
    const rows: { left: number; right: number }[] = [];
    const scaleX = box.width / width;
    const scaleY = box.height / height;
    const middle = Math.floor(width / 2);
    let top = height;
    let bottom = 0;
    let minLeft = width;
    let maxRight = 0;
    for (let y = 0; y < height; y++) {
      let left = width;
      let right = 0;
      for (
        let x = half === "right" ? middle : 0;
        x < (half === "left" ? middle : width);
        x++
      ) {
        if (!data[4 * (y * width + x) + 3]) continue;
        left = Math.min(left, x);
        right = Math.max(right, x + 1);
      }
      rows.push({ left, right });
      if (left < right) {
        top = Math.min(top, y);
        bottom = Math.max(bottom, y + 1);
        minLeft = Math.min(minLeft, left);
        maxRight = Math.max(maxRight, right);
      }
    }
    if (top >= bottom) return undefined;
    return {
      x: box.x,
      y: box.y + top * scaleY,
      width: box.width,
      height: (bottom - top) * scaleY,
      tight: {
        x: box.x + minLeft * scaleX,
        y: box.y + top * scaleY,
        width: (maxRight - minLeft) * scaleX,
        height: (bottom - top) * scaleY,
      },
      across(from: number, to: number) {
        let left = width;
        let right = 0;
        for (
          let y = Math.max(top, Math.floor((from - box.y) / scaleY));
          y < Math.min(bottom, Math.ceil((to - box.y) / scaleY));
          y++
        ) {
          const row = rows[y]!;
          left = Math.min(left, row.left);
          right = Math.max(right, row.right);
        }
        return left < right
          ? { x: box.x + left * scaleX, width: (right - left) * scaleX }
          : undefined;
      },
    };
  }
  async function visibleBox(box: PictureBox, half?: "left" | "right") {
    return visibleBounds(await read(box.picture), box, half);
  }
  const trimPlacement = (
    box: Box | undefined,
    crop: CropBox,
    src: Size,
  ): Box | undefined =>
    !box || !crop.trimmed
      ? box
      : {
          x: box.x + (crop.x * box.width) / src.width,
          y: box.y + (crop.y * box.height) / src.height,
          width: (crop.width * box.width) / src.width,
          height: (crop.height * box.height) / src.height,
        };

  const look: Look = { id: "second", name: "Second" };
  async function bind(
    id: string,
    l: PictureWithSecond | undefined,
    p: PictureWithSecond | undefined,
    extraCropPaths?: {
      readonly landscape?: readonly string[] | undefined;
      readonly portrait?: readonly string[] | undefined;
    },
  ) {
    const defaultBox = l ?? p;
    if (!defaultBox) throw new Error("Missing picture for " + id);
    const sharedMain = !p || p.picture === defaultBox.picture;

    const mainPaths = new Set<string>([defaultBox.picture]);
    if (l?.secondPicture && (sharedMain || l === defaultBox)) {
      mainPaths.add(l.secondPicture);
    }
    if (p?.secondPicture && sharedMain) {
      mainPaths.add(p.secondPicture);
    }
    if (extraCropPaths?.landscape && (sharedMain || l === defaultBox)) {
      for (const path of extraCropPaths.landscape) mainPaths.add(path);
    }
    if (extraCropPaths?.portrait && sharedMain) {
      for (const path of extraCropPaths.portrait) mainPaths.add(path);
    }
    const mainRasters = await Promise.all([...mainPaths].map(read));
    const mainSrc = mainRasters[0]!;
    const mainCrop = cropBoxFor(mainRasters);

    const landscapeBox = trimPlacement(l, mainCrop, mainSrc);
    let portraitCrop = mainCrop;
    let portraitBox: Box | undefined;
    if (sharedMain) {
      portraitBox = trimPlacement(p, mainCrop, mainSrc);
    } else if (p) {
      const pPaths = new Set<string>([p.picture]);
      if (p.secondPicture) pPaths.add(p.secondPicture);
      if (extraCropPaths?.portrait) {
        for (const path of extraCropPaths.portrait) pPaths.add(path);
      }
      const pRasters = await Promise.all([...pPaths].map(read));
      const portraitSrc = pRasters[0]!;
      portraitCrop = cropBoxFor(pRasters);
      portraitBox = trimPlacement(p, portraitCrop, portraitSrc);
    }

    const mainDrawn: Size[] = [
      ...(landscapeBox ? [landscapeBox] : []),
      ...(sharedMain && portraitBox ? [portraitBox] : []),
    ];
    const mainOut = fitToBudgetSize(mainCrop.width, mainCrop.height, mainDrawn);
    const portraitOut = sharedMain
      ? mainOut
      : fitToBudgetSize(
          portraitCrop.width,
          portraitCrop.height,
          portraitBox ? [portraitBox] : [],
        );

    const main = await picture(defaultBox.picture, id + "-1", id, {
      ...(mainCrop.trimmed && { crop: mainCrop }),
      outSize: mainOut,
    });
    const portraitPic =
      !sharedMain && p
        ? await picture(p.picture, id + "-2", id, {
            ...(portraitCrop.trimmed && { crop: portraitCrop }),
            outSize: portraitOut,
          })
        : main;
    if (main !== portraitPic) portrait.pictures[id] = portraitPic.id;
    const wideSecond =
      l?.secondPicture &&
      (await picture(l.secondPicture, id + "-second", id, {
        ...(mainCrop.trimmed && { crop: mainCrop }),
        outSize: mainOut,
      }));
    const tallSecond =
      p?.secondPicture &&
      ((p.secondPicture === l?.secondPicture && sharedMain && wideSecond) ||
        (await picture(p.secondPicture, id + "-second-upright", id, {
          ...(portraitCrop.trimmed && { crop: portraitCrop }),
          outSize: portraitOut,
        })));
    if (wideSecond) (look.pictures ??= {})[id] = wideSecond.id;
    if (tallSecond || (wideSecond && p)) {
      (look.portraitPictures ??= {})[id] = tallSecond
        ? tallSecond.id
        : portraitPic.id;
    }
    return {
      main,
      portrait: portraitPic,
      wideSecond: wideSecond || undefined,
      tallSecond:
        tallSecond && tallSecond !== wideSecond ? tallSecond : undefined,
      binding: { assetId: id, variantId: main.id },
      landscapeBox,
      portraitBox,
      mainCrop,
      portraitCrop,
    };
  }
  const place = (
    name: LayoutName,
    box: Box | undefined,
    v: VariantRef,
    visible = true,
  ) => {
    if (!box) return placement(0, 0, 1, 1, false);
    const { safeArea } = sceneLayouts[name];
    return placement(
      box.x - safeArea.x,
      box.y - safeArea.y,
      box.width / v.crop.output.width,
      box.height / v.crop.output.height,
      visible,
    );
  };
  async function flat(
    kind: "background" | "frame" | "overlay",
    id: string,
    l: PictureWithSecond | undefined,
    p: PictureWithSecond | undefined,
    extraCropPaths?: {
      readonly landscape?: readonly string[] | undefined;
      readonly portrait?: readonly string[] | undefined;
    },
  ) {
    const {
      binding,
      main,
      portrait: portraitPic,
      landscapeBox,
      portraitBox,
    } = await bind(id, l, p, extraCropPaths);
    add(
      { id, name: id, kind, ...binding },
      place("landscape", landscapeBox, main),
      place("portrait", portraitBox, portraitPic),
    );
    return id;
  }
  type FigureInfo = {
    readonly elementId: string;
    readonly hasCheer: boolean;
    readonly rigs: Rig[];
    readonly cheerIds: string[];
    readonly fitted: {
      readonly target: { readonly kind: "element"; readonly id: string };
      readonly variant: string;
      readonly layout?: "portrait";
      readonly look?: string;
    }[];
    readonly landscapeBox: Box;
    readonly portraitBox: Box;
    readonly outHeight: number;
  };
  let figureInfo: FigureInfo | undefined;
  const poseCfg =
    list.landscape.winPose && list.portrait.winPose
      ? {
          id: "piece-" + list.landscape.winPose.insteadOf,
          l: list.landscape.winPose,
          p: list.portrait.winPose,
        }
      : undefined;
  const figureElementId =
    poseCfg?.id ?? (list.figure ? "piece-" + list.figure : undefined);

  async function writePairCanvas(
    file: string,
    canvasW: number,
    canvasH: number,
    srcPath: string,
    offsetX: number,
    offsetY: number,
    drawW: number,
    drawH: number,
  ) {
    const resized = await sharp(join(input, srcPath))
      .ensureAlpha()
      .resize(drawW, drawH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .toBuffer();
    return sharp({
      create: {
        width: canvasW,
        height: canvasH,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([{ input: resized, left: offsetX, top: offsetY }])
      .png(png)
      .toBuffer();
  }

  async function buildFigurePair(
    id: string,
    l: PictureWithSecond,
    p: PictureWithSecond,
    lPose: PictureBox,
    pPose: PictureBox,
  ) {
    const computeLayout = async (
      pieceBox: PictureWithSecond,
      poseBox: PictureBox,
    ) => {
      const restSrc = await read(pieceBox.picture);
      const poseSrc = await read(poseBox.picture);
      const fx = pieceBox.x + pieceBox.width / 2;
      const fy = pieceBox.y + pieceBox.height;
      const px0 = fx - poseBox.width / 2;
      const py0 = fy - poseBox.height;
      const ux0 = Math.min(pieceBox.x, px0);
      const uy0 = Math.min(pieceBox.y, py0);
      const ux1 = Math.max(pieceBox.x + pieceBox.width, px0 + poseBox.width);
      const union: Box = {
        x: ux0,
        y: uy0,
        width: ux1 - ux0,
        height: fy - uy0,
      };
      const scale = Math.max(
        restSrc.width / pieceBox.width,
        poseSrc.width / poseBox.width,
      );
      const cw = Math.max(1, Math.round(union.width * scale));
      const ch = Math.max(1, Math.round(union.height * scale));
      const restOffX = Math.round((pieceBox.x - ux0) * scale);
      const restOffY = Math.round((pieceBox.y - uy0) * scale);
      const restDrawW = Math.max(1, Math.round(pieceBox.width * scale));
      const restDrawH = Math.max(1, Math.round(pieceBox.height * scale));
      const restBuf = await writePairCanvas(
        id + "-rest",
        cw,
        ch,
        pieceBox.picture,
        restOffX,
        restOffY,
        restDrawW,
        restDrawH,
      );
      const secondBuf = pieceBox.secondPicture
        ? await writePairCanvas(
            id + "-second",
            cw,
            ch,
            pieceBox.secondPicture,
            restOffX,
            restOffY,
            restDrawW,
            restDrawH,
          )
        : undefined;
      const cheerBuf = await writePairCanvas(
        id + "-cheer",
        cw,
        ch,
        poseBox.picture,
        Math.round((px0 - ux0) * scale),
        Math.round((py0 - uy0) * scale),
        Math.max(1, Math.round(poseBox.width * scale)),
        Math.max(1, Math.round(poseBox.height * scale)),
      );
      const rawBufs = [restBuf, cheerBuf, ...(secondBuf ? [secondBuf] : [])];
      const metas = await Promise.all(
        rawBufs.map((buf) =>
          sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
        ),
      );
      const crop = cropBoxFor(
        metas.map((meta) => ({
          data: meta.data,
          width: meta.info.width,
          height: meta.info.height,
        })),
      );
      const trimmed = trimPlacement(union, crop, { width: cw, height: ch })!;
      return {
        restBuf,
        secondBuf,
        cheerBuf,
        crop,
        trimmed,
        feetFrac: {
          x: Math.max(0, Math.min(1, (fx - trimmed.x) / trimmed.width)),
          y: 1,
        },
      };
    };

    const sameRatio =
      l.picture === p.picture &&
      l.secondPicture === p.secondPicture &&
      lPose.picture === pPose.picture &&
      Math.abs(lPose.width / l.width - pPose.width / p.width) < 1e-3 &&
      Math.abs(lPose.height / l.height - pPose.height / p.height) < 1e-3;
    const lBuilt = await computeLayout(l, lPose);
    const pBuilt = sameRatio ? lBuilt : await computeLayout(p, pPose);

    const writeOut = async (
      buf: Buffer,
      crop: CropBox,
      outSize: Size & { readonly resized: boolean },
      varId: string,
      fileName: string,
    ) => {
      const file = `images/figures/${fileName}.png`;
      const dest = join(folder, "assets", file);
      await mkdir(dirname(dest), { recursive: true });
      let pipe = sharp(buf).ensureAlpha();
      if (crop.trimmed) {
        pipe = pipe.extract({
          left: crop.x,
          top: crop.y,
          width: crop.width,
          height: crop.height,
        });
      }
      if (outSize.resized) {
        pipe = pipe.resize(outSize.width, outSize.height, {
          fit: "fill",
          kernel: sharp.kernel.lanczos3,
        });
      }
      await pipe.png(png).toFile(dest);
      images[varId] = { levels: [{ file }] };
      return outSize;
    };

    const mainOut = fitToBudgetSize(
      lBuilt.crop.width,
      lBuilt.crop.height,
      sameRatio ? [lBuilt.trimmed, pBuilt.trimmed] : [lBuilt.trimmed],
    );
    await writeOut(lBuilt.restBuf, lBuilt.crop, mainOut, id + "-1", id + "-1");
    await writeOut(
      lBuilt.cheerBuf,
      lBuilt.crop,
      mainOut,
      id + "-cheer-1",
      id + "-cheer-1",
    );
    const main = variant(id + "-1", id, mainOut, 0, 0);
    variants.push(main);

    let wideSecond: VariantRef | undefined;
    if (lBuilt.secondBuf) {
      await writeOut(
        lBuilt.secondBuf,
        lBuilt.crop,
        mainOut,
        id + "-second",
        id + "-second",
      );
      wideSecond = variant(id + "-second", id, mainOut, 0, 0);
      variants.push(wideSecond);
      (look.pictures ??= {})[id] = wideSecond.id;
    }

    let portraitPic = main;
    let portraitCheerId = id + "-cheer-1";
    let portraitFeet: Point = {
      x: lBuilt.feetFrac.x * mainOut.width,
      y: lBuilt.feetFrac.y * mainOut.height,
    };
    const mainFeet: Point = { ...portraitFeet };
    let tallSecond: VariantRef | undefined;

    if (!sameRatio) {
      const pOut = fitToBudgetSize(pBuilt.crop.width, pBuilt.crop.height, [
        pBuilt.trimmed,
      ]);
      await writeOut(pBuilt.restBuf, pBuilt.crop, pOut, id + "-2", id + "-2");
      await writeOut(
        pBuilt.cheerBuf,
        pBuilt.crop,
        pOut,
        id + "-cheer-2",
        id + "-cheer-2",
      );
      portraitPic = variant(id + "-2", id, pOut, 0, 0);
      variants.push(portraitPic);
      portrait.pictures[id] = portraitPic.id;
      portraitCheerId = id + "-cheer-2";
      portraitFeet = {
        x: pBuilt.feetFrac.x * pOut.width,
        y: pBuilt.feetFrac.y * pOut.height,
      };
      if (pBuilt.secondBuf) {
        await writeOut(
          pBuilt.secondBuf,
          pBuilt.crop,
          pOut,
          id + "-second-upright",
          id + "-second-upright",
        );
        tallSecond = variant(id + "-second-upright", id, pOut, 0, 0);
        variants.push(tallSecond);
      }
    } else if (wideSecond && p.secondPicture) {
      tallSecond = wideSecond;
    }
    if (tallSecond || (wideSecond && p)) {
      (look.portraitPictures ??= {})[id] = tallSecond
        ? tallSecond.id
        : portraitPic.id;
    }

    const rigs: Rig[] = [
      buildFigureRig(id, main, mainFeet, id + "-cheer-1"),
      ...(wideSecond
        ? [buildFigureRig(id, wideSecond, mainFeet, id + "-cheer-1")]
        : []),
      ...(portraitPic !== main
        ? [buildFigureRig(id, portraitPic, portraitFeet, portraitCheerId)]
        : []),
      ...(tallSecond && tallSecond !== wideSecond
        ? [buildFigureRig(id, tallSecond, portraitFeet, portraitCheerId)]
        : []),
    ];
    const cheerIds = [
      id + "-cheer-1",
      ...(portraitPic !== main ? [portraitCheerId] : []),
    ];
    const fitted: FigureInfo["fitted"][number][] = [
      { target: { kind: "element", id }, variant: main.id },
      ...(wideSecond
        ? [
            {
              target: { kind: "element" as const, id },
              variant: wideSecond.id,
              look: look.id,
            },
          ]
        : []),
      ...(portraitPic !== main
        ? [
            {
              target: { kind: "element" as const, id },
              variant: portraitPic.id,
              layout: "portrait" as const,
            },
          ]
        : []),
      ...(tallSecond && tallSecond !== wideSecond
        ? [
            {
              target: { kind: "element" as const, id },
              variant: tallSecond.id,
              layout: "portrait" as const,
              look: look.id,
            },
          ]
        : []),
    ];

    figureInfo = {
      elementId: id,
      hasCheer: true,
      rigs,
      cheerIds,
      fitted,
      landscapeBox: lBuilt.trimmed,
      portraitBox: sameRatio
        ? trimPlacement(p, lBuilt.crop, {
            width: Math.max(
              1,
              Math.round(
                (Math.max(p.x + p.width, p.x + p.width / 2 + pPose.width / 2) -
                  Math.min(p.x, p.x + p.width / 2 - pPose.width / 2)) *
                  Math.max(
                    (await read(p.picture)).width / p.width,
                    (await read(pPose.picture)).width / pPose.width,
                  ),
              ),
            ),
            height: Math.max(
              1,
              Math.round(
                (p.y +
                  p.height -
                  Math.min(p.y, p.y + p.height - pPose.height)) *
                  Math.max(
                    (await read(p.picture)).width / p.width,
                    (await read(pPose.picture)).width / pPose.width,
                  ),
              ),
            ),
          })!
        : pBuilt.trimmed,
      outHeight: mainOut.height,
    };
    return {
      main,
      portrait: portraitPic,
      wideSecond,
      tallSecond,
      binding: { assetId: id, variantId: main.id },
      landscapeBox: figureInfo.landscapeBox,
      portraitBox: figureInfo.portraitBox,
    };
  }

  async function prop(
    id: string,
    l: (PictureWithSecond & { shadow?: PictureBox | undefined }) | undefined,
    p: (PictureWithSecond & { shadow?: PictureBox | undefined }) | undefined,
    visible = true,
  ) {
    const isPoseFigure = Boolean(poseCfg && id === poseCfg.id && l && p);
    const isSingleFigure = Boolean(
      !isPoseFigure && figureElementId && id === figureElementId && l && p,
    );
    const bound = isPoseFigure
      ? await buildFigurePair(id, l!, p!, poseCfg!.l, poseCfg!.p)
      : await bind(id, l, p);
    const {
      binding,
      main,
      portrait: portraitPic,
      landscapeBox,
      portraitBox,
    } = bound;
    if (isSingleFigure && landscapeBox && portraitBox) {
      const feetFor = (v: VariantRef): Point => ({
        x: v.crop.output.width / 2,
        y: v.crop.output.height,
      });
      const rigs: Rig[] = [
        buildFigureRig(id, main, feetFor(main)),
        ...(bound.wideSecond
          ? [buildFigureRig(id, bound.wideSecond, feetFor(bound.wideSecond))]
          : []),
        ...(portraitPic !== main
          ? [buildFigureRig(id, portraitPic, feetFor(portraitPic))]
          : []),
        ...(bound.tallSecond && bound.tallSecond !== bound.wideSecond
          ? [buildFigureRig(id, bound.tallSecond, feetFor(bound.tallSecond))]
          : []),
      ];
      const fitted: FigureInfo["fitted"][number][] = [
        { target: { kind: "element", id }, variant: main.id },
        ...(bound.wideSecond
          ? [
              {
                target: { kind: "element" as const, id },
                variant: bound.wideSecond.id,
                look: look.id,
              },
            ]
          : []),
        ...(portraitPic !== main
          ? [
              {
                target: { kind: "element" as const, id },
                variant: portraitPic.id,
                layout: "portrait" as const,
              },
            ]
          : []),
        ...(bound.tallSecond && bound.tallSecond !== bound.wideSecond
          ? [
              {
                target: { kind: "element" as const, id },
                variant: bound.tallSecond.id,
                layout: "portrait" as const,
                look: look.id,
              },
            ]
          : []),
      ];
      figureInfo = {
        elementId: id,
        hasCheer: false,
        rigs,
        cheerIds: [],
        fitted,
        landscapeBox,
        portraitBox,
        outHeight: main.crop.output.height,
      };
    }
    const art = "art-" + id;
    const children = [art];
    add(
      { kind: "artwork", name: "artwork", id: art },
      placement(),
      placement(),
    );
    if (l?.shadow || p?.shadow) {
      const sid = "shadow-" + id;
      const s = await bind(sid, l?.shadow, p?.shadow);
      const shadowPlacement = (
        box: Box | undefined,
        sh: Box | undefined,
        base: VariantRef,
        variant: VariantRef,
      ) => {
        if (!box || !sh) return placement(0, 0, 1, 1, false);
        const sx = box.width / base.crop.output.width;
        const sy = box.height / base.crop.output.height;
        return placement(
          (sh.x - box.x) / sx,
          (sh.y - box.y) / sy,
          sh.width / variant.crop.output.width / sx,
          sh.height / variant.crop.output.height / sy,
        );
      };
      add(
        {
          kind: "shadow",
          id: sid,
          name: "shadow",
          tint: "#ffffff",
          ...s.binding,
        },
        shadowPlacement(landscapeBox, s.landscapeBox, main, s.main),
        shadowPlacement(portraitBox, s.portraitBox, portraitPic, s.portrait),
      );
      children.push(sid);
    }
    add(
      { kind: "prop", id, name: id, ...binding, children },
      place("landscape", landscapeBox, main, visible),
      place("portrait", portraitBox, portraitPic, visible),
    );
    return id;
  }
  const back = [];
  const front = [];
  const full = (name: LayoutName, picture: string): PictureBox => ({
    ...list[name].size,
    x: 0,
    y: 0,
    picture,
  });
  const bgBound = await bind(
    "game-background",
    full("landscape", list.landscape.background),
    full("portrait", list.portrait.background),
    list.landscape.secondBackground && list.portrait.secondBackground
      ? {
          landscape: [list.landscape.secondBackground],
          portrait: [list.portrait.secondBackground],
        }
      : undefined,
  );
  add(
    {
      id: "game-background",
      name: "game-background",
      kind: "background",
      ...bgBound.binding,
    },
    place("landscape", bgBound.landscapeBox, bgBound.main),
    place("portrait", bgBound.portraitBox, bgBound.portrait),
  );
  back.push("game-background");
  for (const [l, p] of combinedPieces(list, "behind"))
    back.push(await prop("piece-" + (l ?? p)!.id, l, p));
  back.push(
    await prop(
      "reel-board",
      list.landscape.reels.board,
      list.portrait.reels.board,
    ),
  );
  const overlay =
    list.landscape.reels.shadow || list.portrait.reels.shadow
      ? await flat(
          "overlay",
          "reel-overlay",
          list.landscape.reels.shadow,
          list.portrait.reels.shadow,
        )
      : undefined;
  const reelArea = elements.find((element) => element.id === "reel-area");
  if (overlay && reelArea?.kind === "group")
    reelArea.children = [overlay, ...reelArea.children];
  back.push("reel-area");
  const readoutSizes = new Map<LayoutName, [number, number, number]>();
  const signInputs = new Map<
    LayoutName,
    { obstacles: Obstacle[]; controls: Box[]; logo: Box[] }
  >();
  for (const [name, t] of [
    ["landscape", land],
    ["portrait", port],
  ] as const) {
    const { safeArea: area, placements } = sceneLayouts[name];
    placements["reel-area"] = placement(
      t.x + landscape.safeArea.x * t.scale - area.x,
      t.y + landscape.safeArea.y * t.scale - area.y,
      t.scale,
    );
    if (overlay) {
      const child = placements[overlay]!;
      const parent = placements["reel-area"];
      placements[overlay] = placement(
        (child.position.x - parent.position.x) / t.scale,
        (child.position.y - parent.position.y) / t.scale,
        child.scaleX / t.scale,
        child.scaleY / t.scale,
        child.visible,
      );
    }
    placements["win-outlines"] = placement(
      t.x + (grid.x + grid.width / 2) * t.scale - area.x,
      t.y + (grid.y + grid.height / 2) * t.scale - area.y,
      t.scale,
    );
    const frame = list[name].reels.frame;
    const bothPictures = (box: PictureWithSecond) => [
      box,
      ...(box.secondPicture ? [{ ...box, picture: box.secondPicture }] : []),
    ];
    const frameHalves =
      name === "portrait" && frame
        ? (
            await Promise.all(
              bothPictures(frame).flatMap((picture) =>
                (["left", "right"] as const).map(async (half) => {
                  const box = await visibleBox(picture, half);
                  return box ? [{ ...box, id: "frame" }] : [];
                }),
              ),
            )
          ).flat()
        : [];
    const logoBoxes: Box[] = [];
    const obstacles: Obstacle[] = (
      await Promise.all(
        [
          ...list[name].pieces.map((p) => ({ ...p, isLogo: false })),
          ...(list[name].logo
            ? [
                {
                  ...list[name].logo,
                  id: "logo",
                  shadow: undefined,
                  isLogo: true,
                },
              ]
            : []),
          ...(list[name].winPose
            ? [
                {
                  ...list[name].winPose,
                  id: list[name].winPose.insteadOf,
                  isLogo: false,
                },
              ]
            : []),
        ].flatMap(({ id, shadow, isLogo, ...piece }) =>
          [...bothPictures(piece), ...(shadow ? [shadow] : [])].map(
            async (picture) => {
              const box = await visibleBox(picture);
              if (!box) return [];
              if (isLogo) logoBoxes.push(box);
              return [{ ...box, id }];
            },
          ),
        ),
      )
    ).flat();
    const controls = placeControls(
      name,
      area,
      measured[name].bounds,
      obstacles,
      original,
      warn,
      list[name].size,
      amounts,
      frameHalves,
    );
    Object.assign(placements, controls.placements);
    readoutSizes.set(name, controls.widths);
    signInputs.set(name, {
      obstacles: [...obstacles, ...controls.boxes],
      controls: controls.boxes,
      logo: logoBoxes,
    });
  }
  for (const [index, id] of readouts.entries()) {
    const widths = [
      readoutSizes.get("landscape")![index]!,
      readoutSizes.get("portrait")![index]!,
    ] as const;
    const children = [];
    for (const part of ["label", "value", "plate"] as const)
      children.push(await readoutPart(id, part, widths));
    add(
      { kind: "group", id: id + "-readout", name: id, children },
      landscape.placements[id + "-readout"]!,
      portrait.placements[id + "-readout"]!,
    );
  }
  back.push(
    await flat(
      "frame",
      "reel-frame",
      list.landscape.reels.frame,
      list.portrait.reels.frame,
    ),
  );
  for (const [l, p] of combinedPieces(list, "in front"))
    front.push(await prop("piece-" + (l ?? p)!.id, l, p));
  let logoInfo:
    | {
        readonly main: VariantRef;
        readonly portrait: VariantRef;
      }
    | undefined;
  if (list.landscape.logo || list.portrait.logo) {
    const builtLogo = await bind(
      "game-logo",
      list.landscape.logo,
      list.portrait.logo,
    );
    logoInfo = { main: builtLogo.main, portrait: builtLogo.portrait };
    const art = "art-game-logo";
    add(
      { kind: "artwork", name: "artwork", id: art },
      placement(),
      placement(),
    );
    add(
      {
        kind: "prop",
        id: "game-logo",
        name: "game-logo",
        ...builtLogo.binding,
        children: [art],
      },
      place("landscape", builtLogo.landscapeBox, builtLogo.main),
      place("portrait", builtLogo.portraitBox, builtLogo.portrait),
    );
    front.push("game-logo");
  }
  if (list.landscape.secondBackground && list.portrait.secondBackground) {
    const main = variants.find(({ id }) => id === "game-background-1")!;
    const portraitBg =
      variants.find(({ id }) => id === portrait.pictures["game-background"]) ??
      main;
    const lSrc = await read(list.landscape.secondBackground);
    const pSrc = await read(list.portrait.secondBackground);
    const lCrop = bgBound.mainCrop;
    const pCrop = bgBound.portraitCrop;
    const lOut = fitToBudgetSize(
      lCrop.trimmed ? lCrop.width : lSrc.width,
      lCrop.trimmed ? lCrop.height : lSrc.height,
      [bgBound.landscapeBox ?? list.landscape.size],
    );
    const pOut = fitToBudgetSize(
      pCrop.trimmed ? pCrop.width : pSrc.width,
      pCrop.trimmed ? pCrop.height : pSrc.height,
      [bgBound.portraitBox ?? list.portrait.size],
    );
    const l = await picture(
      list.landscape.secondBackground,
      "game-background-second",
      "game-background",
      { ...(lCrop.trimmed && { crop: lCrop }), outSize: lOut },
    );
    const p = await picture(
      list.portrait.secondBackground,
      "game-background-second-upright",
      "game-background",
      { ...(pCrop.trimmed && { crop: pCrop }), outSize: pOut },
    );
    l.crop = { ...main.crop, output: l.crop.output };
    p.crop = { ...portraitBg.crop, output: p.crop.output };
    (look.pictures ??= {})["game-background"] = l.id;
    (look.portraitPictures ??= {})["game-background"] = p.id;
  } else if (!look.pictures && !look.portraitPictures) {
    look.tints = { "game-background": "#879acb", "reel-board": "#a4b5df" };
  }
  const symbols: SceneSymbol[] = [];
  const symbolRasters = new Map<string, Awaited<ReturnType<typeof raster>>>();
  const strip = Math.min(
    ...measured.landscape.strips.map(({ width }) => width),
    ...measured.portrait.strips.map(({ width }) => width / port.scale),
  );
  for (const id of symbolIds) {
    const spec = list.symbols[id];
    const orig = await read(spec.picture);
    const scale =
      Math.min(
        (strip * 0.9) / orig.width,
        ((grid.height / 3) * 0.84) / orig.height,
      ) * (spec.scale ?? 1);
    const maxScale = Math.max(scale, scale * port.scale);
    const symOut = fitToBudgetSize(orig.width, orig.height, [
      { width: orig.width * maxScale, height: orig.height * maxScale },
    ]);
    const pivot = { x: symOut.width / 2, y: symOut.height / 2 };
    const v = await picture(spec.picture, "symbol-" + id, "symbol-" + id, {
      outSize: symOut,
      pivot,
    });
    const { width, height } = v.crop.output;
    const fitted = Math.min(grid.width / 5 / width, grid.height / 3 / height);
    const effectiveScale = scale * (orig.width / width);
    const symRaster = symOut.resized
      ? await raster(join(folder, "assets", images[v.id]!.levels[0]!.file))
      : orig;
    symbolRasters.set(id, symRaster);
    const s = await shadow(symRaster, effectiveScale);
    const sid = "symbol-shadow-" + id;
    variants.push(
      variant(
        sid,
        sid,
        s,
        pivot.x + s.edge - s.offsetX,
        pivot.y + s.edge - s.offsetY,
      ),
    );
    const file = `images/${sid}.png`;
    images[sid] = { levels: [{ file }] };
    await writeFile(join(folder, "assets", file), s.bytes);
    symbols.push({
      id,
      name: id,
      assetId: v.assetId,
      variantId: v.id,
      scale: effectiveScale / fitted,
      shadow: { assetId: sid, variantId: sid },
    });
  }

  const feature = "special-win";
  const featureImage = `images/${feature}.png`;
  const featureAudio = `sounds/${feature}.wav`;
  const featurePath = join(folder, "assets", featureImage);
  await sharp(Buffer.from(featurePlate.svg)).png(png).toFile(featurePath);
  const featureVisible = visibleBounds(await raster(featurePath), {
    x: 0,
    y: 0,
    width: featurePlate.width,
    height: featurePlate.height,
  })?.tight ?? {
    x: 0,
    y: 0,
    width: featurePlate.width,
    height: featurePlate.height,
  };
  await writeFile(join(folder, "assets", featureAudio), featureSound());
  images[feature] = { levels: [{ file: featureImage }] };
  variants.push(
    variant(
      feature,
      feature,
      featurePlate,
      featurePlate.width / 2,
      featurePlate.height / 2,
    ),
  );
  const placeSign = (name: LayoutName) => {
    const inputs = signInputs.get(name)!;
    return placeSpecialWin(
      name,
      sceneLayouts[name].safeArea,
      measured[name].bounds,
      inputs.obstacles,
      { ...featurePlate, visible: featureVisible },
      warn,
      list[name].size,
      inputs.controls,
      inputs.logo,
    ).placement;
  };
  add(
    { kind: "artwork", id: "special-win-art", name: "artwork" },
    placement(),
    placement(),
  );
  add(
    {
      kind: "prop",
      id: feature,
      name: "Special win",
      assetId: feature,
      variantId: feature,
      children: ["special-win-art"],
    },
    placeSign("landscape"),
    placeSign("portrait"),
  );
  const particlePath = list.wins?.particle;
  let particlePictureId: string | undefined;
  const minCellSide = Math.min(
    grid.width / 5,
    grid.height / 3,
    (grid.width * port.scale) / 5,
    (grid.height * port.scale) / 3,
  );
  const maxParticleSize = Math.max(
    4,
    Math.min(20, Math.floor(minCellSide / 3)),
  );
  if (particlePath) {
    const pSrc = await read(particlePath);
    const pCrop = cropBoxFor([pSrc]);
    const pOut = fitToBudgetSize(pCrop.width, pCrop.height, [
      { width: maxParticleSize, height: maxParticleSize },
    ]);
    const file = "images/particles/win-particle-1.png";
    const dest = join(folder, "assets", file);
    await mkdir(dirname(dest), { recursive: true });
    let pipe = sharp(join(input, particlePath)).ensureAlpha();
    if (pCrop.trimmed) {
      pipe = pipe.extract({
        left: pCrop.x,
        top: pCrop.y,
        width: pCrop.width,
        height: pCrop.height,
      });
    }
    if (pOut.resized) {
      pipe = pipe.resize(pOut.width, pOut.height, {
        fit: "fill",
        kernel: sharp.kernel.lanczos3,
      });
    }
    await pipe.png(png).toFile(dest);
    images["win-particle-1"] = { levels: [{ file }] };
    particlePictureId = "win-particle-1";
  }

  const allRigs: Rig[] = [...(figureInfo?.rigs ?? [])];
  const allClips: MotionDocument["clips"][number][] = [
    ...buildParticleClips(
      maxParticleSize,
      list.wins?.boxColor ?? winRules.boxColor,
      particlePictureId,
    ),
  ];
  const allPictures: string[] = [
    ...(figureInfo?.cheerIds ?? []),
    ...(particlePictureId ? [particlePictureId] : []),
  ];
  const allFitted: FigureInfo["fitted"][number][] = [
    ...(figureInfo?.fitted ?? []),
  ];

  const strength = list.wins?.strength ?? winRules.strength;
  if (figureInfo) {
    const fig = figureInfo;
    const signLayoutBox = (name: LayoutName): Box => {
      const p = placeSign(name);
      const area = sceneLayouts[name].safeArea;
      return {
        x: area.x + p.position.x - featurePlate.width / 2,
        y: area.y + p.position.y - featurePlate.height / 2,
        width: featurePlate.width * p.scaleX,
        height: featurePlate.height * p.scaleY,
      };
    };
    const layoutRoom = (name: LayoutName, box: Box) => {
      const sign = signLayoutBox(name);
      const overlapsX =
        sign.x < box.x + box.width && sign.x + sign.width > box.x;
      const signBottom = sign.y + sign.height;
      const headroom =
        overlapsX && signBottom <= box.y
          ? Math.min(box.y, box.y - signBottom)
          : box.y;
      const availScene = Math.max(
        0,
        headroom - (winRules.figure.airScaleY - 1) * box.height,
      );
      return availScene * (fig.outHeight / box.height);
    };
    const maxJumpPx = Math.min(
      layoutRoom("landscape", fig.landscapeBox),
      layoutRoom("portrait", fig.portraitBox),
    );
    allClips.push(
      ...buildFigureClips(
        fig.elementId,
        fig.outHeight,
        maxJumpPx,
        fig.hasCheer,
        strength,
      ),
    );
  }
  if (logoInfo) {
    allRigs.push(buildLogoRig("game-logo", logoInfo.main));
    allFitted.push({
      target: { kind: "element", id: "game-logo" },
      variant: logoInfo.main.id,
    });
    if (logoInfo.portrait !== logoInfo.main) {
      allRigs.push(buildLogoRig("game-logo", logoInfo.portrait));
      allFitted.push({
        target: { kind: "element", id: "game-logo" },
        variant: logoInfo.portrait.id,
        layout: "portrait",
      });
    }
    allClips.push(buildLogoClip("game-logo"));
  }
  const motionDoc: MotionDocument = readMotion({
    schemaVersion: 1,
    rigs: allRigs,
    clips: allClips,
  });
  const checksum = await motionChecksum(motionDoc);
  const motionFile = `scene/motion-${checksum.slice(0, 8)}.json`;
  const animation = {
    motion: checksum,
    pictures: allPictures,
    fitted: allFitted,
  };
  const scene = BuiltScene.parse({
    projectId: "made-game",
    sceneId,
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    hierarchy: {
      roots: [...back, "win-outlines", ...front, "hud", feature].reverse(),
      elements,
    },
    layouts: sceneLayouts,
    grid: {
      opening: grid,
      columns: 5,
      rows: 3,
      symbols: symbolsAtRest,
      maskId,
    },
    variants,
    symbols,
    looks: [look],
    ...(animation && { animation }),
  });
  const warnings = sceneWarnings(scene);
  if (warnings.length)
    throw new Error(warnings.map(({ message }) => message).join("\n"));
  await checkRest(scene, measured, mask, (id) =>
    Promise.resolve(symbolRasters.get(id)!),
  );
  const mediumLimit = list.wins?.mediumLimit ?? winRules.limits.medium;
  const bigLimit = list.wins?.bigLimit ?? winRules.limits.big;
  const call = (trigger: string, element: string) => ({
    block: "call",
    target: "stage",
    trigger,
    with: { element: { value: { scene: sceneId, element } } },
  });
  const playClip = (element: string, clip: string) => ({
    block: "call",
    target: "stage",
    trigger: "playClip",
    wait: false,
    with: {
      element: { value: { scene: sceneId, element } },
      clip: { value: clip },
      strength: { value: strength },
    },
  });
  const playSceneClip = (clip: string) => ({
    block: "call",
    target: "stage",
    trigger: "playSceneClip",
    wait: false,
    with: {
      scene: { value: sceneId },
      clip: { value: clip },
      strength: { value: strength },
    },
  });
  const stopParticleClips = (quiet = false, fadeMs?: number) =>
    (["particles-small", "particles-medium", "particles-big"] as const).map(
      (clip) => ({
        block: "call",
        target: "stage",
        trigger: "stopClip",
        ...(fadeMs !== undefined && { wait: false }),
        with: {
          scene: { value: sceneId },
          clip: { value: clip },
          ...(quiet && { quiet: { value: true } }),
          ...(fadeMs !== undefined && { fadeMs: { value: fadeMs } }),
        },
      }),
    );
  const switchLook = (look?: string, ms?: number, wait = true) => ({
    block: "call",
    target: "stage",
    trigger: "setLook",
    ...(wait ? {} : { wait: false }),
    with: {
      scene: { value: sceneId },
      ...(look && { look: { value: look } }),
      ...(ms === undefined ? {} : { ms: { value: ms } }),
    },
  });
  const secondLook = scene.looks?.[0]?.id;
  const fade = (element: string, to: number, ms?: number, wait = true) => ({
    block: "call",
    target: "stage",
    trigger: "fade",
    ...(wait ? {} : { wait: false }),
    with: {
      element: { value: { scene: sceneId, element } },
      to: { value: to },
      ...(ms === undefined ? {} : { ms: { value: ms } }),
    },
  });
  const whenCelebrates = (then: readonly unknown[]) => [
    {
      block: "if",
      condition: {
        left: { from: "settled.celebrates" },
        is: "equal",
        right: { value: true },
      },
      then,
    },
  ];
  const hasCascadeMath = list.math === "falling-six";
  const whenFalls = (expected: boolean, then: readonly unknown[]) => [
    {
      block: "if",
      condition: {
        left: { from: "falls.present" },
        is: "equal",
        right: { value: expected },
      },
      then,
    },
  ];
  const showFeatureBlocks = [
    fade(feature, 0),
    call("show", feature),
    fade(feature, 1, winRules.specialSignFadeMs, false),
    {
      block: "call",
      target: "audio",
      trigger: "play",
      wait: false,
      with: { sound: { value: feature } },
    },
    ...(secondLook
      ? [switchLook(secondLook, winRules.specialLookMs)]
      : [
          {
            block: "wait-for-time",
            ms: winRules.specialLookMs,
          },
        ]),
  ];
  const cascadeCheckOrchestration = hasCascadeMath
    ? {
        checkFalls: {
          title: "Check whether the round has falls",
          on: { round: "round-started" },
          phase: "before",
          do: [
            { block: "set", field: "falls.present", to: { value: false } },
            { block: "set", field: "specialWin.won", to: { value: false } },
            {
              block: "for-each",
              item: "entry",
              in: { from: "round.events" },
              do: [
                {
                  block: "if",
                  condition: {
                    left: { from: "entry.payload.kind" },
                    is: "equal",
                    right: { value: "grid-transformed" },
                  },
                  then: [
                    {
                      block: "set",
                      field: "falls.present",
                      to: { value: true },
                    },
                  ],
                },
              ],
            },
          ],
        },
      }
    : {};
  const toRatio = (n: number) => {
    const s = String(n);
    const dot = s.indexOf(".");
    if (dot < 0) return { numerator: s, denominator: "1" };
    return {
      numerator: s.replace(".", ""),
      denominator: "1" + "0".repeat(s.length - dot - 1),
    };
  };
  const stopClip = (element: string, clip: string, quiet = false) => ({
    block: "call",
    target: "stage",
    trigger: "stopClip",
    with: {
      element: { value: { scene: sceneId, element } },
      clip: { value: clip },
      ...(quiet && { quiet: { value: true } }),
    },
  });
  const byWinSize = (small: unknown, medium: unknown, big: unknown) => ({
    block: "if",
    condition: {
      left: { from: "settled.winMultiple" },
      is: "at-least",
      right: { value: toRatio(bigLimit) },
    },
    then: [big],
    else: [
      {
        block: "if",
        condition: {
          left: { from: "settled.winMultiple" },
          is: "at-least",
          right: { value: toRatio(mediumLimit) },
        },
        then: [medium],
        else: [small],
      },
    ],
  });
  const particlesBlocks = [
    ...stopParticleClips(true),
    byWinSize(
      playSceneClip("particles-small"),
      playSceneClip("particles-medium"),
      playSceneClip("particles-big"),
    ),
  ];
  const logoBlocks = [playClip("game-logo", "logo-win")];
  const figureBlocks = figureInfo
    ? [
        stopClip(figureInfo.elementId, "way-back", true),
        { block: "set", field: "figure.cheering", to: { value: true } },
        byWinSize(
          playClip(figureInfo.elementId, "win-small"),
          playClip(figureInfo.elementId, "win-medium"),
          playClip(figureInfo.elementId, "win-big"),
        ),
      ]
    : [];
  const orchestrations = {
    particlesOnWin: {
      title: "Throw particles on a win",
      on: { round: "win-rules-evaluated" },
      phase: "main",
      do: whenCelebrates(particlesBlocks),
    },
    ...(hasCascadeMath
      ? {
          celebrateParticles: {
            title: "Throw particles after falls",
            on: { round: "round-completed" },
            phase: "main",
            do: whenFalls(true, whenCelebrates(particlesBlocks)),
          },
        }
      : {}),
    stopParticles: {
      title: "Fade particles out when a spin starts",
      on: { round: "spin-started" },
      phase: "before",
      do: stopParticleClips(true, 300),
    },
    ...(logoInfo && {
      logoOnWin: {
        title: "Swell the logo on a win",
        on: { round: "win-rules-evaluated" },
        phase: "main",
        do: whenCelebrates(logoBlocks),
      },
      ...(hasCascadeMath
        ? {
            celebrateLogo: {
              title: "Swell the logo after falls",
              on: { round: "round-completed" },
              phase: "main",
              do: whenFalls(true, whenCelebrates(logoBlocks)),
            },
          }
        : {}),
    }),
    ...(figureInfo && {
      figureOnWin: {
        title: "Jump and cheer on a win",
        on: { round: "win-rules-evaluated" },
        phase: "main",
        do: whenCelebrates(figureBlocks),
      },
      ...(hasCascadeMath
        ? {
            celebrateFigure: {
              title: "Jump and cheer after falls",
              on: { round: "round-completed" },
              phase: "main",
              do: whenFalls(true, whenCelebrates(figureBlocks)),
            },
          }
        : {}),
      restoreFigure: {
        title: "Restore the figure after a win",
        on: { round: "round-completed" },
        phase: "after",
        do: [
          {
            block: "if",
            condition: {
              left: { from: "figure.cheering" },
              is: "equal",
              right: { value: true },
            },
            then: [
              {
                block: "set",
                field: "figure.cheering",
                to: { value: false },
              },
              byWinSize(
                stopClip(figureInfo.elementId, "win-small", true),
                stopClip(figureInfo.elementId, "win-medium", true),
                stopClip(figureInfo.elementId, "win-big", true),
              ),
              playClip(figureInfo.elementId, "way-back"),
            ],
          },
        ],
      },
    }),
  };
  const hud = pocketGame.frontend.children.hud;
  const hudReferences = { ...hud.references };
  const labels = Object.fromEntries(
    readouts.map((id) => {
      Reflect.deleteProperty(hudReferences, id + ".root");
      return [
        id,
        {
          library: "mechanaria-label-frontend",
          version: "0.1.0",
          settings: {
            word: id,
            size: 34,
            color: "#ffffff",
            ...(id === "win"
              ? {}
              : {
                  format: "money",
                  shows: id === "bet" ? "chosen.bet" : "shown.balance",
                }),
          },
          references: { root: { scene: sceneId, element: id + "-readout" } },
        },
      ];
    }),
  );
  const game = {
    ...pocketGame,
    backend: {
      children: {
        operator: {
          ...pocketGame.backend.children.operator,
          settings: {
            ...pocketGame.backend.children.operator.settings,
            betLevels,
          },
        },
      },
    },
    title: list.title,
    scenes: { [sceneId]: { revision: scene.revisionId } },
    math: { identity: mathIdentity },
    text: { en: { ...pocketGame.text.en, specialWin: "Special win" } },
    sounds: {
      ...pocketGame.sounds,
      [feature]: { title: "Special win", kind: "effect" },
    },
    frontend: {
      ...pocketGame.frontend,
      fields: {
        "specialWin.pending": { type: "boolean", start: false },
        "specialWin.active": { type: "boolean", start: false },
        ...(hasCascadeMath
          ? {
              "falls.present": { type: "boolean", start: false },
              "specialWin.won": { type: "boolean", start: false },
            }
          : {}),
        ...(figureInfo && {
          "figure.cheering": { type: "boolean", start: false },
        }),
      },
      children: {
        ...pocketGame.frontend.children,
        reelSet: {
          ...pocketGame.frontend.children.reelSet,
          settings: {
            stagger: 280,
            tensionSymbol: "top",
            tensionCount: 3,
          },
          references: {
            ...pocketGame.frontend.children.reelSet.references,
            "reels.background": { scene: sceneId, element: "game-background" },
          },
        },
        winPresentation: {
          ...pocketGame.frontend.children.winPresentation,
          references: {
            ...pocketGame.frontend.children.winPresentation.references,
            "highlight.glow": { scene: sceneId, element: "reel-board" },
          },
          settings: {
            timeForEachWin: winRules.boxTime,
            "highlight.maxTime": winRules.maxBoxesTime,
            "highlight.mediumLimit": mediumLimit,
            "highlight.bigLimit": bigLimit,
            "highlight.strength": strength,
            ...(list.wins?.style !== undefined && {
              "highlight.style": list.wins.style,
            }),
            ...(list.wins?.quiet !== undefined && {
              "highlight.quiet": list.wins.quiet,
            }),
            "highlight.kind": list.wins?.boxKind ?? winRules.boxKind,
            "highlight.color": list.wins?.boxColor ?? winRules.boxColor,
            "counter.countUpTime": winRules.lengths.small - winRules.boxTime,
            "counter.mediumTime": winRules.lengths.medium - winRules.boxTime,
            "counter.bigTime": winRules.lengths.big - winRules.boxTime,
            "counter.mediumLimit": mediumLimit,
            "counter.bigLimit": bigLimit,
            "counter.strength": strength,
          },
        },
        hud: { ...hud, references: hudReferences },
        ...labels,
        feature: {
          library: "mechanaria-label-frontend",
          version: "0.1.0",
          settings: { word: "specialWin", size: 48, color: "#fff0bc" },
          references: { word: { scene: sceneId, element: feature } },
        },
      },
      orchestrations: {
        ...Object.fromEntries(
          (["takeLastBet", "drawn", "roundCompleted"] as const).map((name) => {
            const existing = (
              pocketGame.frontend.orchestrations as Readonly<
                Record<string, unknown>
              >
            )[name];
            if (existing === undefined) {
              throw new Error(
                `Pocket Lines is missing base orchestration "${name}".`,
              );
            }
            return [name, existing];
          }),
        ),
        ...cascadeCheckOrchestration,
        ...orchestrations,
        announceFeature: {
          title: "Announce a special win",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: hasCascadeMath
            ? [
                {
                  block: "if",
                  condition: {
                    left: { from: "falls.present" },
                    is: "equal",
                    right: { value: true },
                  },
                  then: [
                    {
                      block: "for-each",
                      item: "win",
                      in: { from: "event.payload.candidates" },
                      do: [
                        {
                          block: "if",
                          condition: {
                            left: { from: "win.ruleId" },
                            is: "equal",
                            right: { value: "feature" },
                          },
                          then: [
                            {
                              block: "if",
                              condition: {
                                left: { from: "win.disposition" },
                                is: "equal",
                                right: { value: "accepted" },
                              },
                              then: [
                                {
                                  block: "set",
                                  field: "specialWin.won",
                                  to: { value: true },
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                  else: whenCelebrates([
                    {
                      block: "for-each",
                      item: "win",
                      in: { from: "event.payload.candidates" },
                      do: [
                        {
                          block: "if",
                          condition: {
                            left: { from: "win.ruleId" },
                            is: "equal",
                            right: { value: "feature" },
                          },
                          then: [
                            {
                              block: "if",
                              condition: {
                                left: { from: "win.disposition" },
                                is: "equal",
                                right: { value: "accepted" },
                              },
                              then: [
                                {
                                  block: "set",
                                  field: "specialWin.pending",
                                  to: { value: true },
                                },
                                {
                                  block: "set",
                                  field: "specialWin.active",
                                  to: { value: true },
                                },
                                ...showFeatureBlocks,
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ]),
                },
              ]
            : whenCelebrates([
                {
                  block: "for-each",
                  item: "win",
                  in: { from: "event.payload.candidates" },
                  do: [
                    {
                      block: "if",
                      condition: {
                        left: { from: "win.ruleId" },
                        is: "equal",
                        right: { value: "feature" },
                      },
                      then: [
                        {
                          block: "if",
                          condition: {
                            left: { from: "win.disposition" },
                            is: "equal",
                            right: { value: "accepted" },
                          },
                          then: [
                            {
                              block: "set",
                              field: "specialWin.pending",
                              to: { value: true },
                            },
                            {
                              block: "set",
                              field: "specialWin.active",
                              to: { value: true },
                            },
                            ...showFeatureBlocks,
                          ],
                        },
                      ],
                    },
                  ],
                },
              ]),
        },
        ...(hasCascadeMath
          ? {
              celebrateCount: {
                title: "Count the win after falls",
                on: { round: "round-completed" },
                phase: "main",
                do: whenFalls(
                  true,
                  whenCelebrates([
                    {
                      block: "call",
                      target: "winPresentation.counter",
                      trigger: "countTo",
                      with: { amount: { from: "settled.win" } },
                    },
                  ]),
                ),
              },
              celebrateWinSound: {
                title: "Play the win sound after falls",
                on: { round: "round-completed" },
                phase: "main",
                do: whenFalls(
                  true,
                  whenCelebrates([
                    {
                      block: "call",
                      target: "audio",
                      trigger: "play",
                      wait: false,
                      with: { sound: { value: "line-win" } },
                    },
                  ]),
                ),
              },
              celebrateFeature: {
                title: "Announce a special win after falls",
                on: { round: "round-completed" },
                phase: "main",
                do: whenFalls(
                  true,
                  whenCelebrates([
                    {
                      block: "if",
                      condition: {
                        left: { from: "specialWin.won" },
                        is: "equal",
                        right: { value: true },
                      },
                      then: [
                        {
                          block: "set",
                          field: "specialWin.active",
                          to: { value: true },
                        },
                        ...showFeatureBlocks,
                        { block: "wait-for-time", ms: 2500 },
                      ],
                    },
                  ]),
                ),
              },
            }
          : {}),
        holdFeature: {
          title: "Keep the announcement during the award",
          on: { round: "award-applied" },
          do: [
            {
              block: "if",
              condition: {
                left: { from: "specialWin.pending" },
                is: "equal",
                right: { value: true },
              },
              then: [
                {
                  block: "set",
                  field: "specialWin.pending",
                  to: { value: false },
                },
                { block: "wait-for-time", ms: 2500 },
              ],
            },
          ],
        },
        dismissFeature: {
          title: "Take the announcement away",
          on: { round: "round-completed" },
          phase: "after",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "specialWin.active" },
                is: "equal",
                right: { value: true },
              },
              then: [
                {
                  block: "set",
                  field: "specialWin.active",
                  to: { value: false },
                },
                fade(feature, 0, winRules.specialSignFadeMs, false),
                ...(secondLook
                  ? [switchLook(undefined, winRules.specialLookMs, false)]
                  : []),
              ],
            },
          ],
        },
        hideFeature: {
          title: "Hide the announcement after it fades out",
          on: { target: "stage", event: "faded" },
          do: [
            {
              block: "if",
              condition: {
                left: { from: "event.element" },
                is: "equal",
                right: { value: { scene: sceneId, element: feature } },
              },
              then: [
                {
                  block: "if",
                  condition: {
                    left: { from: "specialWin.active" },
                    is: "equal",
                    right: { value: false },
                  },
                  then: [call("hide", feature)],
                },
              ],
            },
          ],
        },
      },
    },
  };
  const manifest = {
    images,
    sounds: {
      ...originalAssets.sounds,
      [feature]: { levels: [{ file: featureAudio }], seconds: featureSeconds },
    },
  };
  assetManifestSchema.parse(manifest);
  await writeJson(join(folder, "scene/scene.json"), scene);
  if (motionDoc && motionFile) {
    await writeJson(join(folder, motionFile), motionDoc);
  }
  await writeJson(join(folder, "game.json"), game);
  await writeJson(join(folder, "assets/manifest.json"), manifest);
  const stagedMath = join(folder, "math");
  await cp(join(mathSource, "math"), stagedMath, { recursive: true });
  const opened = await readGameFolder(folder);
  // A falling round marks its winners in each step, so that a player sees what leaves.
  // Reels that open change the grid too, so only the operation tells the two apart.
  if (
    list.wins?.quiet === "amount" &&
    opened.math.rounds.some(({ events }) =>
      events.some(
        ({ payload }) =>
          payload.kind === "grid-transformed" &&
          payload.operation === "cascade",
      ),
    )
  )
    throw new Error(
      `wins.quiet "amount" is only for games without falls, and symbols fall in the math "${list.math ?? "sample-six"}". Choose "box".`,
    );
  const { errors } = checkFrontend(opened);
  if (errors.length)
    throw new Error(
      errors.map(({ at, message }) => `game.json ${at}: ${message}`).join("\n"),
    );
  const celebrationProblems = await checkCelebration(opened);
  if (celebrationProblems.length)
    throw new Error(celebrationProblems.join("\n"));
  const imageInfo = await readGameImageInfo(folder, opened.manifest);
  const budget = await checkBudget({
    game: opened.game,
    scene: scenesOf(opened)[sceneId]!,
    rounds: opened.rounds,
    math: opened.math,
    imageInfo,
  });
  if (budget.problems.length) throw new Error(budget.problems.join("\n"));
  if (inSample) await rm(stagedMath, { recursive: true });
  await writeJson(join(folder, "made.json"), {
    files: [...(await filesIn(folder)), "made.json"].sort(),
  });
}

export async function makeGame(
  input: string,
  target: string,
  warn = console.warn,
) {
  const list = mustPass("Pictures", await checkPicturesFolder(input));
  const source = await realpath(input);
  const mathSource = join(games, list.math ?? "sample-six");
  await replaceTarget(target, mathSource, (folder, inSample) =>
    writeGame(source, folder, list, inSample, warn),
  );
}

if (import.meta.main) {
  const [input, target, ...extra] = process.argv.slice(2);
  if (!input || !target || extra.length) {
    console.error(
      "Usage: node apps/mechanaria/client/make-game/make-game.ts <pictures folder> <game folder>",
    );
    process.exitCode = 1;
  } else {
    try {
      await makeGame(input, target);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  }
}
