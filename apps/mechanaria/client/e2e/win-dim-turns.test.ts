import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { session } from "./game-folder.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import {
  changed,
  middleOf,
  openGame,
  reelsOf,
  stillScene,
  temp,
  useDimGames,
  winGame,
} from "./dim-game.ts";

// A dimmed win that is pressed, turned, jumped, reloaded or loses the graphics.
useDimGames();

/** Loses the page's graphics and gives them back, each once the page has heard of it. */
const loseGraphics = async (page: Page) => {
  await page.evaluate(
    () =>
      new Promise<void>((lost) => {
        const canvas = document.querySelector("canvas");
        const loss = canvas
          ?.getContext("webgl2")
          ?.getExtension("WEBGL_lose_context");
        if (!canvas || !loss) throw new Error("The graphics cannot be lost.");
        canvas.addEventListener("webglcontextlost", () => lost(), {
          once: true,
        });
        Reflect.set(window, "__dimLoss", loss);
        loss.loseContext();
      }),
  );
  await page.clock.runFor(100);
  await page.evaluate(
    () =>
      new Promise<void>((restored) => {
        const loss = Reflect.get(window, "__dimLoss") as WEBGL_lose_context;
        document
          .querySelector("canvas")
          ?.addEventListener("webglcontextrestored", () => restored(), {
            once: true,
          });
        loss.restoreContext();
      }),
  );
};

/** Which of the two states the reels are to show when the interruption has passed. */
type Ends = "held" | "rest";

/** A picture after a new size makes the page draw one, and so notice the size. */
const sized = async (page: Page, width: number, height: number) => {
  await page.setViewportSize({ width, height });
  await page.screenshot();
};
const landscape = (page: Page) => sized(page, 640, 360);
const portrait = (page: Page) => sized(page, 360, 640);

/** Counts how often the page reads the pixels of a picture. */
const countReads = (page: Page) =>
  page.addInitScript(() => {
    const context = OffscreenCanvasRenderingContext2D.prototype;
    const read: unknown = Reflect.get(context, "getImageData");
    if (typeof read !== "function") throw new Error("No pixels to count.");
    Reflect.set(
      context,
      "getImageData",
      function (this: unknown, ...part: unknown[]): unknown {
        const reads: unknown = Reflect.get(window, "__dimReads");
        Reflect.set(window, "__dimReads", Number(reads ?? 0) + 1);
        const pixels: unknown = Reflect.apply(read, this, part);
        return pixels;
      },
    );
  });
const reads = (page: Page) =>
  page.evaluate(() => Number(Reflect.get(window, "__dimReads") ?? 0));

interface Interruption {
  readonly name: string;
  readonly act: (page: Page, moment: Moment) => Promise<void>;
  /** At this moment the interruption starts the next round. */
  readonly restarts?: Moment;
  /** Looks at the reels as the interruption left them, and then takes it back. */
  readonly back?: (page: Page) => Promise<void>;
  /** The page loads again, and so reads its pictures again. */
  readonly loads?: true;
  /** How long until the reels are surely at rest again, where 3000 ms is too short. */
  readonly over?: number;
  /** What is left of a win that was coming, holding or leaving. */
  readonly ends: readonly [Ends, Ends, Ends];
}

const jumpTo = (kind: string) => (page: Page) =>
  page.evaluate((wanted) => {
    const jump = Reflect.get(window, "__dimJump") as (kind: string) => void;
    jump(wanted);
  }, kind);

// A win behaves the same here with the sheet: a press, a jump to the end and a reload
// show the reels without it.
const interruptions: readonly Interruption[] = [
  {
    name: "a press",
    // While the win leaves, the round is over, and the press starts the next one, whose
    // answer it waits for.
    act: async (page, moment) => {
      if (moment === "leaving") await startRound(page);
      else await page.keyboard.press("Space");
    },
    restarts: "leaving",
    // The round that the last press starts has a win, which has to pass too.
    over: 6000,
    ends: ["rest", "rest", "rest"],
  },
  {
    name: "a rotation",
    act: portrait,
    back: async (page) => {
      await landscape(page);
      await page.clock.runFor(100);
    },
    ends: ["held", "held", "rest"],
  },
  {
    name: "a jump to the count",
    act: jumpTo("award-applied"),
    ends: ["held", "held", "held"],
  },
  {
    name: "a jump to the end",
    act: jumpTo("round-completed"),
    ends: ["rest", "rest", "rest"],
  },
  {
    name: "a reload",
    loads: true,
    act: async (page) => {
      const ready = session(page);
      await page.reload();
      await ready;
      // Until then the page still loads, in real time.
      await expect(
        page.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled();
    },
    ends: ["rest", "rest", "rest"],
  },
  { name: "lost graphics", act: loseGraphics, ends: ["held", "held", "rest"] },
];

/**
 * When a win of two lines comes on, stands and goes, in ms after the spin, and how long
 * after an interruption then the reels are looked at. All lines are held from about 2200 to
 * 3900 ms, so a look that expects them falls well inside that.
 */
// After its round starts, a win begins at 1000 ms, shows both its lines together and then each by
// itself, and leaves. Here it stays together long enough for an interruption to find it so.
const togetherMs = 2500;
const lineMs = 600;
const leavingAt = 1000 + togetherMs + 2 * lineMs + 80;

const moments = [
  ["coming", 1100, 1500],
  ["holding", 2600, 700],
  ["leaving", leavingAt, 1000],
] as const;

type Moment = (typeof moments)[number][0];

/**
 * When the first three reels of a new round stand and its win has not begun: reels stand
 * from 750 ms after the server's answer, and the win begins at 1000 ms.
 */
const standing = 850;

/** Sets the times of a win in a copy of a game. */
async function setTimes(folder: string, times: Record<string, number>) {
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: {
      children: { winPresentation: { settings: Record<string, unknown> } };
    };
  };
  for (const [name, ms] of Object.entries(times)) {
    game.frontend.children.winPresentation.settings[name] = ms;
  }
  await writeFile(path, JSON.stringify(game, null, 2));
}

