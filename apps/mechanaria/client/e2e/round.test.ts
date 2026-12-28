import { readFileSync } from "node:fs";
import { expect, test as base, type Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import { compare } from "./pictures.ts";
import { createServer } from "./server.ts";
import { holdTime } from "./time.ts";

declare global {
  interface Window {
    game: { readonly model: { read(field: string): unknown } };
    /** Every text that was drawn, in order. */
    written: string[];
  }
}

const test = base.extend<{ server: ReturnType<typeof createServer> }>({
  // Playwright wants the first one to be taken apart.
  // eslint-disable-next-line no-empty-pattern
  server: async ({}, use) => {
    const server = createServer();
    await use(server);
    await server.end();
  },
});
// One after the other, because they share the port of the server.
test.describe.configure({ mode: "default" });
// A small picture is drawn quickly.
test.use({ viewport: { width: 800, height: 450 } });

const words = {
  away: "The server does not answer. Trying again.",
  open: "Your round is not finished yet. One moment.",
  tooLow: "Your balance is too low for this bet.",
  voided: "The round did not count. You have your bet back.",
};
const inEuros = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "EUR",
});

/** What a test does with a page that has the game. */
function playOn(page: Page) {
  const expose = async () => {
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    // The same module as the page's own, so the same game.
    await page.addScriptTag({
      type: "module",
      content: 'import { game } from "/src/index.ts"; window.game = game;',
    });
    await page.waitForFunction(() => "game" in window);
  };
  const press = (x: number, y: number) =>
    page.locator("canvas").click({ position: { x: x / 2, y: y / 2 } });
  return {
    async open() {
      await page.addInitScript(() => {
        window.written = [];
        for (const { prototype } of [
          CanvasRenderingContext2D,
          OffscreenCanvasRenderingContext2D,
        ]) {
          const write = Reflect.get(prototype, "fillText") as () => void;
          Reflect.set(
            prototype,
            "fillText",
            function (this: unknown, ...given: [string]) {
              window.written.push(given[0]);
              Reflect.apply(write, this, given);
            },
          );
        }
      });
      await page.goto("/");
      await expose();
    },
    async reload() {
      await page.reload();
      await expose();
    },
    spin: () => press(1330, 758),
    moreBet: () => press(791, 770),
    lessBet: () => press(459, 770),
    status: page.getByRole("status"),
    /** Resolves when the lifecycle is this. Only for one that stays. */
    is: (lifecycle: string) =>
      page.waitForFunction(
        (lifecycle) => window.game.model.read("lifecycle") === lifecycle,
        lifecycle,
      ),
    read: (field: string) =>
      page.evaluate((field) => window.game.model.read(field), field),
    /** Whether the player is shown an amount. */
    hasWritten: (amount: string) =>
      page.evaluate(
        (text) => window.written.includes(text),
        inEuros.format(Number(amount) / 100),
      ),
    picture: () => page.locator("canvas").screenshot(),
  };
}
type Player = ReturnType<typeof playOn>;

/** Waits for the end of a round, which has to be as the server's journal has it. */
async function agree(
  { read, hasWritten }: Player,
  server: ReturnType<typeof createServer>,
  rounds: number,
) {
  await expect.poll(() => server.closed().length).toBe(rounds);
  const { as, bet, total, balance } = server.closed().at(-1) ?? {};
  const win = String((Number(total) * Number(bet)) / 1_000_000);
  await expect
    .poll(async () => ({
      lifecycle: await read("lifecycle"),
      balance: await read("shown.balance"),
      settled: await read("settled.balance"),
      win: await read("shown.win"),
    }))
    .toEqual({ lifecycle: "idle", balance, settled: balance, win });
  if (as === "settled") expect(await read("shown.bet")).toBe(bet);
  expect(await hasWritten(balance ?? "")).toBe(true);
  if (win !== "0") expect(await hasWritten(win)).toBe(true);
}

