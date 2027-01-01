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
const landscape = { width: 800, height: 450 };
const portrait = { width: 450, height: 800 };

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

/** A still copy of Sample Six without a frame, with settings of its own for the roll. */
async function softGame(name: string, edgeFade: number) {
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
    pullDistance: 0.3,
    pullMs: 300,
    bounce: 0.3,
    springMs: 300,
    minSpinMs: 1200,
    stagger: 0,
    tensionCount: 3,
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

function countWhatIsMade(names: typeof making) {
  const made: Record<string, number> = (window.__made = {});
  for (const name of names) {
    const real = Reflect.get(WebGL2RenderingContext.prototype, name) as (
      ...args: unknown[]
    ) => unknown;
    Reflect.set(
      WebGL2RenderingContext.prototype,
      name,
      function (this: WebGL2RenderingContext, ...args: unknown[]) {
        made[name] = (made[name] ?? 0) + 1;
        return real.apply(this, args);
      },
    );
  }
}

const clearCount = (page: Page) =>
  page.evaluate(() => {
    for (const name of Object.keys(window.__made!)) delete window.__made![name];
  });

const count = (page: Page) => page.evaluate(() => ({ ...window.__made }));

const spinButton = (page: Page) =>
  page.getByRole("button", { name: "Spin", exact: true });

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
  await page.addInitScript(countWhatIsMade, making);
  const dev = await openGame(page, folder, round);
  await page.clock.pauseAt(120_000);
  const close = async () => {
    await context.close();
    await dev.close();
    await stopServer();
  };
  return { page, close };
}

