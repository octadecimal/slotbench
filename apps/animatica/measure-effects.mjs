import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createReadyEffect } from "@slotbench/animatica-document";
import { chromium } from "@playwright/test";

const port = Number(process.env.ANIMATICA_E2E_PORT ?? 5398);
const url = `http://127.0.0.1:${port.toString()}`;
const pocketRoot = resolve(
  import.meta.dirname,
  "../../libs/mechanaria/games/pocket-lines",
);

function loadPocketBundle() {
  const scene = JSON.parse(
    readFileSync(resolve(pocketRoot, "scene/scene.json"), "utf8"),
  );
  const sha = scene.animation?.motion;
  const motion = sha
    ? JSON.parse(
        readFileSync(
          resolve(pocketRoot, `scene/motion-${sha.slice(0, 8)}.json`),
          "utf8",
        ),
      )
    : { schemaVersion: 1, rigs: [], clips: [] };
  const manifest = JSON.parse(
    readFileSync(resolve(pocketRoot, "assets/manifest.json"), "utf8"),
  );
  const pictureFiles = {};
  const pictureBytes = new Map();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(
      resolve(pocketRoot, "assets", entry.levels[0].file),
    );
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

function makeCoinsWithTargetInAir(targetInAir, id) {
  // With life [2000, 2000] and endless stream, rate = targetInAir / 2 puts targetInAir pieces in the air.
  const base = createReadyEffect(
    "coins",
    id,
    id,
    bundle.scene.layouts.landscape.size,
  );
  if (base.recipe.kind !== "particles") throw new Error("expected particles");
  return {
    ...base,
    length: null,
    recipe: {
      ...base.recipe,
      life: [2000, 2000],
      emission: { kind: "stream", rate: targetInAir / 2 },
    },
  };
}

const bundle = loadPocketBundle();
const browser = await chromium.launch({
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
});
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

async function measureClips(
  label,
  clips,
  { cpuRates = [4, 6], warmupMs = 2200, expectParticles = false } = {},
) {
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
        const blocks = [];
        for (let i = 0; i < list.length; i += 1) {
          const c = list[i];
          if (
            c.kind === "effect" &&
            c.recipe.kind === "particles" &&
            c.recipe.emission.kind === "burst" &&
            c.length !== null
          ) {
            // Repeat finite bursts across the full 12 s sequence so they stay active during measurement.
            const stride = Math.max(c.length, 1000);
            for (let start = 0; start < 12000; start += stride) {
              blocks.push({
                id: `b-${i}-${start}`,
                clipId: c.id,
                start,
                length: Math.min(c.length, 12000 - start),
                place: c.place,
              });
            }
          } else {
            blocks.push({
              id: `b-${i}`,
              clipId: c.id,
              start: 0,
              length: 12000,
              place: c.place,
            });
          }
        }
        window.__animatica?.runCommand({
          kind: "add-clip",
          clip: {
            kind: "sequence",
            id: "m-seq-all",
            name: "measure-all",
            length: 12000,
            markers: [],
            blocks,
          },
        });
      }
    }, clips);

    const elementsBtn = page.getByRole("button", { name: "Elements" });
    if (await elementsBtn.isVisible()) await elementsBtn.click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    if (clips.length === 1) {
      await page
        .locator(".clips .clip", { hasText: clips[0].name })
        .first()
        .click();
    } else if (clips.length > 1) {
      await page
        .locator(".clips .clip", { hasText: "measure-all" })
        .first()
        .click();
    }

    // Warm up at 1x CPU so particle streams reach steady-state count in the air before throttling.
    if (warmupMs > 0 && clips.length > 0) {
      await page.waitForTimeout(warmupMs);
    }

    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
    await page.evaluate(() => window.__animatica?.resetLiveStats());
    await page.waitForTimeout(4000);
    const liveStats = await page.evaluate(() =>
      window.__animatica?.getLiveStats(),
    );
    const durations = liveStats?.drawDurationsMs ?? [];
    const intervals = liveStats?.frameIntervalsMs ?? [];
    const particleSamples = liveStats?.particleCountSamples ?? [];
    if (durations.length === 0) {
      throw new Error(`${label} (${cpuRate}x CPU): zero frames measured`);
    }
    const { p50, p95 } = stats(durations);
    const fpsArr = intervals.filter((ms) => ms > 0).map((ms) => 1000 / ms);
    const sortedFps = [...fpsArr].sort((a, b) => a - b);
    const fpsMid = Number(
      (sortedFps[Math.floor(sortedFps.length * 0.5)] ?? 0).toFixed(1),
    );
    const fpsLow = Number(
      (sortedFps[Math.floor(sortedFps.length * 0.05)] ?? 0).toFixed(1),
    );
    const inAirMax =
      particleSamples.length > 0 ? Math.max(...particleSamples) : 0;
    const inAirAvg =
      particleSamples.length > 0
        ? Math.round(
            particleSamples.reduce((a, b) => a + b, 0) / particleSamples.length,
          )
        : 0;
    if (expectParticles && inAirMax <= 0) {
      throw new Error(
        `${label} (${cpuRate}x CPU): expected drawn particles > 0, got 0`,
      );
    }
    console.log(
      `${label} | ${cpuRate}x CPU | inAir=${inAirAvg} (max ${inAirMax}) | p50=${p50}ms p95=${p95}ms | fps50=${fpsMid} fpsLow5%=${fpsLow} | n=${durations.length} | gpuTimer=${hasGpuTimer}`,
    );
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
}