test("Pocket Lines plays at its upright button positions, even when the backdrop is cropped", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss,win" });
  const scene = BuiltScene.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../../libs/shared/scene/fixtures/pocket-table.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  const portrait = structuredClone(scene.layouts.landscape);
  portrait.size.height = 1800;
  portrait.safeArea.height = 1200;
  portrait.placements["table"]!.scaleY = 2;
  portrait.placements["spin-button"]!.position.x = 230;
  portrait.placements["bet-plus"]!.position.x = 1070;
  scene.layouts.portrait = portrait;
  // Replace only the scene document delivered to the real game.
  await page.route("**/fixtures/pocket-table.json*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify(scene)};`,
    }),
  );
  const player = playOn(page);
  let rounds = 0;
  for (const height of [450, 401]) {
    await page.setViewportSize({ width: 400, height });
    if (rounds === 0) await player.open();
    else await player.reload();
    await player.is("idle");

    // At one quarter scale, the inset and the HUD put the buttons at
    // (77.5, 189.5) and (287.5, 192.5). The cropped canvas loses only the bottom.
    const bet = await player.read("chosen.bet");
    await page.mouse.click(332.5, 189.5);
    await page.mouse.click(197.75, 192.5);
    expect(await player.read("chosen.bet")).toEqual(bet);
    await page.mouse.click(287.5, 192.5);
    await expect.poll(() => player.read("chosen.bet")).not.toEqual(bet);
    expect(server.opened()).toBe(rounds);
    await page.mouse.click(77.5, 189.5);
    rounds++;
    await agree(player, server, rounds);
  }
});

test("a loss, a win and a void round each end with the journal's money", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss,win" });
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  expect(await player.read("shown.balance")).toBe("100000");
  expect(await player.hasWritten("100000")).toBe(true);
  expect(await player.hasWritten("100")).toBe(true);
  await expect(player.status).toBeEmpty();

  await player.spin();
  await agree(player, server, 1);
  expect(server.closed().at(-1)).toMatchObject({
    total: "0",
    balance: "99900",
  });
  await player.moreBet();
  await page.keyboard.press("Space");
  await agree(player, server, 2);
  expect(server.closed().at(-1)).toMatchObject({ bet: "200", as: "settled" });
  expect(await player.read("shown.win")).not.toBe("0");
  await expect(player.status).toBeEmpty();

  await player.spin();
  await agree(player, server, 3);
  expect(server.closed().at(-1)).toMatchObject({ as: "voided" });
  await expect(player.status).toHaveText(words.voided);
});

test("a press during a round shows its end, and no time passes", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "win" });
  await page.clock.install();
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await holdTime(page);
  await player.spin();
  await player.is("presenting");
  expect(await player.read("shown.balance")).toBe("99900");
  await player.spin();
  await agree(player, server, 1);
  const end = await player.picture();
  await page.clock.runFor(10_000);
  await agree(player, server, 1);
  expect(
    (await compare(page, await player.picture(), end, nothing)).largest,
  ).toBe(0);
});
const nothing = { x: 0, y: 0, width: 0, height: 0 };

test("a page that is loaded again during a round shows its end, with its bet", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "win,win" });
  await page.clock.install();
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await player.moreBet();
  await holdTime(page);

  // While the reels spin.
  await player.spin();
  await player.is("presenting");
  await player.reload();
  await agree(player, server, 1);
  expect(await player.read("chosen.bet")).toBe("200");
  await expect(player.status).toBeEmpty();

  // While the win is counted.
  await player.spin();
  await player.is("presenting");
  while ((await player.read("shown.win")) === "0") {
    await page.clock.runFor(200);
  }
  expect(await player.read("lifecycle")).toBe("presenting");
  await player.reload();
  await agree(player, server, 2);
  const end = await player.picture();

  // Between rounds.
  await player.reload();
  await agree(player, server, 2);
  const now = await player.picture();
  expect((await compare(page, now, end, nothing)).largest).toBe(0);
  expect(server.opened()).toBe(2);
});

test("a round that is open when the page is loaded again is waited for, over a restart", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "win", "pause-after": "debited" });
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await player.spin();
  await server.says("Paused after");
  await player.reload();
  await player.is("waiting");
  await expect(player.status).toHaveText(words.open);
  await server.kill();
  await expect(player.status).toHaveText(words.away);
  await server.start({ rounds: "win" });
  await agree(player, server, 1);
  await expect(player.status).toBeEmpty();
  expect(await player.read("shown.win")).not.toBe("0");
});

test("a server that stops in the middle of a spin plays it once it is back", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "win", "pause-after": "picked" });
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await player.spin();
  await server.says("Paused after");
  await server.kill();
  await expect(player.status).toHaveText(words.away);
  await server.start({ rounds: "loss" });
  await agree(player, server, 1);
  await expect(player.status).toBeEmpty();
  // What was picked before the stop, and nothing else.
  expect(server.closed()).toMatchObject([{ balance: "100200", bet: "100" }]);
});

