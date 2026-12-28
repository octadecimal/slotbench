import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BuiltScene,
  clipCoverage,
  drawScene,
  sceneWarnings,
  transformPoint,
} from "@slotbench/scene";
import { UstarReader } from "@emotiona/consumer";
import sharp from "sharp";
import { expect, it } from "vitest";
import { z } from "zod";
import { compose, readMadeScene } from "./capture.ts";
import { placeControls } from "./controls.ts";
import { makeGame } from "./make-game.ts";
import { picturesSchema, type PicturesList } from "./pictures.ts";
import { makeMask } from "./reel-pictures.ts";
import { sampleOpening, samplePictures } from "./sample-pictures.ts";
import { filesIn, replaceTarget } from "./target.ts";

const sample = join(
  import.meta.dirname,
  "../../../../libs/mechanaria/games/sample-six",
);

async function pictures(folder: string): Promise<PicturesList> {
  const svg = (width: number, height: number, content: string) =>
    sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`,
      ),
    )
      .png()
      .toBuffer();
  const rectangle = '<path fill="white" d="M0 0H800V800H0Z"/>';
  const cells = { x: 150, y: 100, width: 500, height: 240 };
  const frame = {
    picture: "frame.png",
    x: 120,
    y: 80,
    width: 560,
    height: 280,
  };
  const strips = [0, 1, 2, 3, 4]
    .map((i) => `M${32 + i * 100} 20h96v240h-96Z`)
    .join("");
  const frameArt = `<path fill="navy" fill-rule="evenodd" d="M0 0H560V280H0Z ${strips}"/>`;
  await writeFile(join(folder, "frame.png"), await svg(560, 280, frameArt));
  const layout = async (
    name: string,
    width: number,
    height: number,
    offset: number,
  ) => {
    const opening = `${name}-opening.png`;
    const background = `${name}-background.png`;
    await writeFile(
      join(folder, opening),
      await svg(
        width,
        height,
        `<path fill="white" d="${strips}" transform="translate(${120 + offset},80)"/>`,
      ),
    );
    await writeFile(
      join(folder, background),
      await svg(width, height, rectangle),
    );
    return {
      size: { width, height },
      background,
      pieces: [],
      reels: {
        opening,
        cells: { ...cells, x: cells.x + offset },
        board: { ...frame, x: frame.x + offset },
        frame: { ...frame, x: frame.x + offset },
      },
    };
  };
  const symbols = {
    "low-1": { picture: "low-1.png" },
    "low-2": { picture: "low-2.png" },
    "low-3": { picture: "low-3.png" },
    "high-1": { picture: "high-1.png" },
    "high-2": { picture: "high-2.png" },
    top: { picture: "top.png" },
  };
  for (const { picture } of Object.values(symbols)) {
    await writeFile(
      join(folder, picture),
      await svg(40, 40, '<circle fill="orange" cx="20" cy="20" r="18"/>'),
    );
  }
  return {
    version: 1,
    title: "Test game",
    symbols,
    landscape: await layout("landscape", 800, 450, 0),
    portrait: await layout("portrait", 540, 800, -130),
  };
}

it("makes a deterministic game and refuses an unowned file before replacing it", async () => {
  const root = await mkdtemp(join(tmpdir(), "make-game-"));
  try {
    const list = await pictures(root);
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const target = join(root, "game");
    await makeGame(root, target);
    const scenePath = join(target, "scene/scene.json");
    const first = await readFile(scenePath, "utf8");
    const snapshot = async () =>
      Promise.all(
        (await filesIn(target)).map(async (file) => [
          file,
          await readFile(join(target, file)),
        ]),
      );
    const initialFiles = await snapshot();
    const scene = BuiltScene.parse(JSON.parse(first));
    expect(sceneWarnings(scene)).toEqual([]);
    expect(scene.grid.opening).toEqual({
      x: 150,
      y: 100,
      width: 500,
      height: 240,
    });
    expect(new Set(scene.grid.symbols).size).toBe(6);
    expect(
      drawScene(scene).sprites.some((sprite) => sprite.stored === true),
    ).toBe(true);
    await makeGame(root, target);
    expect(await snapshot()).toEqual(initialFiles);
    await writeFile(join(target, "notes.txt"), "keep me");
    await expect(makeGame(root, target)).rejects.toThrow("notes.txt");
    expect(await readdir(target)).toContain("notes.txt");
    expect(await readFile(scenePath, "utf8")).toBe(first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses a resting symbol larger than its own strip", async () => {
  const root = await mkdtemp(join(tmpdir(), "oversized-symbol-"));
  try {
    const list = await pictures(root);
    list.symbols["low-1"].scale = 1.5;
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await expect(makeGame(root, join(root, "game"))).rejects.toThrow(
      /landscape\/reels\/symbols.*low-1.*limit 0/,
    );
    expect(await readdir(root)).not.toContain("game");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["directory", "worktree", "junction"])(
  "refuses a %s Git target",
  async (kind) => {
    const root = await mkdtemp(join(tmpdir(), "git-target-"));
    try {
      const list = await pictures(root);
      await writeFile(join(root, "pictures.json"), JSON.stringify(list));
      const repository = join(root, "repository");
      await mkdir(repository);
      if (kind === "worktree")
        await writeFile(join(repository, ".git"), "gitdir: elsewhere");
      else await mkdir(join(repository, ".git"));
      const alias = join(root, "alias");
      if (kind === "junction") await symlink(repository, alias, "junction");
      await expect(
        makeGame(root, join(kind === "junction" ? alias : repository, "game")),
      ).rejects.toThrow("inside a Git repository");
      expect(await readdir(repository)).toEqual([".git"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("regenerates Sample Six from its carved frame, including both looks", async () => {
  const root = await mkdtemp(join(tmpdir(), "sample-six-"));
  try {
    const pictures = join(root, "pictures");
    await samplePictures(pictures);
    const target = join(root, "game");
    await makeGame(pictures, target);
    const made = BuiltScene.parse(
      JSON.parse(await readFile(join(target, "scene/scene.json"), "utf8")),
    );
    expect(made.looks?.map(({ id }) => id)).toEqual(["second"]);
    expect(made.layouts.portrait?.placements["reel-area"]?.scaleX).toBe(0.75);
    expect(made.grid.opening).toEqual({
      x: 350,
      y: 140,
      width: 500,
      height: 270,
    });
    const assets = await filesIn(pictures);
    const sizes = await Promise.all(
      assets.map(async (file) => (await readFile(join(pictures, file))).length),
    );
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThan(1_500_000);
    expect(
      drawScene(made, 0, { layout: "portrait", look: "second" }).sprites.map(
        ({ imageId }) => imageId,
      ),
    ).toContain("game-background-second-upright");
    for (const path of await filesIn(pictures)) {
      await equalFile(join(pictures, path), join(sample, "pictures", path));
    }
    for (const path of await filesIn(target)) {
      if (path === "made.json") continue;
      await equalFile(join(target, path), join(sample, path));
    }
    const sameGame = join(root, "second");
    await makeGame(pictures, sameGame);
    expect(await filesIn(sameGame)).toEqual(await filesIn(target));
    for (const path of await filesIn(target)) {
      expect(await readFile(join(sameGame, path)), path).toEqual(
        await readFile(join(target, path)),
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it.each(["landscape", "portrait"] as const)(
  "puts the %s pictures at their authored boxes",
  async (layout) => {
    const { document } = await readMadeScene(sample);
    const list = picturesSchema.parse(
      JSON.parse(
        await readFile(join(sample, "pictures/pictures.json"), "utf8"),
      ),
    );
    const picked = list[layout];
    for (const look of [undefined, "second"]) {
      const { sprites, nodes } = drawScene(document, 0, { layout, look });
      const expected = [
        ["game-background", { x: 0, y: 0, ...picked.size }],
        ["reel-board-art", picked.reels.board],
        ["reel-frame", picked.reels.frame],
        ["reel-overlay", picked.reels.shadow!],
        ["game-logo-art", picked.logo!],
        ...picked.pieces.map(
          (piece) => [`piece-${piece.id}-art`, piece] as const,
        ),
        ["piece-gardener-shadow", picked.pieces[1]!.shadow!],
      ] as const;
      expect(nodes.get("win-pose")?.visible).toBe(false);
      for (const [id, box] of expected) {
        const sprite = sprites.find(({ elementId }) => id === elementId)!;
        const first = transformPoint(sprite.transform, { x: 0, y: 0 });
        const last = transformPoint(sprite.transform, {
          x: sprite.size.width,
          y: sprite.size.height,
        });
        for (const difference of [
          first.x - box.x,
          first.y - box.y,
          last.x - box.x - box.width,
          last.y - box.y - box.height,
        ]) {
          expect(
            Math.abs(difference),
            `${layout}/${look ?? "normal"}/${id}`,
          ).toBeLessThan(0.5);
        }
      }
    }
  },
);

it.each([
  ["missing", /landscape\/logo.*missing\.png/s],
  ["wrong proportions", /landscape\/reels\/board.*proportions/s],
  ["outside the list", /landscape\/logo\/picture.*\.\./s],
  ["symbol missing", /symbols\/low-1\/picture.*missing\.png/s],
  ["safe area", /landscape\/reels\/opening.*20px.*limit 0px/],
  ["centers", /landscape\/reels\/cells.*5px.*limit 2px/],
  ["front piece", /landscape\/pieces\/in-way.*limit 0/],
  ["controls", /landscape\/controls\/readouts.*more CSS px/],
  ["frame mismatch", /landscape\/reels\/frame.*beyond 2px/],
  [
    "wrong strip count",
    /landscape\/reels\/opening.*found 1 strips, expected 5/,
  ],
] as const)("refuses %s without leaving a game", async (fault, problem) => {
  const root = await mkdtemp(join(tmpdir(), "refuse-game-"));
  try {
    const list = await pictures(root);
    const land = list.landscape;
    const target = join(root, "game");
    if (fault === "missing" || fault === "outside the list")
      land.logo = {
        x: 0,
        y: 0,
        width: 40,
        height: 40,
        picture: fault === "missing" ? "missing.png" : "../other.png",
      };
    if (fault === "wrong proportions") land.reels.board.width -= 15;
    if (fault === "symbol missing")
      list.symbols["low-1"].picture = "missing.png";
    if (fault === "safe area")
      land.safeArea = { x: 0, y: 120, width: 800, height: 330 };
    if (fault === "centers") land.reels.cells.x += 5;
    if (fault === "front piece")
      land.pieces.push({
        id: "in-way",
        picture: "top.png",
        stands: "in front",
        x: 160,
        y: 120,
        width: 40,
        height: 40,
      });
    if (fault === "controls")
      land.safeArea = { x: 0, y: 0, width: 800, height: 350 };
    if (fault === "frame mismatch" || fault === "wrong strip count") {
      const box =
        fault === "frame mismatch"
          ? { x: 152, width: 490, y: 108, height: 232 }
          : { x: 152, width: 496, y: 100, height: 240 };
      const svg = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="white"/></svg>`,
      );
      await sharp(svg).png().toFile(join(root, land.reels.opening));
    }
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await expect(makeGame(root, target)).rejects.toThrow(problem);
    expect(await readdir(root)).not.toContain("game");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function equalFile(fresh: string, committed: string) {
  if (fresh.endsWith(".png")) {
    const [a, b] = await Promise.all(
      [fresh, committed].map((path) =>
        sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
      ),
    );
    expect(a, committed).toEqual(b);
  } else
    expect(await readFile(fresh), committed).toEqual(await readFile(committed));
}

