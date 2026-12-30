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
  BuiltScene,
  sceneWarnings,
  type Element,
  type Look,
  type Placement,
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
import { checkCelebration } from "../src/check-celebration.ts";
import { checkFrontend } from "../src/check-frontend.ts";
import { checkPicturesFolder } from "./check-pictures.ts";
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
  return {
    edge,
    width,
    height,
    bytes: await sharp(rgba, { raw: { width, height, channels: 4 } })
      .png(png)
      .toBuffer(),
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
    centered = false,
  ) {
    const size = await read(path);
    let file = copied.get(path);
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
      copied.set(path, file);
      await mkdir(dirname(join(folder, "assets", file)), { recursive: true });
      await copyFile(join(input, path), join(folder, "assets", file));
    }
    images[id] = { levels: [{ file }] };
    const made = variant(
      id,
      assetId,
      size,
      centered ? size.width / 2 : 0,
      centered ? size.height / 2 : 0,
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
  const look: Look = { id: "second", name: "Second" };
  async function bind(
    id: string,
    l: PictureWithSecond | undefined,
    p: PictureWithSecond | undefined,
  ) {
    const defaultBox = l ?? p;
    if (!defaultBox) throw new Error("Missing picture for " + id);
    const main = await picture(defaultBox.picture, id + "-1", id);
    const portraitPic =
      p && p.picture !== defaultBox.picture
        ? await picture(p.picture, id + "-2", id)
        : main;
    if (main !== portraitPic) portrait.pictures[id] = portraitPic.id;
    const wideSecond =
      l?.secondPicture && (await picture(l.secondPicture, id + "-second", id));
    const tallSecond =
      p?.secondPicture &&
      ((p.secondPicture === l?.secondPicture && wideSecond) ||
        (await picture(p.secondPicture, id + "-second-upright", id)));
    if (wideSecond) (look.pictures ??= {})[id] = wideSecond.id;
    if (tallSecond || (wideSecond && p)) {
      (look.portraitPictures ??= {})[id] = tallSecond
        ? tallSecond.id
        : portraitPic.id;
    }
    return {
      main,
      portrait: portraitPic,
      binding: { assetId: id, variantId: main.id },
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
    l: PictureBox | undefined,
    p: PictureBox | undefined,
  ) {
    const { binding, main, portrait: portraitPic } = await bind(id, l, p);
    add(
      { id, name: id, kind, ...binding },
      place("landscape", l, main),
      place("portrait", p, portraitPic),
    );
    return id;
  }
  async function prop(
    id: string,
    l: (PictureBox & { shadow?: PictureBox | undefined }) | undefined,
    p: (PictureBox & { shadow?: PictureBox | undefined }) | undefined,
    visible = true,
  ) {
    const { binding, main, portrait: portraitPic } = await bind(id, l, p);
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
        box: typeof l,
        base: VariantRef,
        variant: VariantRef,
      ) => {
        const sh = box?.shadow;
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
        shadowPlacement(l, main, s.main),
        shadowPlacement(p, portraitPic, s.portrait),
      );
      children.push(sid);
    }
    add(
      { kind: "prop", id, name: id, ...binding, children },
      place("landscape", l, main, visible),
      place("portrait", p, portraitPic, visible),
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
  back.push(
    await flat(
      "background",
      "game-background",
      full("landscape", list.landscape.background),
      full("portrait", list.portrait.background),
    ),
  );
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
  if (list.landscape.logo || list.portrait.logo)
    front.push(
      await prop("game-logo", list.landscape.logo, list.portrait.logo),
    );
  if (list.landscape.winPose)
    front.push(
      await prop(
        "win-pose",
        list.landscape.winPose,
        list.portrait.winPose,
        false,
      ),
    );
  if (list.landscape.secondBackground && list.portrait.secondBackground) {
    const main = variants.find(({ id }) => id === "game-background-1")!;
    const portraitBg =
      variants.find(({ id }) => id === portrait.pictures["game-background"]) ??
      main;
    const l = await picture(
      list.landscape.secondBackground,
      "game-background-second",
      "game-background",
    );
    const p = await picture(
      list.portrait.secondBackground,
      "game-background-second-upright",
      "game-background",
    );
    l.crop = { ...main.crop, output: l.crop.output };
    p.crop = { ...portraitBg.crop, output: p.crop.output };
    (look.pictures ??= {})["game-background"] = l.id;
    (look.portraitPictures ??= {})["game-background"] = p.id;
  } else if (!look.pictures && !look.portraitPictures) {
    look.tints = { "game-background": "#879acb", "reel-board": "#a4b5df" };
  }
  const symbols: SceneSymbol[] = [];
  const strip = Math.min(
    ...measured.landscape.strips.map(({ width }) => width),
    ...measured.portrait.strips.map(({ width }) => width / port.scale),
  );
  for (const id of symbolIds) {
    const spec = list.symbols[id];
    const v = await picture(spec.picture, "symbol-" + id, "symbol-" + id, true);
    const { width, height } = v.crop.output;
    const fitted = Math.min(grid.width / 5 / width, grid.height / 3 / height);
    const scale =
      Math.min((strip * 0.9) / width, ((grid.height / 3) * 0.84) / height) *
      (spec.scale ?? 1);
    const s = await shadow(await read(spec.picture), scale);
    const sid = "symbol-shadow-" + id;
    variants.push(
      variant(sid, sid, s, width / 2 + s.edge, height / 2 + s.edge),
    );
    const file = `images/${sid}.png`;
    images[sid] = { levels: [{ file }] };
    await writeFile(join(folder, "assets", file), s.bytes);
    symbols.push({
      id,
      name: id,
      assetId: v.assetId,
      variantId: v.id,
      scale: scale / fitted,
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
  });
  const warnings = sceneWarnings(scene);
  if (warnings.length)
    throw new Error(warnings.map(({ message }) => message).join("\n"));
  const paths = new Map<string, string>(
    symbolIds.map((id) => [id, list.symbols[id].picture]),
  );
  await checkRest(scene, measured, mask, (id) => read(paths.get(id)!));
  const pose = list.landscape.winPose;
  const call = (trigger: string, element: string) => ({
    block: "call",
    target: "stage",
    trigger,
    with: { element: { value: { scene: sceneId, element } } },
  });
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
  const orchestrations = pose
    ? {
        poseOnWin: {
          title: "Show the winning pose",
          on: { round: "award-applied" },
          phase: "main",
          do: whenCelebrates([
            fade("win-pose", 0),
            call("show", "win-pose"),
            fade("win-pose", 1, 150),
            fade("piece-" + pose.insteadOf, 0, 150),
            call("hide", "piece-" + pose.insteadOf),
          ]),
        },
        restorePose: {
          title: "Restore the figure",
          on: { round: "round-completed" },
          phase: "after",
          do: [
            call("show", "piece-" + pose.insteadOf),
            fade("piece-" + pose.insteadOf, 1, 100, false),
            fade("win-pose", 0, 300, false),
          ],
        },
        resetPoseOnSpin: {
          title: "End any winning pose before a new spin",
          on: { round: "spin-started" },
          phase: "before",
          do: [
            fade("win-pose", 0),
            call("hide", "win-pose"),
            fade("piece-" + pose.insteadOf, 1),
            call("show", "piece-" + pose.insteadOf),
          ],
        },
      }
    : {};
  const mediumLimit = list.wins?.mediumLimit ?? winRules.limits.medium;
  const bigLimit = list.wins?.bigLimit ?? winRules.limits.big;
  const strength = list.wins?.strength ?? winRules.strength;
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
    math: { identity: loss.snapshotId },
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
      },
      children: {
        ...pocketGame.frontend.children,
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
        ...orchestrations,
        announceFeature: {
          title: "Announce a special win",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: whenCelebrates([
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
                      ],
                    },
                  ],
                },
              ],
            },
          ]),
        },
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
  await writeJson(join(folder, "game.json"), game);
  await writeJson(join(folder, "assets/manifest.json"), manifest);
  const stagedMath = join(folder, "math");
  await cp(join(sample, "math"), stagedMath, { recursive: true });
  const opened = await readGameFolder(folder);
  const { errors } = checkFrontend(opened);
  if (errors.length)
    throw new Error(
      errors.map(({ at, message }) => `game.json ${at}: ${message}`).join("\n"),
    );
  const celebrationProblems = await checkCelebration(opened);
  if (celebrationProblems.length)
    throw new Error(celebrationProblems.join("\n"));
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
  await replaceTarget(target, sample, (folder, inSample) =>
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
