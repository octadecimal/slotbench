import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer as vite, type ViteDevServer } from "vite";
import { copyGame, shortStops, withSharedInterface } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";
import { drawLess, holdTime } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let temp: string;
let serverPort: string;
let folder: string;
let dev: ViteDevServer;
let server: ReturnType<typeof createServer>;

test.describe.configure({ mode: "default" });
// Small, so that drawing without a graphics card stays quick.
test.use({ viewport: { width: 640, height: 360 } });

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  temp = await mkdtemp(
    join(tmpdir(), `mechanaria-controls-w${info.workerIndex}-`),
  );
  folder = await copyGame(temp, "opening-six");
  await shortStops(folder);
  await withSharedInterface(folder);
  serverPort = String(await freePort());
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    dev = await vite({
      configFile,
      clearScreen: false,
      logLevel: "silent",
      cacheDir: join(temp, "vite"),
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
  } finally {
    delete process.env.MECHANARIA_GAME;
    delete process.env.MECHANARIA_SERVER_PORT;
  }
});

test.afterEach(async () => {
  await server.end();
});

test.afterAll(async () => {
  await dev.close();
  await rm(temp, { recursive: true, force: true });
});

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const spin = (page: Page) => page.locator(".sb-play");
const auto = (page: Page) => page.locator(".sb-auto");
const win = (page: Page) => page.locator(".sb-result strong");
const balance = (page: Page) => page.locator(".sb-funds strong");
const said = (page: Page) => page.locator('.sb-overlay [role="status"]');

interface Options {
  /** The recorded rounds that the server plays, in turn. */
  readonly rounds?: string;
  /** Time passes on the page only when the test says so. */
  readonly held?: boolean;
}

/** The page of the game, ready, with a count of the spins that it asks for. */
async function open(page: Page, { rounds = "loss", held }: Options = {}) {
  server = createServer(serverPort);
  // The server plays each listed round once.
  await server.start({ game: folder, rounds: Array(30).fill(rounds).join() });
  // One entry for each round that is asked for. An ask again for the same round adds none.
  const asked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname !== "/api/spin") return;
    const body = request.postData() ?? "";
    if (!asked.includes(body)) asked.push(body);
  });
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  if (held) await page.clock.install();
  await page.goto(dev.resolvedUrls!.local[0]!);
  await expect(spin(page)).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator(".sl")).toHaveCount(0);
  if (held) {
    await holdTime(page);
    await drawLess(page);
  }
  return { asked, problems };
}

async function startAuto(
  page: Page,
  rounds = "Unlimited",
  limit = "Unlimited",
) {
  await auto(page).click();
  await page.getByLabel("Rounds").selectOption({ label: rounds });
  await page.getByLabel("Net loss limit").selectOption({ label: limit });
  await button(page, "Start auto play").click();
}

/** Lets held time pass until the page has asked for so many spins and shows no round. */
async function playUntil(page: Page, asked: string[], count: number) {
  await expect(async () => {
    await page.clock.runFor(500);
    expect(asked.length).toBeGreaterThanOrEqual(count);
  }).toPass({ intervals: [1] });
}

/** Lets time pass for longer than Auto waits, and says that nothing more was asked. */
async function asksNoMore(page: Page, asked: string[]) {
  const count = asked.length;
  await page.waitForTimeout(3_000);
  expect(asked.length).toBe(count);
  await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
}

test("lies over a game without buttons of its own, and spins", async ({
  page,
}) => {
  const { asked, problems } = await open(page);
  await expect(balance(page)).toHaveText("1,000.00");
  await expect(win(page)).toHaveText("0.00");
  await expect(page.locator(".sb-credit")).toHaveCount(1);
  await expect(page.locator("#ds-info-btn, #ds-fs")).toHaveCount(0);

  await spin(page).click();
  await expect(balance(page)).toHaveText("999.00");
  await expect(said(page)).toHaveText("Win 0.00. Balance 999.00 demo credits.");
  expect(asked).toHaveLength(1);
  expect(problems).toEqual([]);
});

test("pays once for a press, and only on release", async ({ page }) => {
  const { asked } = await open(page);
  const box = (await spin(page).boundingBox())!;
  const middle = [box.x + box.width / 2, box.y + box.height / 2] as const;

  // Dragged off, nothing is paid.
  await page.mouse.move(...middle);
  await page.mouse.down();
  await page.mouse.move(10, 300);
  await page.mouse.up();
  // A second button of the pointer pays nothing.
  await spin(page).click({ button: "right" });
  // A held Space with Shift pays nothing.
  await page.keyboard.press("Shift+Space");
  // Space on the menu button opens the menu, and in the menu pays nothing.
  await button(page, "Game menu").focus();
  await page.keyboard.press("Space");
  await expect(page.locator("dialog")).toBeVisible();
  await page.keyboard.press("Space");
  await page.keyboard.press("Escape");
  expect(asked).toHaveLength(0);

  // A held key pays on release, once, also with Spin in focus.
  await spin(page).focus();
  await page.keyboard.down("Space");
  await page.keyboard.down("Space");
  await page.waitForTimeout(300);
  expect(asked).toHaveLength(0);
  await page.keyboard.up("Space");
  await expect(balance(page)).toHaveText("999.00");
  await expect(spin(page)).toHaveAttribute("aria-label", "Spin");
  expect(asked).toHaveLength(1);

  await page.keyboard.press("Enter");
  await expect(balance(page)).toHaveText("998.00");
  expect(asked).toHaveLength(2);
});

