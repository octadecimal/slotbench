#!/usr/bin/env node
/**
 * Prepared GPU card run for Animatica Studio Slice 11 ("Frames clips").
 *
 * Uses Animatica's own server code (`openSceneFolder`, `createPictureMakerService`,
 * `buildSheetFromSource`, `configuredPictureMaker`) to:
 *   1. Make 1 turning coin and 1 radial burst on a fresh copy of Pocket Lines
 *   2. Save the sheets, PNG & WebP byte sizes, dimensions, phone memory, and times
 *   3. Build a side-by-side HTML page playing the SAME burst at 6 and 12 pictures in the scene
 *
 * Keeps the graphics card for at most 10 minutes (`MAX_CARD_MS = 600_000`).
 *
 * Usage:
 *   - Dry run without a GPU (uses the fake loopback host):
 *       node --experimental-strip-types apps/animatica/scripts/card-run-slice11.mjs --fake
 *   - Real card run (loopback host in ANIMATICA_PICTURE_MAKER):
 *       ANIMATICA_PICTURE_MAKER=http://127.0.0.1:8188 \
 *         node --experimental-strip-types apps/animatica/scripts/card-run-slice11.mjs --out <dir>
 */
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import {
  FRAMES_DEFAULTS,
  framesLengthMs,
  framesPhoneMemoryBytes,
} from "@slotbench/animatica-document";
import { startFakePictureMaker } from "../server/fake-picture-maker.ts";
import { buildSheetFromSource } from "../server/frames-sheet.ts";
import { createPictureMakerService } from "../server/picture-maker.ts";
import { openSceneFolder } from "../server/scene-folder.ts";
import { configuredPictureMaker } from "../server/settings.ts";

const MAX_CARD_MS = 10 * 60 * 1000;
const repoRoot = resolve(import.meta.dirname, "../../..");
const pocketLinesDir = join(
  repoRoot,
  "libs",
  "mechanaria",
  "games",
  "pocket-lines",
);

function parseArgs(argv) {
  let fake = false;
  let outDir = join(
    tmpdir(),
    `animatica-slice11-card-${Date.now().toString()}`,
  );
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fake") {
      fake = true;
    } else if (arg === "--out" && argv[i + 1]) {
      outDir = resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { fake, outDir };
}

