import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page, type Request } from "@playwright/test";
import {
  createServer as vite,
  preview,
  type PreviewServer,
  type ViteDevServer,
} from "vite";
import { copyGame, shortStops, withSharedInterface } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let temp: string;
let serverPort: string;
let folder: string;
let rollingFolder: string;
let rollingDev: typeof slow;
let dev: ViteDevServer;
let falling: ViteDevServer | undefined;
let fallingFolder: string;
let slow: ViteDevServer | undefined;
let slowFolder: string;
let server: ReturnType<typeof createServer> | undefined;

test.describe.configure({ mode: "default" });
// Small, so that drawing without a graphics card stays quick.
test.use({ viewport: { width: 640, height: 360 } });

async function startDev(game: string, key: string) {
  process.env.MECHANARIA_GAME = game;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const started = await vite({
      configFile,
      clearScreen: false,
      logLevel: "silent",
      cacheDir: join(temp, `vite-${key}`),
      server: { port: 0, watch: null, hmr: false },
    });
    await started.listen(0);
    return started;
  } finally {
    delete process.env.MECHANARIA_GAME;
    delete process.env.MECHANARIA_SERVER_PORT;
  }
}

/** Gives the sample an ambience and a music beside its effects. */
async function withThreeKindsOfSound(game: string) {
  const path = join(game, "game.json");
  let json = await readFile(path, "utf8");
  for (const [sound, kind] of [
    ["button-click", "ambience"],
    ["special-win", "music"],
  ] as const) {
    const before = json;
    json = json.replace(
      new RegExp(`("${sound}": \\{[^}]*?"kind": )"effect"`),
      `$1"${kind}"`,
    );
    if (json === before) throw new Error(`The game has no sound ${sound}.`);
  }
  await writeFile(path, json);
}

/** A copy whose wins count long, well past the shortest time between two rounds. */
async function withLongCounts(game: string) {
  const path = join(game, "game.json");
  const json = await readFile(path, "utf8");
  const slow = json.replace(
    /("counter\.(?:countUpTime|mediumTime|bigTime)": )\d+/g,
    "$18000",
  );
  if (slow === json) throw new Error("The game has no times of a count.");
  await writeFile(path, slow);
}

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  temp = await mkdtemp(
    join(tmpdir(), `mechanaria-controls-w${info.workerIndex}-`),
  );
  folder = await copyGame(temp, "opening-six");
  await shortStops(folder);
  await withSharedInterface(folder);
  await withThreeKindsOfSound(folder);
  const slowParent = join(temp, "slow");
  await mkdir(slowParent);
  slowFolder = await copyGame(slowParent, "opening-six");
  await shortStops(slowFolder);
  await withSharedInterface(slowFolder);
  await withLongCounts(slowFolder);
  const rollingParent = join(temp, "rolling");
  await mkdir(rollingParent);
  rollingFolder = await copyGame(rollingParent, "opening-six");
  await withLongRolls(rollingFolder);
  await withSharedInterface(rollingFolder, { quickStop: true });
  fallingFolder = await copyGame(temp, "falling-six");
  await shortStops(fallingFolder);
  await withSharedInterface(fallingFolder);
  serverPort = String(await freePort());
  dev = await startDev(folder, "opening");
});

test.afterEach(async () => {
  // The standalone page starts none, and one is ended only once.
  const started = server;
  server = undefined;
  await started?.end();
});

test.afterAll(async () => {
  await dev.close();
  await falling?.close();
  await slow?.close();
  await rollingDev?.close();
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
  /** Falling Six in place of Opening Six. */
  readonly falls?: boolean;
  /** Opening Six with wins that count for eight seconds. */
  readonly long?: boolean;
  /** Opening Six whose reels roll for four seconds. */
  readonly rolling?: boolean;
}

/** Reels that roll long after the answer, so that there is time to stop them. */
async function withLongRolls(folder: string) {
  const path = join(folder, "game.json");
  const doc = JSON.parse(await readFile(path, "utf8")) as {
    frontend: {
      children: { reelSet: { settings?: Record<string, unknown> } };
    };
  };
  const { reelSet } = doc.frontend.children;
  reelSet.settings = { ...reelSet.settings, minSpinMs: 4_000 };
  await writeFile(path, JSON.stringify(doc));
}

/** Starts a big win, and waits past the shortest time between two rounds, into its count. */
async function intoALongCount(page: Page) {
  await spin(page).click();
  await page.waitForTimeout(3_000);
  await expect(win(page)).not.toHaveText("$0.00", { timeout: 10_000 });
  await expect(said(page)).not.toContainText("demo credits.");
}

/** The page of the game, ready, with a count of the spins that it asks for. */
async function open(
  page: Page,
  { rounds = "loss", held, falls, long, rolling }: Options = {},
) {
  server = createServer(serverPort);
  // The server plays each listed round once.
  await server.start({
    game: falls
      ? fallingFolder
      : long
        ? slowFolder
        : rolling
          ? rollingFolder
          : folder,
    rounds: Array(30).fill(rounds).join(),
  });
  // One entry for each round that is asked for. An ask again for the same round adds none.
  const asked: string[] = [];
  const open = new Set<Request>();
  unanswered.set(page, open);
  const answered = (request: Request) => open.delete(request);
  page.on("requestfinished", answered);
  page.on("requestfailed", answered);
  page.on("request", (request) => {
    if (new URL(request.url()).pathname !== "/api/spin") return;
    open.add(request);
    const body = request.postData() ?? "";
    if (!asked.includes(body)) asked.push(body);
  });
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  if (held) await page.clock.install();
  if (falls) falling ??= await startDev(fallingFolder, "falling");
  if (long) slow ??= await startDev(slowFolder, "slow");
  if (rolling) rollingDev ??= await startDev(rollingFolder, "rolling");
  const served = falls ? falling! : long ? slow! : rolling ? rollingDev! : dev;
  await page.goto(served.resolvedUrls!.local[0]!);
  await expect(spin(page)).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator(".sl")).toHaveCount(0);
  if (held) {
    await holdTime(page);
    await drawLess(page);
  }
  return { asked, problems };
}

const choice = (page: Page, group: string, name: string) =>
  page
    .getByRole("group", { name: group })
    .getByRole("button", { name, exact: true });

async function startAuto(
  page: Page,
  rounds = "Unlimited",
  limit = "Unlimited",
) {
  await auto(page).click();
  await choice(page, "Rounds", rounds).click();
  await choice(page, "Net loss limit", limit).click();
  await button(page, "Start auto play").click();
}

/** The spins that a page waits to have answered. */
const unanswered = new WeakMap<Page, Set<Request>>();

/**
 * Jumps held time on until something is so. A jump draws one picture at most, and a
 * processor that draws every picture of many rounds takes minutes for them. Time stands
 * while an answer is on its way, which takes real time: a few jumps would be longer than
 * the page waits before it asks again, and then says that the connection is lost.
 */
async function jumpUntil(page: Page, check: () => Promise<void> | void) {
  await expect(async () => {
    await expect.poll(() => unanswered.get(page)?.size).toBe(0);
    await page.clock.fastForward(1_000);
    await check();
  }).toPass({ intervals: [1] });
}

/** Lets held time pass until the page has asked for so many spins. */
const playUntil = (page: Page, asked: string[], count: number) =>
  jumpUntil(page, () => {
    expect(asked.length).toBeGreaterThanOrEqual(count);
  });

/** Lets time pass for longer than Auto waits, and says that nothing more was asked. */
async function asksNoMore(page: Page, asked: string[], ms = 3_000) {
  const count = asked.length;
  await page.waitForTimeout(ms);
  expect(asked.length).toBe(count);
  await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
}

test("lies over a game without buttons of its own, and spins", async ({
  page,
}) => {
  const { asked, problems } = await open(page);
  await expect(balance(page)).toHaveText("$1,000.00");
  await expect(win(page)).toHaveText("$0.00");
  await expect(page.locator(".sb-credit")).toHaveCount(1);
  await expect(page.locator("#ds-info-btn, #ds-fs")).toHaveCount(0);

  await spin(page).click();
  await expect(balance(page)).toHaveText("$999.00");
  await expect(said(page)).toHaveText("Balance $999.00 demo credits.");
  expect(asked).toHaveLength(1);
  expect(problems).toEqual([]);
});

