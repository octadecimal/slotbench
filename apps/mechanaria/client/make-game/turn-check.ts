import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "@playwright/test";
import { engineFields } from "mechanaria-engine-core/engine";
import sharp from "sharp";

const repoRoot = resolve(import.meta.dirname, "../../../..");
const defaultClientPort = Number(
  process.env["MECHANARIA_CLIENT_E2E_PORT"] ?? "5650",
);
const defaultServerPort = Number(
  process.env["MECHANARIA_SERVER_E2E_PORT"] ?? "5651",
);
const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export const TURN_SIZE_PAIRS: readonly (readonly [
  ViewportSize,
  ViewportSize,
])[] = [
  [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ],
  [
    { width: 768, height: 1024 },
    { width: 1280, height: 720 },
  ],
];

export interface RecordedSoundEvent {
  readonly sound: string;
  readonly atMs: number;
}

export interface TurnRunRecord {
  readonly steps: readonly Record<string, unknown>[];
  readonly finalModel: Readonly<Record<string, unknown>>;
  readonly sounds: readonly RecordedSoundEvent[];
  readonly requests: number;
  readonly sameCanvas: boolean;
  readonly consoleErrors: readonly string[];
  readonly pageErrors: readonly string[];
  readonly failedRequests: readonly string[];
  readonly restLayout: ViewportSize;
}

export interface PictureCheck {
  readonly different: number;
  readonly largest: number;
  readonly blankOrBlack: boolean;
}

export function formatViewport({ width, height }: ViewportSize): string {
  return `${width} x ${height}`;
}

export function compareTurnRuns(
  roundName: string,
  size: ViewportSize,
  baseline: TurnRunRecord,
  turned: TurnRunRecord,
  pictureCheck: PictureCheck,
): string | undefined {
  const prefix = `round ${roundName}, ${formatViewport(size)}:`;
  if (!turned.sameCanvas) {
    return `${prefix} the canvas element was replaced during the turn`;
  }
  if (turned.consoleErrors.length > 0) {
    return `${prefix} console error: ${turned.consoleErrors[0]}`;
  }
  if (turned.pageErrors.length > 0) {
    return `${prefix} page error: ${turned.pageErrors[0]}`;
  }
  if (turned.failedRequests.length > 0) {
    return `${prefix} failed request: ${turned.failedRequests[0]}`;
  }
  if (turned.requests !== baseline.requests) {
    return `${prefix} expected ${baseline.requests} spin request(s) but saw ${turned.requests}`;
  }
  if (JSON.stringify(turned.steps) !== JSON.stringify(baseline.steps)) {
    return `${prefix} round steps or model values differed after turning`;
  }
  if (
    JSON.stringify(turned.finalModel) !== JSON.stringify(baseline.finalModel)
  ) {
    return `${prefix} final model values differed after turning`;
  }
  const soundDiff = findSoundDifference(baseline.sounds, turned.sounds);
  if (soundDiff) {
    return `${prefix} ${soundDiff}`;
  }
  if (pictureCheck.blankOrBlack) {
    return `${prefix} the picture at rest is empty or all black`;
  }
  if (pictureCheck.different > 0 && pictureCheck.largest > 4) {
    return `${prefix} the picture at rest differs from opening in that layout (${pictureCheck.different} pixel(s), max delta ${pictureCheck.largest})`;
  }
  return undefined;
}

function findSoundDifference(
  baseline: readonly RecordedSoundEvent[],
  turned: readonly RecordedSoundEvent[],
): string | undefined {
  const baseCounts = new Map<string, number>();
  for (const { sound } of baseline) {
    baseCounts.set(sound, (baseCounts.get(sound) ?? 0) + 1);
  }
  const turnCounts = new Map<string, number>();
  for (const { sound } of turned) {
    turnCounts.set(sound, (turnCounts.get(sound) ?? 0) + 1);
  }
  for (const [sound, count] of turnCounts) {
    const baseCount = baseCounts.get(sound) ?? 0;
    if (count > baseCount) {
      const extra = turned.filter((s) => s.sound === sound)[baseCount];
      const at = extra ? ` at ${extra.atMs.toLocaleString("en-US")} ms` : "";
      return `the sound ${sound} came once more after the turn${at}`;
    }
  }
  for (const [sound, baseCount] of baseCounts) {
    const count = turnCounts.get(sound) ?? 0;
    if (count < baseCount) {
      return `the sound ${sound} was missing after the turn (${count} vs ${baseCount})`;
    }
  }
  for (let i = 0; i < baseline.length; i += 1) {
    const b = baseline[i]!;
    const t = turned[i]!;
    if (b.sound !== t.sound) {
      return `sound #${i + 1} was ${t.sound} instead of ${b.sound} at ${t.atMs.toLocaleString("en-US")} ms`;
    }
  }
  return undefined;
}

