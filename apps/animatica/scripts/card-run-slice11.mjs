#!/usr/bin/env node
/**
 * Prepared GPU card run for Animatica Studio Slice 11 ("Frames clips").
 *
 * Uses Animatica's own server code (`openSceneFolder`, `createPictureMakerService`,
 * `buildSheetFromSource`, `configuredPictureMaker`) to:
 *   1. Make 1 turning coin and up to 4 versions of a radial burst (with `--bursts`)
 *      on a fresh copy of Pocket Lines
 *   2. Save the sheets, PNG & WebP byte sizes, dimensions, phone memory, and times
 *   3. Build `burst-compare.html`:
 *      - Pair 1: the SAME burst for the SAME duration (500 ms) — 6 pictures at 12 a second
 *        beside 12 pictures at 24 a second, on ONE shared clock, in actual aspect ratio,
 *        at its real middle-reel placement in Pocket Lines
 *      - Pair 2: the burst beside Pocket Lines' dark-outlined symbols (cherry & lemon)
 *
 * Keeps the graphics card for at most 10 minutes (`MAX_CARD_MS = 600_000`).
 * Checks remaining budget before each job and while waiting, starts nothing that cannot
 * finish in time, never interrupts or mutates the host's queue, and prints plainly if an
 * accepted job of its own may still be running on the host when giving up.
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
import { fileURLToPath } from "node:url";
import {
  FRAMES_DEFAULTS,
  framesLengthMs,
  framesPhoneMemoryBytes,
} from "@slotbench/animatica-document";
import { fitFrameBox, resolvePlace } from "@slotbench/motion";
import { startFakePictureMaker } from "../server/fake-picture-maker.ts";
import { buildSheetFromSource } from "../server/frames-sheet.ts";
import { createPictureMakerService } from "../server/picture-maker.ts";
import { openSceneFolder } from "../server/scene-folder.ts";
import { configuredPictureMaker } from "../server/settings.ts";

export const MAX_CARD_MS = 10 * 60 * 1000;
const REAL_MIN_TURN_HEADROOM_MS = 30_000;
const REAL_MIN_BURST_HEADROOM_MS = 60_000;
const FAKE_MIN_HEADROOM_MS = 50;

const repoRoot = resolve(import.meta.dirname, "../../..");
const pocketLinesDir = join(
  repoRoot,
  "libs",
  "mechanaria",
  "games",
  "pocket-lines",
);

export class CardBudgetError extends Error {
  /** Whether a job from this script may still be running on the host. */
  hostJobMayBeRunning;
  kind;
  constructor(message, options) {
    super(message);
    this.name = "CardBudgetError";
    this.hostJobMayBeRunning = options.hostJobMayBeRunning;
    this.kind = options.kind;
  }
}

function parseArgs(argv) {
  let fake = false;
  let outDir = join(
    tmpdir(),
    `animatica-slice11-card-${Date.now().toString()}`,
  );
  let budgetMs = MAX_CARD_MS;
  let fakeDelayMs;
  let minTurnHeadroomMs;
  let minBurstHeadroomMs;
  let bursts = 1;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--fake") {
      fake = true;
    } else if (arg === "--out" && argv[i + 1]) {
      outDir = resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--bursts") {
      bursts = Number(argv[i + 1]);
      i += 1;
    } else if (arg === "--budget-ms" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        budgetMs = Math.min(MAX_CARD_MS, Math.round(parsed));
      }
      i += 1;
    } else if (arg === "--fake-delay-ms" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 0) {
        fakeDelayMs = Math.round(parsed);
      }
      i += 1;
    } else if (arg === "--min-turn-ms" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 0) {
        minTurnHeadroomMs = Math.round(parsed);
      }
      i += 1;
    } else if (arg === "--min-burst-ms" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 0) {
        minBurstHeadroomMs = Math.round(parsed);
      }
      i += 1;
    }
  }
  return {
    fake,
    outDir,
    budgetMs,
    bursts,
    ...(fakeDelayMs !== undefined ? { fakeDelayMs } : {}),
    ...(minTurnHeadroomMs !== undefined ? { minTurnHeadroomMs } : {}),
    ...(minBurstHeadroomMs !== undefined ? { minBurstHeadroomMs } : {}),
  };
}