test("a spin that never reached the server is sent again, or dropped when the page is loaded again", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss,loss" });
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await page.route("**/api/spin", (route) => route.abort());
  await player.spin();
  await expect(player.status).toHaveText(words.away);
  expect(server.opened()).toBe(0);
  await page.unroute("**/api/spin");
  await agree(player, server, 1);
  await expect(player.status).toBeEmpty();

  await page.route("**/api/spin", (route) => route.abort());
  await player.spin();
  await expect(player.status).toHaveText(words.away);
  await player.reload();
  await player.is("idle");
  expect(await player.read("shown.balance")).toBe("99900");
  expect(server.opened()).toBe(1);
  await page.unroute("**/api/spin");
  await player.spin();
  await agree(player, server, 2);
});

test("an answer that is lost is asked for again, and the round is not played twice", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "win,loss" });
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  const lost: string[] = [];
  await page.route(
    "**/api/spin",
    async (route) => {
      const response = await route.fetch();
      lost.push(((await response.json()) as { outcome: string }).outcome);
      await route.abort();
    },
    { times: 1 },
  );
  await player.spin();
  await agree(player, server, 1);
  expect(lost).toEqual(["settled"]);
  expect(server.opened()).toBe(1);
  expect(await player.read("shown.win")).not.toBe("0");
});

test("a bet that the balance does not cover is refused, until a lower one is chosen", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss,loss", balance: "300" });
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await player.spin();
  await agree(player, server, 1);
  const grid = await player.read("shown.grid");
  await player.moreBet();
  await player.moreBet();
  await player.spin();
  await agree(player, server, 2);
  expect(server.closed().at(-1)).toMatchObject({
    as: "refused",
    bet: "500",
    balance: "200",
  });
  await expect(player.status).toHaveText(words.tooLow);
  expect(await player.read("shown.grid")).toEqual(grid);
  await player.lessBet();
  await expect(player.status).toBeEmpty();
  await player.spin();
  await agree(player, server, 3);
  expect(await player.read("shown.balance")).toBe("0");
});

test("a server that does not know the session gets a new one, without a word", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "loss" });
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await player.spin();
  await agree(player, server, 1);
  await server.kill();
  server.forget();
  await server.start({ rounds: "loss" });
  await player.spin();
  await expect.poll(() => player.read("shown.balance")).toBe("100000");
  await player.is("idle");
  await expect(player.status).toBeEmpty();
  expect(server.opened()).toBe(0);
  await player.spin();
  await agree(player, server, 1);
});

test("two copies of a tab wait for each other's round, and neither is locked", async ({
  page,
  server,
}) => {
  await server.start({ rounds: "win", "pause-after": "debited" });
  const one = playOn(page);
  await one.open();
  await one.is("idle");
  // A tab that a page opens gets a copy of its storage, as a duplicated one does.
  const [copy] = await Promise.all([
    page.waitForEvent("popup"),
    page.evaluate(() => void window.open("about:blank")),
  ]);
  const other = playOn(copy);
  await other.open();
  await other.is("idle");
  await one.spin();
  await server.says("Paused after");
  await other.spin();
  await other.is("waiting");
  await server.kill();
  await server.start({ rounds: "loss,loss" });
  await agree(other, server, 2);
  await expect(other.status).toBeEmpty();
  await one.is("idle");
  await expect(one.status).toBeEmpty();
  await one.spin();
  await agree(one, server, 3);
});

test("real picks add up over many spins", async ({ page, server }) => {
  await server.start({ seed: "14" });
  await page.clock.install();
  const player = playOn(page);
  await player.open();
  await player.is("idle");
  await holdTime(page);
  for (let spin = 1; spin <= 12; spin += 1) {
    await player.spin();
    await player.is("presenting");
    // Some are walked to their end, and the others are skipped.
    if (spin % 4 === 0) await page.clock.runFor(20_000);
    else await player.spin();
    await agree(player, server, spin);
  }
  const balance = server
    .closed()
    .reduce(
      (sum, { bet, total }) =>
        sum - Number(bet) + (Number(total) * Number(bet)) / 1_000_000,
      100_000,
    );
  expect(await player.read("shown.balance")).toBe(String(balance));
});