it("refuses a three-pixel mask extension that reaches past a one-pixel lip", () => {
  const opening = (x: number, y: number) =>
    x >= 10 && x < 50 && y >= 10 && y < 40;
  const layer = {
    opening,
    frameAlpha: (x: number, y: number) =>
      x >= 9 && x < 51 && y >= 9 && y < 41 && !opening(x, y) ? 255 : 0,
    strips: [],
    bounds: { x: 10, y: 10, width: 40, height: 30 },
    area: { x: 0, y: 0, width: 60, height: 50 },
  };
  const rest = { x: 0, y: 0, scale: 1 };
  expect(() =>
    makeMask(
      { width: 60, height: 50 },
      { landscape: layer, portrait: layer },
      { landscape: rest, portrait: rest },
    ),
  ).toThrow(/landscape\/reels\/mask.*7,7.*limit 0/);
  expect(() =>
    makeMask(
      { width: 60, height: 50 },
      {
        landscape: layer,
        portrait: { ...layer, bounds: { ...layer.bounds, x: 13 } },
      },
      { landscape: rest, portrait: rest },
    ),
  ).toThrow(/portrait\/reels\/opening: left differs by 3px \(limit 2px\)/);

  const tall = { ...layer, bounds: { x: 10, y: 20, width: 40, height: 600 } };
  const upper = {
    ...tall,
    opening: (x: number, y: number) => x >= 10 && x < 50 && y >= 20 && y < 620,
    frameAlpha: () => 255,
  };
  const lower = {
    ...tall,
    bounds: { ...tall.bounds, y: 29, height: 591 },
    opening: (x: number, y: number) => x >= 10 && x < 50 && y >= 29 && y < 620,
    frameAlpha: (_x: number, y: number) => (y < 22 ? 0 : 255),
  };
  expect(() =>
    makeMask(
      { width: 60, height: 640 },
      { landscape: upper, portrait: lower },
      { landscape: rest, portrait: rest },
    ),
  ).toThrow(/portrait\/reels\/mask.*7,17.*limit 0/);
});

