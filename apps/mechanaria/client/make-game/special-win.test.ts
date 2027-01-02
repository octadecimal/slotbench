import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuiltScene, drawScene, transformPoint } from "@slotbench/scene";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import { readGameFolder } from "mechanaria-game-folder";
import { defaultBoxColor } from "mechanaria-win-highlight-frontend";
import { describe, expect, it, vi } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";
import { makeLossFrom, scaleRound } from "../src/scale-round.ts";
import { makeGame } from "./make-game.ts";
import { winRules } from "./wins.ts";

// One test calls makeGame (which runs checkCelebration), taking >5 s on a slow machine.
vi.setConfig({ testTimeout: 90_000 });

const sampleDir = join(
  import.meta.dirname,
  "../../../../libs/mechanaria/games/sample-six",
);
const sceneId = "pocket-table";
const bet = "1000000";

async function openSample(wins: Record<string, string> = {}) {
  const folder = await readGameFolder(sampleDir);
  const scenes = scenesOf(folder);
  const game = structuredClone(folder.game);
  const { winPresentation } = game.frontend.children;
  if (!winPresentation || !("settings" in winPresentation)) {
    throw new Error("Sample Six has no win settings.");
  }
  Object.assign(winPresentation.settings, wins);
  const app = openHeadlessGame({
    game,
    scenes,
    post: () => Promise.resolve({ ok: true, status: 200, body: {} }),
  });
  app.engine.start({
    balance: "100000000",
    currency: "EUR",
    language: "en",
    rules: {
      minimumSpinMs: 0,
      betLevels: [bet],
      autoplay: false,
      quickStop: false,
      turbo: false,
    },
  });
  await settleMicrotasks();
  return { app, folder };
}

const featureRound = (
  rounds: ReadonlyMap<string, RecordedRound>,
): RecordedRound => {
  const round = rounds.get("feature");
  if (!round) throw new Error("Sample Six is missing its feature round.");
  return round;
};

const smallWinRound = (
  rounds: ReadonlyMap<string, RecordedRound>,
): RecordedRound => {
  const round = rounds.get("small-win") ?? rounds.get("line");
  if (!round) throw new Error("Sample Six is missing its small-win round.");
  return round;
};

const lossRound = (rounds: ReadonlyMap<string, RecordedRound>): RecordedRound =>
  rounds.get("loss") ?? makeLossFrom(featureRound(rounds));

const answerFor = (round: RecordedRound, balance = "100000000") => ({
  outcome: "settled" as const,
  requestId: "r-1",
  bet,
  balance,
  round,
});

const signOf = (app: ReturnType<typeof openHeadlessGame>) =>
  app.stage.snapshot().scenes[sceneId]!.elements["special-win"]!;

const lookOf = (app: ReturnType<typeof openHeadlessGame>) =>
  app.stage.snapshot().scenes[sceneId]!.look;

const boxCountOf = (app: ReturnType<typeof openHeadlessGame>) =>
  app.stage
    .snapshot()
    .scenes[sceneId]!.elements["win-outlines"]!.attached.flatMap((a) =>
      "shapes" in a ? a.shapes : [],
    ).length;

async function advance(app: ReturnType<typeof openHeadlessGame>, ms: number) {
  app.clock.advance(ms);
  await settleMicrotasks();
}

