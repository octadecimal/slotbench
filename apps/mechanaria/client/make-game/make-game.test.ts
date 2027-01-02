import type * as FsPromises from "node:fs/promises";
import { createHash } from "node:crypto";
import type * as GameCheckModule from "mechanaria-engine-core/game-check";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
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
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { createModel } from "mechanaria-engine-core/model";
import { stepsOf } from "mechanaria-engine-core/orchestration";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import {
  audio,
  createStandInAudio,
} from "mechanaria-engine-core/systems/frontend/audio";
import {
  createStandInStage,
  stage,
} from "mechanaria-engine-core/systems/frontend/stage";
import { gameCheck } from "mechanaria-engine-core/game-check";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { compose, readMadeScene } from "./capture.ts";
import { placeControls } from "./controls.ts";
import { makeGame } from "./make-game.ts";
import { picturesSchema, type PicturesList } from "./pictures.ts";
import { checkRest, makeMask } from "./reel-pictures.ts";
import type { Raster, LayoutName } from "./reel-pictures.ts";
import { sampleOpening, samplePictures } from "./sample-pictures.ts";
import { filesIn, replaceTarget } from "./target.ts";

// Each made game is also played by the celebration check, which takes a slow machine a while.
vi.setConfig({ testTimeout: 90_000 });

const sample = join(
  import.meta.dirname,
  "../../../../libs/mechanaria/games/sample-six",
);

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof FsPromises>();
  return {
    ...actual,
    rename: vi.fn(actual.rename),
    readFile: vi.fn(actual.readFile),
  };
});
vi.mock("mechanaria-engine-core/game-check", async (original) => {
  const actual = await original<typeof GameCheckModule>();
  return { ...actual, gameCheck: vi.fn(actual.gameCheck) };
});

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