test("changes the bet, and the next round pays it", async ({ page }) => {
  const { asked } = await open(page);
  await page.locator(".sb-bet").click();
  await page.locator("dialog").getByRole("button", { name: "2.00" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sb-bet strong")).toHaveText("2.00");
  await spin(page).click();
  await expect(balance(page)).toHaveText("998.00");
  expect(asked).toHaveLength(1);
});

test("offers unlimited rounds and loss first, each time", async ({ page }) => {
  await open(page);
  const rounds = page.getByLabel("Rounds");
  const limit = page.getByLabel("Net loss limit");
  const rule = page.locator("dialog p").last();
  await auto(page).click();
  await expect(rounds).toHaveValue("unlimited");
  await expect(limit).toHaveValue("unlimited");
  await expect(rule).toHaveText(
    "No net loss limit. Auto stops if you can’t cover the next bet.",
  );
  await limit.selectOption({ label: "3.00" });
  await expect(rule).toHaveText(
    "Stops before the next bet could take you past the limit.",
  );
  await rounds.selectOption({ label: "3" });
  await button(page, "Start auto play").click();
  await expect(auto(page)).toHaveAttribute(
    "aria-label",
    /^End auto, \d rounds? left$/,
  );
  await auto(page).click();
  await expect(auto(page)).toBeEnabled({ timeout: 10_000 });
  await auto(page).click();
  await expect(rounds).toHaveValue("unlimited");
  await expect(limit).toHaveValue("unlimited");
});

test("goes on past twenty rounds without a limit, and shows no number", async ({
  page,
}) => {
  const { asked } = await open(page, { held: true });
  await startAuto(page);
  await expect(auto(page)).toHaveAttribute(
    "aria-label",
    "End auto, unlimited rounds",
  );
  await expect(auto(page)).toHaveText("End autoUnlimited");
  await playUntil(page, asked, 22);
  await expect(page.locator(".sb-page")).not.toContainText(/Infinity|NaN|left/);
  await expect(spin(page)).toHaveAttribute("aria-label", "Stop auto play");
});

for (const [rounds, limit, count, name] of [
  ["3", "Unlimited", 3, "the chosen number of rounds"],
  ["Unlimited", "2.00", 2, "the loss limit"],
  ["5", "3.00", 3, "the loss limit before the number"],
] as const) {
  test(`stops at ${name}`, async ({ page }) => {
    const { asked } = await open(page, { held: true });
    await startAuto(page, rounds, limit);
    await playUntil(page, asked, count);
    await page.clock.runFor(10_000);
    expect(asked).toHaveLength(count);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
  });
}

for (const [name, press] of [
  ["Spin", (page: Page) => spin(page).click()],
  ["the Auto button", (page: Page) => auto(page).click()],
  ["Space", (page: Page) => page.keyboard.press("Space")],
] as const) {
  test(`ends at once by ${name} while a win counts`, async ({ page }) => {
    const { asked } = await open(page, { rounds: "big-win" });
    await startAuto(page);
    await expect(win(page)).not.toHaveText("0.00", { timeout: 10_000 });
    await press(page);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
    // The win finishes.
    await expect(said(page)).toContainText("demo credits.", {
      timeout: 10_000,
    });
    await asksNoMore(page, asked);
    expect(asked).toHaveLength(1);
  });
}

test("ends while it waits for the server, and shows that round", async ({
  page,
}) => {
  const { asked } = await open(page);
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/spin", async (route) => {
    await answered;
    await route.continue();
  });
  await startAuto(page);
  await expect.poll(() => asked.length).toBe(1);
  await spin(page).click();
  await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
  answer();
  await expect(balance(page)).toHaveText("999.00");
  await asksNoMore(page, asked);
});

const ends: readonly (readonly [string, (page: Page) => Promise<unknown>])[] = [
  [
    "a hidden page",
    (page) =>
      page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }),
  ],
  [
    "lost graphics",
    (page) =>
      page.evaluate(() => {
        document
          .querySelector("canvas")!
          .dispatchEvent(new Event("webglcontextlost"));
      }),
  ],
  ["a lost connection", () => server.kill()],
  [
    "a refused round",
    (page) =>
      page.route("**/api/spin", (route) =>
        route.fulfill({ json: { outcome: "refused", balance: "99900" } }),
      ),
  ],
];
for (const [name, happen] of ends) {
  test(`ends on ${name}`, async ({ page }) => {
    const { asked } = await open(page);
    await startAuto(page);
    await expect(balance(page)).toHaveText("999.00");
    await happen(page);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false", {
      timeout: 10_000,
    });
    const count = asked.length;
    await page.waitForTimeout(3_000);
    expect(asked).toHaveLength(count);
  });
}

test("is off after a reload", async ({ page }) => {
  const { asked } = await open(page);
  await startAuto(page);
  await expect(balance(page)).toHaveText("999.00");
  await page.reload();
  await expect(spin(page)).toBeEnabled({ timeout: 30_000 });
  await asksNoMore(page, asked);
});

test("skips a win without paying for a next round", async ({ page }) => {
  const { asked } = await open(page, { rounds: "big-win" });
  await spin(page).click();
  await expect(win(page)).not.toHaveText("0.00", { timeout: 10_000 });
  await page.locator("canvas").click({ position: { x: 20, y: 300 } });
  await expect(spin(page)).toHaveAttribute("aria-label", "Spin");
  await page.waitForTimeout(1_000);
  expect(asked).toHaveLength(1);
});
