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

/** Loses the page's graphics and gives them back. */
const loseGraphics = async (page: Page) => {
  await page.evaluate(() => {
    const context = document.querySelector("canvas")?.getContext("webgl2");
    const loss = context?.getExtension("WEBGL_lose_context");
    if (!loss) throw new Error("The graphics cannot be lost.");
    loss.loseContext();
    Reflect.set(window, "__dimLoss", loss);
  });
  await page.clock.runFor(100);
  await page.evaluate(() => {
    const loss = Reflect.get(window, "__dimLoss") as WEBGL_lose_context;
    loss.restoreContext();
  });
};

/** Which of the two states the reels are to show when the interruption has passed. */
type Ends = "held" | "rest";

interface Interruption {
  readonly name: string;
  readonly act: (page: Page) => Promise<void>;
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
    act: (page) => page.keyboard.press("Space"),
    ends: ["rest", "rest", "rest"],
  },
  {
    name: "a rotation",
    act: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.clock.runFor(100);
      await page.setViewportSize({ width: 1280, height: 720 });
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
    act: async (page) => {
      const ready = session(page);
      await page.reload();
      await ready;
    },
    ends: ["rest", "rest", "rest"],
  },
  { name: "lost graphics", act: loseGraphics, ends: ["held", "held", "rest"] },
];

/** When a win of two lines comes on, stands and goes, in ms after the spin. */
const moments = [
  ["coming", 1100],
  ["holding", 2600],
  ["leaving", 4100],
] as const;

/** How many pixels of a cell are not its ground: larger for a larger symbol. */
async function sizeOf(picture: Buffer, reel: number, row: number) {
  const { data, info } = await sharp(picture)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = Math.floor(info.width / 5);
  const height = Math.floor(info.height / 3);
  const at = (x: number, y: number) => (y * info.width + x) * info.channels;
  // A little inside the corner, away from the line between rows.
  const ground = at(reel * width + 4, row * height + 6);
  let size = 0;
  for (let y = row * height + 6; y < (row + 1) * height - 6; y++) {
    for (let x = reel * width + 4; x < (reel + 1) * width - 4; x++) {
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

test("each interruption ends in the held win or at rest", async ({ page }) => {
  const folder = await winGame(temp, true, true);
  await stillScene(folder);
  await page.setViewportSize({ width: 1280, height: 720 });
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
  const rounds = 2 * interruptions.length * moments.length;
  const dev = await openGame(
    page,
    folder,
    Array.from({ length: rounds }, () => "two-lines").join(","),
  );
  try {
    await holdTime(page);
    await drawLess(page);
    const clip = await reelsOf(page);
    const picture = () => page.screenshot({ clip });
    await startRound(page);
    await page.clock.runFor(9000);
    const rest = await picture();
    for (const { name, act, ends } of interruptions) {
      for (const [i, [moment, at]] of moments.entries()) {
        const label = `${name} while the win is ${moment}`;
        await startRound(page);
        await page.clock.runFor(at);
        // Without a win on the reels, the case would say nothing.
        expect(await changed(rest, await picture()), label).toBeGreaterThan(0);
        await act(page);
        await page.clock.runFor(1000);
        const after = await picture();
        if (ends[i] === "held") await expectHeld(after, rest, label);
        else expect(await changed(rest, after), label).toBe(0);
        await page.clock.runFor(8000);
        expect(await changed(rest, await picture()), `${label}, over`).toBe(0);
      }
    }
  } finally {
    await dev.close();
  }
});