it("refuses a second frame with different open pixels and names their place", async () => {
  const root = await mkdtemp(join(tmpdir(), "mechanaria-second-frame-"));
  try {
    const input = join(root, "pictures");
    await samplePictures(input);
    const original = picturesSchema.parse(
      JSON.parse(await readFile(join(input, "pictures.json"), "utf8")),
    );
    const list = {
      ...original,
      portrait: {
        ...original.portrait,
        reels: {
          ...original.portrait.reels,
          frame: {
            ...original.portrait.reels.frame,
            secondPicture: "blocked.png",
          },
        },
      },
    };
    await sharp({
      create: { width: 960, height: 450, channels: 4, background: "#440088" },
    })
      .png()
      .toFile(join(input, "blocked.png"));
    await writeFile(join(input, "pictures.json"), JSON.stringify(list));
    await expect(makeGame(input, join(root, "game"))).rejects.toThrow(
      /portrait\/reels\/frame\/secondPicture.*blocked\.png.*opening.*\(\d+, \d+\)/s,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  ["closes a faint pixel in the hole", 300, 100, 1, 255, false],
  ["opens a faint pixel beside the hole", 330, 100, 255, 1, false],
  ["adds an ornament outside the board", 0, 0, 0, 255, true],
] as const)(
  "checks a second frame that %s",
  async (_name, x, y, first, second, allowed) => {
    const root = await mkdtemp(join(tmpdir(), "second-frame-"));
    try {
      await samplePictures(root);
      const {
        data,
        info: { width, height },
      } = await sharp(join(root, "frame.png"))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const edge = allowed ? 6 : 1;
      const writeAlpha = async (file: string, value: number) => {
        for (let row = y; row < y + edge; row++) {
          for (let col = x; col < x + edge; col++)
            data[(row * width + col) * 4 + 3] = value;
        }
        await sharp(data, { raw: { width, height, channels: 4 } })
          .png()
          .toFile(join(root, file));
      };
      await writeAlpha("frame.png", first);
      await writeAlpha("frame-evening.png", second);
      const made = makeGame(root, join(root, "game"));
      if (allowed) await made;
      else
        await expect(made).rejects.toThrow(
          /landscape\/reels\/frame\/secondPicture.*frame-evening\.png.*opening/s,
        );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("refuses a wider hole in a second frame when the board ends at the hole", async () => {
  const root = await mkdtemp(join(tmpdir(), "second-frame-"));
  try {
    await samplePictures(root);
    const list = picturesSchema.parse(
      JSON.parse(await readFile(join(root, "pictures.json"), "utf8")),
    );
    const { frame, board, cells } = list.landscape.reels;
    const hole = { x: frame.x + 232, y: cells.y, width: 496, height: 270 };
    await sharp(join(root, board.picture))
      .resize(hole.width, hole.height)
      .png()
      .toFile(join(root, "tight.png"));
    Object.assign(board, hole, { picture: "tight.png" });
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await makeGame(root, join(root, "same-hole"));

    const {
      data,
      info: { width, height },
    } = await sharp(join(root, "frame-evening.png"))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let y = 110; y < 310; y++) data[(y * width + 231) * 4 + 3] = 0;
    await sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toFile(join(root, "frame-evening.png"));
    await expect(makeGame(root, join(root, "wider-hole"))).rejects.toThrow(
      /landscape\/reels\/frame\/secondPicture.*opening.*\(231, 110\)/s,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses a second front piece picture that covers the opening", async () => {
  const root = await mkdtemp(join(tmpdir(), "second-piece-"));
  try {
    const list = await pictures(root);
    const { x, y, width, height } = list.landscape.reels.frame;
    for (const [name, color] of [
      ["blank.png", "#ffffff00"],
      ["solid.png", "#ffffffff"],
    ] as const) {
      await sharp({ create: { width, height, channels: 4, background: color } })
        .png()
        .toFile(join(root, name));
    }
    list.landscape.pieces = [
      {
        id: "cover",
        picture: "blank.png",
        secondPicture: "solid.png",
        x,
        y,
        width,
        height,
        stands: "in front",
      },
    ];
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await expect(makeGame(root, join(root, "game"))).rejects.toThrow(
      /landscape\/pieces\/cover\/secondPicture.*solid\.png.*covers the opening/s,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  [
    "keeps the original pixel size",
    /landscape\/reels\/frame\/secondPicture.*280 × 140.*560 × 280/s,
  ],
  [
    "requires a PNG",
    /landscape\/reels\/frame\/secondPicture.*expected a valid PNG/s,
  ],
  [
    "requires a transparent PNG",
    /landscape\/reels\/frame\/secondPicture.*can hold transparency/s,
  ],
] as const)("a second picture %s", async (rule, failure) => {
  const root = await mkdtemp(join(tmpdir(), "second-picture-file-"));
  try {
    const list = await pictures(root);
    const path = join(root, "second.png");
    if (rule === "requires a PNG") await writeFile(path, "not a PNG");
    else if (rule === "requires a transparent PNG") {
      await sharp(join(root, "frame.png")).removeAlpha().png().toFile(path);
    } else {
      await sharp(join(root, "frame.png")).resize(280, 140).png().toFile(path);
    }
    list.landscape.reels.frame.secondPicture = "second.png";
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await expect(makeGame(root, join(root, "game"))).rejects.toThrow(failure);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["frame", "piece"] as const)(
  "a landscape second %s leaves the portrait picture and other colors alone",
  async (part) => {
    const root = await mkdtemp(join(tmpdir(), "second-picture-layout-"));
    try {
      await samplePictures(root);
      const path = join(root, "pictures.json");
      const list = picturesSchema.parse(
        JSON.parse(await readFile(path, "utf8")),
      );
      for (const layout of [list.landscape, list.portrait]) {
        delete layout.secondBackground;
        if (part !== "frame" || layout === list.portrait)
          delete layout.reels.frame.secondPicture;
        if (part !== "piece" || layout === list.portrait)
          for (const piece of layout.pieces) delete piece.secondPicture;
      }
      await writeFile(path, JSON.stringify(list));
      const target = join(root, "game");
      await makeGame(root, target);
      const { document } = await readMadeScene(target);
      const id = part === "frame" ? "reel-frame" : "art-piece-plant";
      const image = (layout: LayoutName, look?: string) =>
        drawScene(document, 0, { layout, look }).sprites.find(
          ({ elementId }) => elementId === id,
        )?.imageId;
      expect(image("landscape", "second")).toBe(
        part === "frame" ? "reel-frame-second" : "piece-plant-second",
      );
      expect(image("portrait", "second")).toBe(
        part === "frame" ? "reel-frame-1" : "piece-plant-1",
      );
      expect(document.looks?.[0]?.tints).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("places the portrait controls below an ornament on the second frame", async () => {
  const root = await mkdtemp(join(tmpdir(), "second-frame-controls-"));
  try {
    const list = await pictures(root);
    const frame = list.portrait.reels.frame;
    const normal = await sharp(join(root, frame.picture))
      .extend({
        top: 0,
        left: 0,
        right: 0,
        bottom: 100,
        background: "#00000000",
      })
      .png()
      .toBuffer();
    const ornament = await sharp({
      create: { width: 560, height: 60, channels: 4, background: "#683047" },
    })
      .png()
      .toBuffer();
    await writeFile(join(root, "tall-frame.png"), normal);
    await sharp(normal)
      .composite([{ input: ornament, left: 0, top: 280 }])
      .png()
      .toFile(join(root, "tall-second.png"));
    frame.picture = "tall-frame.png";
    frame.height += 100;
    frame.secondPicture = "tall-second.png";
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const target = join(root, "game");
    await makeGame(root, target);
    const { document } = await readMadeScene(target);
    const layout = document.layouts.portrait!;
    const center =
      layout.placements["balance-readout"]!.position.y + layout.safeArea.y;
    const height = 38 / (390 / list.portrait.size.width);
    expect(center - height / 2).toBeGreaterThanOrEqual(frame.y + 340);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("makes a deterministic game and refuses an unowned file before replacing it", async () => {
  const root = await mkdtemp(join(tmpdir(), "make-game-"));
  try {
    const list = await pictures(root);
    list.landscape.safeArea = {
      x: 10.25,
      y: 9.25,
      width: 780.5,
      height: 430.5,
    };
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
    expect(scene.layouts.landscape.safeArea).toEqual({
      x: 11,
      y: 10,
      width: 779,
      height: 429,
    });
    expect(sceneWarnings(scene)).toEqual([]);
    const portrait = scene.layouts.portrait!;
    const readout = portrait.placements["balance-readout"]!;
    const plate = scene.variants.find(
      ({ id }) => id === "balance-plate-portrait",
    )!;
    const rowTop =
      portrait.safeArea.y +
      readout.position.y -
      (readout.scaleY * plate.crop.output.height) / 2;
    expect(rowTop).toBeGreaterThanOrEqual(360);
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
      /landscape\/reels\/symbols.*low-1 is cut at rest at .*limit 0/,
    );
    expect(await readdir(root)).not.toContain("game");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("checks every symbol at the carved corners, even where it does not land at rest", async () => {
  const root = await mkdtemp(join(tmpdir(), "carved-symbol-"));
  try {
    const input = join(root, "pictures");
    await cp(join(sample, "pictures"), input, { recursive: true });
    const path = join(input, "pictures.json");
    const list = picturesSchema.parse(JSON.parse(await readFile(path, "utf8")));
    list.symbols["low-1"].scale = 1.15;
    await writeFile(path, JSON.stringify(list));
    await expect(makeGame(input, join(root, "game"))).rejects.toThrow(
      /landscape\/reels\/symbols: low-1 is cut at rest at \d+,\d+ \(\d+ pixels, limit 0\)/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["logo", "winPose", "winPose/shadow", "pieces/host/shadow"] as const)(
  "refuses %s over the opening",
  async (place) => {
    const root = await mkdtemp(join(tmpdir(), "covers-reels-"));
    try {
      const list = await pictures(root);
      const art = { picture: "top.png", x: 165, y: 120, width: 40, height: 40 };
      const side = { ...art, x: 10, y: 20 };
      if (place === "logo") list.landscape.logo = art;
      else {
        for (const layout of [list.landscape, list.portrait])
          layout.pieces.push({ ...side, id: "host", stands: "in front" });
        if (place === "pieces/host/shadow")
          list.landscape.pieces[0]!.shadow = art;
        else {
          list.landscape.winPose = {
            ...(place === "winPose" ? art : side),
            insteadOf: "host",
            ...(place === "winPose/shadow" ? { shadow: art } : {}),
          };
          list.portrait.winPose = { ...side, insteadOf: "host" };
        }
      }
      await writeFile(join(root, "pictures.json"), JSON.stringify(list));
      await expect(makeGame(root, join(root, "game"))).rejects.toThrow(
        `landscape/${place}: covers the opening at 181,122 (1020 pixels, limit 0).`,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("keeps independent layout props and shadows, fallback tints and noncolliding IDs", async () => {
  const root = await mkdtemp(join(tmpdir(), "layout-props-"));
  try {
    const list = await pictures(root);
    const art = { picture: "top.png", x: 20, y: 10, width: 40, height: 40 };
    list.landscape.pieces = [
      { ...art, id: "plant", stands: "in front", shadow: art },
      { ...art, id: "plant-art", stands: "in front" },
      { ...art, id: "plant-shadow", stands: "in front" },
      {
        ...art,
        x: 245,
        y: 82,
        width: 10,
        height: 10,
        id: "hidden",
        stands: "behind",
      },
    ];
    list.portrait.pieces.push({ ...art, id: "portrait", stands: "in front" });
    list.portrait.reels.shadow = { ...art, x: 50, y: 10 };
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const target = join(root, "game");
    const warn = vi.fn();
    await makeGame(root, target, warn);
    expect(warn).toHaveBeenCalledWith(
      "landscape/pieces/hidden: the frame fully covers the piece.",
    );
    const { document } = await readMadeScene(target);
    const wide = drawScene(document, 0, { look: "second" });
    const tall = drawScene(document, 0, { layout: "portrait", look: "second" });
    expect(wide.nodes.get("piece-portrait")?.visible).toBe(false);
    expect(wide.nodes.get("piece-plant")?.visible).toBe(true);
    expect(tall.nodes.get("piece-portrait")?.visible).toBe(true);
    expect(tall.nodes.get("piece-plant")?.visible).toBe(false);
    expect(wide.nodes.get("reel-overlay")?.visible).toBe(false);
    expect(tall.nodes.get("reel-overlay")?.visible).toBe(true);
    expect(
      wide.sprites.find(({ elementId }) => elementId === "game-background")
        ?.tint,
    ).toBe("#879acb");
    expect(
      tall.sprites.find(({ elementId }) => elementId === "art-reel-board")
        ?.tint,
    ).toBe("#a4b5df");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses graph errors and a grid missing one of the six symbols", async () => {
  const root = await mkdtemp(join(tmpdir(), "bad-game-"));
  try {
    const list = await pictures(root);
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const target = join(root, "game");
    vi.mocked(gameCheck).mockReturnValueOnce({
      errors: [
        {
          rule: 51,
          at: "frontend/orchestrations",
          message: "test graph error",
        },
      ],
      warnings: [],
    });
    await expect(makeGame(root, target)).rejects.toThrow(
      "frontend/orchestrations: test graph error",
    );
    const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
    vi.mocked(readFile).mockImplementation(
      async (...args: Parameters<typeof readFile>) => {
        const value = await actual.readFile(...args);
        return typeof value === "string" &&
          typeof args[0] === "string" &&
          args[0].endsWith("loss.json")
          ? value.replaceAll('"top"', '"low-1"')
          : value;
      },
    );
    await expect(makeGame(root, target)).rejects.toThrow(
      "The losing grid must show all six symbols.",
    );
    expect(await readdir(root)).not.toContain("game");
  } finally {
    vi.mocked(readFile).mockReset();
    await rm(root, { recursive: true, force: true });
  }
});

it("checks the staged game with the client before replacing the old folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "client-refusal-"));
  const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
  try {
    const list = await pictures(root);
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const target = join(root, "game");
    await makeGame(root, target);
    const snapshot = async () =>
      Promise.all(
        (await filesIn(target)).map(async (file) => [
          file,
          await readFile(join(target, file)),
        ]),
      );
    const before = await snapshot();
    vi.mocked(readFile).mockImplementation(
      async (...args: Parameters<typeof readFile>) => {
        const data = await actual.readFile(...args);
        if (
          !Buffer.isBuffer(data) ||
          typeof args[0] !== "string" ||
          !args[0].endsWith(join("next", "game.json"))
        )
          return data;
        const staged = mustPass(
          "Staged game",
          checkGame(JSON.parse(data.toString())),
        );
        expect(
          Reflect.deleteProperty(staged.frontend.orchestrations, "drawn"),
        ).toBe(true);
        return Buffer.from(JSON.stringify(staged));
      },
    );
    await expect(makeGame(root, target)).rejects.toThrow(
      /game\.json frontend\/orchestrations:.*drawn/,
    );
    expect(await snapshot()).toEqual(before);
    expect(
      (await readdir(root)).filter((name) => name.startsWith(".make-game-")),
    ).toEqual([]);
  } finally {
    vi.mocked(readFile).mockReset();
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
      const sub = join(repository, "sub", "deep");
      await mkdir(sub, { recursive: true });
      const alias = join(root, "alias");
      if (kind === "junction") await symlink(sub, alias, "junction");
      await expect(
        makeGame(root, join(kind === "junction" ? alias : sub, "game")),
      ).rejects.toThrow("inside a Git repository");
      expect(await readdir(sub)).toEqual([]);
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
    for (const layout of ["landscape", "portrait"] as const) {
      const normal = drawScene(made, 0, { layout }).sprites;
      const bonus = drawScene(made, 0, { layout, look: "second" }).sprites;
      const picture = (sprites: typeof normal, id: string) =>
        sprites.find(({ elementId }) => elementId === id);
      expect(picture(bonus, "reel-frame")?.imageId).toBe("reel-frame-second");
      expect(picture(bonus, "art-piece-plant")?.imageId).toBe(
        "piece-plant-second",
      );
      expect(picture(bonus, "art-piece-gardener")).toEqual(
        picture(normal, "art-piece-gardener"),
      );
    }
    expect(made.layouts.portrait?.placements["reel-area"]?.scaleX).toBe(0.75);
    expect(made.grid.opening).toEqual({
      x: 350,
      y: 140,
      width: 500,
      height: 270,
    });
    const game = z
      .object({
        frontend: z.object({
          orchestrations: z.record(z.string(), z.unknown()),
        }),
      })
      .parse(JSON.parse(await readFile(join(target, "game.json"), "utf8")));
    expect(game.frontend.orchestrations["poseOnWin"]).toBeUndefined();
    expect(game.frontend.orchestrations["restorePose"]).toBeUndefined();
    expect(game.frontend.orchestrations["resetPoseOnSpin"]).toBeUndefined();
    expect(game.frontend.orchestrations["figureOnWin"]).toMatchObject({
      on: { round: "win-rules-evaluated" },
      phase: "main",
      do: [
        {
          block: "if",
          condition: {
            left: { from: "settled.celebrates" },
            is: "equal",
            right: { value: true },
          },
        },
      ],
    });
    expect(game.frontend.orchestrations["restoreFigure"]).toMatchObject({
      on: { round: "round-completed" },
      phase: "after",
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
    expect(await filesIn(join(target, "math"))).toEqual(
      await filesIn(join(sample, "math")),
    );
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
});

describe("wins.quiet", () => {
  const madeWith = async (list: Partial<PicturesList>) => {
    const root = await mkdtemp(join(tmpdir(), "mechanaria-quiet-"));
    const input = join(root, "pictures");
    await samplePictures(input);
    const path = join(input, "pictures.json");
    const made = picturesSchema.parse(JSON.parse(await readFile(path, "utf8")));
    await writeFile(path, JSON.stringify({ ...made, ...list }));
    const target = join(root, "game");
    return {
      root,
      target,
      make: () => makeGame(input, target),
      settings: async () =>
        z
          .object({
            frontend: z.object({
              children: z.object({
                winPresentation: z.object({
                  settings: z.record(z.string(), z.unknown()),
                }),
              }),
            }),
          })
          .parse(JSON.parse(await readFile(join(target, "game.json"), "utf8")))
          .frontend.children.winPresentation.settings,
    };
  };

  it.each(["sample-six", "opening-six"] as const)(
    "writes amount into a game of %s",
    async (math) => {
      const game = await madeWith({ math, wins: { quiet: "amount" } });
      try {
        await game.make();
        expect((await game.settings())["highlight.quiet"]).toBe("amount");
      } finally {
        await rm(game.root, { recursive: true, force: true });
      }
    },
  );

  it("refuses amount by name for math whose symbols fall, and writes nothing", async () => {
    const game = await madeWith({
      math: "falling-six",
      wins: { quiet: "amount" },
    });
    try {
      await expect(game.make()).rejects.toThrow(
        /wins\.quiet "amount" is only for games without falls/,
      );
      await expect(readdir(game.target)).rejects.toThrow("ENOENT");
    } finally {
      await rm(game.root, { recursive: true, force: true });
    }
  });
});

it("keeps the earlier background-only scene and assets byte for byte", async () => {
  const root = await mkdtemp(join(tmpdir(), "mechanaria-legacy-look-"));
  try {
    const input = join(root, "pictures");
    await samplePictures(input);
    const path = join(input, "pictures.json");
    const list = picturesSchema.parse(JSON.parse(await readFile(path, "utf8")));
    for (const layout of [list.landscape, list.portrait]) {
      delete layout.reels.frame.secondPicture;
      for (const piece of layout.pieces) delete piece.secondPicture;
    }
    // A list from before symbols could name what they are made of.
    for (const symbol of Object.values(list.symbols)) delete symbol.material;
    await writeFile(path, JSON.stringify(list));
    const game = join(root, "game");
    await makeGame(input, game);
    // These trees match Slice 1a's trimmed transparent borders and symbol shadows alongside
    // Slice 6's combined figure canvas and motion document, without a sound for the roll.
    for (const [dir, expected] of Object.entries({
      scene: "5699ebb039ff4e756f81abb615a352d9696b7f994de24fba65f08985078ae18e",
      assets:
        "b58e3d72863ef459feb3879cf2d99c61cd6d55d5a314632c5d805d8e7d9ca149",
    })) {
      const hash = createHash("sha256");
      for (const file of (await filesIn(join(game, dir))).sort()) {
        hash
          .update(`${dir}/${file}\0`)
          .update(await readFile(join(game, dir, file)))
          .update("\0");
      }
      expect(hash.digest("hex"), dir).toBe(expected);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["landscape", "portrait"] as const)(
  "puts the %s pictures at their authored boxes",
  async (layout) => {
    const { document } = await readMadeScene(sample);
    const list = picturesSchema.parse(
      JSON.parse(
        await readFile(join(sample, "pictures/pictures.json"), "utf8"),
      ),
    );
    const trimmedBoxFor = async (
      box: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      },
      picturePaths: readonly string[],
    ) => {
      if (picturePaths.length === 0) return box;
      let width = 0;
      let height = 0;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -1;
      let maxY = -1;
      for (const rel of picturePaths) {
        const { data, info } = await sharp(join(sample, "pictures", rel))
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        width = info.width;
        height = info.height;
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
      if (maxX < minX || maxY < minY) return box;
      const cx = Math.max(0, minX - 1);
      const cy = Math.max(0, minY - 1);
      const cw = Math.min(width, maxX + 2) - cx;
      const ch = Math.min(height, maxY + 2) - cy;
      if (cw * ch >= width * height * 0.98 || (cw === width && ch === height)) {
        return box;
      }
      return {
        x: box.x + (cx * box.width) / width,
        y: box.y + (cy * box.height) / height,
        width: (cw * box.width) / width,
        height: (ch * box.height) / height,
      };
    };
    const picked = list[layout];
    for (const look of [undefined, "second"]) {
      const { sprites, nodes } = drawScene(document, 0, { layout, look });
      const expected = [
        ["game-background", { x: 0, y: 0, ...picked.size }, []],
        ["art-reel-board", picked.reels.board, [picked.reels.board.picture]],
        [
          "reel-frame",
          picked.reels.frame,
          [
            picked.reels.frame.picture,
            ...(picked.reels.frame.secondPicture
              ? [picked.reels.frame.secondPicture]
              : []),
          ],
        ],
        ["reel-overlay", picked.reels.shadow!, [picked.reels.shadow!.picture]],
        ["art-game-logo", picked.logo!, [picked.logo!.picture]],
        ...picked.pieces.map(
          (piece) =>
            [
              `art-piece-${piece.id}`,
              piece,
              [
                piece.picture,
                ...(piece.secondPicture ? [piece.secondPicture] : []),
              ],
            ] as const,
        ),
        [
          "shadow-piece-gardener",
          picked.pieces[1]!.shadow!,
          [picked.pieces[1]!.shadow!.picture],
        ],
      ] as const;
      expect(nodes.has("win-pose")).toBe(false);
      for (const [id, rawBox, paths] of expected) {
        const box = await trimmedBoxFor(
          rawBox,
          id === "art-piece-gardener"
            ? [...paths, picked.winPose!.picture]
            : paths,
        );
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
  ["centers", /landscape\/reels\/cells.*2\.5px.*limit 2px/],
  ["front piece", /landscape\/pieces\/in-way.*limit 0/],
  ["controls", /landscape\/controls\/spin-button.*more CSS px/],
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
    if (fault === "centers") land.reels.cells.x += 2.5;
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
  const translucent = { ...layer, frameAlpha: () => 128 };
  expect(() =>
    makeMask(
      { width: 60, height: 50 },
      { landscape: translucent, portrait: translucent },
      { landscape: rest, portrait: rest },
    ),
  ).toThrow(/landscape\/reels\/mask: uncovered mask at 7,7/);
  for (const [bounds, side] of [
    [{ ...layer.bounds, y: 11, height: 29 }, "top"],
    [{ ...layer.bounds, height: 31 }, "bottom"],
  ] as const) {
    expect(() =>
      makeMask(
        { width: 60, height: 50 },
        { landscape: layer, portrait: { ...layer, bounds } },
        { landscape: rest, portrait: rest },
      ),
    ).toThrow(
      new RegExp(
        `portrait/reels/opening: ${side} differs by 1px \\(limit 0\\.[45]`,
      ),
    );
  }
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

it("finds a further row independently of a clipped resting symbol", async () => {
  const { document, images } = await readMadeScene(sample);
  const layer = {
    opening: () => true,
    frameAlpha: () => 0,
    strips: [],
    bounds: document.grid.opening,
    area: document.layouts.landscape.safeArea,
  };
  const measured = { landscape: layer, portrait: layer };
  const { width, height } = document.layouts.landscape.size;
  const mask = await sharp(Buffer.alloc(width * height, 255), {
    raw: { width, height, channels: 1 },
  })
    .png()
    .toBuffer();
  await expect(
    checkRest(document, measured, mask, (id) =>
      Promise.resolve(images.get("symbol-" + id)!),
    ),
  ).rejects.toThrow(
    /landscape\/reels\/symbols: low-1 shows from a further row at \d+,\d+ \(\d+ pixels, limit 0\)/,
  );
});

it("names the exact 2px limits and rounds the bottom of the safe area inward", async () => {
  const root = await mkdtemp(join(tmpdir(), "reel-limits-"));
  try {
    const list = await pictures(root);
    const target = join(root, "game");
    const path = join(root, "pictures.json");
    const cut = async (delta: number) => {
      const strips = [0, 1, 2, 3, 4]
        .map((i) => `M${152 + i * 100} ${100 + delta}h96v${240 - delta}h-96Z`)
        .join("");
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><path fill="white" d="${strips}"/></svg>`,
        ),
      )
        .png()
        .toFile(join(root, list.landscape.reels.opening));
    };
    list.landscape.reels.cells.x = 152;
    await writeFile(path, JSON.stringify(list));
    await cut(2);
    await makeGame(root, target);
    await cut(3);
    await expect(makeGame(root, target)).rejects.toThrow(
      "landscape/reels/frame: hole differs from the opening beyond 2px at 152,100",
    );
    await cut(0);
    list.landscape.reels.cells.x = 153;
    await writeFile(path, JSON.stringify(list));
    await expect(makeGame(root, target)).rejects.toThrow(
      "landscape/reels/cells: column 1 at 203px is 3px from its strip center (limit 2px).",
    );
    list.landscape.reels.cells.x = 150;
    list.landscape.safeArea = { x: 0, y: 0, width: 800, height: 339.9 };
    await writeFile(path, JSON.stringify(list));
    await expect(makeGame(root, target)).rejects.toThrow(
      "landscape/reels/opening: opening exceeds the safe area by 1px (limit 0px) at 152,100.",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses 90% of the narrower portrait strip for a wide symbol and shortens long picture names", async () => {
  const root = await mkdtemp(join(tmpdir(), "wide-symbol-"));
  try {
    const list = await pictures(root);
    const portrait = list.portrait;
    const strips = [0, 1, 2, 3, 4]
      .map(
        (i) =>
          `M${32 + 100 * i + (i === 2 ? 2 : 0)} 20h${i === 2 ? 92 : 96}v240h-${i === 2 ? 92 : 96}Z`,
      )
      .join("");
    const image = (name: string, width: number, height: number, body: string) =>
      sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`,
        ),
      )
        .png()
        .toFile(join(root, name));
    portrait.reels.frame.picture = "portrait-frame.png";
    await image(
      portrait.reels.frame.picture,
      560,
      280,
      `<path fill="navy" fill-rule="evenodd" d="M0 0H560V280H0Z ${strips}"/>`,
    );
    await image(
      portrait.reels.opening,
      540,
      800,
      `<path fill="white" d="${strips}" transform="translate(-10,80)"/>`,
    );
    const long = "wide-".repeat(28) + ".png";
    list.symbols["low-2"].picture = long;
    await image(long, 80, 20, '<rect width="80" height="20" fill="orange"/>');
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const target = join(root, "game");
    await makeGame(root, target);
    const { document } = await readMadeScene(target);
    const stored = drawScene(document).sprites.find(
      (sprite) => sprite.imageId === "symbol-low-2" && !sprite.extra,
    )!;
    expect(stored.transform.a * stored.size.width).toBeCloseTo(82.8);
    expect(
      await readFile(join(target, "assets/images/imported/symbol-low-2.png")),
    ).toEqual(await readFile(join(root, long)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("warns about an enclosed frame cutout that shows the background", async () => {
  const root = await mkdtemp(join(tmpdir(), "frame-cutout-"));
  try {
    const list = await pictures(root);
    const frame = join(root, "frame.png");
    const { data, info } = await sharp(frame)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let y = 10; y < 15; y++) {
      for (let x = 10; x < 15; x++) data[(y * info.width + x) * 4 + 3] = 0;
    }
    list.landscape.reels.frame.picture = "cutout.png";
    await sharp(data, { raw: info }).png().toFile(join(root, "cutout.png"));
    list.landscape.reels.board = {
      ...list.landscape.reels.board,
      x: 140,
      y: 90,
      width: 520,
      height: 260,
    };
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const warn = vi.fn();
    await makeGame(root, join(root, "game"), warn);
    expect(warn).toHaveBeenCalledWith(
      "landscape/reels/frame: background shows through a hole at 130,90 (5 × 5).",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("fits the landscape controls in a 350-pixel opening between pieces and shadows", async () => {
  const pocket = BuiltScene.parse(
    JSON.parse(
      await readFile(join(sample, "../pocket-lines/scene/scene.json"), "utf8"),
    ),
  );
  const safe = { x: 0, y: 0, width: 640, height: 360 };
  const opening = { x: 150, y: 50, width: 330, height: 150 };
  const piece = { picture: "side.png", stands: "in front" } as const;
  const controls = placeControls(
    "landscape",
    safe,
    opening,
    [
      {
        ...piece,
        id: "left",
        x: 0,
        y: 300,
        width: 135,
        height: 60,
        shadow: { x: 0, y: 325, width: 145, height: 35 },
      },
      { ...piece, id: "right", x: 495, y: 300, width: 145, height: 60 },
    ],
    pocket,
  );
  expect(
    controls.placements["balance-readout"]!.position.x,
  ).toBeGreaterThanOrEqual(202);
  expect(controls.placements["spin-button"]!.position.x).toBeLessThanOrEqual(
    467,
  );
  for (const id of ["balance-readout", "bet-readout", "win-readout"]) {
    const at = controls.placements[id]!;
    expect(at.scaleX).toBe(at.scaleY);
  }
});

it("uses the 39 pixels below the portrait opening and above a taller cheering pose", async () => {
  const pocket = BuiltScene.parse(
    JSON.parse(
      await readFile(join(sample, "../pocket-lines/scene/scene.json"), "utf8"),
    ),
  );
  const safe = { x: 0, y: 0, width: 390, height: 664 };
  const opening = { x: 15, y: 80, width: 360, height: 371 };
  const figure = { id: "figure", x: 0, width: 100, height: 70 };
  const warnings: string[] = [];
  const controls = placeControls(
    "portrait",
    safe,
    opening,
    [
      { ...figure, y: 555 },
      { ...figure, y: 496, shadow: { x: 0, y: 496, width: 105, height: 80 } },
    ],
    pocket,
    (message) => warnings.push(message),
  );
  const at = controls.placements["balance-readout"]!.position.y;
  expect(at - 19).toBeGreaterThanOrEqual(451);
  expect(at + 19).toBeLessThanOrEqual(490);
  expect(warnings).toEqual([]);
});

it("measures a raised arm only if it reaches the controls", async () => {
  const root = await mkdtemp(join(tmpdir(), "make-game-arms-"));
  try {
    const list = await pictures(root);
    const draw = async (
      file: string,
      width: number,
      height: number,
      art: string,
    ) => {
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${art}</svg>`,
        ),
      )
        .png()
        .toFile(join(root, file));
    };
    await draw(
      "figure.png",
      240,
      90,
      '<rect x="55" y="10" width="115" height="80" fill="white"/>',
    );
    await draw(
      "cheering.png",
      240,
      90,
      '<path d="M55 0H240V20H170V90H55Z" fill="white"/>',
    );
    await draw(
      "right.png",
      180,
      80,
      '<rect width="180" height="80" fill="white"/>',
    );
    const figure = {
      id: "figure",
      picture: "figure.png",
      x: 0,
      y: 360,
      width: 240,
      height: 90,
      stands: "in front",
    } as const;
    list.landscape.pieces = [
      figure,
      {
        id: "right",
        picture: "right.png",
        x: 620,
        y: 370,
        width: 180,
        height: 80,
        stands: "in front",
      },
    ];
    list.landscape.winPose = {
      insteadOf: "figure",
      picture: "cheering.png",
      x: 0,
      y: 360,
      width: 240,
      height: 90,
    };
    list.portrait.pieces = [{ ...figure, y: 490 }];
    list.portrait.winPose = { ...list.landscape.winPose, y: 490 };
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const warnings: string[] = [];
    await makeGame(root, join(root, "game"), (message: string) =>
      warnings.push(message),
    );
    expect(warnings).toEqual([
      "landscape/controls: too little room for bet €10.00 and win €100.00 at full size.",
    ]);
    warnings.length = 0;
    list.landscape.winPose.y = 398;
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await makeGame(root, join(root, "game"), (message: string) =>
      warnings.push(message),
    );
    expect(warnings).toContain(
      'landscape/controls: too little room beside piece "figure".',
    );

    warnings.length = 0;
    delete list.landscape.winPose;
    delete list.portrait.winPose;
    list.landscape.pieces[0] = {
      ...figure,
      y: 398,
      secondPicture: "cheering.png",
    };
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await makeGame(root, join(root, "game"), (message: string) =>
      warnings.push(message),
    );
    expect(warnings).toContain(
      'landscape/controls: too little room beside piece "figure".',
    );

    warnings.length = 0;
    for (const layout of [list.landscape, list.portrait]) {
      layout.pieces = [];
      delete layout.winPose;
    }
    list.landscape.logo = {
      picture: "right.png",
      x: 310,
      y: 370,
      width: 180,
      height: 80,
    };
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    await makeGame(root, join(root, "game"), (message: string) =>
      warnings.push(message),
    );
    expect(warnings).toContain(
      'landscape/controls: too little room beside piece "logo".',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("names the pieces covered by the portrait row and spin button", async () => {
  const original = BuiltScene.parse(
    JSON.parse(
      await readFile(join(sample, "../pocket-lines/scene/scene.json"), "utf8"),
    ),
  );
  const safe = { x: 0, y: 0, width: 390, height: 664 };
  const warn = vi.fn();
  placeControls(
    "portrait",
    safe,
    { x: 15, y: 20, width: 360, height: 200 },
    [
      { id: "row-piece", x: 0, y: 220, width: 390, height: 355 },
      { id: "spin-piece", x: 0, y: 596, width: 390, height: 68 },
    ],
    original,
    warn,
  );
  expect(warn.mock.calls).toEqual([
    ['portrait/controls: too little room beside piece "row-piece".'],
    ['portrait/controls: too little room beside piece "spin-piece".'],
  ]);
});

it("announces an accepted feature but ignores a lower award", async () => {
  const game = mustPass(
    "Sample Six",
    checkGame(JSON.parse(await readFile(join(sample, "game.json"), "utf8"))),
  );
  const clock = createStandInClock();
  const table = createStandInStage(clock.system, {});
  const sound = createStandInAudio(clock.system, game.sounds);
  const scope = {
    orchestrations: game.frontend.orchestrations,
    targets: {
      stage: { offer: stage.descriptor, running: table.running },
      audio: { offer: audio.descriptor, running: sound.running },
    },
  };
  const steps = (disposition: string) => {
    const model = createModel({
      "settled.celebrates": { type: "boolean", start: true },
      "specialWin.pending": { type: "boolean", start: false },
      "specialWin.active": { type: "boolean", start: false },
    });
    const out: unknown[] = [];
    for (const step of stepsOf("announceFeature", scope, model, {
      event: {
        payload: { candidates: [{ ruleId: "feature", disposition }] },
      },
    })) {
      out.push(step);
    }
    return out;
  };
  const accepted = steps("accepted");
  expect(accepted).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ do: "call", trigger: "show" }),
      expect.objectContaining({ do: "call", trigger: "fade" }),
      expect.objectContaining({ do: "call", trigger: "setLook" }),
    ]),
  );
  expect(steps("lower-award")).toEqual([]);
});

it("retries a busy rename when installing the new folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "rename-busy-"));
  const target = join(root, "game");
  const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
  try {
    vi.mocked(rename).mockRejectedValueOnce(
      Object.assign(new Error("busy"), { code: "EPERM" }),
    );
    await replaceTarget(target, sample, async (next) => {
      await mkdir(next);
      await writeFile(join(next, "game.json"), "new game");
    });
    expect(await readFile(join(target, "game.json"), "utf8")).toBe("new game");
  } finally {
    vi.mocked(rename).mockImplementation(actual.rename);
    await rm(root, { recursive: true, force: true });
  }
});

it("restores Sample Six when any of its eight output renames fail", async () => {
  const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "sample-rename-"));
  const target = join(root, "sample-six");
  const files = [
    "assets/test.png",
    "scene/scene.json",
    "game.json",
    "made.json",
  ];
  const inventory = JSON.stringify({ files });
  const put = async (folder: string, contents: string) => {
    await mkdir(join(folder, "assets"), { recursive: true });
    await mkdir(join(folder, "scene"), { recursive: true });
    for (const file of files)
      await writeFile(
        join(folder, file),
        file === "made.json" ? inventory : contents,
      );
  };
  try {
    await put(target, "old");
    await mkdir(join(target, "math"));
    await writeFile(join(target, "math", "facts.json"), "kept");
    const snapshot = async () =>
      Promise.all(
        (await filesIn(target)).map(async (file) => [
          file,
          await readFile(join(target, file), "utf8"),
        ]),
      );
    const before = await snapshot();
    for (let failed = 1; failed <= 8; failed++) {
      let calls = 0;
      vi.mocked(rename).mockImplementation(async (from, to) => {
        if (++calls === failed) throw new Error(`rename ${failed} failed`);
        await actual.rename(from, to);
      });
      await expect(
        replaceTarget(target, target, (staged) => put(staged, "new")),
      ).rejects.toThrow(`rename ${failed} failed`);
      expect(await snapshot()).toEqual(before);
      expect(await readdir(root)).toEqual(["sample-six"]);
    }
  } finally {
    vi.mocked(rename).mockImplementation(actual.rename);
    await rm(root, { recursive: true, force: true });
  }
});

it("names the unexpected output in the Sample Six inventory", async () => {
  const target = await mkdtemp(join(tmpdir(), "sample-inventory-"));
  try {
    await writeFile(join(target, "made.json"), '{"files":["math/facts.json"]}');
    const stage = vi.fn();
    await expect(replaceTarget(target, target, stage)).rejects.toThrow(
      /made\.json.*math\/facts\.json/,
    );
    expect(stage).not.toHaveBeenCalled();
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

it("refuses wide readouts and separates the portrait controls from each other and piece shadows", async () => {
  const pocket = BuiltScene.parse(
    JSON.parse(
      await readFile(join(sample, "../pocket-lines/scene/scene.json"), "utf8"),
    ),
  );
  const opening = { x: 40, y: 50, width: 300, height: 170 };
  expect(() =>
    placeControls(
      "landscape",
      { x: 0, y: 0, width: 300, height: 360 },
      opening,
      [],
      pocket,
    ),
  ).toThrow("landscape/controls/readouts: needs 34.00 more CSS px");
  expect(() =>
    placeControls(
      "portrait",
      { x: 0, y: 0, width: 390, height: 300 },
      opening,
      [],
      pocket,
    ),
  ).toThrow(/portrait\/controls\/spin-button: needs .* more CSS px/);
  const safe = { x: 0, y: 0, width: 390, height: 664 };
  const art = { picture: "side.png", x: 0, y: 0, width: 25, height: 25 };
  const controls = placeControls(
    "portrait",
    safe,
    opening,
    [{ ...art, id: "plant", shadow: { ...art, y: 630 } }],
    pocket,
  );
  expect(controls.placements["spin-button"]?.position.x).toBe(210.5);
});

it.each([
  {
    name: "landscape",
    safe: { x: 0, y: 0, width: 640, height: 360 },
    spin: 44,
    arrow: 44,
    gap: 2,
    widths: [98, 47, 47],
  },
  {
    name: "portrait",
    safe: { x: 0, y: 0, width: 390, height: 664 },
    spin: 72,
    arrow: 48,
    gap: 6,
    widths: [116, 60, 60],
  },
] as const)(
  "fits $name controls with wide, narrow and zero free width at the bottom",
  async ({
    name,
    safe,
    spin,
    arrow,
    gap,
    widths: [balanceWidth, betWidth, winWidth],
  }) => {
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
            x: 0,
            y: safe.height - 75,
            width,
            height: 75,
          },
        ],
        pocket,
      );
      const minus = controls.placements["bet-minus"]!;
      const bet = controls.placements["bet-readout"]!;
      const plus = controls.placements["bet-plus"]!;
      const balance = controls.placements["balance-readout"]!;
      const go = controls.placements["spin-button"]!;
      const win = controls.placements["win-readout"]!;
      expect(go.scaleX * 160).toBeCloseTo(spin);
      expect(minus.scaleY * 72).toBeCloseTo(arrow);
      expect(plus.scaleY * 72).toBeCloseTo(arrow);
      expect(bet.scaleY).toBe(0.5);
      for (const [left, right, halfWidths] of [
        [balance, minus, (balanceWidth + arrow) / 2],
        [minus, bet, (betWidth + arrow) / 2],
        [bet, plus, (betWidth + arrow) / 2],
        [plus, win, (winWidth + arrow) / 2],
      ] as const) {
        expect(right.position.x - left.position.x - halfWidths).toBeCloseTo(
          gap,
        );
      }
      expect(balance.position.x - balanceWidth / 2).toBeGreaterThanOrEqual(0);
      expect(go.position.x + spin / 2).toBeLessThanOrEqual(safe.width);
      expect(go.position.y + spin / 2).toBeCloseTo(safe.height);
      expect(bet.position.y - 20).toBeGreaterThanOrEqual(220);
      if (name === "portrait")
        expect(go.position.x).toBeCloseTo(
          (safe.width + (width === 25 ? 31 : 0)) / 2,
        );
      else expect(go.position.x).toBeCloseTo(465 + (width === 25 ? 15.5 : 0));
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
    ).rejects.toThrow(
      /Destination lock exists.*\.game\.make-game-lock.*confirming it stopped/,
    );
    expect(await readFile(join(target, "game.json"), "utf8")).toBe("old game");
    expect((await readdir(root)).sort()).toEqual([
      ".game.make-game-lock",
      "game",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rechecks ownership and restores the old game when the second rename fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "rename-game-"));
  const target = join(root, "game");
  const actual = await vi.importActual<typeof FsPromises>("node:fs/promises");
  const stage = async (folder: string) => {
    await mkdir(folder);
    await writeFile(join(folder, "game.json"), "new game");
  };
  try {
    await mkdir(target);
    await writeFile(
      join(target, "made.json"),
      '{"files":["made.json","game.json"]}',
    );
    await writeFile(join(target, "game.json"), "old game");
    await expect(
      replaceTarget(target, sample, async (folder) => {
        await stage(folder);
        await writeFile(join(target, "new-note.txt"), "added during staging");
      }),
    ).rejects.toThrow("Target contains an unowned file: new-note.txt");
    expect(await readFile(join(target, "new-note.txt"), "utf8")).toBe(
      "added during staging",
    );
    await rm(join(target, "new-note.txt"));
    const installError = new Error("cannot install staged game");
    vi.mocked(rename)
      .mockImplementationOnce(actual.rename)
      .mockRejectedValueOnce(installError);
    await expect(replaceTarget(target, sample, stage)).rejects.toThrow(
      "cannot install staged game",
    );
    expect(await readFile(join(target, "game.json"), "utf8")).toBe("old game");
    vi.mocked(rename)
      .mockImplementationOnce(actual.rename)
      .mockRejectedValueOnce(installError)
      .mockRejectedValueOnce(new Error("cannot restore"));
    await expect(replaceTarget(target, sample, stage)).rejects.toThrow(
      /Could not restore the old game. It is in .*old/,
    );
    const scratch = (await readdir(root)).find((name) =>
      name.startsWith(".make-game-"),
    )!;
    expect(await readFile(join(root, scratch, "old/game.json"), "utf8")).toBe(
      "old game",
    );
  } finally {
    vi.mocked(rename).mockReset();
    await rm(root, { recursive: true, force: true });
  }
});

it("protects Sample Six library files and rejects invented ownership in every target", async () => {
  const root = await mkdtemp(join(tmpdir(), "sample-destination-"));
  const target = join(root, "sample");
  const scratch = join(root, "other");
  try {
    await mkdir(join(root, ".git"));
    await mkdir(join(target, "math"), { recursive: true });
    await mkdir(join(target, "src"));
    for (const path of ["package.json", "src/index.ts", "math/keep"])
      await writeFile(join(target, path), path);
    const stage = async (folder: string, inSample: boolean) => {
      expect(inSample).toBe(true);
      await mkdir(folder);
      await writeFile(join(folder, "game.json"), "made");
      await writeFile(
        join(folder, "made.json"),
        '{"files":["game.json","made.json"]}',
      );
    };
    await replaceTarget(target, target, stage);
    await replaceTarget(target, target, stage);
    for (const path of ["package.json", "src/index.ts", "math/keep"])
      expect(await readFile(join(target, path), "utf8")).toBe(path);
    await expect(
      replaceTarget(target, target, async (folder, inSample) => {
        await stage(folder, inSample);
        await writeFile(join(folder, "package.json"), "replace");
      }),
    ).rejects.toThrow("Sample Six output cannot replace package.json");
    await mkdir(join(target, "assets"));
    await writeFile(join(target, "assets/note"), "keep");
    await expect(replaceTarget(target, target, stage)).rejects.toThrow(
      "Target contains an unowned file: assets/note",
    );
    await writeFile(
      join(target, "made.json"),
      '{"files":["game.json","made.json","math/keep"]}',
    );
    await expect(replaceTarget(target, target, stage)).rejects.toThrow(
      "Sample Six made.json names a file outside its generated output: math/keep",
    );
    await rm(join(root, ".git"), { recursive: true });
    await mkdir(scratch);
    await writeFile(join(scratch, "letter.txt"), "mine");
    await writeFile(
      join(scratch, "made.json"),
      '{"files":["made.json","letter.txt"]}',
    );
    await expect(replaceTarget(scratch, target, stage)).rejects.toThrow(
      /letter|Invalid string/,
    );
    expect(await readFile(join(scratch, "letter.txt"), "utf8")).toBe("mine");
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
    expect(
      measureScene(document, images, layout, truth, scale),
    ).toBeUndefined();

    const maskId = document.grid.maskId!;
    const mask = images.get(maskId)!;
    const leak = Buffer.from(mask.data);
    for (let v = 95; v < 140; v++) {
      for (let u = 430; u < 455; u++)
        leak.fill(255, 4 * (v * mask.width + u), 4 * (v * mask.width + u + 1));
    }
    expect(
      measureScene(
        document,
        new Map(images).set(maskId, { ...mask, data: leak }),
        layout,
        truth,
        scale,
      ),
    ).toMatch(new RegExp("Measure 1: " + layout + " at "));

    const frameId = drawn.sprites.find(({ kind }) => kind === "frame")!.imageId;
    const frame = images.get(frameId)!;
    const closed = Buffer.from(frame.data);
    for (let v = 80; v < 89; v++) {
      for (let u = 350; u < 420; u++)
        closed[4 * (v * frame.width + u) + 3] = 255;
    }
    expect(
      measureScene(
        document,
        new Map(images).set(frameId, { ...frame, data: closed }),
        layout,
        truth,
        scale,
      ),
    ).toMatch(new RegExp("Measure 2: " + layout + " at "));

    const brokenTile = { width: 1, height: 1, data: Buffer.alloc(4) };
    expect(
      measureScene(
        document,
        new Map(images).set("solid-test-tile", brokenTile),
        layout,
        truth,
        scale,
      ),
    ).toMatch(new RegExp("Measure 3: " + layout + " at .*step 0"));

    const oversized = {
      ...document,
      grid: { ...document.grid, symbolScale: 1.5 },
    };
    expect(measureScene(oversized, images, layout, truth, scale)).toMatch(
      new RegExp("Measure 4: " + layout + " at .*cuts a resting symbol"),
    );
  },
  30_000,
);

function measureScene(
  document: BuiltScene,
  images: ReadonlyMap<string, Raster>,
  layout: LayoutName,
  truth: Buffer,
  scale: number,
) {
  const { size } = document.layouts[layout]!;
  const drawn = drawScene(document, 0, { layout });
  const firstArt = drawn.sprites.find(({ kind }) => kind === "reels")!;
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
    if (actual !== 0 && actual !== 255) return undefined;
    const neighbors = [-2, -1, 0, 1, 2].flatMap((dy) =>
      [-2, -1, 0, 1, 2].map((dx) => opens(u + dx, v + dy)),
    );
    if (actual === 255 && neighbors.every((alpha) => alpha === 0)) return "1";
    if (actual === 0 && neighbors.every((alpha) => alpha === 255)) return "2";
    return undefined;
  }
  const opening = (u: number, v: number) =>
    show(u, v) * restClip({ x: u + 0.5, y: v + 0.5 });
  for (let v = 0; v < size.height; v++) {
    for (let u = 0; u < size.width; u++) {
      const actual = opening(u, v);
      if (actual === opens(u, v)) continue;
      const failure = gapOrLip(u, v, actual);
      if (failure)
        return `Measure ${failure}: ${layout} at ${u},${v} exceeds 2px.`;
    }
  }
  for (const art of drawn.sprites.filter(
    (sprite) => sprite.kind === "reels" && !sprite.extra,
  )) {
    const { tx, ty, a, d } = art.transform;
    for (let v = Math.ceil(ty - 0.5); v + 0.5 < ty + art.size.height * d; v++) {
      for (
        let u = Math.ceil(tx - 0.5);
        u + 0.5 < tx + art.size.width * a;
        u++
      ) {
        if (opens(u, v) < 128 || opening(u, v) < 128)
          return `Measure 4: ${layout} at ${u},${v} cuts a resting symbol (limit 0px).`;
      }
    }
  }
  const still = drawn.sprites.filter(
    ({ kind }) => kind !== "reels" && kind !== "symbolShadow",
  );
  const protectedArt = still.filter(
    ({ kind, elementId }) =>
      kind === "frame" || elementId === "art-piece-gardener",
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

  for (const dimensions of [
    { width: 100, height: 90 },
    {
      width: Math.max(100, largestShadow),
      height: Math.max(90, largestShadow),
    },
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
    const tileImages = new Map(images);
    tileImages.set(
      tileImage,
      images.get(tileImage) ?? {
        ...dimensions,
        data: Buffer.alloc(dimensions.width * dimensions.height * 4).fill(
          tileColor,
        ),
      },
    );
    for (let step = 0; step <= 10; step++) {
      const { sprites } = drawScene(tiles, step / 10, { layout });
      const composed = compose(size, sprites, tileImages);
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
            return `Measure 3: ${layout} at ${u},${v}, step ${step}, tile height ${dimensions.height} (limit 0 uncovered or changed protected pixels).`;
        }
      }
    }
  }
  return undefined;
}

it("keeps no unused picture variants from Pocket Lines and matches its own scene revision", async () => {
  const folder = await mkdtemp(join(tmpdir(), "make-game-variants-"));
  try {
    const list = await pictures(folder);
    await writeFile(join(folder, "pictures.json"), JSON.stringify(list));
    const out = join(folder, "out");
    await makeGame(folder, out);
    const scene = JSON.parse(
      await readFile(join(out, "scene", "scene.json"), "utf8"),
    ) as BuiltScene;
    const game = JSON.parse(await readFile(join(out, "game.json"), "utf8")) as {
      scenes: Record<string, { revision: string }>;
    };
    const usedVariants = new Set<string>();
    for (const el of scene.hierarchy.elements) {
      if ("variantId" in el && el.variantId) usedVariants.add(el.variantId);
    }
    for (const sym of scene.symbols ?? []) {
      usedVariants.add(sym.variantId);
      if (sym.shadow) usedVariants.add(sym.shadow.variantId);
    }
    for (const pic of Object.values(scene.layouts.portrait?.pictures ?? {})) {
      usedVariants.add(pic);
    }
    for (const look of scene.looks ?? []) {
      for (const pic of Object.values(look.pictures ?? {})) {
        usedVariants.add(pic);
      }
      for (const pic of Object.values(look.portraitPictures ?? {})) {
        usedVariants.add(pic);
      }
      for (const sym of look.symbols ?? []) {
        if (sym.variantId) usedVariants.add(sym.variantId);
        if (sym.shadowVariantId) usedVariants.add(sym.shadowVariantId);
      }
    }
    expect(scene.variants.every((v) => usedVariants.has(v.id))).toBe(true);
    expect(game.scenes[scene.sceneId]?.revision).toBe(scene.revisionId);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
it("grows the bet and win plates only as far as the amounts need", async () => {
  const original = BuiltScene.parse(
    JSON.parse(
      await readFile(join(sample, "../pocket-lines/scene/scene.json"), "utf8"),
    ),
  );
  const wide = { x: 0, y: 0, width: 640, height: 360 };
  const opening = { x: 120, y: 70, width: 400, height: 145 };
  const warn = vi.fn();
  const amounts = { bet: "€10.00", win: "€100.00" };
  const ample = placeControls(
    "landscape",
    wide,
    opening,
    [],
    original,
    warn,
    wide,
    amounts,
  );
  expect(ample.widths).toEqual([98, 59, 69]);
  const narrow = placeControls(
    "landscape",
    wide,
    opening,
    [
      { id: "left", x: 0, y: 300, width: 145, height: 60 },
      { id: "right", x: 495, y: 300, width: 145, height: 60 },
    ],
    original,
    warn,
    wide,
    amounts,
  );
  expect(narrow.widths).toEqual([98, 49, 49]);
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/landscape.*bet.*€10\.00.*win.*€100\.00/),
  );
});

it.each([
  ["plain frame", [{ id: "frame", x: 0, y: 410, width: 390, height: 67 }], 483],
  [
    "posts",
    [
      { id: "left", x: 0, y: 410, width: 10, height: 240 },
      { id: "right", x: 380, y: 410, width: 10, height: 240 },
    ],
    426,
  ],
  [
    "only the original position",
    [{ id: "frame", x: 0, y: 410, width: 390, height: 240 }],
    426,
  ],
] as const)(
  "places the portrait row below %s when it can",
  async (_, frame, top) => {
    const original = BuiltScene.parse(
      JSON.parse(
        await readFile(
          join(sample, "../pocket-lines/scene/scene.json"),
          "utf8",
        ),
      ),
    );
    const safe = { x: 0, y: 0, width: 390, height: 664 };
    const warn = vi.fn();
    const controls = placeControls(
      "portrait",
      safe,
      { x: 20, y: 300, width: 350, height: 120 },
      [],
      original,
      warn,
      safe,
      undefined,
      frame,
    );
    expect(controls.placements["balance-readout"]!.position.y - 19).toBe(top);
    expect(warn).not.toHaveBeenCalled();
  },
);

it.each([
  ["lower, where a whole win fits", 480, 486, "€10.00", "€100.00", 60, 69],
  ["lower, where a whole bet fits", 480, 486, "€100.00", "€10.00", 69, 60],
  ["in the only, narrow place", 650, 426, "€10.00", "€100.00", 60, 62],
] as const)(
  "places the portrait row between posts %s",
  async (_, postEnd, top, bet, win, betWidth, winWidth) => {
    const original = BuiltScene.parse(
      JSON.parse(
        await readFile(
          join(sample, "../pocket-lines/scene/scene.json"),
          "utf8",
        ),
      ),
    );
    const safe = { x: 0, y: 0, width: 390, height: 664 };
    const warn = vi.fn();
    const post = { y: 410, width: 10, height: postEnd - 410 };
    const controls = placeControls(
      "portrait",
      safe,
      { x: 20, y: 300, width: 350, height: 120 },
      [],
      original,
      warn,
      safe,
      { bet, win },
      [
        { ...post, id: "left", x: 0 },
        { ...post, id: "right", x: 380 },
      ],
    );
    expect(controls.placements["balance-readout"]!.position.y - 19).toBe(top);
    expect(controls.widths).toEqual([116, betWidth, winWidth]);
    expect(warn).toHaveBeenCalledTimes(postEnd === 480 ? 0 : 1);
  },
);

it("keeps the portrait row clear of a side piece when the frame leaves no place", async () => {
  const original = BuiltScene.parse(
    JSON.parse(
      await readFile(join(sample, "../pocket-lines/scene/scene.json"), "utf8"),
    ),
  );
  const safe = { x: 0, y: 0, width: 390, height: 664 };
  const warn = vi.fn();
  const { placements } = placeControls(
    "portrait",
    safe,
    { x: 20, y: 300, width: 350, height: 120 },
    [{ id: "side", x: 0, y: 410, width: 20, height: 60 }],
    original,
    warn,
    safe,
    undefined,
    [{ id: "frame", x: 0, y: 410, width: 390, height: 240 }],
  );
  // The row is 356px wide and stands in the middle of the free 26px to 390px.
  expect(placements["balance-readout"]!.position).toEqual({ x: 88, y: 445 });
  expect(warn).not.toHaveBeenCalled();
});

it("places the portrait controls between the posts of a frame picture", async () => {
  const root = await mkdtemp(join(tmpdir(), "frame-posts-"));
  try {
    const list = await pictures(root);
    const frame = list.portrait.reels.frame;
    const post = await sharp({
      create: { width: 12, height: 60, channels: 4, background: "#683047" },
    })
      .png()
      .toBuffer();
    await sharp(
      await sharp(join(root, frame.picture))
        .extend({ bottom: 60, background: "#00000000" })
        .png()
        .toBuffer(),
    )
      .composite([
        { input: post, left: 0, top: 280 },
        { input: post, left: 548, top: 280 },
      ])
      .png()
      .toFile(join(root, "posts.png"));
    frame.picture = "posts.png";
    frame.height += 60;
    await writeFile(join(root, "pictures.json"), JSON.stringify(list));
    const target = join(root, "game");
    await makeGame(root, target);
    const { document } = await readMadeScene(target);
    const layout = document.layouts.portrait!;
    const pixel = list.portrait.size.width / 390;
    const top =
      layout.placements["balance-readout"]!.position.y +
      layout.safeArea.y -
      19 * pixel;
    expect(top).toBeGreaterThanOrEqual(frame.y + 280 + 6 * pixel - 1e-6);
    expect(top).toBeLessThan(frame.y + 280 + 8 * pixel);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("special-win sign placement", () => {
  it("places the sign below in landscape and in the larger clear spot in portrait for Sample Six", async () => {
    const { document } = await readMadeScene(sample);
    const land = document.layouts.landscape.placements["special-win"]!;
    const port = document.layouts.portrait!.placements["special-win"]!;
    const landOpening = document.grid.opening;
    // In landscape, Sample Six has ~45px above and ~162px below, so it goes below.
    expect(
      land.position.y + document.layouts.landscape.safeArea.y,
    ).toBeGreaterThan(landOpening.y + landOpening.height);
    // In portrait, Sample Six places it clear of logo, opening, pieces, poses, and controls.
    expect(port.scaleY).toBeGreaterThan(0.6);
  });

  it("handles only above, only below, both (tie goes above), neither (<28 CSS px warns), tall pose sideways, and larger second picture", async () => {
    const root = await mkdtemp(join(tmpdir(), "special-win-"));
    try {
      const solid = (w: number, h: number, color: string) =>
        sharp({
          create: { width: w, height: h, channels: 4, background: color },
        })
          .png()
          .toBuffer();
      const base = await pictures(root);
      await writeFile(
        join(root, "logo-50.png"),
        await solid(800, 50, "#448866"),
      );
      await writeFile(
        join(root, "logo-bar.png"),
        await solid(500, 65, "#448866"),
      );
      await writeFile(
        join(root, "logo-full.png"),
        await solid(800, 80, "#448866"),
      );
      await writeFile(
        join(root, "low-full.png"),
        await solid(800, 120, "#448866"),
      );
      await writeFile(
        join(root, "small-piece.png"),
        await solid(40, 80, "#448866"),
      );
      await writeFile(
        join(root, "tall-pose.png"),
        await solid(120, 160, "#aa6644"),
      );
      await writeFile(
        join(root, "huge-second.png"),
        await solid(120, 150, "#884466"),
      );
      const halfOpaque = await sharp({
        create: {
          width: 120,
          height: 150,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .composite([
          { input: await solid(120, 40, "#448866"), left: 0, top: 110 },
        ])
        .png()
        .toBuffer();
      await writeFile(join(root, "half-piece.png"), halfOpaque);

      // 1. Only below fits in landscape (logo blocks above).
      {
        const list = structuredClone(base);
        list.landscape.logo = {
          picture: "logo-full.png",
          x: 0,
          y: 15,
          width: 800,
          height: 80,
        };
        const target = join(root, "only-below");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeGreaterThan(340);
      }

      // 2. Only above fits in landscape (low piece blocks below).
      {
        const list = structuredClone(base);
        list.landscape.pieces.push({
          id: "low-blocker",
          picture: "low-full.png",
          stands: "behind",
          x: 0,
          y: 345,
          width: 800,
          height: 120,
        });
        const target = join(root, "only-above");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeLessThan(100);
        // Portrait has plenty of vertical room above, so it is capped at maxScale (< 1.0).
        expect(
          document.layouts.portrait!.placements["special-win"]!.scaleY,
        ).toBeLessThan(1.0);
      }

      // 3. Both fit with equal room -> tie goes above.
      {
        const list = structuredClone(base);
        // Opening is y=100..340, clearance is 7.5 (6 / 0.8). With logo y=0..50, above has 57.5..92.5 (35).
        // Put tie-blocker at y=390 so below also has 347.5..382.5 (35).
        list.landscape.logo = {
          picture: "logo-50.png",
          x: 0,
          y: 0,
          width: 800,
          height: 50,
        };
        list.landscape.pieces.push({
          id: "tie-blocker",
          picture: "low-full.png",
          stands: "behind",
          x: 0,
          y: 390,
          width: 800,
          height: 120,
        });
        const target = join(root, "both-tie");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeLessThan(100);
      }

      // 4. Tall pose forces the sign sideways out of the middle of the reels.
      {
        const list = structuredClone(base);
        list.landscape.pieces.push({
          id: "host",
          picture: "small-piece.png",
          stands: "in front",
          x: 50,
          y: 200,
          width: 40,
          height: 80,
        });
        list.landscape.winPose = {
          insteadOf: "host",
          picture: "tall-pose.png",
          x: 340,
          y: 345,
          width: 120,
          height: 160,
        };
        list.portrait.pieces.push({
          id: "host",
          picture: "small-piece.png",
          stands: "in front",
          x: 20,
          y: 350,
          width: 40,
          height: 80,
        });
        list.portrait.winPose = {
          insteadOf: "host",
          picture: "tall-pose.png",
          x: 20,
          y: 350,
          width: 60,
          height: 80,
        };
        list.landscape.logo = {
          picture: "logo-bar.png",
          x: 150,
          y: 25,
          width: 500,
          height: 65,
        };
        const target = join(root, "sideways");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        const reelCenter = 150 + 500 / 2;
        expect(
          sw.position.x + document.layouts.landscape.safeArea.x,
        ).not.toBeCloseTo(reelCenter, 0);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("handles larger second picture, neither (<28 CSS px warns), narrow logo, and side logo", async () => {
    const root = await mkdtemp(join(tmpdir(), "special-win-mid-"));
    try {
      const solid = (w: number, h: number, color: string) =>
        sharp({
          create: { width: w, height: h, channels: 4, background: color },
        })
          .png()
          .toBuffer();
      const base = await pictures(root);
      await writeFile(
        join(root, "logo-bar.png"),
        await solid(500, 65, "#448866"),
      );
      await writeFile(
        join(root, "low-full.png"),
        await solid(800, 120, "#448866"),
      );
      await writeFile(
        join(root, "huge-second.png"),
        await solid(120, 150, "#884466"),
      );
      const halfOpaque = await sharp({
        create: {
          width: 120,
          height: 150,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .composite([
          { input: await solid(120, 40, "#448866"), left: 0, top: 110 },
        ])
        .png()
        .toBuffer();
      await writeFile(join(root, "half-piece.png"), halfOpaque);

      // 5. Second picture of a piece is larger (opaque top) and forces the sign to avoid it.
      {
        const list = structuredClone(base);
        list.landscape.pieces.push({
          id: "blocker",
          picture: "half-piece.png",
          secondPicture: "huge-second.png",
          stands: "behind",
          x: 340,
          y: 350,
          width: 120,
          height: 150,
        });
        list.landscape.logo = {
          picture: "logo-bar.png",
          x: 150,
          y: 25,
          width: 500,
          height: 65,
        };
        const target = join(root, "second-pic");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.x + document.layouts.landscape.safeArea.x,
        ).not.toBeCloseTo(400, 0);
      }

      // 6. Neither place has >= 28 CSS px -> warns once with layout and height, and still picks better place.
      {
        const list = structuredClone(base);
        await writeFile(
          join(root, "logo-65.png"),
          await solid(800, 65, "#448866"),
        );
        list.landscape.logo = {
          picture: "logo-65.png",
          x: 0,
          y: 0,
          width: 800,
          height: 65,
        };
        list.landscape.pieces.push({
          id: "low-blocker",
          picture: "low-full.png",
          stands: "behind",
          x: 0,
          y: 350,
          width: 800,
          height: 120,
        });
        const warn = vi.fn();
        const target = join(root, "neither-fits");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target, warn);
        const landscapeWarnings = warn.mock.calls.filter(([msg]) =>
          /landscape\/special-win/.test(String(msg)),
        );
        expect(landscapeWarnings).toHaveLength(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringMatching(/landscape.*CSS px/),
        );
      }

      // 7. Narrow logo above the opening with free space beside it -> must not go beside the logo; goes below.
      {
        const list = structuredClone(base);
        list.landscape.logo = {
          picture: "logo-wide.png",
          x: 300,
          y: 20,
          width: 200,
          height: 60,
        };
        await writeFile(
          join(root, "logo-wide.png"),
          await solid(200, 60, "#448866"),
        );
        const target = join(root, "narrow-logo-above");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeGreaterThan(340);
      }

      // 8. Logo beside the opening -> above place still begins at safeArea.y.
      {
        const list = structuredClone(base);
        list.landscape.logo = {
          picture: "logo-side.png",
          x: 20,
          y: 120,
          width: 80,
          height: 100,
        };
        await writeFile(
          join(root, "logo-side.png"),
          await solid(80, 100, "#448866"),
        );
        const target = join(root, "logo-beside");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeLessThan(100);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("handles below-readouts limit, piece named logo, fallback, and 28px boundary", async () => {
    const root = await mkdtemp(join(tmpdir(), "special-win-tail-"));
    try {
      const solid = (w: number, h: number, color: string) =>
        sharp({
          create: { width: w, height: h, channels: 4, background: color },
        })
          .png()
          .toBuffer();
      const base = await pictures(root);
      await writeFile(
        join(root, "logo-50.png"),
        await solid(800, 50, "#448866"),
      );
      await writeFile(
        join(root, "logo-wide.png"),
        await solid(200, 60, "#448866"),
      );
      await writeFile(
        join(root, "logo-full.png"),
        await solid(800, 80, "#448866"),
      );
      await writeFile(
        join(root, "low-full.png"),
        await solid(800, 120, "#448866"),
      );

      // 9. Below ends above readouts: even if space exists beside controls, sign stays above readouts.
      {
        const list = structuredClone(base);
        await writeFile(
          join(root, "mid-below.png"),
          await solid(200, 50, "#448866"),
        );
        list.landscape.pieces.push({
          id: "mid-below",
          picture: "mid-below.png",
          stands: "behind",
          x: 300,
          y: 340,
          width: 200,
          height: 50,
        });
        await writeFile(
          join(root, "logo-full-45.png"),
          await solid(800, 45, "#448866"),
        );
        list.landscape.logo = {
          picture: "logo-full-45.png",
          x: 0,
          y: 0,
          width: 800,
          height: 45,
        };
        const target = join(root, "below-ends-above-readouts");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeLessThan(100);
      }

      // 10. A piece named "logo" (not list.logo) does not trigger the logo rule.
      {
        const list = structuredClone(base);
        list.landscape.pieces.push({
          id: "logo",
          picture: "logo-wide.png",
          stands: "behind",
          x: 300,
          y: 20,
          width: 200,
          height: 60,
        });
        const target = join(root, "piece-named-logo");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeLessThan(100);
      }

      // 11. No place at all -> falls back to middle of opening at overReels size and warns once.
      {
        const list = structuredClone(base);
        list.landscape.logo = {
          picture: "logo-full.png",
          x: 0,
          y: 15,
          width: 800,
          height: 80,
        };
        list.landscape.pieces.push({
          id: "low-blocker",
          picture: "low-full.png",
          stands: "behind",
          x: 0,
          y: 342,
          width: 800,
          height: 120,
        });
        const warn = vi.fn();
        const target = join(root, "no-place-at-all");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target, warn);
        const { document } = await readMadeScene(target);
        const sw = document.layouts.landscape.placements["special-win"]!;
        expect(
          sw.position.y + document.layouts.landscape.safeArea.y,
        ).toBeCloseTo(220, 0);
        expect(sw.scaleY).toBeCloseTo(1.096, 2);
        const landscapeWarnings = warn.mock.calls.filter(([msg]) =>
          /landscape\/special-win/.test(String(msg)),
        );
        expect(landscapeWarnings).toHaveLength(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringMatching(/landscape.*covers symbols/),
        );
      }

      // 12. Exact 28 CSS px gap above opening with 95px strips -> no <28 CSS px warning.
      {
        const svg = (width: number, height: number, content: string) =>
          sharp(
            Buffer.from(
              `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`,
            ),
          )
            .png()
            .toBuffer();
        const strips95 = [0, 1, 2, 3, 4]
          .map((i) => `M${32 + i * 100} 20h95v240h-95Z`)
          .join("");
        await writeFile(
          join(root, "frame.png"),
          await svg(
            560,
            280,
            `<path fill="navy" fill-rule="evenodd" d="M0 0H560V280H0Z ${strips95}"/>`,
          ),
        );
        await writeFile(
          join(root, "landscape-opening.png"),
          await svg(
            800,
            450,
            `<path fill="white" d="${strips95}" transform="translate(120,80)"/>`,
          ),
        );
        const list = structuredClone(base);
        list.landscape.logo = {
          picture: "logo-50.png",
          x: 0,
          y: 0,
          width: 800,
          height: 50,
        };
        list.landscape.pieces.push({
          id: "low-blocker",
          picture: "low-full.png",
          stands: "behind",
          x: 0,
          y: 342,
          width: 800,
          height: 120,
        });
        const warn = vi.fn();
        const target = join(root, "exact-28");
        await writeFile(join(root, "pictures.json"), JSON.stringify(list));
        await makeGame(root, target, warn);
        expect(warn).not.toHaveBeenCalledWith(
          expect.stringMatching(/landscape\/special-win/),
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a picture list whose mediumLimit is not above 1", async () => {
    const root = await mkdtemp(join(tmpdir(), "medium-limit-"));
    try {
      await cp(join(sample, "pictures"), root, { recursive: true });
      const list = JSON.parse(
        await readFile(join(root, "pictures.json"), "utf8"),
      ) as { wins?: { mediumLimit?: number; bigLimit?: number } };
      list.wins = { mediumLimit: 1, bigLimit: 8 };
      await writeFile(join(root, "pictures.json"), JSON.stringify(list));
      await expect(makeGame(root, join(root, "game"))).rejects.toThrow(
        /mediumLimit.*greater than 1/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("measures transparent border trim across both normal and second backgrounds without squeezing full-bleed secondBackground", async () => {
    const root = await mkdtemp(join(tmpdir(), "bg-trim-union-"));
    try {
      await cp(join(sample, "pictures"), root, { recursive: true });
      const list = JSON.parse(
        await readFile(join(root, "pictures.json"), "utf8"),
      ) as {
        landscape: {
          background: string;
          secondBackground?: string;
          size: { width: number; height: number };
        };
        portrait: {
          background: string;
          secondBackground?: string;
          size: { width: number; height: number };
        };
      };
      // Give both landscape and portrait first backgrounds a transparent border while secondBackground stays full-bleed.
      const lw = list.landscape.size.width;
      const lh = list.landscape.size.height;
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${lw}" height="${lh}"><rect x="100" y="50" width="${lw - 200}" height="${lh - 100}" fill="#224466"/></svg>`,
        ),
      )
        .png()
        .toFile(join(root, list.landscape.background));
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${lw}" height="${lh}"><rect x="0" y="0" width="${lw}" height="${lh}" fill="#442266"/></svg>`,
        ),
      )
        .png()
        .toFile(join(root, list.landscape.secondBackground!));
      const pw = list.portrait.size.width;
      const ph = list.portrait.size.height;
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}"><rect x="60" y="80" width="${pw - 120}" height="${ph - 160}" fill="#224466"/></svg>`,
        ),
      )
        .png()
        .toFile(join(root, list.portrait.background));
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}"><rect x="0" y="0" width="${pw}" height="${ph}" fill="#442266"/></svg>`,
        ),
      )
        .png()
        .toFile(join(root, list.portrait.secondBackground!));

      const target = join(root, "game");
      await makeGame(root, target, () => {});
      const built = JSON.parse(
        await readFile(join(target, "scene/scene.json"), "utf8"),
      ) as {
        layouts: {
          landscape: {
            safeArea: { x: number; y: number };
            placements: Record<
              string,
              {
                position: { x: number; y: number };
                scaleX: number;
                scaleY: number;
              }
            >;
          };
          portrait: {
            safeArea: { x: number; y: number };
            placements: Record<
              string,
              {
                position: { x: number; y: number };
                scaleX: number;
                scaleY: number;
              }
            >;
          };
        };
        variants: {
          id: string;
          crop: {
            source: { width: number; height: number };
            output: { width: number; height: number };
          };
        }[];
      };
      const bgPlace = built.layouts.landscape.placements["game-background"]!;
      const safe = built.layouts.landscape.safeArea;
      const bgMain = built.variants.find((v) => v.id === "game-background-1")!;
      const bgSecond = built.variants.find(
        (v) => v.id === "game-background-second",
      )!;
      expect(
        {
          drawnW: Math.round(bgMain.crop.output.width * bgPlace.scaleX),
          drawnH: Math.round(bgMain.crop.output.height * bgPlace.scaleY),
          x: Math.round(bgPlace.position.x + safe.x),
          y: Math.round(bgPlace.position.y + safe.y),
          secondSourceW: bgSecond.crop.source.width,
          secondSourceH: bgSecond.crop.source.height,
        },
        "full-bleed secondBackground must not be squeezed into first background's trimmed box",
      ).toEqual({
        drawnW: lw,
        drawnH: lh,
        x: 0,
        y: 0,
        secondSourceW: lw,
        secondSourceH: lh,
      });

      const pPlace = built.layouts.portrait.placements["game-background"]!;
      const pSafe = built.layouts.portrait.safeArea;
      const pMain = built.variants.find((v) => v.id === "game-background-2")!;
      const pSecond = built.variants.find(
        (v) => v.id === "game-background-second-upright",
      )!;
      expect(
        {
          drawnW: Math.round(pMain.crop.output.width * pPlace.scaleX),
          drawnH: Math.round(pMain.crop.output.height * pPlace.scaleY),
          x: Math.round(pPlace.position.x + pSafe.x),
          y: Math.round(pPlace.position.y + pSafe.y),
          secondSourceW: pSecond.crop.source.width,
          secondSourceH: pSecond.crop.source.height,
        },
        "portrait full-bleed secondBackground must not be squeezed into first portrait background's trimmed box",
      ).toEqual({
        drawnW: pw,
        drawnH: ph,
        x: 0,
        y: 0,
        secondSourceW: pw,
        secondSourceH: ph,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("math package selection", () => {
  it("omitted math produces the exact same folder byte for byte as sample-six", async () => {
    const root = await mkdtemp(join(tmpdir(), "mechanaria-math-choice-"));
    try {
      const source = join(root, "pictures");
      await mkdir(source, { recursive: true });
      const list = await pictures(source);
      await writeFile(
        join(source, "pictures.json"),
        JSON.stringify(list, null, 2),
      );

      const defaultTarget = join(root, "default-game");
      await makeGame(source, defaultTarget, () => {});

      await writeFile(
        join(source, "pictures.json"),
        JSON.stringify({ ...list, math: "sample-six" }, null, 2),
      );
      const sampleTarget = join(root, "sample-game");
      await makeGame(source, sampleTarget, () => {});

      const defaultFiles = await filesIn(defaultTarget);
      const sampleFiles = await filesIn(sampleTarget);
      expect(defaultFiles).toEqual(sampleFiles);
      for (const file of defaultFiles) {
        const a = await readFile(join(defaultTarget, file));
        const b = await readFile(join(sampleTarget, file));
        expect(Buffer.compare(a, b), file).toBe(0);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("math: falling-six uses falling-six math", async () => {
    const root = await mkdtemp(join(tmpdir(), "mechanaria-math-falling-"));
    try {
      const source = join(root, "pictures");
      await mkdir(source, { recursive: true });
      const list = await pictures(source);
      await writeFile(
        join(source, "pictures.json"),
        JSON.stringify({ ...list, math: "falling-six" }, null, 2),
      );
      const fallingTarget = join(root, "falling-game");
      await makeGame(source, fallingTarget, () => {});

      const fallingMath = join(
        import.meta.dirname,
        "../../../../libs/mechanaria/games/falling-six/math",
      );
      const builtIdentity = await readFile(
        join(fallingTarget, "math/identity.json"),
      );
      const sourceIdentity = await readFile(join(fallingMath, "identity.json"));
      expect(Buffer.compare(builtIdentity, sourceIdentity)).toBe(0);

      const builtTar = await readFile(
        join(fallingTarget, "math/falling-six.tar"),
      );
      const sourceTar = await readFile(join(fallingMath, "falling-six.tar"));
      expect(Buffer.compare(builtTar, sourceTar)).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