export async function isImageBlankOrBlack(png: Buffer): Promise<boolean> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width === 0 || info.height === 0) return true;
  for (let i = 0; i < data.length; i += 4) {
    if (
      (data[i] ?? 0) > 0 ||
      (data[i + 1] ?? 0) > 0 ||
      (data[i + 2] ?? 0) > 0
    ) {
      return false;
    }
  }
  return true;
}

async function comparePictures(
  ours: Buffer,
  theirs: Buffer,
): Promise<{ readonly different: number; readonly largest: number }> {
  const [one, other] = await Promise.all([
    sharp(ours).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(theirs).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  if (
    one.info.width !== other.info.width ||
    one.info.height !== other.info.height
  ) {
    return {
      different: Math.max(
        one.info.width * one.info.height,
        other.info.width * other.info.height,
      ),
      largest: 255,
    };
  }
  let different = 0;
  let largest = 0;
  const pixels = one.info.width * one.info.height;
  for (let i = 0; i < pixels; i += 1) {
    let diff = 0;
    for (let c = 0; c < 4; c += 1) {
      const idx = i * 4 + c;
      const apart = Math.abs((one.data[idx] ?? 0) - (other.data[idx] ?? 0));
      if (apart > diff) diff = apart;
    }
    if (diff > 0) different += 1;
    if (diff > largest) largest = diff;
  }
  return { different, largest };
}

function waitForOutput(
  proc: ReturnType<typeof spawn>,
  pattern: RegExp,
  timeoutMs = 20_000,
) {
  return new Promise<string>((res, rej) => {
    let out = "";
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout?.off("data", onData);
      proc.stderr?.off("data", onData);
      proc.off("exit", onExit);
      proc.off("error", onError);
    };
    const timer = setTimeout(() => {
      cleanup();
      rej(new Error(`Timeout waiting for ${pattern}\n${out}`));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      const clean = out.replace(ansiPattern, "");
      if (pattern.test(clean)) {
        cleanup();
        res(clean);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      rej(
        new Error(
          `Process exited (${String(code ?? signal)}) before ${pattern}\n${out}`,
        ),
      );
    };
    const onError = (error: Error) => {
      cleanup();
      rej(new Error(`Process failed to start: ${error.message}\n${out}`));
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.once("exit", onExit);
    proc.once("error", onError);
  });
}

async function startServer(
  gameFolder: string,
  dataDir: string,
  serverPort: number,
  rounds: string,
) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv["NODE_ENV"];
  const proc = spawn(
    process.execPath,
    [
      "apps/mechanaria/server/src/played.test-support.ts",
      "--game",
      gameFolder,
      "--data",
      dataDir,
      "--port",
      String(serverPort),
      "--rounds",
      rounds,
    ],
    { cwd: repoRoot, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  await waitForOutput(proc, /http:\/\/127\.0\.0\.1:/);
  return {
    stop() {
      proc.kill();
    },
  };
}

async function startClient(
  gameFolder: string,
  clientPort: number,
  serverPort: number,
) {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv["NODE_ENV"];
  const proc = spawn(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "--port",
      String(clientPort),
      "--bypass-lock",
    ],
    {
      cwd: resolve(repoRoot, "apps/mechanaria/client"),
      env: {
        ...childEnv,
        MECHANARIA_GAME: gameFolder,
        MECHANARIA_SERVER_PORT: String(serverPort),
        MECHANARIA_CLIENT_PORT: String(clientPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    await waitForOutput(proc, new RegExp(`127\\.0\\.0\\.1:${clientPort}`));
  } catch (error) {
    proc.kill();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${clientPort}/`,
    async stop() {
      proc.kill();
      await new Promise((r) => setTimeout(r, 300));
    },
  };
}

function listRecordedRounds(gameFolder: string): string[] {
  const roundsDir = join(gameFolder, "math", "rounds");
  if (!existsSync(roundsDir)) {
    throw new Error(`No recorded rounds directory at ${roundsDir}`);
  }
  const names = readdirSync(roundsDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => basename(file, ".json"))
    .sort();
  if (names.length === 0) {
    throw new Error(`No recorded rounds found in ${roundsDir}`);
  }
  return names;
}

const speakerInitScript = `
  window.startedSounds = [];
  const start = Reflect.get(AudioBufferSourceNode.prototype, "start");
  Reflect.set(AudioBufferSourceNode.prototype, "start", function (...given) {
    const duration = (this.buffer && this.buffer.duration) || 0;
    window.startedSounds.push(Math.round(duration * 1000));
    return Reflect.apply(start, this, given);
  });
`;

interface BrowserTurnHandle {
  readonly __turnSteps?: Record<string, unknown>[];
  readonly __turnGame?: { model: { read(k: string): unknown } };
  readonly __turnSameCanvas?: () => boolean;
  readonly startedSounds?: readonly number[];
}

const FIXED_EPOCH = 1_700_000_000_000;

async function holdClock(page: Page): Promise<void> {
  await page.clock.pauseAt(FIXED_EPOCH + 60_000);
}

async function readSoundsInOrder(
  page: Page,
  sounds: Readonly<Record<string, { readonly seconds: number }>>,
): Promise<readonly string[]> {
  const ids = new Map(
    Object.entries(sounds).map(([id, { seconds }]) => [
      Math.round(seconds * 1000),
      id,
    ]),
  );
  const lengths = await page.evaluate(
    () => (globalThis as unknown as BrowserTurnHandle).startedSounds ?? [],
  );
  return lengths.map((length) => ids.get(length) ?? `${length} ms`);
}

async function openInstrumentedPage(
  page: Page,
  url: string,
  size: ViewportSize,
) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("requestfailed", (req) =>
    failedRequests.push(
      `${req.url()} (${req.failure()?.errorText ?? "failed"})`,
    ),
  );

  await page.setViewportSize(size);
  await page.addInitScript({ content: speakerInitScript });
  await page.route(
    (u) => u.pathname === "/src/index.ts",
    (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: [
          'import { loadPageGame } from "/src/game-files.ts";',
          'import { openGame } from "/src/open-game.ts";',
          "window.__turnSteps = [];",
          "const game = await openGame(document, loadPageGame(document));",
          "window.__turnGame = game;",
          'const canvas = document.querySelector("canvas");',
          'window.__turnSameCanvas = () => canvas !== null && canvas === document.querySelector("canvas");',
          "const readSnap = () => ({",
          '  cursor: game.model.read("round.cursor"),',
          '  lifecycle: game.model.read("lifecycle"),',
          '  win: game.model.read("shown.win"),',
          '  balance: game.model.read("shown.balance"),',
          '  grid: game.model.read("shown.grid"),',
          "});",
          'game.model.subscribe(["round.cursor"], () => {',
          "  window.__turnSteps.push(readSnap());",
          "});",
        ].join("\n"),
      }),
  );
  await holdClock(page);
  const ready = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/session" && res.ok(),
  );
  await page.goto(url);
  await ready;
  await page.waitForFunction(() => {
    const win = globalThis as unknown as BrowserTurnHandle;
    return win.__turnGame?.model.read("lifecycle") === "idle";
  });
  await page.clock.runFor(3000);
  return { consoleErrors, pageErrors, failedRequests };
}

export async function runTurnCheck(options: {
  readonly gameFolder: string;
  readonly clientPort?: number;
  readonly serverPort?: number;
  readonly rounds?: readonly string[];
  readonly log?: (line: string) => void;
}): Promise<{ readonly ok: boolean; readonly lines: readonly string[] }> {
  const gameFolder = resolve(options.gameFolder);
  const clientPort = options.clientPort ?? defaultClientPort;
  const serverPort = options.serverPort ?? defaultServerPort;
  const log = options.log ?? ((line: string) => console.log(line));
  const roundNames = options.rounds ?? listRecordedRounds(gameFolder);
  const manifest = JSON.parse(
    readFileSync(join(gameFolder, "assets", "manifest.json"), "utf8"),
  ) as {
    readonly sounds: Readonly<Record<string, { readonly seconds: number }>>;
  };

  const tempDir = await mkdtemp(join(tmpdir(), "mechanaria-turn-check-"));
  const client = await startClient(gameFolder, clientPort, serverPort);
  const browser = await chromium.launch({
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const lines: string[] = [];
  let allOk = true;

  try {
    const context = await browser.newContext();
    try {
      const playOnce = async (
        roundName: string,
        sizePair: readonly [ViewportSize, ViewportSize],
        turns: boolean,
      ): Promise<{
        readonly record: TurnRunRecord;
        readonly restPng: Buffer;
      }> => {
        const server = await startServer(
          gameFolder,
          tempDir,
          serverPort,
          roundName,
        );
        const page = await context.newPage();
        let spinRequests = 0;
        try {
          await page.clock.install({ time: FIXED_EPOCH });
          const { consoleErrors, pageErrors, failedRequests } =
            await openInstrumentedPage(page, client.url, sizePair[0]);
          await page.route("**/api/spin", async (route) => {
            spinRequests += 1;
            await route.continue();
          });

          await page.keyboard.press("Space");
          await page.waitForFunction(
            () =>
              (
                globalThis as unknown as BrowserTurnHandle
              ).__turnGame?.model.read("lifecycle") === "presenting",
          );

          const soundLog: RecordedSoundEvent[] = [];
          let lastSoundCount = 0;
          let elapsed = 0;
          let sizeIndex = 0;
          const recordSounds = async () => {
            const ordered = await readSoundsInOrder(page, manifest.sounds);
            while (lastSoundCount < ordered.length) {
              soundLog.push({
                sound: ordered[lastSoundCount]!,
                atMs: elapsed,
              });
              lastSoundCount += 1;
            }
          };

          for (let step = 0; step < 60; step += 1) {
            await page.clock.runFor(500);
            elapsed += 500;
            await recordSounds();
            if (turns) {
              sizeIndex = 1 - sizeIndex;
              await page.setViewportSize(sizePair[sizeIndex]!);
              await page.locator("canvas").screenshot();
              await recordSounds();
            }
            const lifecycle = await page.evaluate(() =>
              (
                globalThis as unknown as BrowserTurnHandle
              ).__turnGame?.model.read("lifecycle"),
            );
            if (lifecycle === "idle") break;
          }

          if (turns && sizeIndex !== 0) {
            await page.setViewportSize(sizePair[0]);
          }
          await page.clock.runFor(6000);
          await recordSounds();

          const restLayout = sizePair[0];
          const restPng = await page.locator("canvas").screenshot();
          const { steps, finalModel, sameCanvas } = await page.evaluate(
            (fields) => {
              const win = globalThis as unknown as BrowserTurnHandle;
              const finalModel = Object.fromEntries(
                fields.map((f) => [f, win.__turnGame?.model.read(f)]),
              );
              return {
                steps: win.__turnSteps ?? [],
                finalModel,
                sameCanvas: win.__turnSameCanvas?.() ?? false,
              };
            },
            [...Object.keys(engineFields), "chosen.bet", "shown.grid"],
          );

          return {
            restPng,
            record: {
              steps,
              finalModel,
              sounds: soundLog,
              requests: spinRequests,
              sameCanvas,
              consoleErrors,
              pageErrors,
              failedRequests,
              restLayout,
            },
          };
        } finally {
          await page.close();
          server.stop();
        }
      };

      for (const roundName of roundNames) {
        for (const pair of TURN_SIZE_PAIRS) {
          const base = await playOnce(roundName, pair, false);
          const turned = await playOnce(roundName, pair, true);
          const compared = await comparePictures(turned.restPng, base.restPng);
          const blankOrBlack =
            (await isImageBlankOrBlack(base.restPng)) ||
            (await isImageBlankOrBlack(turned.restPng));
          const diff = compareTurnRuns(
            roundName,
            pair[0],
            base.record,
            turned.record,
            {
              different: compared.different,
              largest: compared.largest,
              blankOrBlack,
            },
          );
          const line =
            diff ??
            `round ${roundName}, ${formatViewport(pair[0])}: ok (${turned.record.steps.length} steps, ${turned.record.sounds.length} sounds)`;
          lines.push(line);
          log(line);
          if (diff) allOk = false;
        }
      }
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
    await client.stop();
    await rm(tempDir, { recursive: true, force: true });
  }

  return { ok: allOk, lines };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isMainModule()) {
  const gameArg = process.argv[2];
  if (!gameArg) {
    console.error("Usage: node make-game/turn-check.ts <game-folder>");
    process.exit(1);
  }
  const result = await runTurnCheck({ gameFolder: gameArg });
  process.exit(result.ok ? 0 : 1);
}
