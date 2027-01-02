import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { motionChecksum, readMotion } from "mechanaria-engine-frontend/motion";
import sharp from "sharp";
import {
  openGame,
  reelsOf,
  stillScene,
  stopServer,
  temp,
  useDimGames,
  watch,
  winGame,
} from "./dim-game.ts";
import { copyGame } from "./game-folder.ts";
import { startRound } from "./time.ts";

useDimGames();

const zone = 0.4;
// Small windows at a scale of 1: CI draws every picture without a graphics card.
const landscape = { width: 480, height: 270 };
const portrait = { width: 270, height: 480 };

type Settings = Record<string, unknown>;

interface Document {
  frontend: {
    children: {
      reelSet: { settings?: Settings };
      winPresentation: { settings: Settings };
    };
    orchestrations: Record<string, unknown>;
  };
}

async function editGame(folder: string, edit: (game: Document) => void) {
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as Document;
  edit(game);
  await writeFile(path, JSON.stringify(game));
}

const setReels = (folder: string, settings: Settings) =>
  editGame(folder, (game) => {
    const { reelSet } = game.frontend.children;
    reelSet.settings = { ...reelSet.settings, ...settings };
  });

/** Takes the mask picture and what frames the reels, and whatever sways over them. */
async function bare(folder: string) {
  const path = join(folder, "scene/scene.json");
  const scene = JSON.parse(await readFile(path, "utf8")) as {
    grid: { maskId?: string };
    layouts: Record<
      string,
      { placements: Record<string, { visible?: boolean }> }
    >;
  };
  delete scene.grid.maskId;
  for (const { placements } of Object.values(scene.layouts)) {
    for (const id of [
      "reel-frame",
      "reel-overlay",
      "piece-plant",
      "piece-gardener",
    ]) {
      const placement = placements[id];
      if (placement) placement.visible = false;
    }
  }
  await writeFile(path, JSON.stringify(scene));
}

/** A folder of its own for a game of one test. */
async function folderFor(name: string) {
  const root = join(temp, name);
  await mkdir(root);
  return root;
}

/**
 * A still copy of Sample Six without a frame, with settings of its own for the roll. The
 * reels stop together, unless a round is to show Anticipation.
 */
async function softGame(name: string, edgeFade: number, anticipates: boolean) {
  const folder = await winGame(await folderFor(name), false, true);
  await stillScene(folder, 1.2);
  const scenePath = join(folder, "scene/scene.json");
  const scene = JSON.parse(await readFile(scenePath, "utf8")) as {
    symbols: { scale: number }[];
  };
  for (const symbol of scene.symbols) symbol.scale = 0.9;
  await writeFile(scenePath, JSON.stringify(scene));
  await setReels(folder, {
    edgeFade,
    // A lift that still shows above the opening while the reel gets to its speed.
    pullDistance: 1,
    pullMs: 300,
    bounce: 0.3,
    springMs: 300,
    minSpinMs: 1200,
    // Four cells between two stops, which a reel that is held back needs.
    stagger: anticipates ? 286 : 0,
    tensionCount: anticipates ? 3 : 0,
  });
  return folder;
}

/** The reels' opening with a row above and below it, and that row's height. */
async function around(page: Page) {
  const { x, y, width, height } = await reelsOf(page);
  // No more than lies above the reels: the picture would be cut there, and every
  // height in it would be off.
  const row = Math.min(Math.floor(height / 3), y);
  return {
    row,
    clip: { x, y: y - row, width, height: height + 2 * row },
  };
}

type Around = Awaited<ReturnType<typeof around>>;

const pixels = (picture: Buffer) => sharp(picture).raw().toBuffer();

/** Whether two pictures are the same between two heights. */
async function same(
  one: Buffer,
  other: Buffer,
  { clip }: Around,
  from = 0,
  to = clip.height,
) {
  const [first, second] = await Promise.all([pixels(one), pixels(other)]);
  const line = first.length / clip.height;
  return first
    .subarray(from * line, to * line)
    .equals(second.subarray(from * line, to * line));
}

/** Nothing above or below the opening differs. */
const sameOutside = async (one: Buffer, other: Buffer, at: Around) =>
  (await same(one, other, at, 0, at.row - 1)) &&
  (await same(one, other, at, at.clip.height - at.row + 1));