async function waitForReadyOrStop(service, runId, deadlineMs) {
  for (;;) {
    if (Date.now() > deadlineMs) {
      service.stop(runId);
      throw new Error("Exceeded the 10-minute GPU card budget.");
    }
    const state = await service.getState(runId);
    const run = state.run;
    if (!run) throw new Error("Picture maker run disappeared.");
    if (run.status === "ready" || run.status === "stopped") {
      return run;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

function buildCompareHtml({
  bgDataUri,
  burst6DataUri,
  burst6Cols,
  burst6Bytes,
  burst12DataUri,
  burst12Cols,
  burst12Bytes,
  fps,
}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Slice 11 Burst Compare: 6 vs 12 pictures</title>
<style>
  body { margin: 0; padding: 24px; background: #0f0f0e; color: #f4f4f1; font: 400 13px/20px system-ui, sans-serif; }
  h1 { margin: 0 0 8px; font-size: 18px; }
  p { margin: 0 0 16px; color: #adaca5; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; max-width: 1200px; }
  figure { margin: 0; border: 1px solid #2c2c29; border-radius: 10px; overflow: hidden; background: #1c1c1a; }
  .stage { position: relative; aspect-ratio: 16 / 9; background: #11110f center/cover no-repeat; background-image: url("${bgDataUri}"); overflow: hidden; }
  .sprite { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 200px; height: 200px; overflow: hidden; }
  .sprite img { position: absolute; left: 0; top: 0; max-width: none; image-rendering: auto; }
  figcaption { padding: 10px 12px; border-top: 1px solid #2c2c29; font-size: 12px; color: #cccbc5; }
  figcaption b { color: #f4f4f1; }
</style>
</head>
<body>
  <h1>Burst comparison in Pocket Lines: 6 vs 12 pictures</h1>
  <p>Both sheets are rebuilt from the exact same burst source at 160 px (${fps.toString()} a second) with a 0.5 s pause between plays.</p>
  <div class="grid">
    <figure>
      <div class="stage"><div class="sprite" id="s6"><img src="${burst6DataUri}" alt=""></div></div>
      <figcaption><b>6 pictures</b> · ${(burst6Bytes / 1000).toFixed(1)} KB WebP · ${framesLengthMs(6, fps).toString()} ms</figcaption>
    </figure>
    <figure>
      <div class="stage"><div class="sprite" id="s12"><img src="${burst12DataUri}" alt=""></div></div>
      <figcaption><b>12 pictures</b> · ${(burst12Bytes / 1000).toFixed(1)} KB WebP · ${framesLengthMs(12, fps).toString()} ms</figcaption>
    </figure>
  </div>
  <script>
    const fps = ${fps.toString()};
    const specs = [
      { el: document.querySelector("#s6 img"), count: 6, cols: ${burst6Cols.toString()} },
      { el: document.querySelector("#s12 img"), count: 12, cols: ${burst12Cols.toString()} },
    ];
    for (const s of specs) {
      s.rows = Math.ceil(s.count / s.cols);
      s.el.style.width = (s.cols * 100) + "%";
      s.el.style.height = (s.rows * 100) + "%";
      s.dur = (s.count / fps) * 1000;
      s.round = s.dur + 500;
    }
    const t0 = performance.now();
    function tick(now) {
      const elapsed = now - t0;
      for (const s of specs) {
        const pos = elapsed % s.round;
        if (pos >= s.dur) {
          s.el.style.visibility = "hidden";
        } else {
          const idx = Math.min(s.count - 1, Math.floor((pos / 1000) * fps));
          const col = idx % s.cols;
          const row = Math.floor(idx / s.cols);
          s.el.style.visibility = "visible";
          s.el.style.left = (-col * 100) + "%";
          s.el.style.top = (-row * 100) + "%";
        }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  </script>
</body>
</html>
`;
}

async function main() {
  const { fake, outDir } = parseArgs(process.argv.slice(2));
  const startedAt = Date.now();
  const deadlineMs = startedAt + MAX_CARD_MS;

  await mkdir(outDir, { recursive: true });
  const tempRepo = await mkdtemp(join(tmpdir(), "animatica-card-repo-"));
  const gameCopy = join(tempRepo, "pocket-lines");
  let fakeMaker = null;
  let service = null;

  try {
    await mkdir(gameCopy, { recursive: true });
    for (const entry of ["game.json", "scene", "assets", "math"]) {
      await cp(join(pocketLinesDir, entry), join(gameCopy, entry), {
        recursive: true,
      });
    }

    let origin;
    if (fake) {
      fakeMaker = await startFakePictureMaker({ delayMs: 15 });
      origin = fakeMaker.origin;
    } else {
      origin = configuredPictureMaker();
      if (!origin) {
        throw new Error(
          "Set ANIMATICA_PICTURE_MAKER to a loopback address, or pass --fake for a dry run without a graphics card.",
        );
      }
    }

    const store = await openSceneFolder(tempRepo, gameCopy);
    service = createPictureMakerService({
      store,
      origin,
      ...(fake
        ? {
            turnGenSize: { width: 128, height: 128 },
            burstGenSize: { width: 128, height: 128 },
            pollQueueMs: 25,
          }
        : {}),
    });

    const style =
      "Cartoon with dark outlines, bright even light, strong contrast.";

    // 1. Turning coin
    const turnT0 = Date.now();
    const turnStart = await service.start({
      kind: "turn",
      clipName: "coin turn",
      subject: "A gold coin with a honeycomb on it",
      style,
    });
    if (!turnStart.ok) {
      throw new Error(`Could not start turn run: ${turnStart.message}`);
    }
    const turnDone = await waitForReadyOrStop(
      service,
      turnStart.run.runId,
      deadlineMs,
    );
    const turnReady = turnDone.versions.find((v) => v.status === "ready");
    if (!turnReady) throw new Error("No turning coin version succeeded.");
    const opened1 = await store.open();
    const turnKept = await service.keep({
      runId: turnDone.runId,
      index: turnReady.index,
      revision: opened1.revision,
    });
    if (!turnKept.ok) {
      throw new Error(`Could not keep coin: ${turnKept.message}`);
    }
    const turnElapsedMs = Date.now() - turnT0;

    // 2. Radial burst
    const burstT0 = Date.now();
    const burstStart = await service.start({
      kind: "burst",
      clipName: "honey splash",
      subject: "Golden sparks and honey splashing out from the middle",
      style,
    });
    if (!burstStart.ok) {
      throw new Error(`Could not start burst run: ${burstStart.message}`);
    }
    const burstDone = await waitForReadyOrStop(
      service,
      burstStart.run.runId,
      deadlineMs,
    );
    const burstReady = burstDone.versions.find((v) => v.status === "ready");
    if (!burstReady) throw new Error("No burst version succeeded.");
    const opened2 = await store.open();
    const burstKept = await service.keep({
      runId: burstDone.runId,
      index: burstReady.index,
      revision: opened2.revision,
    });
    if (!burstKept.ok) {
      throw new Error(`Could not keep burst: ${burstKept.message}`);
    }
    const burstElapsedMs = Date.now() - burstT0;

    // 3. Rebuild the same burst at 6 and 12 pictures from its saved source!
    const burstSource = await store.readFramesSource(burstKept.sheetId);
    const burst6 = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSource.sourcePng,
      sourceMeta: burstSource.record.source,
      count: 6,
      size: FRAMES_DEFAULTS.burst.size,
      fps: FRAMES_DEFAULTS.burst.fps,
    });
    const burst12 = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSource.sourcePng,
      sourceMeta: burstSource.record.source,
      count: 12,
      size: FRAMES_DEFAULTS.burst.size,
      fps: FRAMES_DEFAULTS.burst.fps,
    });

    const turnPic = turnKept.pictureFiles[turnKept.sheetId];
    const turnWebp = await readFile(join(gameCopy, "assets", turnPic.file));
    const turnPng = await readFile(
      join(gameCopy, "scene", "art", `${turnKept.sheetId}.png`),
    );

    await writeFile(join(outDir, "coin-turn.webp"), turnWebp);
    await writeFile(join(outDir, "coin-turn.png"), turnPng);
    await writeFile(join(outDir, "burst-6.webp"), burst6.deliveryWebp);
    await writeFile(join(outDir, "burst-6.png"), burst6.storedPng);
    await writeFile(join(outDir, "burst-12.webp"), burst12.deliveryWebp);
    await writeFile(join(outDir, "burst-12.png"), burst12.storedPng);

    // Pick Pocket Lines background image for the side-by-side HTML page.
    const manifest = JSON.parse(
      await readFile(join(gameCopy, "assets", "manifest.json"), "utf8"),
    );
    const firstBgEntry = Object.entries(manifest.images).find(([id]) =>
      /bg|background/i.test(id),
    );
    const bgFile =
      firstBgEntry?.[1]?.levels?.[0]?.file ??
      Object.values(manifest.images)[0].levels[0].file;
    const bgBytes = await readFile(join(gameCopy, "assets", bgFile));
    const bgDataUri = `data:image/png;base64,${bgBytes.toString("base64")}`;

    const html = buildCompareHtml({
      bgDataUri,
      burst6DataUri: `data:image/webp;base64,${burst6.deliveryWebp.toString("base64")}`,
      burst6Cols: burst6.columns,
      burst6Bytes: burst6.deliveryWebp.byteLength,
      burst12DataUri: `data:image/webp;base64,${burst12.deliveryWebp.toString("base64")}`,
      burst12Cols: burst12.columns,
      burst12Bytes: burst12.deliveryWebp.byteLength,
      fps: FRAMES_DEFAULTS.burst.fps,
    });
    await writeFile(join(outDir, "burst-compare.html"), html, "utf8");

    const summary = {
      mode: fake ? "fake-dry-run" : "real-host",
      totalElapsedMs: Date.now() - startedAt,
      budgetMs: MAX_CARD_MS,
      coin: {
        elapsedMs: turnElapsedMs,
        count: FRAMES_DEFAULTS.turn.count,
        size: FRAMES_DEFAULTS.turn.size,
        webpBytes: turnWebp.byteLength,
        pngBytes: turnPng.byteLength,
        phoneMemoryBytes: framesPhoneMemoryBytes(
          turnPic.width ?? 0,
          turnPic.height ?? 0,
        ),
      },
      burst6: {
        elapsedMs: burstElapsedMs,
        count: 6,
        size: FRAMES_DEFAULTS.burst.size,
        webpBytes: burst6.deliveryWebp.byteLength,
        pngBytes: burst6.storedPng.byteLength,
        phoneMemoryBytes: framesPhoneMemoryBytes(burst6.width, burst6.height),
      },
      burst12: {
        count: 12,
        size: FRAMES_DEFAULTS.burst.size,
        webpBytes: burst12.deliveryWebp.byteLength,
        pngBytes: burst12.storedPng.byteLength,
        phoneMemoryBytes: framesPhoneMemoryBytes(burst12.width, burst12.height),
      },
      comparePage: join(outDir, "burst-compare.html"),
    };
    await writeFile(
      join(outDir, "results.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
      "utf8",
    );
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    service?.dispose();
    if (fakeMaker) await fakeMaker.close();
    await rm(tempRepo, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
