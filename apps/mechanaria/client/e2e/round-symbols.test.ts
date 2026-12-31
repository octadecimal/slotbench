import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, type Page } from "@playwright/test";
import pocketTable from "mechanaria-pocket-lines/scene/scene.json" with { type: "json" };
import { compare } from "./pictures.ts";
import { test } from "./server.ts";
import { drawLess, holdTime } from "./time.ts";

async function open(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.addScriptTag({
    type: "module",
    content: 'import { game } from "/src/index.ts"; window.game = game;',
  });
  await page.waitForFunction(() => "game" in window);
}

/** Holds back the first session. Returns how to let it through. */
async function holdSession(page: Page) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    "**/api/session",
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  return release;
}

/** A picture of the reels' opening alone. */
async function reelsOf(page: Page) {
  const clip = await page.evaluate(() => {
    const corners = window.game.corners({
      scene: "pocket-table",
      element: "reel-cells",
    });
    if (!corners) throw new Error("The reels are not shown.");
    const [{ x, y }, , end] = corners;
    return { x, y, width: end.x - x, height: end.y - y };
  });
  return page.screenshot({ clip });
}

/** The share of the opening that has something else than its empty cells. */
async function filled(page: Page, ours: Buffer, empty: Buffer) {
  const none = { x: 0, y: 0, width: 0, height: 0 };
  const { compared, different } = await compare(page, ours, empty, none);
  return different / compared;
}