/** Nothing between the two zones differs. */
const sameBetween = (one: Buffer, other: Buffer, at: Around) => {
  const band = Math.ceil(zone * at.row) + 2;
  return same(one, other, at, at.row + band, at.clip.height - at.row - band);
};

/**
 * Whether two whole pictures show the same. A mesh and a sprite may round a sample
 * apart, by one step of a color.
 */
async function alike(one: Buffer, other: Buffer) {
  const [first, second] = await Promise.all([pixels(one), pixels(other)]);
  return (
    first.length === second.length &&
    first.every((value, i) => Math.abs(value - second[i]!) <= 1)
  );
}

/** What the graphics are asked to make, by name, since the count was cleared. */
declare global {
  interface Window {
    __made?: Record<string, number>;
  }
}

const making = [
  "createProgram",
  "createTexture",
  "createBuffer",
  "createVertexArray",
] as const;

/** What it is asked to make, and what it is asked to let go of again. */
const counted = [...making, "deleteBuffer", "deleteVertexArray"] as const;

function countWhatIsMade(names: typeof counted) {
  const made: Record<string, number> = (window.__made = {});
  // Pixi lets go of some things more than once: each counts once.
  const alive = new Set<unknown>();
  for (const name of names) {
    const real = Reflect.get(WebGL2RenderingContext.prototype, name) as (
      ...args: unknown[]
    ) => unknown;
    Reflect.set(
      WebGL2RenderingContext.prototype,
      name,
      function (this: WebGL2RenderingContext, ...args: unknown[]) {
        const result = real.apply(this, args);
        const making = name.startsWith("create");
        if (making) alive.add(result);
        if (making || alive.delete(args[0])) made[name] = (made[name] ?? 0) + 1;
        return result;
      },
    );
  }
}

const clearCount = (page: Page) =>
  page.evaluate(() => {
    for (const name of Object.keys(window.__made!)) delete window.__made![name];
  });

const count = (page: Page) => page.evaluate(() => ({ ...window.__made }));

/** Opens a game on a page of its own, at the same moment in every game. */
async function opened(
  browser: Browser,
  viewport: { width: number; height: number },
  folder: string,
  round: string,
) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  watch(page);
  await page.clock.install({ time: 0 });
  await page.addInitScript(countWhatIsMade, counted);
  const dev = await openGame(page, folder, round);
  await page.clock.pauseAt(120_000);
  const close = async () => {
    await context.close();
    await dev.close();
    await stopServer();
  };
  return { page, close };
}

async function lostGraphics(page: Page) {
  const lost = await page
    .locator("canvas")
    .first()
    .evaluateHandle((canvas: HTMLCanvasElement) => {
      const extension = canvas
        .getContext("webgl2")
        ?.getExtension("WEBGL_lose_context");
      if (!extension) throw new Error("No graphics to lose.");
      return extension;
    });
  await lost.evaluate((extension) => extension.loseContext());
  await page.clock.runFor(200);
  await lost.evaluate((extension) => extension.restoreContext());
  await page.clock.runFor(200);
}

/** A copy of Opening Six without a frame, whose reels open with clips. */
async function openingGame(name: string, edgeFade: number, sheet = false) {
  const folder = await copyGame(await folderFor(name), "opening-six");
  await bare(folder);
  // These reels stop together, so none can be held back.
  await setReels(folder, {
    edgeFade,
    stagger: 0,
    minSpinMs: 0,
    tensionCount: 0,
  });
  await editGame(folder, (game) => {
    const { orchestrations, children } = game.frontend;
    for (const id of Object.keys(orchestrations)) {
      if (/particles|logo|figure|Feature/i.test(id)) {
        Reflect.deleteProperty(orchestrations, id);
      }
    }
    if (sheet) children.winPresentation.settings["highlight.style"] = "symbols";
  });
  return folder;
}

/**
 * Lets time pass in jumps. The page draws one picture for each jump and not every one
 * in between, and where things stand goes by the time alone.
 */
async function pass(page: Page, ms: number, step = 150) {
  for (let left = ms; left > 0; left -= step) {
    await page.clock.fastForward(Math.min(step, left));
  }
}

/**
 * Asks for a round. Its reels move from the first picture after the answer, so that one
 * is drawn before any jump.
 */
async function ask(page: Page) {
  await startRound(page);
  await page.clock.runFor(32);
}