function assertStartBudget(deadlineMs, minRequiredMs, kind) {
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs < minRequiredMs) {
    throw new CardBudgetError(
      `Stopped before starting ${kind}: only ${Math.max(0, remainingMs).toString()} ms left in budget (need at least ${minRequiredMs.toString()} ms). No new job was sent to the host.`,
      { hostJobMayBeRunning: false, kind },
    );
  }
}

function versionFailure(kind, version) {
  const label = kind === "turn" ? "Turning coin" : "Burst";
  return `${label} version ${version.index + 1}: ${version.error ?? "This version did not come out right."}`;
}

async function waitForReadyOrStop(service, runId, deadlineMs) {
  for (;;) {
    const state = await service.getState(runId);
    const run = state.run;
    if (!run) throw new Error("Picture maker run disappeared.");
    if (run.status === "ready" || run.status === "stopped") {
      return run;
    }
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      const stopped = service.stop(runId);
      if (!stopped.ok) throw new Error(stopped.message);
      return { ...stopped.run, stopReason: "deadline" };
    }
    const sleepMs = Math.min(50, Math.max(1, remainingMs));
    await new Promise((r) => setTimeout(r, sleepMs));
  }
}

function recordRun(summary, run) {
  summary[`${run.kind}Versions`] = run.versions;
  if (run.status !== "stopped") return;
  summary.stopReason = run.stopReason;
  const hostJobMayBeOpen = run.submittedToHost === true;
  summary.hostJobMayBeRunning = hostJobMayBeOpen;
  const hostNote = hostJobMayBeOpen
    ? `A ${run.kind} job may have been sent and may still be running on the host. It was left untouched, so other work in the queue isn't disturbed.`
    : "No job of ours is open on the host.";
  const unmade = run.versions.filter(
    (version) => version.status === "pending",
  ).length;
  console.error(
    `Stopped making ${run.kind} versions: ${run.stopReason}. Unmade versions: ${unmade}. ${hostNote}`,
  );
}

function formatBytesKb(bytes) {
  return `${(bytes / 1000).toFixed(1)} KB`;
}

function formatMemory(bytes) {
  const kb = bytes / 1000;
  return kb < 95
    ? `${Math.round(kb).toString()} KB`
    : `${(kb / 1000).toFixed(1)} MB`;
}

function pctRect(box, sceneSize) {
  return {
    left: `${((box.x / sceneSize.width) * 100).toFixed(4)}%`,
    top: `${((box.y / sceneSize.height) * 100).toFixed(4)}%`,
    width: `${((box.width / sceneSize.width) * 100).toFixed(4)}%`,
    height: `${((box.height / sceneSize.height) * 100).toFixed(4)}%`,
  };
}

