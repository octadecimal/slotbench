import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const port = Number(process.env.ANIMATICA_E2E_PORT ?? 5296);
const url = `http://127.0.0.1:${port.toString()}`;
const pocketRoot = resolve(import.meta.dirname, "../../libs/mechanaria/games/pocket-lines");

function loadPocketBundle() {
  const scene = JSON.parse(readFileSync(resolve(pocketRoot, "scene/scene.json"), "utf8"));
  const sha = scene.animation?.motion;
  const motion = sha
    ? JSON.parse(readFileSync(resolve(pocketRoot, `scene/motion-${sha.slice(0, 8)}.json`), "utf8"))
    : { schemaVersion: 1, rigs: [], clips: [] };
  const manifest = JSON.parse(readFileSync(resolve(pocketRoot, "assets/manifest.json"), "utf8"));
  const pictureFiles = {};
  const pictureBytes = new Map();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(resolve(pocketRoot, "assets", entry.levels[0].file));
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }
  return { scene, motion, motionChecksum: sha, pictureFiles, pictureBytes };
}

function stats(arr) {
  if (arr.length === 0) return { p50: 0, p95: 0 };
  const sorted = [...arr].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  return { p50: Number(p50.toFixed(2)), p95: Number(p95.toFixed(2)) };
}

function makeCoins(id, rate, lifeMs = 1700) {
  return {
    kind: "effect",
    id,
    name: id,
    place: { kind: "screen" },
    length: null,
    recipe: {
      kind: "particles",
      emission: { kind: "stream", rate },
      life: [lifeMs, lifeMs],
      speed: [80, 180],
      angle: [Math.PI / 2 - 0.36, Math.PI / 2 + 0.36],
      drag: 0.25,
      gravity: 560,
      spin: [-6, 6],
      spread: [900, 20],
      size: [[0, 22], [0.15, 36], [1, 32]],
      opacity: [[0, 1], [0.85, 1], [1, 0]],
      color: [[0, 0xffc53a], [1, 0xd98a1c]],
      sprite: { kind: "shape", shape: "coin" },
    },
  };
}

const bundle = loadPocketBundle();
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);

await page.route("**/scene-store", async (route) => {
  if (route.request().method() === "PUT") {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        revision: "rev-2",
        scene: bundle.scene,
        motion: bundle.motion,
        motionChecksum: bundle.motionChecksum,
        pictureFiles: bundle.pictureFiles,
      }),
    });
    return;
  }
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      scene: bundle.scene,
      motion: bundle.motion,
      motionChecksum: bundle.motionChecksum,
      revision: "rev-1",
      pictureFiles: bundle.pictureFiles,
      title: "Pocket Lines",
    }),
  });
});

await page.route("**/scene-store/pictures/*", async (route) => {
  const id = route.request().url().split("/").at(-1) ?? "";
  const bytes = bundle.pictureBytes.get(id);
  if (!bytes) {
    await route.fulfill({ status: 404, body: "Not found" });
    return;
  }
  await route.fulfill({ status: 200, contentType: "image/png", body: bytes });
});

await page.goto(url);
await page.waitForSelector(".rail-list .row");

async function measureCase(label, rate, setupFn) {
  for (const cpuRate of [4, 6]) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
    await setupFn();
    await page.evaluate(() => window.__animatica?.resetLiveStats());
    await page.waitForTimeout(900);
    const durations = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.drawDurationsMs ?? [],
    );
    const { p50, p95 } = stats(durations);
    console.log(`${label} (${cpuRate}x CPU): p50=${p50}ms, p95=${p95}ms (n=${durations.length})`);
  }
}

// Measure each of the 5 recipes alone + all together + coins at 100/200/400/800
await measureCase("coins-default", 4, async () => {
  await page.locator(".rail-list .row").first().click();
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("dialog", { name: "New clip for the scene" }).getByRole("button", { name: /^Coins/ }).click();
});

for (const count of [100, 200, 400]) {
  await measureCase(`coins-${count}`, 4, async () => {
    await page.evaluate((c) => {
      const clip = {
        kind: "effect",
        id: `m-coins-${c}`,
        name: `coins-${c}`,
        place: { kind: "screen" },
        length: null,
        recipe: {
          kind: "particles",
          emission: { kind: "stream", rate: c },
          life: [1000, 1000],
          speed: [80, 180],
          angle: [1.21, 1.93],
          drag: 0.25,
          gravity: 560,
          spin: [-6, 6],
          spread: [900, 20],
          size: [[0, 22], [0.15, 36], [1, 32]],
          opacity: [[0, 1], [0.85, 1], [1, 0]],
          color: [[0, 0xffc53a], [1, 0xd98a1c]],
          sprite: { kind: "shape", shape: "coin" },
        },
      };
      window.__animatica?.runCommand({ kind: "add-clip", clip });
    }, count);
  });
}

await browser.close();
void makeCoins;