/** The balance is said when a round is over, and no sooner. */
const roundEnds = (page: Page) =>
  expect(said(page)).toContainText("demo credits.", { timeout: 40_000 });

/** Every state that the place for the win goes through, and when, from now on. */
async function watchResult(page: Page) {
  await page.locator(".sb-result").evaluate((result) => {
    const seen: [string, number][] = [];
    const note = () => {
      const now = `${result.getAttribute("data-kind")} ${result.textContent}`;
      if (seen.at(-1)?.[0] !== now) seen.push([now, performance.now()]);
    };
    note();
    new MutationObserver(note).observe(result, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    Object.assign(result, { seen });
  });
  return () =>
    page
      .locator(".sb-result")
      .evaluate((result) => Reflect.get(result, "seen") as [string, number][]);
}

test.describe("the last win", () => {
  test("stands until the last reel has landed, and then leaves", async ({
    page,
  }) => {
    await open(page, { rounds: "big-win,loss", rolling: true });
    await spin(page).click();
    await roundEnds(page);
    await expect(page.locator(".sb-result")).toHaveAttribute(
      "data-kind",
      "win",
    );
    const states = await watchResult(page);
    await spin(page).click();
    await expect(page.locator(".sb-result")).toHaveAttribute(
      "data-kind",
      "none",
      { timeout: 15_000 },
    );
    const seen = await states();
    const [stood, gone] = seen;
    expect(seen).toHaveLength(2);
    expect(gone![0]).toBe(stood![0].replace("win ", "none "));
    // The reels of this copy roll for four seconds.
    expect(gone![1] - stood![1]).toBeGreaterThan(3_500);
  });

  test("makes way for the next one, with no empty place between", async ({
    page,
  }) => {
    await open(page, { rounds: "big-win", rolling: true });
    await spin(page).click();
    await roundEnds(page);
    const states = await watchResult(page);
    const first = (await win(page).textContent())!;
    await spin(page).click();
    await expect(spin(page)).toHaveAttribute("data-action", "stop");
    await expect(win(page)).toHaveText(first);
    await roundEnds(page);
    await expect(win(page)).toHaveText(first);
    expect((await states()).filter(([now]) => now.startsWith("none"))).toEqual(
      [],
    );
  });
});

test.describe("money", () => {
  test("reads like $1,023.00 wherever it stands", async ({ page }) => {
    await open(page, { rounds: "big-win" });
    await spin(page).click();
    await expect(said(page)).toContainText("Win $", { timeout: 30_000 });
    const amounts = async () => {
      const text = await page.locator(".sb-overlay").innerText();
      const names = await page
        .locator(".sb-overlay [aria-label]")
        .evaluateAll((all) =>
          all.map((one) => one.getAttribute("aria-label")).join(" "),
        );
      const spoken = await said(page).textContent();
      return `${text} ${names} ${spoken}`.match(/\$?\d[\d,]*\.\d+/g) ?? [];
    };
    const check = async () => {
      const found = await amounts();
      expect(found.length).toBeGreaterThan(0);
      for (const one of found) {
        expect(one).toMatch(/^\$\d{1,3}(,\d{3})*\.\d{2}$/);
      }
    };
    await check();
    await page.locator(".sb-bet").click();
    await check();
    await button(page, "Close").click();
    await auto(page).click();
    await choice(page, "Net loss limit", "$3.00").click();
    await check();
    await button(page, "Close").click();
    await button(page, "Game menu").click();
    await check();
    await page.getByRole("button", { name: /Rules & pays/ }).click();
    await check();
  });

  for (const [width, height] of [
    [360, 640],
    [360, 780],
    [390, 844],
    [844, 390],
    [1280, 720],
  ] as const) {
    test(`fits $12,345.67 at ${width} x ${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await open(page, { rounds: "big-win" });
      await spin(page).click();
      await expect(said(page)).toContainText("Win $", { timeout: 30_000 });
      const places = () =>
        page.locator(".sb-overlay :is(button, .figure)").evaluateAll((all) =>
          all
            .filter((one) => one.getClientRects().length > 0)
            .map((one) => {
              const box = one.getBoundingClientRect();
              const text = one.querySelector("strong");
              const within = (text ?? one).getBoundingClientRect();
              return {
                name: one.className,
                middle: Math.round(box.x + box.width / 2),
                top: Math.round(box.y),
                inside:
                  within.left >= 0 &&
                  within.right <= window.innerWidth &&
                  (text ?? one).scrollWidth <= (text ?? one).clientWidth + 1,
              };
            }),
        );
      const before = await places();
      await page.evaluate(() => {
        for (const [selector, amount] of [
          [".sb-funds strong", "$12,345.67"],
          [".sb-result strong", "$12,345.67"],
          [".sb-bet strong", "$1,000.00"],
        ] as const) {
          document.querySelector(selector)!.textContent = amount;
        }
      });
      const after = await places();
      expect(after.filter((one) => !one.inside)).toEqual([]);
      expect(after.map(({ name, top }) => ({ name, top }))).toEqual(
        before.map(({ name, top }) => ({ name, top })),
      );
    });
  }
});

test("shows nothing after a round without a win", async ({ page }) => {
  await open(page);
  await spin(page).click();
  await expect(said(page)).toContainText("demo credits.");
  await expect(page.locator(".sb-result")).toHaveAttribute("data-kind", "none");
});

test("shades each figure alone, and dims a header button that is off", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const funds = page.locator(".sb-funds");
  const shade = await funds.evaluate((one) => {
    const before = getComputedStyle(one, "::before");
    return {
      width: Math.round(parseFloat(before.width) - one.clientWidth),
      height: Math.round(parseFloat(before.height) - one.clientHeight),
    };
  });
  // Its own insets, and no more: 22 at each side, 9 above and below.
  expect(shade).toEqual({ width: 44, height: 18 });
  const menu = button(page, "Game menu");
  await expect(menu).toHaveCSS("opacity", "1");
  await menu.evaluate((one) => one.setAttribute("disabled", ""));
  await expect(menu).toHaveCSS("opacity", "0.5");
});

test("lets a sheet leave as it came", async ({ page }) => {
  await open(page);
  await page.locator(".sb-bet").click();
  const sheet = page.locator("dialog");
  await expect(sheet).toHaveCSS("opacity", "1");
  /** How opaque the sheet is in every picture until it is gone. */
  const leaving = sheet.evaluate(
    (dialog: HTMLDialogElement) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        const look = () => {
          if (!dialog.open) return resolve(seen);
          seen.push(Number(getComputedStyle(dialog).opacity));
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
  );
  await button(page, "Close").click();
  const seen = await leaving;
  expect(seen.filter((opacity) => opacity < 0.9).length).toBeGreaterThan(0);
});

test("keeps Spin bright from its press until it is Stop", async ({ page }) => {
  await open(page, { rolling: true });
  const faintest = spin(page).evaluate(
    (play) =>
      new Promise<number>((resolve) => {
        let least = 1;
        const look = () => {
          if (play.getAttribute("data-action") === "stop")
            return resolve(least);
          least = Math.min(least, Number(getComputedStyle(play).opacity));
          requestAnimationFrame(look);
        };
        // Not the click: a button that is off by then gets none.
        play.addEventListener("pointerup", () => requestAnimationFrame(look), {
          once: true,
        });
      }),
  );
  await spin(page).click();
  // The dimmed look comes over 0.18 s, so any of it is a blink.
  expect(await faintest).toBeGreaterThan(0.99);
});

test("offers no way to start over where a server owns the balance", async ({
  page,
}) => {
  await page.route("**/api/session", async (route) => {
    const response = await route.fetch();
    const session = (await response.json()) as object;
    await route.fulfill({ response, json: { ...session, balance: "50" } });
  });
  server = createServer(serverPort);
  await server.start({ game: folder, rounds: "loss" });
  await page.goto(dev.resolvedUrls!.local[0]!);
  await expect(spin(page)).toHaveAttribute("aria-label", "Low balance", {
    timeout: 30_000,
  });
  await expect(auto(page)).toBeDisabled();
  await expect(auto(page)).toContainText("Low balance");
  await expect(button(page, "Reset demo")).toHaveCount(0);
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
  await expect(balance(page)).toHaveText("$999.00");
  await expect(spin(page)).toHaveAttribute("aria-label", "Spin");
  expect(asked).toHaveLength(1);

  await page.keyboard.press("Enter");
  await expect(balance(page)).toHaveText("$998.00");
  expect(asked).toHaveLength(2);
});

test("leaves every control where it is without Auto, in both layouts", async ({
  page,
}) => {
  const places = async () => {
    const all: Record<string, unknown> = {};
    for (const [layout, width, height] of [
      ["landscape", 640, 360],
      ["portrait", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator(".sb-overlay")).toHaveAttribute(
        "data-layout",
        layout,
      );
      for (const part of [".sb-funds", ".sb-result", ".sb-play", ".sb-bet"]) {
        all[`${layout} ${part}`] = await page.locator(part).boundingBox();
      }
    }
    return all;
  };
  await open(page);
  await expect(auto(page)).toBeVisible();
  const withAuto = await places();

  await page.route("**/api/session", async (route) => {
    const response = await route.fetch();
    const session = (await response.json()) as { rules: object };
    await route.fulfill({
      response,
      json: { ...session, rules: { ...session.rules, autoplay: false } },
    });
  });
  await page.reload();
  await expect(spin(page)).toBeEnabled({ timeout: 30_000 });
  await expect(auto(page)).toBeHidden();
  expect(await places()).toEqual(withAuto);
  // Neither read out nor reached by a keyboard.
  await expect(page.getByRole("button", { name: /auto/i })).toHaveCount(0);
  await auto(page).evaluate((button: HTMLElement) => button.focus());
  await expect(auto(page)).not.toBeFocused();
});

test("refuses by name, on the page, a game that has its own buttons", async ({
  page,
}) => {
  const parent = join(temp, "own");
  await mkdir(parent);
  const own = await copyGame(parent, "opening-six");
  // The dev server refuses such a folder itself, so the page is given the line alone.
  await writeFile(join(own, "page.json"), JSON.stringify({ schemaVersion: 1 }));
  const refused = await startDev(own, "own-buttons");
  try {
    await page.route("**/game/page.json", (route) =>
      route.fulfill({ json: { schemaVersion: 1, controls: true } }),
    );
    await page.goto(refused.resolvedUrls!.local[0]!);
    await expect(page.getByRole("alert")).toContainText(
      'The page has "controls", so the game cannot have its own button',
      { timeout: 30_000 },
    );
  } finally {
    await refused.close();
  }
});

// As the approved interface looks: a control that is off stays in its place, dimmed.
for (const [layout, width, height] of [
  ["landscape", 844, 390],
  ["portrait", 390, 844],
] as const) {
  test(`keeps every control in sight during a round and Auto, in ${layout}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, { rounds: "big-win", long: true });
    const controls = [
      ".sb-funds",
      ".sb-bet",
      ".sb-play",
      ".sb-auto",
      ".sb-menu",
      ".sb-audio",
    ];
    const look = () =>
      page.evaluate(
        (all) =>
          all.map((name) => {
            const control = document.querySelector(name)!;
            const { visibility, opacity } = getComputedStyle(control);
            const { x, y, width, height } = control.getBoundingClientRect();
            // A figure is as wide as its amount, so only its row is its place.
            const across = control.matches("button") ? [x, width] : [];
            return [name, visibility, opacity, y, height, ...across].join(" ");
          }),
        controls,
      );
    // The controls fade in when the page shows them.
    await expect
      .poll(async () =>
        (await look()).filter((line) => !line.includes(" visible 1 ")),
      )
      .toEqual([]);
    const rest = await look();
    /** What is at rest, with the controls named here dimmed as they are. */
    const dimmed = (opacities: Readonly<Record<string, string>>) =>
      rest.map((line) => {
        const [name, visibility, opacity, ...box] = line.split(" ");
        return [name, visibility, opacities[name!] ?? opacity, ...box].join(
          " ",
        );
      });
    await spin(page).click();
    await expect(spin(page)).toHaveAttribute("aria-disabled", "true");
    await expect
      .poll(look)
      .toEqual(
        dimmed({ ".sb-bet": "0.68", ".sb-auto": "0.68", ".sb-play": "0.54" }),
      );
    await page.locator("canvas").click({ position: { x: 5, y: height / 2 } });
    await expect(said(page)).toContainText("demo credits.");

    await startAuto(page);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(look).toEqual(dimmed({ ".sb-bet": "0.68" }));
  });
}

test("changes the bet, and the next round pays it", async ({ page }) => {
  const { asked } = await open(page);
  await page.locator(".sb-bet").click();
  await page.locator("dialog").getByRole("button", { name: "$2.00" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sb-bet strong")).toHaveText("$2.00");
  await spin(page).click();
  await expect(balance(page)).toHaveText("$998.00");
  expect(asked).toHaveLength(1);
});

test("offers unlimited rounds and loss first, each time", async ({ page }) => {
  await open(page);
  const unlimited = ["Rounds", "Net loss limit"].map((group) =>
    choice(page, group, "Unlimited"),
  );
  const summary = page.locator("dialog .sb-sum");
  await auto(page).click();
  for (const first of unlimited) {
    await expect(first).toHaveAttribute("aria-pressed", "true");
  }
  await expect(summary).toHaveText(
    "Unlimited rounds, no net loss limit. Auto stops if you can’t cover the next bet.",
  );
  await choice(page, "Net loss limit", "$3.00").click();
  await choice(page, "Rounds", "3").click();
  await expect(summary).toHaveText(
    "3 rounds. Stops before the next bet could take you more than $3.00 below your balance now.",
  );
  // Under a mouse it stays as light as it is, so its dark words can be read.
  await button(page, "Start auto play").hover();
  await expect(button(page, "Start auto play")).toHaveCSS(
    "background-color",
    "rgb(255, 244, 230)",
  );
  await button(page, "Start auto play").click();
  await expect(auto(page)).toHaveAttribute(
    "aria-label",
    /^End auto, \d rounds? left$/,
  );
  await auto(page).click();
  await expect(auto(page)).toBeEnabled({ timeout: 10_000 });
  await auto(page).click();
  for (const first of unlimited) {
    await expect(first).toHaveAttribute("aria-pressed", "true");
  }
});

test("chooses a bet with one tap and closes, and leads back to the menu", async ({
  page,
}) => {
  await open(page);
  await page.locator(".sb-bet").click();
  await choice(page, "Demo credits per round", "$2.00").click();
  await expect(page.locator("dialog")).toBeHidden();
  await expect(page.locator(".sb-bet strong")).toHaveText("$2.00");

  const back = button(page, "Back to menu");
  await button(page, "Game menu").click();
  await expect(back).toBeHidden();
  await page.getByRole("button", { name: /^Rules & pays/ }).click();
  await back.click();
  await expect(
    page.getByRole("button", { name: /^Rules & pays/ }),
  ).toBeVisible();
  await expect(back).toBeHidden();
});

test("fills the ring as the reels roll, and not at once", async ({ page }) => {
  const { asked } = await open(page, { rolling: true });
  await startAuto(page, "3");
  // The first round starts when the sheet has left.
  await expect.poll(() => asked.length).toBe(1);
  /** How much of the ring's circle is still open. */
  const left = () =>
    page
      .locator(".sb-ring .run")
      .evaluate((run) => Number(run.getAttribute("stroke-dashoffset")));
  await expect(spin(page)).toHaveAttribute("data-action", "auto");
  // The reels roll for seconds yet, so a ring that has begun is far from closed.
  await expect.poll(left).toBeLessThan(290);
  expect(await left()).toBeGreaterThan(100);
  // It closes as the last reel lands; the next round may open it again at once.
  await expect.poll(left, { timeout: 10_000 }).toBeLessThan(30);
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
  // The ring stands around the disc, where it can be seen.
  const ring = page.locator(".sb-ring");
  await expect(ring).toHaveCSS("opacity", "1");
  const disc = await page.locator(".sb-disc").boundingBox();
  expect((await ring.boundingBox())?.width).toBeGreaterThan(disc!.width);
  await playUntil(page, asked, 22);
  await expect(page.locator(".sb-page")).not.toContainText(/Infinity|NaN|left/);
  await expect(spin(page)).toHaveAttribute("aria-label", "Stop auto play");
  await auto(page).click();
  await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
  const count = asked.length;
  await page.clock.fastForward(10_000);
  await page.clock.fastForward(10_000);
  expect(asked).toHaveLength(count);
});

for (const [rounds, limit, count, name] of [
  ["3", "Unlimited", 3, "the chosen number of rounds"],
  ["Unlimited", "$2.00", 2, "the loss limit"],
  ["5", "$3.00", 3, "the loss limit before the number"],
] as const) {
  test(`stops at ${name}`, async ({ page }) => {
    const { asked } = await open(page, { held: true });
    await startAuto(page, rounds, limit);
    await playUntil(page, asked, count);
    // The answer to the last round comes in real time, and the round ends in held time.
    await jumpUntil(page, () =>
      expect(auto(page)).toHaveAttribute("aria-pressed", "false", {
        timeout: 1,
      }),
    );
    await page.clock.fastForward(10_000);
    expect(asked).toHaveLength(count);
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
    await expect(win(page)).not.toHaveText("$0.00", { timeout: 10_000 });
    await press(page);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
    // The win finishes.
    await expect(said(page)).toContainText("demo credits.", {
      timeout: 10_000,
    });
    // These tests play a whole big win, which takes most of their time. The shortest
    // time between two rounds is over with it, so a next round would be asked at once.
    await asksNoMore(page, asked, 1_500);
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
  await expect(balance(page)).toHaveText("$999.00");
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
  ["a lost connection", () => server!.kill()],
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
    await expect(balance(page)).toHaveText("$999.00");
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
  await expect(balance(page)).toHaveText("$999.00");
  await page.reload();
  await expect(spin(page)).toBeEnabled({ timeout: 30_000 });
  await asksNoMore(page, asked);
});

test("skips a win without paying for a next round", async ({ page }) => {
  const { asked } = await open(page, { rounds: "big-win", long: true });
  await intoALongCount(page);
  await page.locator("canvas").click({ position: { x: 20, y: 300 } });
  // Long before the count would be over by itself.
  await expect(said(page)).toContainText("demo credits.", { timeout: 4_000 });
  await page.waitForTimeout(1_000);
  expect(asked).toHaveLength(1);
});

/** Opens the sample with a sound for Spin, and says how often it has played. */
async function withSpinSound(page: Page, options?: Parameters<typeof open>[1]) {
  await listenToSpeakers(page);
  await page.route("**/game/page.json", (route) =>
    route.fulfill({
      json: { schemaVersion: 1, controls: true, spinSound: "button-click" },
    }),
  );
  const opened = await open(page, options);
  // The sample's bank has this sound, and with the interface nothing else plays it.
  const clicks = async () =>
    (await soundsInOrder(page)).filter((id) => id === "button-click").length;
  return { ...opened, clicks };
}

test("Spin sounds once for each spin that it asks for, and not for a stop or a skip", async ({
  page,
}) => {
  const { asked, problems, clicks } = await withSpinSound(page, {
    rounds: "big-win",
    rolling: true,
  });
  await spin(page).click();
  await expect.poll(clicks).toBe(1);

  // Neither a stop nor a skip asks for a spin.
  await expect(spin(page)).toHaveAttribute("data-action", "stop");
  await spin(page).click();
  await expect(win(page)).not.toHaveText("$0.00", { timeout: 15_000 });
  await page.locator("canvas").click({ position: { x: 20, y: 300 } });
  await expect(said(page)).toContainText("demo credits.");
  await expect(spin(page)).toBeEnabled({ timeout: 10_000 });
  expect([asked.length, await clicks()]).toEqual([1, 1]);

  await spin(page).focus();
  await page.keyboard.press("Space");
  await expect.poll(clicks).toBe(2);
  expect(asked.length).toBe(2);
  expect(problems).toEqual([]);
});

test("each round of Auto sounds like any other", async ({ page }) => {
  const { asked, problems, clicks } = await withSpinSound(page, { held: true });
  await startAuto(page);
  await playUntil(page, asked, 3);
  await auto(page).click();
  await expect.poll(() => unanswered.get(page)?.size).toBe(0);
  expect(await clicks()).toBe(asked.length);
  expect(problems).toEqual([]);
});

test.describe("the first press of a page is heard", () => {
  test.use({ hasTouch: true });

  const presses: readonly (readonly [string, (page: Page) => Promise<void>])[] =
    [
      ["a click", (page) => spin(page).click()],
      ["a tap", (page) => spin(page).tap()],
      ["Space", (page) => page.keyboard.press("Space")],
      [
        "Enter",
        async (page) => {
          await spin(page).focus();
          await page.keyboard.press("Enter");
        },
      ],
    ];
  for (const [name, first] of presses) {
    test(`with the sound of Spin, by ${name}`, async ({ page }) => {
      const { asked, problems, clicks } = await withSpinSound(page);
      await first(page);
      await expect.poll(() => asked.length).toBe(1);
      await expect.poll(clicks).toBe(1);
      expect(problems).toEqual([]);
    });
  }
});

test.describe("the buttons at the top", () => {
  test.use({ hasTouch: true });

  // A game without sounds has no Sound button. It is the leftmost of a row held at the right.
  test("stay where they are without the Sound button, in both layouts", async ({
    page,
  }) => {
    await open(page);
    const sound = page.locator(".sb-audio");
    const places = async () => [
      await page.locator(".sb-fullscreen").boundingBox(),
      await button(page, "Game menu").boundingBox(),
    ];
    for (const [layout, width, height] of [
      ["landscape", 844, 390],
      ["portrait", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator(".sb-overlay")).toHaveAttribute(
        "data-layout",
        layout,
      );
      await expect(sound).toBeVisible();
      await expect(page.locator(".sb-fullscreen")).toBeVisible();
      const withSound = await places();
      // As the interface leaves it for a game that has no sounds.
      await sound.evaluate((one: HTMLElement) => (one.hidden = true));
      await expect(sound).toBeHidden();
      expect(await places()).toEqual(withSound);
      await sound.evaluate((one: HTMLElement) => (one.hidden = false));
    }
  });
});

test.describe("a press of Spin while a win counts", () => {
  test.use({ hasTouch: true });

  for (const by of ["a tap", "a held pointer"] as const) {
    test(`neither skips by ${by} nor pays for a next round`, async ({
      page,
    }) => {
      const { asked } = await open(page, { rounds: "big-win", long: true });
      await intoALongCount(page);
      await expect(spin(page)).toBeDisabled();
      if (by === "a tap") await spin(page).tap({ force: true });
      else {
        await middleOf(page, spin(page));
        await page.mouse.down();
      }
      // The count goes on: skipped, it would be over at once.
      await page.waitForTimeout(1_000);
      await expect(said(page)).not.toContainText("demo credits.");
      // Held until the round is over by itself.
      await expect(said(page)).toContainText("demo credits.", {
        timeout: 20_000,
      });
      await expect(spin(page)).toBeEnabled();
      if (by === "a held pointer") await page.mouse.up();
      await page.waitForTimeout(1_000);
      expect(asked).toHaveLength(1);
    });
  }
});

test.describe("Stop", () => {
  test.use({ hasTouch: true });

  const label = (page: Page, name: string) =>
    expect(spin(page)).toHaveAttribute("aria-label", name);
  const over = (page: Page) =>
    expect(said(page)).toContainText("demo credits.", { timeout: 10_000 });

  test("takes the bet at once, lands the reels early and bets no more", async ({
    page,
  }) => {
    const { asked, problems } = await open(page, { rolling: true });
    const before = await balance(page).textContent();
    await spin(page).click();
    await expect(balance(page)).not.toHaveText(before!);
    const after = await balance(page).textContent();
    await label(page, "Stop reels");
    const stopped = Date.now();
    await spin(page).click();
    await expect(spin(page)).toBeDisabled();
    await over(page);
    // The reels would have rolled for some three seconds more.
    expect(Date.now() - stopped).toBeLessThan(2_000);
    await expect(balance(page)).toHaveText(after!);
    await expect(spin(page)).toBeEnabled();
    await label(page, "Spin");
    expect(asked).toHaveLength(1);
    expect(problems).toEqual([]);
  });

  for (const by of ["a finger", "the mouse"] as const) {
    test(`bets once for a double tap with ${by}`, async ({ page }) => {
      const { asked } = await open(page, { rolling: true });
      if (by === "a finger") {
        await spin(page).tap();
        await spin(page).tap({ force: true });
      } else await spin(page).dblclick();
      await over(page);
      await page.waitForTimeout(1_000);
      expect(asked).toHaveLength(1);
    });
  }

  test("bets once and stops once for a Space that is held", async ({
    page,
  }) => {
    const { asked } = await open(page, { rolling: true });
    await page.keyboard.down("Space");
    await page.waitForTimeout(500);
    expect(asked).toHaveLength(0);
    await page.keyboard.up("Space");
    await label(page, "Stop reels");
    await page.keyboard.down("Space");
    await page.keyboard.down("Space");
    await label(page, "Stop reels");
    await page.keyboard.up("Space");
    await over(page);
    await expect(spin(page)).toBeEnabled();
    await page.waitForTimeout(500);
    expect(asked).toHaveLength(1);
  });

  test("keeps a keyboard's focus, and a press right after it bets nothing", async ({
    page,
  }) => {
    const { asked } = await open(page, { rolling: true });
    await spin(page).focus();
    await page.keyboard.press("Enter");
    await label(page, "Stop reels");
    await spin(page).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await over(page);
    await expect(spin(page)).toBeFocused();
    expect(asked).toHaveLength(1);
  });

  test("waits for a late answer before it is there", async ({ page }) => {
    const { asked } = await open(page, { rolling: true });
    await page.route("**/api/spin", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await route.continue();
    });
    await spin(page).click();
    await label(page, "Waiting for spin response");
    await expect(spin(page)).toBeDisabled();
    await spin(page).click({ force: true });
    await label(page, "Stop reels");
    expect(asked).toHaveLength(1);
  });

  test("shows the old balance again for a refused round", async ({ page }) => {
    let refuse: (() => void) | undefined;
    await page.route("**/api/spin", async (route) => {
      await new Promise<void>((resolve) => (refuse = resolve));
      await route.fulfill({
        json: { outcome: "refused", balance: "100000" },
      });
    });
    await open(page, { rolling: true });
    await expect(balance(page)).toHaveText("$1,000.00");
    await spin(page).click();
    await expect(balance(page)).toHaveText("$999.00");
    await expect.poll(() => refuse).toBeDefined();
    refuse!();
    await expect(balance(page)).toHaveText("$1,000.00");
  });

  test("shows the old balance again when the spin is lost", async ({
    page,
  }) => {
    await open(page, { rolling: true });
    await server!.kill();
    await spin(page).click();
    await label(page, "Connection lost");
    await expect(balance(page)).toHaveText("$1,000.00");
  });

  for (const key of ["Space", "Enter"] as const) {
    test(`skips a win by a new press of ${key}, and spins at the next`, async ({
      page,
    }) => {
      const { asked } = await open(page, { rounds: "big-win", long: true });
      // Enter pressed on nothing is no press of Spin, so the mouse places that bet.
      if (key === "Space") await page.keyboard.press(key);
      else await spin(page).click();
      await expect(win(page)).not.toHaveText("$0.00", { timeout: 15_000 });
      await expect(said(page)).not.toContainText("demo credits.");
      await page.keyboard.down(key);
      // Long before the count of eight seconds would be over.
      await expect(said(page)).toContainText("demo credits.", {
        timeout: 4_000,
      });
      await expect(spin(page)).toBeEnabled();
      // Its repeats and its release bet nothing.
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      await page.waitForTimeout(500);
      expect(asked).toHaveLength(1);
      if (key === "Enter") await spin(page).focus();
      await page.keyboard.press(key);
      await expect.poll(() => asked.length).toBe(2);
    });
  }

  test("is not offered where the rules do not allow it", async ({ page }) => {
    await page.route("**/api/session", async (route) => {
      const response = await route.fetch();
      const session = (await response.json()) as {
        rules: Record<string, unknown>;
      };
      session.rules["quickStop"] = false;
      await route.fulfill({ response, json: session });
    });
    await open(page, { rolling: true });
    await spin(page).click();
    // Past the half-turn and the answer, while the reels roll.
    await page.waitForTimeout(1_500);
    await label(page, "Round in progress");
    await expect(spin(page)).toBeDisabled();
    await expect(spin(page)).toHaveAttribute("data-action", "wait");
    await over(page);
  });

  test("is not what Spin becomes after Auto is ended in mid-roll", async ({
    page,
  }) => {
    const { asked } = await open(page, { rolling: true });
    await startAuto(page);
    await expect(spin(page)).toHaveAttribute("data-action", "auto");
    await page.waitForTimeout(1_000);
    await spin(page).click();
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
    await expect(spin(page)).toBeDisabled();
    await expect(spin(page)).toHaveAttribute("data-action", "wait");
    await spin(page).click({ force: true });
    await over(page);
    await page.waitForTimeout(500);
    expect(asked).toHaveLength(1);
  });
});

test("says Returned for a return of just the bet", async ({ page }) => {
  await open(page, { rounds: "just-the-bet" });
  await spin(page).click();
  await expect(said(page)).toHaveText(
    /^Returned 1\.00\. Balance [\d,.]+ demo credits\.$/,
    { timeout: 10_000 },
  );
  await expect(page.locator(".sb-result small")).toHaveText("Returned");
  await expect(win(page)).toHaveText("$1.00");
});

test("keeps Returned on the page when the bet is changed", async ({ page }) => {
  await open(page, { rounds: "just-the-bet" });
  await button(page, "Bet $1.00 demo credits").click();
  await button(page, "$2.00").click();
  await expect(page.locator("dialog")).toBeHidden();
  await spin(page).click();
  await expect(said(page)).toContainText("Returned $2.00.", {
    timeout: 10_000,
  });
  await button(page, "Bet $2.00 demo credits").click();
  await button(page, "$1.00").click();
  await expect(page.locator("dialog")).toBeHidden();
  await expect(page.locator(".sb-bet")).toContainText("$1.00");
  await expect(win(page)).toHaveText("$2.00");
  await expect(page.locator(".sb-result small")).toHaveText("Returned");
});

/** Keeps every word and amount that stand in the place of the win, in every picture. */
const recordWords = (page: Page) =>
  page.addInitScript(() => {
    new MutationObserver(() => {
      const result = document.querySelector(".sb-result");
      const amount = result?.querySelector("strong")?.textContent;
      if (amount === undefined || amount === "$0.00") return;
      const word = result!.querySelector("small")!.textContent;
      const root = document.documentElement;
      root.dataset["words"] =
        `${root.dataset["words"] ?? ""}${word} ${amount};`;
    }).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });

const wordsOf = async (page: Page) =>
  ((await page.locator("html").getAttribute("data-words")) ?? "")
    .split(";")
    .filter(Boolean);

// The first step of the round pays $0.50, and the second takes it to $5.50.
for (const how of [
  "as it counts",
  "that is skipped",
  "that is reloaded",
  "with less movement",
] as const) {
  test(`says "Win" beside no amount up to the bet, in a falling round ${how}`, async ({
    page,
  }) => {
    if (how === "with less movement") {
      await page.emulateMedia({ reducedMotion: "reduce" });
    }
    await recordWords(page);
    await open(page, { falls: true, rounds: "two-wins" });
    await spin(page).click();
    const before: string[] = [];
    if (how === "that is skipped" || how === "that is reloaded") {
      await expect
        .poll(() => wordsOf(page), { intervals: [50] })
        .toContain("Returned $0.50");
    }
    if (how === "that is skipped") await spin(page).click();
    if (how === "that is reloaded") {
      before.push(...(await wordsOf(page)));
      await page.reload();
    }
    await expect(win(page)).toHaveText("$5.50", { timeout: 15_000 });
    await expect(page.locator(".sb-result small")).toHaveText("Win");
    const seen = [...before, ...(await wordsOf(page))];
    expect(
      seen.filter(
        (one) => /^Win \$[01]\.\d\d$/.test(one) && one <= "Win $1.00",
      ),
    ).toEqual([]);
    // One change of the word at most, and never back.
    const order = seen
      .map((one) => one.split(" ")[0])
      .filter((word, at, all) => word !== all[at - 1]);
    if (how === "as it counts" || how === "with less movement") {
      expect(seen).toContain("Returned $0.50");
      expect(order).toEqual(["Returned", "Win"]);
    }
  });
}

// Both pay up to the bet of $1.00, and the server answers while the last amount still leaves.
for (const [round, amount] of [
  ["one-win", "$0.50"],
  ["just-the-bet", "$1.00"],
] as const) {
  for (const by of ["by hand", "by Auto"] as const) {
    test(`says no "Win" as ${amount} leaves for a next round ${by}`, async ({
      page,
    }) => {
      await recordWords(page);
      const { asked } = await open(page, { falls: true, rounds: round });
      if (by === "by Auto") await startAuto(page);
      else {
        await spin(page).click();
        await expect(said(page)).toContainText("demo credits.");
        await spin(page).click();
      }
      // The amount of the first round has left, and that of the second stands.
      await expect.poll(() => asked.length).toBeGreaterThanOrEqual(2);
      await expect(page.locator(".sb-result")).toHaveAttribute(
        "data-kind",
        "none",
      );
      await expect(win(page)).toHaveText(amount);
      const words = (await wordsOf(page)).map((one) => one.split(" ")[0]);
      expect([...new Set(words)]).toEqual(["Returned"]);
    });
  }
}

test("writes nothing at rest", async ({ page }) => {
  await open(page);
  await spin(page).click();
  await expect(said(page)).toContainText("demo credits.");
  // The turn of the button is over.
  await page.waitForTimeout(3_000);
  const written = await page.evaluate(async () => {
    let count = 0;
    const observer = new MutationObserver((records) => {
      count += records.length;
    });
    observer.observe(document.querySelector(".sb-overlay")!, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    observer.disconnect();
    return count;
  });
  expect(written).toBe(0);
});

test("keeps the bet, Auto and the open panel through a rotation", async ({
  page,
}) => {
  await open(page);
  await button(page, "Bet $1.00 demo credits").click();
  await button(page, "$5.00").click();
  await expect(page.locator("dialog")).toBeHidden();
  await startAuto(page);
  await button(page, "Game menu").click();
  // The first round is still running.
  await expect(said(page)).not.toContainText("demo credits.");
  await page.setViewportSize({ width: 360, height: 640 });
  const overlay = page.locator(".sb-overlay");
  await expect(overlay).toHaveAttribute("data-layout", "portrait");
  await expect(said(page)).toContainText("Balance $995.00 demo credits.", {
    timeout: 10_000,
  });
  await expect(page.locator("dialog")).toBeVisible();
  await expect(auto(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sb-bet")).toContainText("$5.00");
});

test("keeps the volumes, also through a rotation and a reload", async ({
  page,
}) => {
  const { problems } = await open(page);
  await expect(button(page, "Enter full screen")).toBeHidden();
  await button(page, "Game menu").click();
  await page.getByRole("button", { name: /^Audio/ }).click();
  const volumes = page.getByRole("slider");
  await expect(volumes).toHaveCount(3);
  for (const [index, value] of ["100", "10", "20"].entries()) {
    await expect(volumes.nth(index)).toHaveValue(value);
  }
  await volumes.nth(1).press("ArrowRight");
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(volumes.nth(1)).toHaveValue("11");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toBeHidden();
  await button(page, "Mute sound").click();

  await page.reload();
  await expect(button(page, "Unmute sound")).toBeEnabled({ timeout: 30_000 });
  await button(page, "Game menu").click();
  await page.getByRole("button", { name: /^Audio/ }).click();
  await expect(volumes.nth(1)).toHaveValue("11");
  expect(problems).toEqual([]);
});

/** Kept before only the chosen levels were, by a player who muted and set nothing. */
for (const [name, kept, shown] of [
  ["the old starts", { effect: 100, ambience: 20, music: 0 }, ["10", "20"]],
  [
    "levels that were set",
    { effect: 100, ambience: 35, music: 60 },
    ["35", "60"],
  ],
] as const) {
  test(`reads ${name} from a settings' earlier form`, async ({ page }) => {
    await page.addInitScript((levels) => {
      localStorage.setItem(
        "mechanaria-sound",
        JSON.stringify({ sound: true, ...levels }),
      );
    }, kept);
    await open(page);
    await button(page, "Game menu").click();
    await page.getByRole("button", { name: /^Audio/ }).click();
    const volumes = page.getByRole("slider");
    await expect(volumes.nth(1)).toHaveValue(shown[0]);
    await expect(volumes.nth(2)).toHaveValue(shown[1]);
  });
}

test("changes how loud a channel plays", async ({ page }) => {
  await page.addInitScript(() => {
    const nodes: GainNode[] = [];
    const Real = window.GainNode;
    window.GainNode = class extends Real {
      constructor(context: BaseAudioContext, options?: GainOptions) {
        super(context, options);
        nodes.push(this);
      }
    };
    document.addEventListener("read-gains", () => {
      document.documentElement.dataset["gains"] = nodes
        .map((node) => node.gain.value.toFixed(2))
        .join();
    });
  });
  const gains = () =>
    page.evaluate(() => {
      document.dispatchEvent(new Event("read-gains"));
      return (document.documentElement.dataset["gains"] ?? "").split(",");
    });
  await open(page);
  // The reels' sounds are effects, which start at full.
  await spin(page).click();
  await expect.poll(gains).toContain("1.00");
  await expect.poll(gains).not.toContain("0.50");
  await button(page, "Game menu").click();
  await page.getByRole("button", { name: /^Audio/ }).click();
  await page.getByRole("slider").first().fill("50");
  await expect.poll(gains).toContain("0.50");
  await page.keyboard.press("Escape");
  await button(page, "Mute sound").click();
  await expect.poll(gains).not.toContain("0.50");
});

for (const [name, device, width, height] of [
  ["a phone", "Linux; Android 14; Pixel 7", 390, 844],
  ["an iPad held upright", "iPad; CPU OS 17_0 like Mac OS X", 768, 1024],
  ["an iPad held across", "iPad; CPU OS 17_0 like Mac OS X", 1024, 768],
] as const) {
  test.describe(`on ${name}`, () => {
    test.use({
      hasTouch: true,
      userAgent: `Mozilla/5.0 (${device}) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/604.1`,
      viewport: { width, height },
    });

    test("takes the whole screen at the first tap only", async ({ page }) => {
      await page.addInitScript(() => {
        Element.prototype.requestFullscreen = function () {
          const root = document.documentElement;
          root.dataset["asked"] = `${root.dataset["asked"] ?? ""}x`;
          return Promise.resolve();
        };
      });
      await open(page);
      await expect(button(page, "Enter full screen")).toBeVisible();
      const root = page.locator("html");
      await expect(root).not.toHaveAttribute("data-asked");
      for (const balanceAfter of ["$999.00", "$998.00"]) {
        await spin(page).tap();
        await expect(balance(page)).toHaveText(balanceAfter);
        await expect(spin(page)).toHaveAttribute("aria-label", "Spin", {
          timeout: 10_000,
        });
      }
      await expect(root).toHaveAttribute("data-asked", "x");
    });
  });
}

/** Starts Auto and waits for the pause after its first round. */
async function inThePause(page: Page) {
  const opened = await open(page);
  await startAuto(page);
  await expect(balance(page)).toHaveText("$999.00");
  return opened;
}

const middleOf = async (page: Page, control: ReturnType<typeof auto>) => {
  const box = (await control.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
};

for (const [name, control] of [
  ["End auto", auto],
  ["Spin", spin],
] as const) {
  for (const key of ["pointer", "Enter", "Space"] as const) {
    test(`ends Auto at the press of ${name} by ${key}, held past the next round`, async ({
      page,
    }) => {
      const { asked } = await inThePause(page);
      if (key === "pointer") {
        await middleOf(page, control(page));
        await page.mouse.down();
      } else {
        await control(page).focus();
        await page.keyboard.down(key);
      }
      await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
      // Well past the time at which the next round was due, with the key repeating.
      await page.waitForTimeout(3_000);
      if (key !== "pointer") await page.keyboard.down(key);
      if (key === "pointer") await page.mouse.up();
      else await page.keyboard.up(key);
      await expect(page.locator("dialog")).toBeHidden();
      await asksNoMore(page, asked);
      expect(asked).toHaveLength(1);
      // The next press is an ordinary one.
      await auto(page).click();
      await expect(page.locator("dialog")).toBeVisible();
    });
  }
}

for (const key of ["Enter", "Space"] as const) {
  test(`gives the focus to Spin when ${key} ends Auto`, async ({ page }) => {
    await inThePause(page);
    await auto(page).focus();
    await page.keyboard.press(key);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
    await expect(spin(page)).toBeFocused();
  });
}

test.describe("a finger on End auto", () => {
  test.use({ hasTouch: true });

  // The button turns off at the press, so the browser may send no click for it.
  test("ends Auto alone, and leaves Spin to a later click", async ({
    page,
  }) => {
    const { asked } = await inThePause(page);
    await auto(page).tap({ force: true });
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("dialog")).toBeHidden();
    // Past the time that a press waits for its click, and with the round over.
    await expect(spin(page)).toHaveAttribute("aria-label", "Spin");
    await page.waitForTimeout(600);
    expect(asked).toHaveLength(1);
    // As a screen reader activates it.
    await spin(page).evaluate((button: HTMLElement) => button.click());
    await expect.poll(() => asked.length).toBe(2);
  });
});

test("keeps the run that a held Enter just started", async ({ page }) => {
  await open(page);
  await auto(page).click();
  await button(page, "Start auto play").focus();
  await page.keyboard.down("Enter");
  await expect(auto(page)).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(auto(page)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
});

for (const key of ["Enter", "Space"] as const) {
  test(`does nothing on End auto when ${key} is modified`, async ({ page }) => {
    await inThePause(page);
    await auto(page).focus();
    for (const modifier of ["Shift", "Control", "Alt", "Meta"]) {
      await page.keyboard.press(`${modifier}+${key}`);
    }
    await expect(auto(page)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("dialog")).toBeHidden();
    await page.keyboard.press(key);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
  });
}

for (const [name, drag] of [
  [
    "a pointer dragged off Stop",
    async (page: Page) => {
      await middleOf(page, spin(page));
      await page.mouse.down();
      await page.mouse.move(20, 100, { steps: 4 });
      await page.mouse.up();
    },
  ],
  [
    "Space held on Stop while other keys are pressed",
    async (page: Page) => {
      await spin(page).focus();
      await page.keyboard.down("Space");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.up("Space");
    },
  ],
] as const) {
  test(`counts the win on after ${name}, and skips at the next press`, async ({
    page,
  }) => {
    await open(page, { rounds: "big-win", held: true });
    await startAuto(page);
    // Into the count of the first win, and no further.
    await expect(async () => {
      await page.clock.runFor(100);
      expect(await win(page).textContent()).not.toBe("$0.00");
    }).toPass({ intervals: [1] });
    await drag(page);
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
    await page.clock.runFor(200);
    await expect(said(page)).not.toContainText("demo credits.");
    await page.locator("canvas").click({ position: { x: 20, y: 100 } });
    await page.clock.runFor(300);
    await expect(said(page)).toContainText("demo credits.");
  });
}

for (const [name, falls, round] of [
  ["whose grid changes", false, "two-open"],
  ["that falls", true, "two-wins"],
] as const) {
  test(`counts a round ${name} once, when it is over`, async ({ page }) => {
    const { asked } = await open(page, {
      falls,
      rounds: `loss,${round},loss`,
      held: true,
    });
    await page.evaluate(() => {
      const status = document.querySelector('.sb-overlay [role="status"]')!;
      const root = document.documentElement;
      new MutationObserver(() => {
        if (status.textContent.includes("demo credits."))
          root.dataset["heard"] = `${root.dataset["heard"] ?? ""}x`;
      }).observe(status, { childList: true });
    });
    await startAuto(page, "3");
    await expect(async () => {
      await page.clock.runFor(500);
      expect(await auto(page).getAttribute("aria-pressed")).toBe("false");
    }).toPass({ intervals: [1] });
    // The last round is a loss, which says the balance alone.
    await expect(said(page)).toContainText("Balance ");
    expect(asked).toHaveLength(3);
    await expect(page.locator("html")).toHaveAttribute("data-heard", "xxx");
  });
}

/**
 * The interface alone, over a game that the test plays. A page of a game gives it no way
 * to change the balance or the bet between two rounds of Auto, so this one does.
 */
async function alone(page: Page, roundMs = 100) {
  const harness = new URL("harness", dev.resolvedUrls!.local[0]).href;
  await page.route(harness, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><canvas></canvas>",
    }),
  );
  await page.goto(harness);
  await page.evaluate(async (roundMs) => {
    // From the harness, `..` is the root that Vite serves the source from.
    const { mountControls } = await import("../src/page-controls-view.ts");
    const root = document.documentElement;
    let balance = 100_000;
    let bet = 100;
    let roundId = 0;
    let phase: "idle" | "spinning" = "idle";
    const view = mountControls({
      page: document,
      canvas: document.querySelector("canvas")!,
      title: "Harness",
      rules: [],
      read: () => ({
        ready: true,
        phase,
        roundId,
        balance,
        bet,
        bets: [100, 500],
        shownWin: 0,
        word: "Win",
        settled: { amount: 0, aboveBet: false },
        disconnected: false,
        autoAllowed: true,
        awaiting: false,
        quickStop: false,
        canStopSoon: false,
        landsIn: -1,
      }),
      spin() {
        balance -= bet;
        roundId += 1;
        phase = "spinning";
        root.dataset["rounds"] = String(roundId);
        setTimeout(() => (phase = "idle"), roundMs);
        return true;
      },
      // At once, and not a moment later as the engine does: only what the interface
      // itself makes of a press then keeps it from paying for the next round.
      skip: () => (phase = "idle"),
      stopReels() {},
      chooseBet() {},
      money: (hundredths) => "$" + (hundredths / 100).toFixed(2),
      now: () => performance.now(),
    });
    view.show();
    setInterval(view.sync, 20);
    document.addEventListener("more-bet", () => (bet = 500));
    document.addEventListener("less-balance", () => (balance = 50));
  }, roundMs);
}

for (const [name, change] of [
  ["a bet that would pass the loss limit", "more-bet"],
  ["a balance below the bet", "less-balance"],
] as const) {
  test(`asks for no round of Auto with ${name}`, async ({ page }) => {
    server = createServer(serverPort);
    await alone(page);
    await startAuto(page, "Unlimited", "$2.00");
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-rounds", "1");
    // The first round is over, and the next is not yet due.
    await page.waitForTimeout(500);
    await page.evaluate(
      (type) => document.dispatchEvent(new Event(type)),
      change,
    );
    await expect(auto(page)).toHaveAttribute("aria-pressed", "false");
    await page.waitForTimeout(3_000);
    await expect(root).toHaveAttribute("data-rounds", "1");
  });
}

// The button of Auto has the focus of a keyboard, and is off once the run ends.
// A balance below the bet turns Spin off too. Between two rounds Bet is not yet to be
// used either, and the menu is then the way on.
for (const [change, next] of [
  ["more-bet", ".sb-play"],
  ["less-balance", ".sb-menu"],
] as const) {
  test(`keeps the focus in the interface when Auto ends by ${change}`, async ({
    page,
  }) => {
    server = createServer(serverPort);
    await alone(page);
    await startAuto(page, "Unlimited", "$2.00");
    await expect(page.locator("html")).toHaveAttribute("data-rounds", "1");
    await auto(page).focus();
    await page.waitForTimeout(500);
    await page.evaluate(
      (type) => document.dispatchEvent(new Event(type)),
      change,
    );
    await expect(auto(page)).toBeDisabled();
    await expect(page.locator(next)).toBeFocused();
  });
}

// After a round that runs longer than the shortest time between two, Bet is to be used.
for (const by of ["Auto", "a spin by hand"] as const) {
  test(`gives the focus to Bet when ${by} leaves too little for a round`, async ({
    page,
  }) => {
    server = createServer(serverPort);
    await alone(page, 3_500);
    if (by === "Auto") {
      await startAuto(page);
      await expect(page.locator("html")).toHaveAttribute("data-rounds", "1");
      await auto(page).focus();
    } else {
      await spin(page).focus();
      await page.keyboard.press("Enter");
    }
    await page.evaluate(() =>
      document.dispatchEvent(new Event("less-balance")),
    );
    await expect(spin(page)).toBeDisabled();
    await expect(page.locator(".sb-bet")).toBeFocused();
  });
}

// The page follows frames only while the interface is busy. The time that it waits for
// can pass between a paint and the question, and no frame would then turn Bet on again.
test("stays busy while the controls are painted as waiting", async ({
  page,
}) => {
  server = createServer(serverPort);
  await alone(page);
  const left = await page.evaluate(async () => {
    const { mountControls } = await import("../src/page-controls-view.ts");
    document.body.innerHTML = "<canvas></canvas>";
    let time = 0;
    let step = 0;
    let roundId = 0;
    const view = mountControls({
      page: document,
      canvas: document.querySelector("canvas")!,
      title: "Harness",
      rules: [],
      read: () => ({
        ready: true,
        phase: "idle",
        roundId,
        balance: 100_000,
        bet: 100,
        bets: [100],
        shownWin: 0,
        word: "Win",
        settled: { amount: 0, aboveBet: false },
        disconnected: false,
        autoAllowed: true,
        awaiting: false,
        quickStop: false,
        canStopSoon: false,
        landsIn: -1,
      }),
      spin() {
        roundId += 1;
        return true;
      },
      skip() {},
      stopReels() {},
      chooseBet() {},
      money: (hundredths) => "$" + (hundredths / 100).toFixed(2),
      // With a step, the time moves on at every reading.
      now: () => (time += step),
    });
    view.show();
    const bets = document.querySelectorAll<HTMLButtonElement>(".sb-bet");
    const bet = bets[bets.length - 1]!;
    document.querySelectorAll<HTMLButtonElement>(".sb-play")[0]!.click();
    // The round began at 0, so the wait ends at 2800: after the reading of the next
    // paint, and before that of the question.
    time = 2798;
    step = 1;
    view.sync();
    const busy = view.isBusy();
    // The page follows one frame more while the interface says that it is busy.
    if (busy) view.sync();
    return { paintedOff: bet.disabled, busy };
  });
  // Either Bet is on, or the interface is still busy and another frame paints it.
  expect(left.paintedOff && !left.busy).toBe(false);
});

// The shortest time between two rounds has passed, and the round still runs.
test("starts no round by the picture when a skip ends one at once", async ({
  page,
}) => {
  server = createServer(serverPort);
  await alone(page, 60_000);
  const root = page.locator("html");
  await spin(page).click();
  await expect(root).toHaveAttribute("data-rounds", "1");
  await page.waitForTimeout(3_000);
  await page.locator("canvas").click({ position: { x: 5, y: 5 } });
  await expect(spin(page)).toHaveAttribute("aria-label", "Spin");
  await expect(root).toHaveAttribute("data-rounds", "1");
});

test.describe("standalone page", () => {
  let site: PreviewServer;

  test.beforeAll(async () => {
    const own = join(temp, "standalone");
    await mkdir(own);
    const game = await copyGame(own, "opening-six");
    await shortStops(game);
    await withSharedInterface(game);
    await writeFile(
      join(game, "page.json"),
      JSON.stringify({
        schemaVersion: 1,
        controls: true,
        recordedRounds: [{ round: "just-the-bet", label: "Even" }],
      }),
    );
    const outDir = join(temp, "standalone-page");
    await promisify(execFile)(
      process.execPath,
      [join(dirname(configFile), "build-game.mjs"), "--standalone"],
      {
        cwd: dirname(configFile),
        env: {
          ...process.env,
          MECHANARIA_GAME: game,
          MECHANARIA_OUT: outDir,
        },
      },
    );
    site = await preview({
      configFile: false,
      logLevel: "silent",
      build: { outDir },
      preview: { port: 0 },
    });
  });

  test.afterAll(async () => {
    await site.close();
  });

  test("starts over when the demo has run out, also in a tab opened again", async ({
    page,
  }) => {
    await page.goto(site.resolvedUrls!.local[0]!);
    await expect(spin(page)).toBeEnabled({ timeout: 30_000 });
    // As after a demo that was played down to less than a bet.
    await page.evaluate(() => {
      const key = Object.keys(sessionStorage).find((one) =>
        one.startsWith("mechanaria:standalone:"),
      )!;
      const kept = JSON.parse(sessionStorage.getItem(key)!) as object;
      sessionStorage.setItem(
        key,
        JSON.stringify({ ...kept, balance: "50", answers: [] }),
      );
    });
    await page.reload();
    await expect(balance(page)).toHaveText("$0.50", { timeout: 30_000 });
    const reset = button(page, "Reset demo");
    await expect(reset).toBeEnabled();
    await expect(reset).toContainText("Low balance");
    await reset.click();
    await expect(balance(page)).toHaveText("$1,000.00");
    await expect(button(page, "Auto play")).toBeEnabled();
    await expect(spin(page)).toBeEnabled();
    await expect(page.locator(".sb-result")).toHaveAttribute(
      "data-kind",
      "none",
    );
    await page.reload();
    await expect(balance(page)).toHaveText("$1,000.00", { timeout: 30_000 });
  });

  test("keeps its recorded rounds clear of every control", async ({ page }) => {
    await page.goto(site.resolvedUrls!.local[0]!);
    await expect(spin(page)).toBeEnabled({ timeout: 30_000 });
    const even = button(page, "Even");
    await expect(even).toBeEnabled();
    await expect(page.locator("#ds-info-btn, #ds-fs")).toHaveCount(0);
    for (const [width, height] of [
      [360, 640],
      [667, 375],
      [1280, 720],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(async () => {
        const round = (await even.boundingBox())!;
        const controls = page.locator(
          ".sb-credit, .sb-actions button:visible, .sb-controls > *:visible",
        );
        for (const control of await controls.all()) {
          const box = (await control.boundingBox())!;
          expect(
            round.x < box.x + box.width &&
              box.x < round.x + round.width &&
              round.y < box.y + box.height &&
              box.y < round.y + round.height,
          ).toBe(false);
        }
      }).toPass();
    }
    await even.click();
    await expect(said(page)).toContainText("Returned $1.00.", {
      timeout: 10_000,
    });
  });
});
