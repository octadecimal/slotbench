import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createReadyEffect } from "@slotbench/animatica-document";
import { chromium } from "@playwright/test";

const port = Number(process.env.ANIMATICA_E2E_PORT ?? 5398);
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

async function measureClips(label, clips, cpuRates = [4, 6]) {
  for (const cpuRate of cpuRates) {
    await page.goto(url);
    await page.locator(".meter").waitFor();
    const hasGpuTimer = await page.evaluate(() => {
      const c = document.createElement("canvas");
      const gl = c.getContext("webgl2");
      return Boolean(gl?.getExtension("EXT_disjoint_timer_query_webgl2"));
    });
    await page.evaluate((list) => {
      for (const clip of list) {
        window.__animatica?.runCommand({ kind: "add-clip", clip });
      }
      if (list.length > 1) {
        window.__animatica?.runCommand({
          kind: "add-clip",
          clip: {
            kind: "sequence",
            id: "m-seq-idle",
            name: "idle",
            length: 10000,
            markers: [],
            blocks: list.map((c, i) => ({
              id: `b-${i}`,
              clipId: c.id,
              start: 0,
              length: 10000,
              place: c.place,
            })),
          },
        });
      }
    }, clips);

    const elementsBtn = page.getByRole("button", { name: "Elements" });
    if (await elementsBtn.isVisible()) await elementsBtn.click();
    await page.getByRole("navigation", { name: "Scene elements" }).getByRole("button", { name: /^The scene/ }).click();
    if (clips.length === 1) {
      await page.locator(".clips .clip", { hasText: clips[0].name }).first().click();
    } else if (clips.length > 1) {
      await page.locator(".clips .clip", { hasText: "idle" }).first().click();
    }

    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
    const playBtn = page.getByRole("button", { name: "Play" });
    if ((await playBtn.isVisible()) && (await playBtn.isEnabled())) {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.resetLiveStats());
    await page.waitForTimeout(4000);
    const liveStats = await page.evaluate(() => window.__animatica?.getLiveStats());
    const durations = liveStats?.drawDurationsMs ?? [];
    const intervals = liveStats?.frameIntervalsMs ?? [];
    const { p50, p95 } = stats(durations);
    const fpsArr = intervals.filter((ms) => ms > 0).map((ms) => 1000 / ms);
    const sortedFps = [...fpsArr].sort((a, b) => a - b);
    const fpsMid = Number((sortedFps[Math.floor(sortedFps.length * 0.5)] ?? 0).toFixed(1));
    const fpsLow = Number((sortedFps[Math.floor(sortedFps.length * 0.05)] ?? 0).toFixed(1));
    console.log(
      `${label} (${cpuRate}x CPU, gpuTimer=${hasGpuTimer}): p50=${p50}ms, p95=${p95}ms, fps50=${fpsMid}, fpsLow5%=${fpsLow} (n=${durations.length})`,
    );
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
}

await measureClips("baseline-no-fx", [], [1]);

for (const kind of ["glow", "sheen"]) {
  for (const count of [1, 5, 15]) {
    const clips = [];
    for (let i = 0; i < count; i += 1) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      const base = createReadyEffect(kind, `m-${kind}-${i}`, `m-${kind}-${i}`);
      clips.push({ ...base, length: null, place: { kind: "reel", column: col, row } });
    }
    await measureClips(`${kind}-${count}-reels`, clips, [1]);
  }
}

await browser.close();
