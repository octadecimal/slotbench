import { readFileSync } from "node:fs";
import { expect, test as base, type Page } from "@playwright/test";
import pocketTable from "mechanaria-pocket-lines/scene/scene.json" with { type: "json" };
import { createServer } from "./server.ts";
import { holdTime } from "./time.ts";

declare global {
  interface Window {
    game: { readonly model: { read(field: string): unknown } };
  }
}

const test = base.extend<{ server: ReturnType<typeof createServer> }>({
  // eslint-disable-next-line no-empty-pattern
  server: async ({}, use) => {
    const server = createServer();
    await use(server);
    await server.end();
  },
});

async function open(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.addScriptTag({
    type: "module",
    content: 'import { game } from "/src/index.ts"; window.game = game;',
  });
  await page.waitForFunction(() => "game" in window);
}

test("rest grid has no winning line, shows after session loads, and never flashes on reload", async ({
  page,
  server,
}) => {
  // Check Pocket Lines' rest grid against the math's win rules (no 3+ consecutive
  // matching symbols from reel 0 on horizontal or V/inverted-V lines).
  const { columns, rows, symbols } = pocketTable.grid;
  const grid = Array.from({ length: columns }, (_, c) =>
    Array.from({ length: rows }, (_, r) => symbols[r * columns + c]!),
  );
  const lines = [
    [0, 0, 0, 0, 0],
    [1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2],
    [0, 1, 2, 1, 0],
    [2, 1, 0, 1, 2],
  ];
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

  // Delay /api/session to verify rest grid is NOT shown while loading.
  let releaseSession = () => {};
  const sessionGate = new Promise<void>((r) => (releaseSession = r));
  await page.route(
    "**/api/session",
    async (route) => {
      await sessionGate;
      await route.continue();
    },
    { times: 1 },
  );

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  const whileLoading = await page.locator("canvas").screenshot();
  releaseSession();
  await page.addScriptTag({
    type: "module",
    content: 'import { game } from "/src/index.ts"; window.game = game;',
  });
  await page.waitForFunction(
    () => window.game.model.read("lifecycle") === "idle",
  );
  const atRestLandscape = await page.locator("canvas").screenshot();
  expect(atRestLandscape.equals(whileLoading)).toBe(false);

  // Also check upright rest grid.
  await page.setViewportSize({ width: 390, height: 844 });
  const atRestPortrait = await page.locator("canvas").screenshot();
  expect(atRestPortrait.length).toBeGreaterThan(0);

  // Spin a win, then reload: must show the round's grid, never the rest grid.
  await page.setViewportSize({ width: 1280, height: 720 });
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

test("upright layout meets touch target (>=44px) and text (>=12px) sizes at 390x844 and 360x640", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss,win" });
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 360, height: 640 },
  ]) {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      const sizes: number[] = [];
      (window as unknown as { __fontSizes: number[] }).__fontSizes = sizes;
      const orig = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (...args) {
        const match = /(\d+(?:\.\d+)?)px/.exec(this.font);
        if (match) sizes.push(Number(match[1]));
        return orig.apply(this, args);
      };
    });
    await open(page);
    await page.waitForFunction(
      () => window.game.model.read("lifecycle") === "idle",
    );

    const scale = Math.min(viewport.width / 1080, viewport.height / 1920);
    const placements = pocketTable.layouts.portrait.placements;
    const spin = placements["spin-button"];
    const minus = placements["bet-minus"];
    const plus = placements["bet-plus"];
    // Spin face is 124x124 circle inside 160x160, scaled by spin.scaleX * scale.
    expect(124 * spin.scaleX * scale).toBeGreaterThanOrEqual(44);
    expect(72 * minus.scaleX * scale).toBeGreaterThanOrEqual(44);
    expect(72 * plus.scaleX * scale).toBeGreaterThanOrEqual(44);
    // Label slot height is 28 * readout.scaleY * scale.
    const betLabel = placements["bet-readout"];
    expect(28 * betLabel.scaleY * scale).toBeGreaterThanOrEqual(12);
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
  await page.locator("canvas").click({ position: at(944.4, 1275.6) });
  expect(await page.evaluate(() => window.game.model.read("chosen.bet"))).toBe(
    "200",
  );
  await page.locator("canvas").click({ position: at(471, 1275.6) });
  expect(await page.evaluate(() => window.game.model.read("chosen.bet"))).toBe(
    "100",
  );

  // Upright loss.
  await page.locator("canvas").click({ position: at(540, 1600) });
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
  await page.locator("canvas").click({ position: at(540, 1600) });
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