function buildCompareHtml({
  sceneSize,
  bgDataUri,
  cherryDataUri,
  lemonDataUri,
  gridOpeningPct,
  symbolCells,
  burst6,
  burst12,
  burst6RectPct,
  burst12RectPct,
}) {
  const durMs = 500;
  const pauseMs = 500;
  const renderSymbolLayer = () =>
    symbolCells
      .map(
        (c) =>
          `<img class="sym" src="${c.symbol === "cherry" ? cherryDataUri : lemonDataUri}" alt="${c.symbol}" style="left:${c.left};top:${c.top};width:${c.width};height:${c.height}">`,
      )
      .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Slice 11 Burst Compare: 6 at 12/s vs 12 at 24/s</title>
<style>
  *, ::before, ::after { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #0f0f0e; color: #f4f4f1; font: 400 13px/20px system-ui, sans-serif; }
  h1 { margin: 0 0 6px; font-size: 18px; }
  h2 { margin: 24px 0 8px; font-size: 15px; color: #f4f4f1; }
  p { margin: 0 0 14px; color: #adaca5; max-width: 960px; }
  .sizes { display: flex; flex-wrap: wrap; gap: 12px; margin: 0 0 16px; }
  .size-pill { background: #1c1c1a; border: 1px solid #2c2c29; border-radius: 8px; padding: 8px 12px; font-size: 12px; color: #cccbc5; }
  .size-pill b { color: #f4f4f1; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; max-width: 1280px; }
  figure { margin: 0; border: 1px solid #2c2c29; border-radius: 10px; overflow: hidden; background: #1c1c1a; }
  .stage { position: relative; aspect-ratio: ${sceneSize.width.toString()} / ${sceneSize.height.toString()}; background: #11110f center/100% 100% no-repeat; background-image: url("${bgDataUri}"); overflow: hidden; }
  .reel-well { position: absolute; left: ${gridOpeningPct.left}; top: ${gridOpeningPct.top}; width: ${gridOpeningPct.width}; height: ${gridOpeningPct.height}; background: rgba(10, 12, 16, 0.55); border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 6px; }
  .sym { position: absolute; object-fit: contain; pointer-events: none; }
  .sprite { position: absolute; overflow: hidden; }
  .sprite img { position: absolute; left: 0; top: 0; max-width: none; image-rendering: auto; }
  figcaption { padding: 10px 12px; border-top: 1px solid #2c2c29; font-size: 12px; color: #cccbc5; }
  figcaption b { color: #f4f4f1; }
  @media (max-width: 820px) { .grid { grid-template-columns: 1fr; } }
</style>
</head>
<body>
  <h1>Burst comparison in Pocket Lines: 6 at 12 a second vs 12 at 24 a second</h1>
  <p>Both sheets are rebuilt from the exact same saved burst source at ${burst6.effectiveSize.toString()} px and play for the exact same duration (${durMs.toString()} ms play + ${pauseMs.toString()} ms pause) on one shared clock, fitted into the middle reel cell in actual aspect ratio.</p>

  <div class="sizes">
    <div class="size-pill"><b>6 pictures at 12 a second (${framesLengthMs(6, 12).toString()} ms)</b> · WebP <b>${formatBytesKb(burst6.deliveryWebp.byteLength)}</b> (${burst6.deliveryWebp.byteLength.toString()} B) · PNG ${formatBytesKb(burst6.storedPng.byteLength)} · ${burst6.width.toString()}×${burst6.height.toString()} px · Phone memory ${formatMemory(framesPhoneMemoryBytes(burst6.width, burst6.height))}</div>
    <div class="size-pill"><b>12 pictures at 24 a second (${framesLengthMs(12, 24).toString()} ms)</b> · WebP <b>${formatBytesKb(burst12.deliveryWebp.byteLength)}</b> (${burst12.deliveryWebp.byteLength.toString()} B) · PNG ${formatBytesKb(burst12.storedPng.byteLength)} · ${burst12.width.toString()}×${burst12.height.toString()} px · Phone memory ${formatMemory(framesPhoneMemoryBytes(burst12.width, burst12.height))}</div>
  </div>

  <h2>1. Same burst, same 500 ms duration, on one shared clock (middle reel cell)</h2>
  <div class="grid">
    <figure>
      <div class="stage">
        <div class="reel-well"></div>
        <div class="sprite" data-kind="b6" style="left:${burst6RectPct.left};top:${burst6RectPct.top};width:${burst6RectPct.width};height:${burst6RectPct.height}"><img src="${burst6.dataUri}" alt="6 pictures at 12 a second"></div>
      </div>
      <figcaption><b>6 pictures · 12 a second · ${framesLengthMs(6, 12).toString()} ms</b> · ${formatBytesKb(burst6.deliveryWebp.byteLength)} WebP · cell ${burst6.cellWidth.toString()}×${burst6.cellHeight.toString()} px</figcaption>
    </figure>
    <figure>
      <div class="stage">
        <div class="reel-well"></div>
        <div class="sprite" data-kind="b12" style="left:${burst12RectPct.left};top:${burst12RectPct.top};width:${burst12RectPct.width};height:${burst12RectPct.height}"><img src="${burst12.dataUri}" alt="12 pictures at 24 a second"></div>
      </div>
      <figcaption><b>12 pictures · 24 a second · ${framesLengthMs(12, 24).toString()} ms</b> · ${formatBytesKb(burst12.deliveryWebp.byteLength)} WebP · cell ${burst12.cellWidth.toString()}×${burst12.cellHeight.toString()} px</figcaption>
    </figure>
  </div>

  <h2>2. Outline-free burst beside Pocket Lines symbols with dark outlines</h2>
  <p>Same burst sheets on the same shared clock, surrounded by Pocket Lines’ dark-outlined Cherry and Lemon symbols at their real reel positions.</p>
  <div class="grid">
    <figure>
      <div class="stage">
        <div class="reel-well"></div>
        ${renderSymbolLayer()}
        <div class="sprite" data-kind="b6" style="left:${burst6RectPct.left};top:${burst6RectPct.top};width:${burst6RectPct.width};height:${burst6RectPct.height}"><img src="${burst6.dataUri}" alt="6 pictures beside symbols"></div>
      </div>
      <figcaption><b>6 pictures at 12 a second</b> (${formatBytesKb(burst6.deliveryWebp.byteLength)} WebP) beside dark-outlined symbols</figcaption>
    </figure>
    <figure>
      <div class="stage">
        <div class="reel-well"></div>
        ${renderSymbolLayer()}
        <div class="sprite" data-kind="b12" style="left:${burst12RectPct.left};top:${burst12RectPct.top};width:${burst12RectPct.width};height:${burst12RectPct.height}"><img src="${burst12.dataUri}" alt="12 pictures beside symbols"></div>
      </div>
      <figcaption><b>12 pictures at 24 a second</b> (${formatBytesKb(burst12.deliveryWebp.byteLength)} WebP) beside dark-outlined symbols</figcaption>
    </figure>
  </div>

  <script>
    const DURATION_MS = ${durMs.toString()};
    const ROUND_MS = ${(durMs + pauseMs).toString()};
    const defs = {
      b6: { count: 6, fps: 12, cols: ${burst6.columns.toString()} },
      b12: { count: 12, fps: 24, cols: ${burst12.columns.toString()} },
    };
    const nodes = [...document.querySelectorAll(".sprite")].map((el) => {
      const def = defs[el.dataset.kind];
      const img = el.querySelector("img");
      const rows = Math.ceil(def.count / def.cols);
      img.style.width = (def.cols * 100) + "%";
      img.style.height = (rows * 100) + "%";
      return { img, count: def.count, fps: def.fps, cols: def.cols };
    });
    const t0 = performance.now();
    function tick(now) {
      // One shared clock across all four panels: both 6@12/s and 12@24/s run for exactly 500 ms.
      const pos = (now - t0) % ROUND_MS;
      for (const s of nodes) {
        if (pos >= DURATION_MS) {
          s.img.style.visibility = "hidden";
        } else {
          const idx = Math.min(s.count - 1, Math.floor((pos / 1000) * s.fps));
          const col = idx % s.cols;
          const row = Math.floor(idx / s.cols);
          s.img.style.visibility = "visible";
          s.img.style.left = (-col * 100) + "%";
          s.img.style.top = (-row * 100) + "%";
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

export async function runCardScript(options) {
  const fake = options.fake === true;
  const outDir = options.outDir;
  const budgetMs = Math.min(MAX_CARD_MS, options.budgetMs ?? MAX_CARD_MS);
  const minTurnHeadroomMs =
    options.minTurnHeadroomMs ??
    (fake ? FAKE_MIN_HEADROOM_MS : REAL_MIN_TURN_HEADROOM_MS);
  const minBurstHeadroomMs =
    options.minBurstHeadroomMs ??
    (fake ? FAKE_MIN_HEADROOM_MS : REAL_MIN_BURST_HEADROOM_MS);

  const startedAt = Date.now();
  const bursts = options.bursts ?? 1;
  if (!Number.isInteger(bursts) || bursts < 1 || bursts > 4) {
    throw new Error("--bursts must be a whole number from 1 to 4.");
  }
  await mkdir(outDir, { recursive: true });
  const rawDir = join(outDir, "raw");
  const summary = {
    mode: fake ? "fake-dry-run" : "real-host",
    budgetMs,
    turnVersions: [],
    burstVersions: [],
  };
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
    if (fake && options.origin === undefined) {
      fakeMaker = await startFakePictureMaker({
        delayMs: options.fakeDelayMs ?? 15,
        ...(options.fakeMakerOptions ?? {}),
      });
      origin = fakeMaker.origin;
    } else {
      origin = options.origin ?? configuredPictureMaker();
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
      minBurstHeadroomMs,
      jobTimeoutMs: Math.max(1000, Math.min(5 * 60_000, budgetMs)),
      async captureRawPicture(kind, version, frame, { bytes, format }) {
        const directory =
          kind === "burst" ? join(rawDir, `burst-${version + 1}`) : rawDir;
        const name =
          kind === "burst"
            ? `frame-${String(frame + 1).padStart(2, "0")}`
            : frame === 0
              ? kind
              : `${kind}-${frame + 1}`;
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, `${name}.${format}`), bytes);
      },
      ...(fake
        ? {
            turnGenSize: { width: 128, height: 128 },
            burstGenSize: { width: 128, height: 128 },
            pollQueueMs: 25,
          }
        : {}),
    });

    // Start the GPU card budget clock once local workspace setup is complete.
    const cardClockStartedAt = Date.now();
    const deadlineMs = cardClockStartedAt + budgetMs;

    const style =
      "Cartoon with dark outlines, bright even light, strong contrast.";

    // 1. Turning coin — 1 version only (1 generation job + 1 background removal).
    assertStartBudget(deadlineMs, minTurnHeadroomMs, "turn");
    const turnT0 = Date.now();
    const turnStart = await service.start({
      kind: "turn",
      clipName: "coin turn",
      subject: "A gold coin with a honeycomb on it",
      style,
      versionCount: 1,
      deadlineMs,
    });
    if (!turnStart.ok) {
      if (turnStart.deadlineExceeded || Date.now() >= deadlineMs) {
        throw new CardBudgetError(
          "Exceeded the card budget before submitting turn. No job was sent to the host.",
          { hostJobMayBeRunning: false, kind: "turn" },
        );
      }
      throw new Error(`Could not start turn run: ${turnStart.message}`);
    }
    const turnDone = await waitForReadyOrStop(
      service,
      turnStart.run.runId,
      deadlineMs,
    );
    recordRun(summary, turnDone);
    const turnReady = turnDone.versions.find((v) => v.status === "ready");
    if (!turnReady) {
      const failed = turnDone.versions.find((v) => v.status === "failed");
      throw new Error(
        failed
          ? versionFailure("turn", failed)
          : "No turning coin version succeeded.",
      );
    }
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
    const turnPic = turnKept.pictureFiles[turnKept.sheetId];
    const turnWebp = await readFile(join(gameCopy, "assets", turnPic.file));
    const turnPng = await readFile(
      join(gameCopy, "scene", "art", `${turnKept.sheetId}.png`),
    );
    await writeFile(join(outDir, "coin-turn.webp"), turnWebp);
    await writeFile(join(outDir, "coin-turn.png"), turnPng);
    summary.coin = {
      elapsedMs: turnElapsedMs,
      count: FRAMES_DEFAULTS.turn.count,
      fps: FRAMES_DEFAULTS.turn.fps,
      size: FRAMES_DEFAULTS.turn.size,
      webpBytes: turnWebp.byteLength,
      pngBytes: turnPng.byteLength,
      phoneMemoryBytes: framesPhoneMemoryBytes(
        turnPic.width ?? 0,
        turnPic.height ?? 0,
      ),
    };

    // 2. Generate burst versions in order, with the same deadline as the coin.
    assertStartBudget(deadlineMs, minBurstHeadroomMs, "burst");
    const burstT0 = Date.now();
    const burstStart = await service.start({
      kind: "burst",
      clipName: "honey splash",
      subject: "Golden sparks and honey splashing out from the middle",
      style,
      versionCount: bursts,
      deadlineMs,
    });
    if (!burstStart.ok) {
      if (burstStart.deadlineExceeded || Date.now() >= deadlineMs) {
        throw new CardBudgetError(
          "Exceeded the card budget before submitting burst. No job was sent to the host.",
          { hostJobMayBeRunning: false, kind: "burst" },
        );
      }
      throw new Error(`Could not start burst run: ${burstStart.message}`);
    }
    const burstDone = await waitForReadyOrStop(
      service,
      burstStart.run.runId,
      deadlineMs,
    );
    recordRun(summary, burstDone);
    const burstReady = burstDone.versions.find((v) => v.status === "ready");
    if (!burstReady) {
      const failed = burstDone.versions.find((v) => v.status === "failed");
      throw new Error(
        failed
          ? versionFailure("burst", failed)
          : "No burst version succeeded.",
      );
    }
    summary.selectedBurstIndex = burstReady.index;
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

    // 3. Rebuild the SAME burst from its saved source for equal duration (500 ms):
    //    6 pictures at 12 a second vs 12 pictures at 24 a second!
    const burstSource = await store.readFramesSource(burstKept.sheetId);
    async function buildComparisonSheet(count, fps) {
      const size = FRAMES_DEFAULTS.burst.size;
      const sheet = await buildSheetFromSource({
        kind: "burst",
        sourcePng: burstSource.sourcePng,
        sourceMeta: burstSource.record.source,
        count,
        size,
        fps,
      });
      await writeFile(join(outDir, `burst-${count}.webp`), sheet.deliveryWebp);
      await writeFile(join(outDir, `burst-${count}.png`), sheet.storedPng);
      summary[`burst${count}`] = {
        count,
        fps,
        lengthMs: framesLengthMs(count, fps),
        size,
        webpBytes: sheet.deliveryWebp.byteLength,
        pngBytes: sheet.storedPng.byteLength,
        phoneMemoryBytes: framesPhoneMemoryBytes(sheet.width, sheet.height),
      };
      return sheet;
    }
    const burst6 = await buildComparisonSheet(6, 12);
    summary.burst6.elapsedMs = burstElapsedMs;
    const burst12 = await buildComparisonSheet(12, 24);

    // Resolve Pocket Lines' real middle reel cell and surrounding symbol cells!
    const scene = opened2.scene;
    const sceneSize = scene.layouts.landscape.size;
    const midCol = Math.floor(scene.grid.columns / 2);
    const midRow = Math.floor(scene.grid.rows / 2);
    const midResolved = resolvePlace(
      scene,
      { kind: "reel", column: midCol, row: midRow },
      undefined,
      "landscape",
    );
    const midBox =
      midResolved.kind === "placed"
        ? midResolved.box
        : { x: 720, y: 290, width: 160, height: 160 };
    const burst6Fitted = fitFrameBox(
      midBox,
      burst6.cellWidth,
      burst6.cellHeight,
    );
    const burst12Fitted = fitFrameBox(
      midBox,
      burst12.cellWidth,
      burst12.cellHeight,
    );

    const symbolCells = [];
    const scale = scene.grid.symbolScale ?? 0.86;
    for (let r = 0; r < scene.grid.rows; r += 1) {
      for (let c = 0; c < scene.grid.columns; c += 1) {
        if (c === midCol && r === midRow) continue;
        const cellRes = resolvePlace(
          scene,
          { kind: "reel", column: c, row: r },
          undefined,
          "landscape",
        );
        if (cellRes.kind !== "placed") continue;
        const w = cellRes.box.width * scale;
        const h = cellRes.box.height * scale;
        const rect = pctRect(
          {
            x: cellRes.box.x + (cellRes.box.width - w) / 2,
            y: cellRes.box.y + (cellRes.box.height - h) / 2,
            width: w,
            height: h,
          },
          sceneSize,
        );
        const symName =
          scene.grid.symbols[r * scene.grid.columns + c] === "lemon"
            ? "lemon"
            : "cherry";
        symbolCells.push({ ...rect, symbol: symName });
      }
    }

    const manifest = JSON.parse(
      await readFile(join(gameCopy, "assets", "manifest.json"), "utf8"),
    );
    const bgFile =
      manifest.images["table-1"]?.levels?.[0]?.file ??
      Object.values(manifest.images)[0].levels[0].file;
    const cherryFile =
      manifest.images["cherry-1"]?.levels?.[0]?.file ?? "images/cherry.png";
    const lemonFile =
      manifest.images["lemon-1"]?.levels?.[0]?.file ?? "images/lemon.png";
    const [bgBytes, cherryBytes, lemonBytes] = await Promise.all([
      readFile(join(gameCopy, "assets", bgFile)),
      readFile(join(gameCopy, "assets", cherryFile)),
      readFile(join(gameCopy, "assets", lemonFile)),
    ]);

    const html = buildCompareHtml({
      sceneSize,
      bgDataUri: `data:image/png;base64,${bgBytes.toString("base64")}`,
      cherryDataUri: `data:image/png;base64,${cherryBytes.toString("base64")}`,
      lemonDataUri: `data:image/png;base64,${lemonBytes.toString("base64")}`,
      gridOpeningPct: pctRect(scene.grid.opening, sceneSize),
      symbolCells,
      burst6: {
        ...burst6,
        dataUri: `data:image/webp;base64,${burst6.deliveryWebp.toString("base64")}`,
      },
      burst12: {
        ...burst12,
        dataUri: `data:image/webp;base64,${burst12.deliveryWebp.toString("base64")}`,
      },
      burst6RectPct: pctRect(burst6Fitted, sceneSize),
      burst12RectPct: pctRect(burst12Fitted, sceneSize),
    });
    const comparePage = join(outDir, "burst-compare.html");
    await writeFile(comparePage, html, "utf8");
    summary.comparePage = comparePage;
    return summary;
  } catch (error) {
    if (error instanceof CardBudgetError) {
      summary.stopReason = "deadline";
      summary.hostJobMayBeRunning = error.hostJobMayBeRunning;
    }
    summary.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    service?.dispose();
    try {
      for (const [kind, versions] of [
        ["turn", summary.turnVersions],
        ["burst", summary.burstVersions],
      ]) {
        for (const version of versions) {
          if (version.status === "failed") {
            const reason = versionFailure(kind, version);
            if (reason !== summary.error) console.error(reason);
          }
        }
      }
      const fakeStats = fakeMaker?.getStats();
      if (fakeStats) {
        summary.fakeHostStats = {
          generationSubmissions: fakeStats.generationSubmissions.map(
            (submission) => submission.jobKind,
          ),
          totalPromptPosts: fakeStats.totalPromptPosts,
          interruptRequests: fakeStats.interruptRequests,
          queueMutateRequests: fakeStats.queueMutateRequests,
        };
      }
      summary.totalElapsedMs = Date.now() - startedAt;
      await writeFile(
        join(outDir, "results.json"),
        `${JSON.stringify(summary, null, 2)}\n`,
        "utf8",
      );
    } finally {
      if (fakeMaker) await fakeMaker.close();
      await rm(tempRepo, { recursive: true, force: true });
    }
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const args = parseArgs(process.argv.slice(2));
  runCardScript(args)
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