it.each([
  {
    name: "landscape",
    safe: { x: 0, y: 0, width: 640, height: 360 },
    spin: 56,
  },
  { name: "portrait", safe: { x: 0, y: 0, width: 390, height: 664 }, spin: 72 },
] as const)(
  "fits $name controls with wide, narrow and zero free width at the bottom",
  async ({ name, safe, spin }) => {
    const pocket = BuiltScene.parse(
      JSON.parse(
        await readFile(
          join(sample, "../pocket-lines/scene/scene.json"),
          "utf8",
        ),
      ),
    );
    const opening = { x: 40, y: 50, width: 300, height: 170 };
    for (const width of [0, 25, safe.width - 15, safe.width]) {
      const controls = placeControls(
        name,
        safe,
        opening,
        [
          {
            id: "side",
            picture: "side.png",
            stands: "in front",
            x: 0,
            y: safe.height - 75,
            width,
            height: 75,
          },
        ],
        pocket,
      );
      const minus = controls["bet-minus"]!;
      const bet = controls["bet-readout"]!;
      const plus = controls["bet-plus"]!;
      const balance = controls["balance-readout"]!;
      const go = controls["spin-button"]!;
      const win = controls["win-readout"]!;
      expect(go.scaleX * 160).toBeCloseTo(spin);
      expect(minus.scaleY * 72).toBeCloseTo(44);
      expect(plus.scaleY * 72).toBeCloseTo(44);
      expect(bet.scaleY * 24).toBe(12);
      for (const [left, right, halfWidths] of [
        [balance, minus, 120 * balance.scaleX + 22],
        [minus, bet, 22 + 120 * bet.scaleX],
        [bet, plus, 120 * bet.scaleX + 22],
        [plus, win, 22 + 120 * win.scaleX],
      ] as const) {
        expect(right.position.x - left.position.x - halfWidths).toBeCloseTo(6);
      }
      expect(balance.position.x - 120 * balance.scaleX).toBeGreaterThanOrEqual(
        0,
      );
      expect(go.position.x + spin / 2).toBeLessThanOrEqual(safe.width);
      expect(go.position.y + spin / 2).toBeCloseTo(safe.height);
      expect(bet.position.y - 58 * bet.scaleY).toBeGreaterThanOrEqual(220);
      if (name === "portrait")
        expect(go.position.x).toBeCloseTo(
          (safe.width + (width === 25 ? 25 : 0)) / 2,
        );
      else expect(go.position.x).toBeCloseTo(559 + (width === 25 ? 12.5 : 0));
    }
  },
);