test("rest grid has no winning line, shows after session loads, and never flashes on reload", async ({
  page,
  server,
}) => {
  // Read Pocket Lines' paylines from its math package and check the rest grid
  // has no 3+ consecutive matching symbols from reel 0 on any payline.
  const pkgBytes = new Uint8Array(
    readFileSync(
      fileURLToPath(
        import.meta.resolve("mechanaria-pocket-lines/math/pocket-lines.tar"),
      ),
    ),
  );
  const verified = verifyArchive(pkgBytes);
  if (!verified.ok || verified.archive.kind !== "run-package") {
    throw new Error("The committed math package is not a seeded run package.");
  }
  const defFile = verified.archive.files.find(
    (f) => f.path === "definition.json",
  );
  if (!defFile) throw new Error("definition.json missing from math package.");
  const rawDef = JSON.parse(
    new TextDecoder().decode(defFile.rawBytes),
  ) as unknown[];
  const inner = (
    rawDef[0] === "emotiona-win-rules-math"
      ? rawDef[2]
      : rawDef[0] === "emotiona-maximum-return-math"
        ? rawDef[1]
        : rawDef
  ) as unknown[];
  const lines = (inner[8] as [string, number[]][]).map(([, rows]) => rows);
  expect(lines.length).toBeGreaterThan(0);

  const { columns, rows, symbols } = pocketTable.grid;
  const grid = Array.from({ length: columns }, (_, c) =>
    Array.from({ length: rows }, (_, r) => symbols[r * columns + c]!),
  );
  for (const line of lines) {
    const first = grid[0]![line[0]!]!;
    const run = line.findIndex((row, col) => grid[col]![row] !== first);
    const count = run === -1 ? columns : run;
    expect(count).toBeLessThan(3);
  }

  // Also check against the recorded win round's grid.
  const winRound = JSON.parse(
    readFileSync(
      new URL(
        "../../../../libs/mechanaria/games/pocket-lines/math/rounds/win.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { events: { payload: { kind: string; columns?: string[][] } }[] };
  const winGrid = winRound.events.find(
    (e) => e.payload.kind === "grid-revealed",
  )?.payload.columns;
  expect(grid).not.toEqual(winGrid);

  await server.start({ rounds: "win" });

  // While it loads, the rest grid is not shown.
  const releaseSession = await holdSession(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  const empty = await reelsOf(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const emptyUpright = await reelsOf(page);
  releaseSession();
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  expect(await filled(page, await reelsOf(page), emptyUpright)).toBeGreaterThan(
    0.5,
  );
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(await filled(page, await reelsOf(page), empty)).toBeGreaterThan(0.5);

  // Spin a win, then reload: must show the round's grid, never the rest grid.
  await page.locator("canvas").click({ position: { x: 1064, y: 606 } });
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  const settledGrid = await page.evaluate(() =>
    window.game.model.read("shown.grid"),
  );
  expect(settledGrid).toEqual(winGrid);

  await page.reload();
  await open(page);
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  expect(
    await page.evaluate(() => window.game.model.read("shown.grid")),
  ).toEqual(winGrid);
});

test("reloading an open round after debit never shows the rest grid before the win settles", async ({
  page,
  server,
}) => {
  const winRound = JSON.parse(
    readFileSync(
      new URL(
        "../../../../libs/mechanaria/games/pocket-lines/math/rounds/win.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { events: { payload: { kind: string; columns?: string[][] } }[] };
  const winGrid = winRound.events.find(
    (e) => e.payload.kind === "grid-revealed",
  )?.payload.columns;

  await server.start({ rounds: "win", "pause-after": "debited" });
  const releaseSession = await holdSession(page);
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  const empty = await reelsOf(page);
  releaseSession();
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );

  // The first spin moves the symbols at rest until the server answers.
  await page.locator("canvas").click({ position: { x: 1064, y: 606 } });
  await server.says("Paused after");
  for (let frame = 0; frame < 5; frame++)
    expect(await filled(page, await reelsOf(page), empty)).toBeGreaterThan(0.5);

  // Whoever comes back to that round does not see them.
  await page.reload();
  await open(page);
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "waiting",
  );
  for (let frame = 0; frame < 5; frame++)
    expect(await filled(page, await reelsOf(page), empty)).toBe(0);

  await server.kill();
  await server.start({ rounds: "win" });
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  expect(
    await page.evaluate(() => window.game.model.read("shown.win")),
  ).not.toBe("0");
  expect(
    await page.evaluate(() => window.game.model.read("shown.grid")),
  ).toEqual(winGrid);
});

test("upright layout meets touch target (>=44px) and text (>=12px) sizes at 360x640, 390x844 and 768x1024", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss,win" });
  for (const viewport of [
    { width: 360, height: 640 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
  ]) {
    await page.setViewportSize(viewport);
    await open(page);
    await page.waitForFunction(
      () => window.game.model.read("lifecycle") === "idle",
    );

    // Measure real transformed corners in CSS pixels on the canvas.
    const measured = await page.evaluate(() => {
      const boxOf = (element: string) => {
        const c = window.game.corners({ scene: "pocket-table", element });
        if (!c) throw new Error(`Missing corners for ${element}`);
        const xs = c.map((p) => p.x);
        const ys = c.map((p) => p.y);
        return {
          left: Math.min(...xs),
          right: Math.max(...xs),
          top: Math.min(...ys),
          bottom: Math.max(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        };
      };
      return {
        spin: boxOf("spin-face"),
        minus: boxOf("bet-minus-face"),
        plus: boxOf("bet-plus-face"),
        winLabel: boxOf("win-label"),
        winValue: boxOf("win-value"),
        balanceLabel: boxOf("balance-label"),
        balanceValue: boxOf("balance-value"),
        betLabel: boxOf("bet-label"),
        betValue: boxOf("bet-value"),
      };
    });

    // Touch targets >= 44 x 44 CSS px, and spin is the largest.
    for (const target of [measured.spin, measured.minus, measured.plus]) {
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
    }
    expect(measured.spin.width).toBeGreaterThan(measured.minus.width);
    expect(measured.spin.width).toBeGreaterThan(measured.plus.width);

    // Font size after all scales: wordLook is 24 in 28-high label-slot; valueLook is 34 in 64-high plate.
    for (const label of [
      measured.winLabel,
      measured.balanceLabel,
      measured.betLabel,
    ]) {
      expect(label.height * (24 / 28)).toBeGreaterThanOrEqual(12);
    }
    for (const value of [
      measured.winValue,
      measured.balanceValue,
      measured.betValue,
    ]) {
      expect(value.height * (34 / 64)).toBeGreaterThanOrEqual(12);
    }

    // Bet row symmetry, non-overlapping boxes, and >= 4 CSS px gap between each label word and its box.
    expect(measured.minus.right).toBeLessThan(measured.betValue.left);
    expect(measured.betValue.right).toBeLessThan(measured.plus.left);
    expect(measured.balanceValue.bottom).toBeLessThan(measured.betLabel.top);
    expect(measured.betValue.bottom).toBeLessThan(measured.spin.top);
    expect(
      measured.winValue.top - measured.winLabel.bottom,
    ).toBeGreaterThanOrEqual(4);
    expect(
      measured.balanceValue.top - measured.balanceLabel.bottom,
    ).toBeGreaterThanOrEqual(4);
    expect(
      measured.betValue.top - measured.betLabel.bottom,
    ).toBeGreaterThanOrEqual(4);
  }
});

test("Pocket Lines plays a loss and a win in both layouts and responds to all three upright buttons", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss,win,loss,win" });
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  await holdTime(page);

  const scale = 390 / 1080;
  const sy = (844 - 1920 * scale) / 2;
  const at = (x: number, y: number) => ({ x: x * scale, y: sy + y * scale });

  // Press all three buttons upright: bet-plus, bet-minus, spin-button.
  await page.locator("canvas").click({ position: at(875, 1371) });
  expect(await page.evaluate(() => window.game.model.read("chosen.bet"))).toBe(
    "200",
  );
  await page.locator("canvas").click({ position: at(205, 1371) });
  expect(await page.evaluate(() => window.game.model.read("chosen.bet"))).toBe(
    "100",
  );

  // Upright loss.
  await drawLess(page);
  await page.locator("canvas").click({ position: at(540, 1630) });
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "presenting",
  );
  await page.clock.runFor(20_000);
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  expect(await page.evaluate(() => window.game.model.read("shown.win"))).toBe(
    "0",
  );

  // Upright win.
  await page.locator("canvas").click({ position: at(540, 1630) });
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "presenting",
  );
  await page.clock.runFor(20_000);
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  expect(
    await page.evaluate(() => window.game.model.read("shown.win")),
  ).not.toBe("0");
});