/** Plays a round that was asked for to its end, and lets what moves come to rest. */
async function toRest(page: Page) {
  // Spin is on while a round can still be skipped. The bet is on when it is over.
  const bet = page.getByRole("button", { name: "Raise the bet", exact: true });
  for (let i = 0; i < 30 && !(await bet.isEnabled()); i++) {
    await pass(page, 500, 250);
  }
  await expect(bet).toBeEnabled();
  await pass(page, 2000, 500);
}

const shoot = async (page: Page, at?: Around) =>
  page.screenshot({ clip: (at ?? (await around(page))).clip });

/** The moments of a spin that show its rules: the pull-back, the run and the landing. */
const moments = { early: 100, running: [600, 800], late: [1230, 1600] };

/** One round from rest to rest, pictured at those moments. */
async function spin(page: Page) {
  const at = await around(page);
  const rest = await shoot(page, at);
  await ask(page);
  const frames = new Map<number, Buffer>();
  let now = 0;
  for (const ms of [moments.early, ...moments.running, ...moments.late]) {
    await pass(page, ms - now);
    now = ms;
    frames.set(ms, await shoot(page, at));
  }
  await toRest(page);
  return { at, rest, frames, landed: await shoot(page, at) };
}

type Spin = Awaited<ReturnType<typeof spin>>;

/** What the two games' pictures of a spin have to show. */
async function expectSoftEdge(soft: Spin, hard: Spin) {
  const { at } = soft;
  // At rest every symbol is whole.
  expect(await same(soft.rest, hard.rest, at)).toBe(true);
  expect(await same(soft.landed, hard.landed, at)).toBe(true);
  let faded = 0;
  for (const ms of moments.running) {
    const [one, two] = [soft.frames.get(ms)!, hard.frames.get(ms)!];
    // Nothing of a running reel shows outside the opening.
    expect(await sameOutside(one, soft.rest, at), `at ${ms}`).toBe(true);
    // Between the two zones, the soft edge changes nothing.
    expect(await sameBetween(one, two, at), `at ${ms}`).toBe(true);
    if (!(await same(one, two, at))) faded++;
  }
  expect(faded).toBeGreaterThan(0);
  // In the pull-back the top symbols move up past the opening, and stay whole.
  const { early } = moments;
  expect(await sameOutside(soft.frames.get(early)!, soft.rest, at)).toBe(false);
  // So do the landed ones as they swing about their place.
  const late = moments.late.map((ms) =>
    sameOutside(soft.frames.get(ms)!, soft.landed, at),
  );
  expect(await Promise.all(late)).toContain(false);
}

/** The same in a game without the soft edge, and then in one with it. */
async function both<T>(
  run: (folder: string, soft: boolean) => Promise<T>,
  anticipates = false,
) {
  const hard = await run(await softGame("hard", 0, anticipates), false);
  const soft = await run(await softGame("soft", zone, anticipates), true);
  return { hard, soft };
}

test("a soft edge fades a moving reel and nothing at rest", async ({
  browser,
}) => {
  const { hard, soft } = await both(async (folder) => {
    const { page, close } = await opened(browser, landscape, folder, "loss");
    await clearCount(page);
    const made = await spin(page);
    const counted = await count(page);
    await close();
    return { made, counted };
  });
  await expectSoftEdge(soft.made, hard.made);
  // A round makes nothing for the soft edge.
  for (const name of making) {
    expect(soft.counted[name] ?? 0, name).toBeLessThanOrEqual(
      hard.counted[name] ?? 0,
    );
  }
});

test("a rotation in a roll and rows of another height move the edges", async ({
  browser,
}) => {
  const { hard, soft } = await both(async (folder) => {
    const { page, close } = await opened(
      browser,
      landscape,
      folder,
      "loss,loss",
    );
    await ask(page);
    await pass(page, 700);
    await page.setViewportSize(portrait);
    // One picture, in which the game takes the new layout.
    await page.clock.runFor(16);
    const turned = await shoot(page);
    await toRest(page);
    const made = await spin(page);
    await close();
    return { turned, made };
  });
  const { at } = soft.made;
  expect(await sameBetween(soft.turned, hard.turned, at)).toBe(true);
  expect(await sameOutside(soft.turned, soft.made.rest, at)).toBe(true);
  expect(await same(soft.turned, hard.turned, at)).toBe(false);
  await expectSoftEdge(soft.made, hard.made);
});