describe("made-game soft special win", () => {
  it("fades the sign over 300 ms, eases the look in 600 ms before the first box, and eases out after idle", async () => {
    const { app, folder } = await openSample({ "highlight.style": "boxes" });
    const round = featureRound(folder.rounds);

    app.engine.wait();
    app.engine.present(answerFor(round));
    // Advance until reels rest and special-win announces.
    await app.until(() => lookOf(app) === "second");
    const wayInStart = app.clock.system.now();

    // At t = 0 of way-in: look already counts as "second", sign visible at opacity 0, no box yet.
    expect(lookOf(app)).toBe("second");
    expect(signOf(app).pose.visible).toBe(true);
    expect(signOf(app).pose.opacity).toBeCloseTo(0, 5);
    expect(boxCountOf(app)).toBe(0);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    // Mid sign fade-in (160 ms): sign between 0 and 1, still no box.
    await advance(app, 160);
    expect(signOf(app).pose.visible).toBe(true);
    expect(signOf(app).pose.opacity).toBeGreaterThan(0.1);
    expect(signOf(app).pose.opacity).toBeLessThan(0.9);
    expect(boxCountOf(app)).toBe(0);

    // After 300 ms sign fade-in (304 ms): sign full opacity, still no box during remaining look-in.
    await advance(app, 144);
    expect(signOf(app).pose.visible).toBe(true);
    expect(signOf(app).pose.opacity).toBeCloseTo(1, 5);
    expect(boxCountOf(app)).toBe(0);

    // Just before 600 ms (592 ms): still waiting on look-in, no box yet.
    await advance(app, 288);
    expect(app.clock.system.now() - wayInStart).toBe(592);
    expect(boxCountOf(app)).toBe(0);

    // At 608 ms: look-in finishes and win-highlight starts; one frame later (624 ms) the first box draws.
    await advance(app, 16);
    await advance(app, 16);
    expect(boxCountOf(app)).toBeGreaterThan(0);

    // Run until the round finishes (idle).
    await app.until(() => app.read("lifecycle") === "idle");
    const idleAt = app.clock.system.now();
    // Special win is 600 ms look-in + 600 ms boxes + 2500 ms hold = 3700 ms (within two 16 ms ticks).
    expect(idleAt - wayInStart).toBeGreaterThanOrEqual(3700);
    expect(idleAt - wayInStart).toBeLessThanOrEqual(3760);

    // Immediately at idle: next spin is free, normal look counts from start, way-out runs without blocking.
    expect(lookOf(app)).toBeNull();
    expect(signOf(app).pose.visible).toBe(true);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    // Mid sign fade-out (160 ms after idle): sign fading between 0 and 1.
    await advance(app, 160);
    expect(signOf(app).pose.visible).toBe(true);
    expect(signOf(app).pose.opacity).toBeGreaterThan(0.1);
    expect(signOf(app).pose.opacity).toBeLessThan(0.9);

    // After 300 ms sign fade-out (320 ms after idle): sign is hidden again; look way-out still running.
    await advance(app, 160);
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    // After 600 ms look way-out and box leave (720 ms after idle): everything rests with zero waiting clock listeners.
    await advance(app, 400);
    expect(lookOf(app)).toBeNull();
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBe(1);
    expect(app.failures).toEqual([]);
  });

  it("starts no sign fade or look change in a loss, a small win, or a quiet feature round", async () => {
    const { app, folder } = await openSample();
    const quietFeature = scaleRound(
      featureRound(folder.rounds),
      BigInt(bet),
      BigInt(bet),
    );
    const cases: readonly (readonly [string, RecordedRound])[] = [
      ["loss", lossRound(folder.rounds)],
      ["small-win", smallWinRound(folder.rounds)],
      ["quiet-feature", quietFeature],
    ];

    for (const [name, round] of cases) {
      const signFaded: unknown[] = [];
      const unlisten = app.stage.running.listen((event, data) => {
        if (event !== "faded") return;
        const el = data["element"] as
          { readonly scene?: string; readonly element?: string } | undefined;
        if (el?.element === "special-win") signFaded.push(data);
      });
      const started = app.clock.system.now();
      app.engine.wait();
      app.engine.present(answerFor(round));
      let sawSignVisible = false;
      let sawSecondLook = false;
      for (let passed = 0; passed < 15_000; passed += 16) {
        await settleMicrotasks();
        if (signOf(app).pose.visible) sawSignVisible = true;
        if (lookOf(app) !== null) sawSecondLook = true;
        expect(signOf(app).pose.opacity, `${name} sign opacity`).toBe(1);
        if (app.read("lifecycle") === "idle") break;
        app.clock.advance(16);
      }
      const duration = app.clock.system.now() - started;
      expect(sawSignVisible, `${name} must never show special-win`).toBe(false);
      expect(sawSecondLook, `${name} must never change look`).toBe(false);
      if (name === "loss") {
        // The first stop, four gaps of four cells and the knock: 2,363 ms.
        expect(duration).toBeGreaterThanOrEqual(2360);
        expect(duration).toBeLessThanOrEqual(2420);
      }
      // Wait past reel-stop sound tails (1040 ms) to verify no background special-win fade or look transition runs.
      for (let t = 0; t < 1040; t += 16) {
        await advance(app, 16);
        expect(signOf(app).pose.visible, `${name} after idle`).toBe(false);
        expect(signOf(app).pose.opacity, `${name} opacity after idle`).toBe(1);
        expect(lookOf(app), `${name} look after idle`).toBeNull();
      }
      unlisten();
      expect(signFaded, `${name} must never fade special-win`).toEqual([]);
      expect(app.clock.waiting(), `${name} waiting after settle`).toBe(1);
    }
    expect(app.failures).toEqual([]);
  });

  it.each([100, 300, 500] as const)(
    "skips cleanly at %d ms of way-in and leaves a following losing round untouched",
    async (cutAtMs) => {
      const { app, folder } = await openSample();
      const round = featureRound(folder.rounds);

      app.engine.wait();
      app.engine.present(answerFor(round));
      await app.until(() => lookOf(app) === "second");
      await advance(app, cutAtMs);

      // Assert the transition is genuinely running before skipping.
      expect(app.read("lifecycle")).toBe("presenting");
      expect(lookOf(app)).toBe("second");
      expect(app.clock.waiting()).toBeGreaterThan(1);

      app.engine.skip();
      await settleMicrotasks();

      expect(app.read("lifecycle")).toBe("idle");
      expect(lookOf(app)).toBeNull();
      expect(signOf(app).pose.visible).toBe(false);
      expect(app.read("specialWin.active")).toBe(false);
      expect(app.read("specialWin.pending")).toBe(false);
      expect(app.clock.waiting()).toBe(1);

      // Follow with a losing round: nothing carried over.
      app.engine.wait();
      app.engine.present(answerFor(lossRound(folder.rounds)));
      for (let t = 0; t < 3_500; t += 16) {
        await settleMicrotasks();
        expect(lookOf(app)).toBeNull();
        expect(signOf(app).pose.visible).toBe(false);
        if (app.read("lifecycle") === "idle" && app.clock.waiting() === 1)
          break;
        app.clock.advance(16);
      }
      expect(app.read("lifecycle")).toBe("idle");
      expect(app.clock.waiting()).toBe(1);
      expect(app.failures).toEqual([]);
    },
  );

  it("lets a spin run during way-out without cutting it, and ends cleanly when that spin is skipped", async () => {
    const { app, folder } = await openSample();
    const feature = featureRound(folder.rounds);
    const loss = lossRound(folder.rounds);

    // Run 1: start a spin at 192 ms of way-out; sign and look continue easing out behind the reels.
    app.engine.wait();
    app.engine.present(answerFor(feature));
    await app.until(() => lookOf(app) === "second");
    await app.until(() => app.read("lifecycle") === "idle");

    await advance(app, 192);
    const opacityBeforeSpin = signOf(app).pose.opacity;
    expect(signOf(app).pose.visible).toBe(true);
    expect(opacityBeforeSpin).toBeGreaterThan(0.1);
    expect(opacityBeforeSpin).toBeLessThan(0.9);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    app.engine.wait();
    app.engine.present(answerFor(loss));
    await settleMicrotasks();
    // Way-out was NOT cut by the spin: sign is still fading out from its previous opacity.
    expect(signOf(app).pose.visible).toBe(true);
    expect(signOf(app).pose.opacity).toBeCloseTo(opacityBeforeSpin, 5);

    await advance(app, 128); // 320 ms past idle: sign finished fading out and hid.
    expect(signOf(app).pose.visible).toBe(false);
    await app.until(() => app.read("lifecycle") === "idle");
    await advance(app, 1040); // Let reel-stop sound tails settle.
    expect(lookOf(app)).toBeNull();
    expect(app.clock.waiting()).toBe(1);

    // Run 2: start a spin at 192 ms of way-out, then SKIP that spin at 240 ms of way-out.
    app.engine.wait();
    app.engine.present(answerFor(feature));
    await app.until(() => lookOf(app) === "second");
    await app.until(() => app.read("lifecycle") === "idle");
    await advance(app, 192);
    app.engine.wait();
    app.engine.present(answerFor(loss));
    await advance(app, 48);
    expect(app.read("lifecycle")).toBe("presenting");
    expect(app.clock.waiting()).toBeGreaterThan(1);

    app.engine.skip();
    await settleMicrotasks();
    expect(app.read("lifecycle")).toBe("idle");
    expect(lookOf(app)).toBeNull();
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBe(1);
    expect(app.failures).toEqual([]);
  });

  it("handles two special wins in a row cleanly even when the second spin starts immediately", async () => {
    const { app, folder } = await openSample();
    const feature = featureRound(folder.rounds);

    for (let i = 0; i < 2; i += 1) {
      app.engine.wait();
      app.engine.present(answerFor(feature));
      await app.until(() => lookOf(app) === "second");
      await advance(app, 304);
      expect(signOf(app).pose.visible).toBe(true);
      expect(signOf(app).pose.opacity).toBeCloseTo(1, 5);
      await app.until(() => app.read("lifecycle") === "idle");
      expect(lookOf(app)).toBeNull();
    }
    await advance(app, 720);
    expect(signOf(app).pose.visible).toBe(false);
    expect(lookOf(app)).toBeNull();
    expect(app.clock.waiting()).toBe(1);
    expect(app.failures).toEqual([]);
  });

  it("keeps the same sign fade and look lengths when reduced motion is active", async () => {
    const { app, folder } = await openSample({ "highlight.style": "boxes" });
    app.stage.setReducedMotion(true);
    const feature = featureRound(folder.rounds);

    app.engine.wait();
    app.engine.present(answerFor(feature));
    await app.until(() => lookOf(app) === "second");
    const wayInStart = app.clock.system.now();

    expect(signOf(app).pose.visible).toBe(true);
    expect(signOf(app).pose.opacity).toBeCloseTo(0, 5);
    await advance(app, 160);
    expect(signOf(app).pose.opacity).toBeGreaterThan(0.1);
    expect(signOf(app).pose.opacity).toBeLessThan(0.9);
    await advance(app, 144);
    expect(signOf(app).pose.opacity).toBeCloseTo(1, 5);
    await advance(app, 288);
    expect(boxCountOf(app)).toBe(0);
    await advance(app, 16);
    await advance(app, 16);
    expect(boxCountOf(app)).toBeGreaterThan(0);

    await app.until(() => app.read("lifecycle") === "idle");
    const idleAt = app.clock.system.now();
    expect(idleAt - wayInStart).toBeGreaterThanOrEqual(3700);
    expect(idleAt - wayInStart).toBeLessThanOrEqual(3760);
    expect(signOf(app).pose.visible).toBe(true);
    await advance(app, 160);
    expect(signOf(app).pose.opacity).toBeGreaterThan(0.1);
    expect(signOf(app).pose.opacity).toBeLessThan(0.9);
    await advance(app, 160);
    expect(signOf(app).pose.visible).toBe(false);
    await advance(app, 400);
    expect(app.clock.waiting()).toBe(1);
    expect(app.failures).toEqual([]);
  });

  it("snaps cleanly on jump and reload (resumeAt) at 300 ms of way-in and 300 ms of way-out", async () => {
    const { app, folder } = await openSample();
    const feature = featureRound(folder.rounds);
    const evalIdx = feature.events.findIndex(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    expect(evalIdx).toBeGreaterThan(0);

    // 300 ms of way-in -> jump to after win-rules-evaluated (second look) and to end (normal).
    app.engine.wait();
    app.engine.present(answerFor(feature));
    await app.until(() => lookOf(app) === "second");
    await advance(app, 304);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    app.engine.jumpTo(evalIdx + 1);
    await settleMicrotasks();
    expect(lookOf(app)).toBe("second");
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBe(1);

    app.engine.jumpTo(Infinity);
    await settleMicrotasks();
    expect(lookOf(app)).toBeNull();
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBe(1);

    // 300 ms of way-in -> reload (resumeAt).
    app.engine.wait();
    app.engine.present(answerFor(feature));
    await app.until(() => lookOf(app) === "second");
    await advance(app, 304);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    app.engine.resumeAt(answerFor(feature));
    await settleMicrotasks();
    expect(lookOf(app)).toBeNull();
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBe(1);

    // 300 ms of way-out -> jump and reload.
    app.engine.wait();
    app.engine.present(answerFor(feature));
    await app.until(() => lookOf(app) === "second");
    await app.until(() => app.read("lifecycle") === "idle");
    await advance(app, 304);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    app.engine.jumpTo(Infinity);
    await settleMicrotasks();
    expect(lookOf(app)).toBeNull();
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBe(1);

    app.engine.wait();
    app.engine.present(answerFor(feature));
    await app.until(() => lookOf(app) === "second");
    await app.until(() => app.read("lifecycle") === "idle");
    await advance(app, 304);
    expect(app.clock.waiting()).toBeGreaterThan(1);

    app.engine.resumeAt(answerFor(feature));
    await settleMicrotasks();
    expect(lookOf(app)).toBeNull();
    expect(signOf(app).pose.visible).toBe(false);
    expect(app.clock.waiting()).toBe(1);
    expect(app.failures).toEqual([]);
  });

  it("keeps the look and sign fade times and single default box color beside the other win rules", async () => {
    expect(winRules.specialLookMs).toBe(600);
    expect(winRules.specialSignFadeMs).toBe(300);
    expect(winRules.boxColor).toBe("#ffc64a");
    expect(winRules.boxColor).toBe(defaultBoxColor);

    const root = await mkdtemp(join(tmpdir(), "custom-box-color-"));
    try {
      const picturesDir = join(root, "pictures");
      const outDir = join(root, "game");
      await cp(join(sampleDir, "pictures"), picturesDir, { recursive: true });
      const list = JSON.parse(
        await readFile(join(picturesDir, "pictures.json"), "utf8"),
      ) as { wins?: { style?: string; boxColor?: string } };
      list.wins = { style: "boxes", boxColor: "#44cc88" };
      await writeFile(join(picturesDir, "pictures.json"), JSON.stringify(list));
      await makeGame(picturesDir, outDir);
      const made = JSON.parse(
        await readFile(join(outDir, "game.json"), "utf8"),
      ) as {
        frontend: {
          children: { winPresentation: { settings: Record<string, unknown> } };
        };
      };
      expect(
        made.frontend.children.winPresentation.settings["highlight.color"],
      ).toBe("#44cc88");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("counts every twice-drawn picture and its clipped canvas coverage in Sample Six", async () => {
    const doc = BuiltScene.parse(
      JSON.parse(await readFile(join(sampleDir, "scene/scene.json"), "utf8")),
    );

    const measure = (
      layout: "landscape" | "portrait",
      fromLook: string | undefined,
      toLook: string | undefined,
    ) => {
      const from = drawScene(doc, 0, { layout, look: fromLook });
      const to = drawScene(doc, 0, { layout, look: toLook });
      const artOnly = (sprites: typeof from.sprites) =>
        sprites.filter((s) => s.kind !== "reels" && s.kind !== "symbolShadow");
      const toById = new Map(artOnly(to.sprites).map((s) => [s.elementId, s]));
      const canvas = doc.layouts[layout]!.size;
      const canvasArea = canvas.width * canvas.height;
      const doubled: {
        readonly elementId: string;
        readonly coverage: number;
      }[] = [];
      for (const a of artOnly(from.sprites)) {
        const b = toById.get(a.elementId);
        if (!b || a.imageId === b.imageId) continue;
        // Clipped bounding box of the union of the two sprites on the scene canvas.
        const box = (s: typeof a) => {
          const corners = [
            transformPoint(s.transform, { x: 0, y: 0 }),
            transformPoint(s.transform, { x: s.size.width, y: 0 }),
            transformPoint(s.transform, { x: 0, y: s.size.height }),
            transformPoint(s.transform, {
              x: s.size.width,
              y: s.size.height,
            }),
          ];
          return {
            x0: Math.min(...corners.map((p) => p.x)),
            y0: Math.min(...corners.map((p) => p.y)),
            x1: Math.max(...corners.map((p) => p.x)),
            y1: Math.max(...corners.map((p) => p.y)),
          };
        };
        const ba = box(a);
        const bb = box(b);
        const x0 = Math.max(0, Math.min(ba.x0, bb.x0));
        const y0 = Math.max(0, Math.min(ba.y0, bb.y0));
        const x1 = Math.min(canvas.width, Math.max(ba.x1, bb.x1));
        const y1 = Math.min(canvas.height, Math.max(ba.y1, bb.y1));
        const area = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
        doubled.push({
          elementId: a.elementId,
          coverage: area / canvasArea,
        });
      }
      const total = doubled.reduce((sum, item) => sum + item.coverage, 0);
      return { doubled, total };
    };

    for (const layout of ["landscape", "portrait"] as const) {
      const wayIn = measure(layout, undefined, "second");
      const wayOut = measure(layout, "second", undefined);
      expect(wayIn).toEqual(wayOut);
      expect(wayIn.doubled.map((d) => d.elementId)).toEqual([
        "game-background",
        "art-piece-plant",
        "reel-frame",
      ]);
      const byId = new Map(wayIn.doubled.map((d) => [d.elementId, d.coverage]));
      expect(byId.get("game-background")).toBeCloseTo(1, 4);
      if (layout === "landscape") {
        expect(byId.get("reel-frame")).toBeGreaterThan(0.25);
        expect(byId.get("reel-frame")).toBeLessThan(0.35);
        expect(byId.get("art-piece-plant")).toBeGreaterThan(0.03);
        expect(byId.get("art-piece-plant")).toBeLessThan(0.06);
      } else {
        expect(byId.get("reel-frame")).toBeGreaterThan(0.2);
        expect(byId.get("reel-frame")).toBeLessThan(0.38);
        expect(byId.get("art-piece-plant")).toBeGreaterThan(0.03);
        expect(byId.get("art-piece-plant")).toBeLessThan(0.06);
      }
    }
  });
});