/** The first three of the five reels, which hold both lines of `twoLines`. */
async function firstReels(picture: Buffer) {
  const { width, height } = await sharp(picture).metadata();
  return sharp(picture)
    .extract({
      left: 0,
      top: 0,
      width: Math.floor((width * 3) / 5) - 2,
      height,
    })
    .toBuffer();
}

/** How many pixels of a cell are not its ground: larger for a larger symbol. */
async function sizeOf(picture: Buffer, reel: number, row: number) {
  const { data, info } = await sharp(picture)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = Math.floor(info.width / 5);
  const height = Math.floor(info.height / 3);
  const at = (x: number, y: number) => (y * info.width + x) * info.channels;
  // A little inside the cell, away from the line between rows, at any size of the page.
  const across = Math.round(width * 0.04);
  const down = Math.round(height * 0.06);
  const ground = at(reel * width + across, row * height + down);
  let size = 0;
  for (let y = row * height + down; y < (row + 1) * height - down; y++) {
    for (let x = reel * width + across; x < (reel + 1) * width - across; x++) {
      const differs = [0, 1, 2].some(
        (c) => Math.abs(data[at(x, y) + c]! - data[ground + c]!) > 24,
      );
      if (differs) size++;
    }
  }
  return size;
}

/** The cells of the two lines of `twoLines`. */
const won = [0, 2].flatMap((row) => [0, 1, 2].map((reel) => [reel, row]));

/** That all winners are enlarged and a symbol that lost has half its brightness. */
async function expectHeld(picture: Buffer, rest: Buffer, label: string) {
  const [now, full] = await Promise.all(
    [picture, rest].map((one) => middleOf(one, 3, 1)),
  );
  expect(now![0]! / full![0]!, `${label}: the losers`).toBeCloseTo(0.5, 1);
  for (const [reel, row] of won) {
    expect(
      await sizeOf(picture, reel!, row!),
      `${label}: the winner at ${String(reel)},${String(row)}`,
    ).toBeGreaterThan((await sizeOf(rest, reel!, row!)) * 1.08);
  }
}

// A test for each interruption, so that none of them runs near its time limit in CI.
for (const interruption of interruptions) {
  const { name, act, restarts, back, loads, over = 3000, ends } = interruption;
  test(`${name} ends in the held win or at rest`, async ({ page }) => {
    const folder = await winGame(temp, true, true);
    await stillScene(folder);
    await setTimes(folder, {
      "highlight.togetherMs": togetherMs,
      // The game knows the time of each line by this name.
      timeForEachWin: lineMs,
    });
    await page.setViewportSize({ width: 640, height: 360 });
    await countReads(page);
    await page.clock.install();
    await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const listener = "input.running.listen(";
      expect(source).toContain(listener);
      // The steps of `twoLines`: its marks, its first award and its end.
      await route.fulfill({
        response,
        body: source.replace(
          listener,
          'window.__dimJump = (kind) => { engine.jumpTo({ "award-applied": 9, "round-completed": 11 }[kind]); engine.walkOn(); }; ' +
            listener,
        ),
      });
    });
    // More than one round a case, as a press may start one: a spin with none left is refused.
    const rounds = 2 * moments.length;
    const dev = await openGame(
      page,
      folder,
      Array.from({ length: rounds }, () => "two-lines").join(","),
    );
    try {
      await holdTime(page);
      await drawLess(page);
      let clip = await reelsOf(page);
      const picture = () => page.screenshot({ clip });
      await startRound(page);
      await page.clock.runFor(9000);
      const rest = await picture();
      const reelsLandscape = clip;
      let restPortrait = rest;
      let reelsPortrait = clip;
      if (back) {
        await portrait(page);
        await page.clock.runFor(100);
        reelsPortrait = clip = await reelsOf(page);
        restPortrait = await picture();
        await landscape(page);
        await page.clock.runFor(100);
        clip = reelsLandscape;
      }
      const loaded = await reads(page);
      expect(loaded, "pictures read while loading").toBeGreaterThan(0);
      for (const [i, [moment, at, then]] of moments.entries()) {
        const label = `${name} while the win is ${moment}`;
        await startRound(page);
        await page.clock.runFor(at);
        // Without a win on the reels, the case would say nothing.
        expect(await changed(rest, await picture()), label).toBeGreaterThan(0);
        await act(page, moment);
        const restarted = moment === restarts;
        await page.clock.runFor(restarted ? standing : then);
        const look = async (still: Buffer, where: string) => {
          const after = await picture();
          if (ends[i] === "held") await expectHeld(after, still, where);
          else expect(await changed(still, after), where).toBe(0);
        };
        if (back) {
          clip = reelsPortrait;
          await look(restPortrait, `${label}, in portrait`);
          await back(page);
          clip = reelsLandscape;
        }
        // A new round's other reels may still move: nothing of the old win is on these.
        if (restarted) {
          const [before, after] = await Promise.all(
            [rest, await picture()].map(firstReels),
          );
          expect(await changed(before!, after!), label).toBe(0);
        } else await look(rest, label);
        if (!loads) {
          expect(await reads(page), `${label}: pictures read`).toBe(loaded);
        }
        await page.clock.runFor(over);
        expect(await changed(rest, await picture()), `${label}, over`).toBe(0);
      }
    } finally {
      await dev.close();
    }
  });
}