test("after an interruption, every symbol at rest is whole", async ({
  browser,
}) => {
  const press = (page: Page) => page.keyboard.press("Space");
  /** Each round, and what happens to it after this long. */
  const rounds: readonly (readonly [
    string,
    string,
    number,
    (page: Page) => Promise<unknown>,
  ])[] = [
    ["a press during the start", "loss", 150, press],
    ["a press during the landing", "loss", 1350, press],
    ["a press during Anticipation", "tension-miss", 1650, press],
    ["a reload in the middle of a roll", "loss", 700, (page) => page.reload()],
    ["lost graphics in the middle of a roll", "loss", 700, lostGraphics],
  ];
  const { hard, soft } = await both(async (folder, isSoft) => {
    const names = rounds.map(([, round]) => round).join();
    const { page, close } = await opened(browser, landscape, folder, names);
    const rests: Buffer[] = [];
    for (const [, , after, act] of rounds) {
      await ask(page);
      // The game without the zone plays the same rounds and is left alone.
      if (isSoft) {
        await pass(page, after);
        await act(page);
      }
      await toRest(page);
      rests.push(await shoot(page));
    }
    const at = await around(page);
    await close();
    return { at, rests };
  }, true);
  for (const [i, [name]] of rounds.entries()) {
    expect(await same(soft.rests[i]!, hard.rests[i]!, soft.at), name).toBe(
      true,
    );
  }
});

test("open reels make nothing for the soft edge, and a fit moves the edges with them", async ({
  browser,
}) => {
  const run = async (name: string, edgeFade: number) => {
    const folder = await openingGame(name, edgeFade);
    const round = "loss-open";
    const { page, close } = await opened(browser, landscape, folder, round);
    // Lost before the first spin: what was made while loading comes back then.
    await lostGraphics(page);
    await clearCount(page);
    await startRound(page);
    await toRest(page);
    const counted = await count(page);
    // The round was played, not turned down.
    await expect(page.getByText("did not count")).toHaveCount(0);
    // No time passes: what the fit itself draws is what is seen.
    const shots: Buffer[] = [];
    for (const size of [{ width: 640, height: 360 }, portrait]) {
      const canvas = page.locator("canvas").first();
      const width = () =>
        canvas.evaluate((one: HTMLCanvasElement) => one.width);
      const before = await width();
      await page.setViewportSize(size);
      await expect.poll(width).not.toBe(before);
      // The whole page: the reels lie elsewhere in it after each fit.
      shots.push(await page.screenshot());
    }
    await close();
    return { counted, shots };
  };
  const hard = await run("hard", 0);
  const soft = await run("soft", zone);
  for (const name of making) {
    expect(soft.counted[name] ?? 0, name).toBeLessThanOrEqual(
      hard.counted[name] ?? 0,
    );
  }
  for (const [i, shot] of soft.shots.entries()) {
    expect(await alike(shot, hard.shots[i]!), `fit ${i}`).toBe(true);
  }
});

// A symbol's clip uploads its geometry when it is first drawn moving, and keeps it.
test("symbol clips upload only their geometry at a soft edge, once each", async ({
  browser,
}) => {
  // Each landing plays a clip in every cell, and the symbols in the cells change.
  const cycle = ["win", "loss", "largest-win", "loss"];
  const run = async (name: string, edgeFade: number, cycles: number) => {
    const folder = await copyGame(await folderFor(name), "pocket-lines");
    await bare(folder);
    await setReels(folder, { edgeFade });
    const names = Array.from({ length: cycles }, () => cycle).flat();
    const round = names.join();
    const { page, close } = await opened(browser, landscape, folder, round);
    const rounds: Record<string, number>[] = [];
    let living: number[][] = [];
    await clearCount(page);
    for (let i = 0; i < names.length; i++) {
      // Steps shorter than a knock, so that every reel is drawn while it knocks, with
      // the clips of what has landed. A longer step could pass a whole knock by.
      await ask(page);
      await pass(page, 2600, 100);
      await toRest(page);
      const total = await count(page);
      const alive = (kind: "Buffer" | "VertexArray") =>
        (total[`create${kind}`] ?? 0) - (total[`delete${kind}`] ?? 0);
      living = [...living, [alive("Buffer"), alive("VertexArray")]];
      rounds.push(total);
    }
    await expect(page.getByText("did not count")).toHaveCount(0);
    await close();
    // What each round made, from the totals after each.
    const made = rounds.map((total, i) =>
      making.map((kind) => (total[kind] ?? 0) - (rounds[i - 1]?.[kind] ?? 0)),
    );
    return { made, living };
  };
  const hard = await run("hard", 0, 1);
  const soft = await run("soft", zone, 5);
  // The cells of five reels and three rows that show a symbol they have not shown.
  const drawn = [15, 8, 2];
  for (const [i, made] of soft.made.entries()) {
    const without = hard.made[i] ?? making.map(() => 0);
    const meshes = drawn[i] ?? 0;
    // One vertex array and three buffers for each, and nothing more: no program and
    // no texture, and nothing at all once every cell has shown its symbols.
    const more = { createBuffer: 3 * meshes, createVertexArray: meshes };
    const expected = making.map(
      (kind, k) =>
        (without[k] ?? 0) +
        (kind === "createBuffer" || kind === "createVertexArray"
          ? more[kind]
          : 0),
    );
    expect(made, `round ${i}`).toEqual(expected);
  }
  // Nothing piles up.
  expect(soft.living.slice(drawn.length)).toEqual(
    soft.living.slice(drawn.length).map(() => soft.living[drawn.length - 1]),
  );
});