/** Pocket Lines, whose symbols play their clips as the reels start to run. */
async function clipGame(name: string, edgeFade: number) {
  const folder = await copyGame(await folderFor(name), "pocket-lines");
  await bare(folder);
  // Slow, and with no pull-back, so that a reel stays long within the zone.
  await setReels(folder, {
    edgeFade,
    speed: 2,
    stagger: 0,
    pullDistance: 0,
    pullMs: 0,
    blurSpeed: 0,
  });
  // No game plays a symbol's clip while its reel runs: this one does, for the test.
  await editGame(folder, (game) => {
    game.frontend.orchestrations["clipOnStart"] = {
      title: "Play each symbol's clip as the reels start",
      on: { round: "spin-started" },
      do: [
        {
          block: "call",
          target: "reelSet",
          trigger: "playClip",
          wait: false,
          with: {
            clip: { value: "win" },
            positions: {
              value: [0, 1, 2, 3, 4].flatMap((column) =>
                [0, 1, 2].map((row) => ({ column, row })),
              ),
            },
          },
        },
      ],
    };
  });
  return folder;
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

/** Something that happens to a round, before the step with this number. */
interface Interruption {
  readonly step: number;
  readonly act: (page: Page) => Promise<unknown>;
}

interface Play {
  readonly viewport?: { width: number; height: number };
  readonly round?: string;
  readonly interruption?: Interruption | undefined;
  /** The steps after which a picture is taken. */
  readonly shots?: (step: number) => boolean;
}

const stepMs = 50;

/** One round of a game, in steps of `stepMs`, from rest to rest. */
async function play(
  browser: Browser,
  folder: string,
  {
    viewport = landscape,
    round = "loss",
    interruption,
    shots = () => false,
  }: Play = {},
) {
  const { page, close } = await opened(browser, viewport, folder, round);
  let at = await around(page);
  const shot = () => page.screenshot({ clip: at.clip });
  const rest = await shot();
  await clearCount(page);
  await startRound(page);
  const frames = new Map<number, Buffer>();
  // Past the landing and its bounce.
  for (let step = 0; step < 50; step++) {
    if (step === interruption?.step) {
      await interruption.act(page);
      at = await around(page);
    }
    await page.clock.runFor(stepMs);
    if (shots(step)) frames.set(step, await shot());
  }
  await page.clock.runFor(4000);
  // A rotation or a reload moves the reels on the page.
  at = await around(page);
  const landed = await shot();
  const made = await count(page);
  await close();
  return { at, rest, frames, landed, made };
}

/** The same in a game without the soft edge, and in one with it. */
async function both<T>(run: (folder: string, name: string) => Promise<T>) {
  const hard = await run(await softGame("hard", 0), "hard");
  const soft = await run(await softGame("soft", zone), "soft");
  return { hard, soft };
}

for (const [layout, viewport] of [
  ["landscape", landscape],
  ["portrait with rows of another height", portrait],
] as const) {
  test(`a soft edge fades a moving reel and nothing at rest, in ${layout}`, async ({
    browser,
  }) => {
    // The pull-back, the run, and the swing about the landing.
    const early = [0, 1, 2, 3, 4];
    const running = [10, 12, 14, 16, 18];
    const late = [24, 26, 28, 30, 32, 34, 36];
    const shots = new Set([...early, ...running, ...late]);
    const { hard, soft } = await both((folder) =>
      play(browser, folder, { viewport, shots: (step) => shots.has(step) }),
    );
    const { at } = soft;
    // A round makes nothing for the soft edge.
    for (const name of making) {
      expect(soft.made[name] ?? 0, name).toBeLessThanOrEqual(
        hard.made[name] ?? 0,
      );
    }
    // At rest every symbol is whole.
    expect(await same(soft.rest, hard.rest, at)).toBe(true);
    expect(await same(soft.landed, hard.landed, at)).toBe(true);

    let faded = 0;
    for (const step of running) {
      const [one, two] = [soft.frames.get(step)!, hard.frames.get(step)!];
      // Nothing of a running reel shows outside the opening.
      expect(await sameOutside(one, soft.rest, at), `step ${step}`).toBe(true);
      // Between the two zones, the soft edge changes nothing.
      expect(await sameBetween(one, two, at), `step ${step}`).toBe(true);
      if (!(await same(one, two, at))) faded++;
    }
    expect(faded).toBeGreaterThan(2);

    // In the pull-back the top symbols move up past the opening, and stay whole.
    const past = (steps: number[], still: Buffer) =>
      Promise.all(
        steps.map((step) => sameOutside(soft.frames.get(step)!, still, at)),
      );
    expect(await past(early, soft.rest)).toContain(false);
    // So do the landed ones as they swing about their place.
    expect(await past(late, soft.landed)).toContain(false);
  });
}

const press = (page: Page) => page.keyboard.press("Space");

const interruptions: readonly (readonly [string, string, Interruption])[] = [
  ["a press during the start", "loss", { step: 2, act: press }],
  ["a press during the landing", "loss", { step: 26, act: press }],
  ["a press during Anticipation", "tension-miss", { step: 33, act: press }],
  [
    "a reload in the middle of a roll",
    "loss",
    {
      step: 14,
      act: async (page) => {
        await page.reload();
        await page.clock.runFor(8000);
        await expect(spinButton(page)).toBeEnabled();
      },
    },
  ],
  [
    "lost graphics in the middle of a roll",
    "loss",
    { step: 14, act: lostGraphics },
  ],
];

for (const [name, round, interruption] of interruptions) {
  test(`after ${name}, every symbol at rest is whole`, async ({ browser }) => {
    const { hard, soft } = await both((folder) =>
      play(browser, folder, { round, interruption }),
    );
    expect(await same(soft.landed, hard.landed, soft.at)).toBe(true);
  });
}

test("a rotation in a roll takes the new rows' zone in its first picture", async ({
  browser,
}) => {
  const rotation: Interruption = {
    step: 14,
    act: async (page) => {
      await page.setViewportSize(portrait);
      // One picture, in which the game takes the new layout.
      await page.clock.runFor(stepMs);
    },
  };
  const { hard, soft } = await both((folder) =>
    play(browser, folder, {
      interruption: rotation,
      shots: (step) => step >= 14 && step < 18,
    }),
  );
  const { at } = soft;
  expect(await same(soft.landed, hard.landed, at)).toBe(true);
  for (const [step, frame] of soft.frames) {
    expect(
      await sameBetween(frame, hard.frames.get(step)!, at),
      `step ${step}`,
    ).toBe(true);
    expect(await sameOutside(frame, soft.landed, at), `step ${step}`).toBe(
      true,
    );
  }
});

/** A copy of Opening Six without a frame, whose reels open with clips. */
async function openingGame(name: string, edgeFade: number, sheet = false) {
  const folder = await copyGame(await folderFor(name), "opening-six");
  await bare(folder);
  await setReels(folder, { edgeFade, stagger: 0, minSpinMs: 0 });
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

/** Plays on until the next round may be asked for, and what moves has moved. */
async function toRest(page: Page) {
  await startRound(page);
  for (let step = 0; step < 60; step++) {
    await page.clock.runFor(200);
    if (await spinButton(page).isEnabled()) break;
  }
  await page.clock.runFor(3000);
}

test("a fit of the page moves the edges with the reels", async ({
  browser,
}) => {
  const run = async (name: string, edgeFade: number) => {
    const { page, close } = await opened(
      browser,
      landscape,
      await openingGame(name, edgeFade),
      "loss-open",
    );
    await toRest(page);
    // No time passes: what the fit itself draws is what is seen.
    const shots: Buffer[] = [];
    for (const size of [{ width: 1200, height: 675 }, portrait]) {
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
    return shots;
  };
  const hard = await run("hard", 0);
  const soft = await run("soft", zone);
  for (const [i, shot] of soft.entries()) {
    expect(
      (await pixels(shot)).equals(await pixels(hard[i]!)),
      `fit ${i}`,
    ).toBe(true);
  }
});

// A symbol's clip is drawn first at its first play, with a zone and without: a zone
// adds nothing to that.
for (const [what, made, rounds] of [
  ["open reels", openingGame, "loss-open,loss-open"],
  ["symbol clips", clipGame, "loss,loss"],
] as const) {
  test(`a game's spins with ${what} make nothing for the soft edge, from the first one on`, async ({
    browser,
  }) => {
    const run = async (name: string, edgeFade: number) => {
      const { page, close } = await opened(
        browser,
        landscape,
        await made(name, edgeFade),
        rounds,
      );
      // Lost before the first spin: what was made while loading comes back then.
      await lostGraphics(page);
      const counts = [];
      for (let round = 0; round < 2; round++) {
        await clearCount(page);
        await toRest(page);
        counts.push(await count(page));
        // The round was played, not turned down.
        await expect(page.getByText("did not count")).toHaveCount(0);
      }
      await close();
      return counts;
    };
    const hard = await run("hard", 0);
    const soft = await run("soft", zone);
    for (const [round, counted] of soft.entries()) {
      for (const name of making) {
        expect(
          counted[name] ?? 0,
          `${name} in round ${round}`,
        ).toBeLessThanOrEqual(hard[round]![name] ?? 0);
      }
    }
  });
}

test("a symbol's clip fades inside the zone", async ({ browser }, info) => {
  const run = async (name: string, edgeFade: number) => {
    const folder = await clipGame(name, edgeFade);
    const { page, close } = await opened(browser, landscape, folder, "loss");
    const at = await around(page);
    const rest = await page.screenshot({ clip: at.clip });
    await startRound(page);
    await page.clock.runFor(300);
    const running = await page.screenshot({ clip: at.clip });
    await page.clock.runFor(20_000);
    await close();
    return { at, rest, running };
  };
  const hard = await run("hard", 0);
  const soft = await run("soft", zone);
  const { at } = soft;
  await info.attach("without", {
    body: hard.running,
    contentType: "image/png",
  });
  await info.attach("with", { body: soft.running, contentType: "image/png" });
  expect(await same(soft.running, soft.rest, at)).toBe(false);
  expect(await same(soft.running, hard.running, at)).toBe(false);
  expect(await sameBetween(soft.running, hard.running, at)).toBe(true);
  // Both are at nothing at the opening's edge: none of a clip shows past it.
  expect(await sameOutside(soft.running, hard.running, at)).toBe(true);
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
    // Into the win, with the sheet dark and the open reels lifted above it.
    await page.clock.runFor(7500);
    const held = await page.screenshot({ clip: at.clip });
    // The next spin takes the sheet away while the open reels leave.
    await startRound(page);
    await page.clock.runFor(100);
    const starting = await page.screenshot({ clip: at.clip });
    await page.clock.runFor(200);
    const leaving = await page.screenshot({ clip: at.clip });
    await page.clock.runFor(20_000);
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
  expect(await same(soft.leaving, hard.leaving, at)).toBe(false);
});