it("keeps the prior game intact when a copy fails after another file was staged", async () => {
  const root = await mkdtemp(join(tmpdir(), "copy-failed-"));
  const target = join(root, "game");
  try {
    await mkdir(target);
    await writeFile(
      join(target, "made.json"),
      '{"files":["game.json","made.json"]}',
    );
    await writeFile(join(target, "game.json"), "old game");
    await expect(
      replaceTarget(target, sample, async (staging) => {
        await mkdir(staging);
        await writeFile(join(staging, "game.json"), "new game");
        await copyFile(join(root, "missing.png"), join(staging, "missing.png"));
      }),
    ).rejects.toThrow("missing.png");
    expect(await readFile(join(target, "game.json"), "utf8")).toBe("old game");
    expect(await readdir(root)).toEqual(["game"]);
    const lock = join(root, ".game.make-game-lock");
    await mkdir(lock);
    await expect(
      replaceTarget(target, sample, async (staging) => {
        await mkdir(staging);
        await writeFile(join(staging, "game.json"), "new game");
      }),
    ).rejects.toThrow("EEXIST");
    expect(await readFile(join(target, "game.json"), "utf8")).toBe("old game");
    expect((await readdir(root)).sort()).toEqual([
      ".game.make-game-lock",
      "game",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses a six-symbol grid with no line or scatter win from the recorded package", async () => {
  const { document } = await readMadeScene(sample);
  const archive = new UstarReader(
    await readFile(join(sample, "math/sample-six.tar")),
  );
  archive.readEntry("manifest.json", 100_000);
  const definition: unknown = JSON.parse(
    new TextDecoder().decode(
      archive.readEntry("definition.json", 100_000).bytes,
    ),
  );
  const math = z
    .tuple([
      z.literal("emotiona-win-rules-math"),
      z.number(),
      z.array(z.unknown()),
      z.object({
        rules: z.array(
          z.object({
            kind: z.string(),
            minimum: z.number(),
            symbols: z.array(z.string()),
          }),
        ),
      }),
    ])
    .parse(definition);
  const lines = z
    .array(z.tuple([z.string(), z.array(z.number()).length(5)]))
    .parse(math[2][8]);
  const scatter = math[3].rules.find(({ kind }) => kind === "scatter")!;
  const line = math[3].rules.find(({ kind }) => kind === "line")!;
  const wins = (grid: readonly string[]) =>
    lines.some(([, rows]) => {
      const beginning = rows
        .slice(0, line.minimum)
        .map((row, column) => grid[row * 5 + column]);
      return beginning.every((symbol) => symbol === beginning[0]);
    }) ||
    grid.filter((symbol) => scatter.symbols.includes(symbol)).length >=
      scatter.minimum;
  expect(new Set(document.grid.symbols)).toEqual(
    new Set(["low-1", "low-2", "low-3", "high-1", "high-2", "top"]),
  );
  expect(wins(document.grid.symbols)).toBe(false);
  expect(
    wins(["low-1", "low-1", "low-1", ...document.grid.symbols.slice(3)]),
  ).toBe(true);
});

it.each([
  {
    layout: "landscape",
    x: 120,
    y: 60,
    scale: 1,
    first: { x: 400, y: 185 },
    artSize: 75.6,
  },
  {
    layout: "portrait",
    x: -120,
    y: 190,
    scale: 0.75,
    first: { x: 90, y: 283.75 },
    artSize: 56.7,
  },
] as const)(
  "measures the composed $layout window at rest and at ten spin offsets",
  async ({ layout, x, y, scale, first, artSize }) => {
    const { document, images } = await readMadeScene(sample);
    const { size } = document.layouts[layout]!;
    const drawn = drawScene(document, 0, { layout });
    const firstArt = drawn.sprites.find(
      (sprite) => sprite.kind === "reels" && !sprite.extra,
    )!;
    expect(
      firstArt.transform.tx + (firstArt.size.width * firstArt.transform.a) / 2,
    ).toBeCloseTo(first.x);
    expect(
      firstArt.transform.ty + (firstArt.size.height * firstArt.transform.d) / 2,
    ).toBeCloseTo(first.y);
    expect(firstArt.size.width * firstArt.transform.a).toBeCloseTo(artSize);
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}">${sampleOpening(x, y, scale)}</svg>`,
    );
    const truth = await sharp(svg).ensureAlpha().raw().toBuffer();
    const frame = drawn.sprites.filter(({ kind }) => kind === "frame");
    const framePixels = compose(size, frame, images);
    const restClip = clipCoverage(
      firstArt.clip!,
      new Map([...images].map(([id, { data }]) => [id, data])),
    );
    const opens = (u: number, v: number) =>
      truth[(v * size.width + u) * 4 + 3] ?? 0;
    const show = (u: number, v: number) =>
      255 - framePixels[(v * size.width + u) * 4 + 3]!;
    function gapOrLip(u: number, v: number, actual: number) {
      const neighbors = [-2, -1, 0, 1, 2].flatMap((dy) =>
        [-2, -1, 0, 1, 2].map((dx) => opens(u + dx, v + dy)),
      );
      if (actual === 255 && neighbors.every((alpha) => alpha === 0)) return "1";
      if (actual === 0 && neighbors.every((alpha) => alpha === 255)) return "2";
      return undefined;
    }
    const opening = (u: number, v: number) =>
      show(u, v) * restClip({ x: u + 0.5, y: v + 0.5 });
    const bounds = {
      left: Math.floor(x + 227 * scale),
      right: Math.ceil(x + 733 * scale),
      top: Math.floor(y + 77 * scale),
      bottom: Math.ceil(y + 353 * scale),
    };
    for (let v = bounds.top; v < bounds.bottom; v++) {
      for (let u = bounds.left; u < bounds.right; u++) {
        const failure = gapOrLip(u, v, opening(u, v));
        if (failure)
          throw new Error(
            `Measure ${failure}: ${layout} at ${u},${v} exceeds 2px.`,
          );
      }
    }
    for (const art of drawn.sprites.filter(
      (sprite) => sprite.kind === "reels" && !sprite.extra,
    )) {
      const { tx, ty, a, d } = art.transform;
      for (
        let v = Math.ceil(ty - 0.5);
        v + 0.5 < ty + art.size.height * d;
        v++
      ) {
        for (
          let u = Math.ceil(tx - 0.5);
          u + 0.5 < tx + art.size.width * a;
          u++
        ) {
          if (opens(u, v) < 128 || opening(u, v) < 128)
            throw new Error(
              `Measure 4: ${layout} at ${u},${v} cuts a resting symbol (limit 0px).`,
            );
        }
      }
    }
    // Cutouts that exceed the tolerance are independent of the maker's refusal code.
    const carved = {
      u: Math.floor(x + 231.75 * scale),
      v: Math.floor(y + 80.75 * scale),
    };
    expect(gapOrLip(carved.u, carved.v, 255)).toBe("1");
    const lip = {
      u: Math.floor(x + 380 * scale),
      v: Math.floor(y + 75 * scale),
    };
    expect(gapOrLip(lip.u, lip.v, 255)).toBe("1");
    const early = {
      u: Math.floor(x + 380 * scale),
      v: Math.floor(y + 84 * scale),
    };
    expect(gapOrLip(early.u, early.v, 0)).toBe("2");

    const still = drawn.sprites.filter(
      ({ kind }) => kind !== "reels" && kind !== "symbolShadow",
    );
    const protectedArt = still.filter(
      ({ kind, elementId }) =>
        kind === "frame" || elementId === "piece-gardener-art",
    );
    const protectedPixels = compose(size, protectedArt, images);
    const baseline = compose(size, still, images);
    const tileColor = Buffer.from([251, 23, 201, 255]);
    const tileImage = "solid-test-tile";
    const largestShadow = Math.ceil(
      Math.max(
        ...drawn.sprites
          .filter(({ kind }) => kind === "symbolShadow")
          .map(({ size, transform }) =>
            Math.max(size.width * transform.a, size.height * transform.d),
          ),
      ) / scale,
    );
    expect(largestShadow).toBe(117);
    for (const dimensions of [
      { width: 100, height: 90 },
      { width: largestShadow, height: largestShadow },
    ]) {
      const tile = {
        id: tileImage,
        assetId: tileImage,
        sourceId: tileImage,
        crop: {
          source: dimensions,
          region: { ...dimensions, x: 0, y: 0 },
          output: dimensions,
        },
        pivot: { x: dimensions.width / 2, y: dimensions.height / 2 },
      };
      const tiles: BuiltScene = {
        ...document,
        grid: {
          ...document.grid,
          symbols: Array.from({ length: 15 }, () => "tile"),
        },
        symbols: [
          {
            id: "tile",
            name: "Tile",
            assetId: tileImage,
            variantId: tileImage,
            scale: 1 / Math.min(100 / dimensions.width, 90 / dimensions.height),
          },
        ],
        variants: [
          ...document.variants.filter(({ id }) => !id.startsWith("symbol-")),
          tile,
        ],
      };
      images.set(tileImage, {
        ...dimensions,
        data: Buffer.alloc(dimensions.width * dimensions.height * 4).fill(
          tileColor,
        ),
      });
      for (let step = 0; step <= 10; step++) {
        const { sprites } = drawScene(tiles, step / 10, { layout });
        const composed = compose(size, sprites, images);
        for (let v = 0; v < size.height; v++) {
          for (let u = 0; u < size.width; u++) {
            const at = (v * size.width + u) * 4;
            const fullyOpen =
              opens(u, v) === 255 && protectedPixels[at + 3] === 0;
            const unchanged =
              protectedPixels[at + 3] === 255 ||
              restClip({ x: u + 0.5, y: v + 0.5 }) === 0;
            const changed =
              composed[at] !== baseline[at] ||
              composed[at + 1] !== baseline[at + 1] ||
              composed[at + 2] !== baseline[at + 2];
            if ((fullyOpen && !changed) || (unchanged && changed))
              throw new Error(
                `Measure 3: ${layout} at ${u},${v}, step ${step}, tile height ${dimensions.height} (limit 0 uncovered or changed protected pixels).`,
              );
          }
        }
      }
    }
  },
  30_000,
);