/** Takes the open reels' clips away, so that their still pictures stand there. */
async function withoutTallClips(folder: string) {
  const isTall = (id: string | undefined) => id?.startsWith("tall-") === true;
  const sceneFile = join(folder, "scene/scene.json");
  const text = await readFile(sceneFile, "utf8");
  const scene = JSON.parse(text) as {
    animation: { motion: string; fitted: { target: { id: string } }[] };
  };
  const file = (checksum: string) =>
    join(folder, `scene/motion-${checksum.slice(0, 8)}.json`);
  const motion = JSON.parse(
    await readFile(file(scene.animation.motion), "utf8"),
  ) as {
    rigs: { target: { id: string } }[];
    clips: { target?: { id?: string } }[];
  };
  const made = {
    ...motion,
    rigs: motion.rigs.filter((rig) => !isTall(rig.target.id)),
    clips: motion.clips.filter((clip) => !isTall(clip.target?.id)),
  };
  scene.animation.motion = await motionChecksum(readMotion(made));
  scene.animation.fitted = scene.animation.fitted.filter(
    (one) => !isTall(one.target.id),
  );
  await writeFile(file(scene.animation.motion), JSON.stringify(made));
  await writeFile(sceneFile, JSON.stringify(scene));
  await editGame(folder, (game) => {
    // It reaches to those reels with a clip that went with theirs.
    delete game.frontend.orchestrations["gardenerOpens"];
  });
}

test("a lifted tall picture stays before the sheet as it enters the zone", async ({
  browser,
}, info) => {
  const run = async (name: string, edgeFade: number) => {
    const folder = await openingGame(name, edgeFade, true);
    await setReels(folder, { speed: 3, pullDistance: 0, pullMs: 0 });
    await withoutTallClips(folder);
    const round = "big-win,loss-open";
    const { page, close } = await opened(browser, landscape, folder, round);
    const at = await around(page);
    await startRound(page);
    // Into the win, with the sheet dark and the open reels lifted above it. Every
    // picture on the way is drawn: the win goes on by one step at each.
    await page.clock.runFor(7500);
    const held = await page.screenshot({ clip: at.clip });
    // The next spin takes the sheet away while the open reels leave.
    await ask(page);
    await page.clock.runFor(100);
    const starting = await page.screenshot({ clip: at.clip });
    await page.clock.runFor(200);
    const leaving = await page.screenshot({ clip: at.clip });
    await close();
    return { at, held, starting, leaving };
  };
  const hard = await run("hard", 0);
  const soft = await run("soft", zone);
  const { at } = soft;
  await info.attach("held", { body: soft.held, contentType: "image/png" });
  await info.attach("without", {
    body: hard.leaving,
    contentType: "image/png",
  });
  await info.attach("with", { body: soft.leaving, contentType: "image/png" });
  // A dimmed win at rest looks the same with and without the zone, the sheet too.
  expect(await same(soft.held, hard.held, at)).toBe(true);
  // Behind the sheet, which is still there, the pictures' middle would be darker.
  expect(await same(soft.starting, soft.held, at)).toBe(false);
  expect(await sameBetween(soft.starting, hard.starting, at)).toBe(true);
  // The reels move by now, so the pictures are cut by their meshes.
  expect(await same(soft.starting, hard.starting, at)).toBe(false);
  expect(await same(soft.leaving, hard.leaving, at)).toBe(false);
});