// 1. Baseline (no added effects: loop Pocket Lines' existing non-effect movement clip so every frame draws)
const baselineSeq = {
  kind: "sequence",
  id: "m-seq-baseline",
  name: "baseline-no-fx",
  length: 12000,
  markers: [],
  blocks: Array.from({ length: 20 }, (_, i) => ({
    id: `base-${i}`,
    clipId: "spin-face-nod",
    start: i * 600,
    length: 520,
  })),
};
await measureClips("baseline-no-fx", [baselineSeq], {
  cpuRates: [4, 6],
  warmupMs: 500,
});

// 2. All five effects alone at 4x and 6x (endless coins labeled explicitly when length: null)
const readyCoinsBase = createReadyEffect(
  "coins",
  "m-coins",
  "m-coins",
  bundle.scene.layouts.landscape.size,
);
const endlessCoins = {
  ...readyCoinsBase,
  id: "m-endless-coins",
  name: "m-endless-coins",
  length: null,
  recipe:
    readyCoinsBase.recipe.kind === "particles"
      ? {
          ...readyCoinsBase.recipe,
          emission: { kind: "stream", rate: 34 },
        }
      : readyCoinsBase.recipe,
};
const readySparkle = {
  ...createReadyEffect("sparkle", "m-sparkle", "m-sparkle"),
  place: { kind: "reel", column: 2, row: 1 },
};
const readyEmbers = {
  ...createReadyEffect(
    "embers",
    "m-embers",
    "m-embers",
    bundle.scene.layouts.landscape.size,
  ),
  length: null,
};
const readySheen = {
  ...createReadyEffect("sheen", "m-sheen", "m-sheen"),
  place: { kind: "reel", column: 2, row: 1 },
};
const readyGlow = {
  ...createReadyEffect("glow", "m-glow", "m-glow"),
  place: { kind: "reel", column: 2, row: 1 },
};

const readyPlaced = [
  endlessCoins,
  readySparkle,
  readyEmbers,
  readySheen,
  readyGlow,
];

await measureClips("endless-coins-34", [endlessCoins], {
  cpuRates: [4, 6],
  warmupMs: 2000,
  expectParticles: true,
});
await measureClips("ready-sparkle", [readySparkle], {
  cpuRates: [4, 6],
  warmupMs: 500,
  expectParticles: true,
});
await measureClips("ready-embers", [readyEmbers], {
  cpuRates: [4, 6],
  warmupMs: 2000,
  expectParticles: true,
});
await measureClips("ready-sheen", [readySheen], {
  cpuRates: [4, 6],
  warmupMs: 500,
});
await measureClips("ready-glow", [readyGlow], {
  cpuRates: [4, 6],
  warmupMs: 500,
});

// 3. All five together on Pocket Lines (with Sparkle bursts repeating throughout the measured window)
await measureClips("all-five-together-endless-coins", readyPlaced, {
  cpuRates: [4, 6],
  warmupMs: 2000,
  expectParticles: true,
});

// 4. Endless coins at 100, 200, 400, 800 pieces in the air at 4x and 6x
for (const target of [100, 200, 400, 800]) {
  const clips =
    target <= 400
      ? [makeCoinsWithTargetInAir(target, `m-coins-${target}`)]
      : [
          makeCoinsWithTargetInAir(400, `m-coins-${target}-a`),
          makeCoinsWithTargetInAir(target - 400, `m-coins-${target}-b`),
        ];
  await measureClips(`endless-coins-${target}-in-air`, clips, {
    cpuRates: [4, 6],
    warmupMs: 2400,
    expectParticles: true,
  });
}

// 5. Glow & sheen on 1, 5, 15 reel places at 1x (GPU-bound comparison)
for (const kind of ["glow", "sheen"]) {
  for (const count of [1, 5, 15]) {
    const clips = [];
    for (let i = 0; i < count; i += 1) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      const base = createReadyEffect(kind, `m-${kind}-${i}`, `m-${kind}-${i}`);
      clips.push({
        ...base,
        length: null,
        place: { kind: "reel", column: col, row },
      });
    }
    await measureClips(`${kind}-${count}-reels`, clips, {
      cpuRates: [1],
      warmupMs: 500,
    });
  }
}

await browser.close();
