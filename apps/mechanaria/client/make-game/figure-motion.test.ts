import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  momentAt,
  motionFileName,
  readMotion,
} from "mechanaria-engine-frontend/motion";
import { readGameFolder } from "mechanaria-game-folder";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame } from "../src/headless-game.ts";
import {
  buildFigureClips,
  buildFigureRig,
  buildLogoClip,
  buildLogoRig,
  buildParticleClips,
} from "./figure-motion.ts";
import { makeGame } from "./make-game.ts";
import { checkPicturesList } from "./pictures.ts";
import { winRules } from "./wins.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const sampleSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/sample-six", import.meta.url),
);

describe("figure motion", () => {
  const feet = { x: 75, y: 195 };
  const rig = buildFigureRig(
    "piece-gardener",
    {
      id: "piece-gardener-1",
      assetId: "piece-gardener",
      sourceId: "piece-gardener-1",
      crop: {
        source: { width: 150, height: 195 },
        region: { x: 0, y: 0, width: 150, height: 195 },
        output: { width: 150, height: 195 },
      },
      pivot: { x: 75, y: 97.5 },
    },
    feet,
    "piece-gardener-cheer-1",
  );
  const clips = buildFigureClips("piece-gardener", 195, 100);
  const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips });

  it.each(["win-small", "win-medium", "win-big", "way-back"] as const)(
    "steps %s at 16 ms and 50 ms with feet on ground in wind-up/landing, identity whole, and one picture",
    (clipName) => {
      const clip = clips.find((c) => c.name === clipName)!;
      for (const step of [16, 50]) {
        let sawCheer = false;
        let sawLowestSquash = false;
        let firstAirTime = Infinity;
        for (let t = 0; t <= clip.length; t += step) {
          const m = momentAt(motion, clip, t)!;
          expect(m.parts).toHaveLength(1);
          const part = m.parts[0]!;
          expect([undefined, "cheer"]).toContain(part.picture);
          if (part.picture === "cheer") sawCheer = true;
          // Whole stays identity so the ground shadow never leaves the ground.
          expect(m.whole.a).toBeCloseTo(1);
          expect(m.whole.d).toBeCloseTo(1);
          expect(m.whole.tx).toBeCloseTo(0);
          expect(m.whole.ty).toBeCloseTo(0);
          // Bottom edge of the part gives the feet Y coordinate.
          const footY = (part.points[2]![1] + part.points[3]![1]) / 2;
          const height = part.points[2]![1] - part.points[0]![1];
          if (height < 195 * 0.9) sawLowestSquash = true;
          if (footY < feet.y - 1) firstAirTime = Math.min(firstAirTime, t);
          if (
            clipName === "win-medium" &&
            t <= winRules.figure.mediumJumpMs * winRules.figure.windUpShare
          ) {
            expect(Math.abs(footY - feet.y)).toBeLessThanOrEqual(1);
          }
          if (
            clipName === "win-medium" &&
            t >=
              winRules.figure.mediumJumpMs *
                (1 - winRules.figure.landingShare) &&
            t <= winRules.figure.mediumJumpMs
          ) {
            expect(Math.abs(footY - feet.y)).toBeLessThanOrEqual(1);
          }
        }
        if (clipName === "win-medium" || clipName === "win-big") {
          expect(sawLowestSquash).toBe(true);
          expect(Number.isFinite(firstAirTime)).toBe(true);
          expect(firstAirTime).toBeGreaterThan(0);
          expect(firstAirTime).toBeLessThan(winRules.figure.mediumJumpMs);
        }
        if (clipName !== "way-back") expect(sawCheer).toBe(true);
      }
    },
  );

  it("flies along a continuous parabola (fastest at push-off and landing, no quarter-stops), uses 0.91 width at push-off, and sways after medium jump", () => {
    const f = winRules.figure;
    expect(f.airScaleX).toBe(0.91);
    expect(f.airScaleY).toBe(1.09);

    const medium = clips.find((c) => c.name === "win-medium")!;
    expect(medium.length).toBe(f.mediumJumpMs + 800);
    expect(medium.loop).toEqual({
      start: f.mediumJumpMs,
      end: f.mediumJumpMs + 800,
    });

    // Push-off scale at windUpEnd.
    const pushOffMs = f.mediumJumpMs * f.windUpShare;
    const pushMoment = momentAt(motion, medium, pushOffMs)!;
    const pushPart = pushMoment.parts[0]!;
    const pushW = pushPart.points[1]![0] - pushPart.points[0]![0];
    const pushH = pushPart.points[2]![1] - pushPart.points[0]![1];
    expect(pushW / 150).toBeCloseTo(0.91, 2);
    expect(pushH / 195).toBeCloseTo(1.09, 2);

    // Sample medium flight every 16 ms: matches exact parabola within 1 px and never stalls mid-ascent.
    const airStart = pushOffMs;
    const airDur = f.mediumJumpMs * f.airShare;
    const jumpPx = Math.min(f.mediumJumpHeight * 195, 100);
    const ys: { u: number; y: number }[] = [];
    for (let t = airStart; t <= airStart + airDur; t += 16) {
      const u = (t - airStart) / airDur;
      const m = momentAt(motion, medium, t)!;
      const footY = (m.parts[0]!.points[2]![1] + m.parts[0]!.points[3]![1]) / 2;
      const lift = feet.y - footY;
      const exact = 4 * jumpPx * u * (1 - u);
      expect(Math.abs(lift - exact)).toBeLessThanOrEqual(1);
      ys.push({ u, y: lift });
    }
    // Velocity during first half of ascent (u < 0.25) is strictly greater than second half (0.25..0.5),
    // and every ascent step moves upward (no quarter-stop).
    const ascentDeltas: { u: number; dy: number }[] = [];
    for (let i = 1; i < ys.length; i += 1) {
      const prev = ys[i - 1]!;
      const cur = ys[i]!;
      const midU = (prev.u + cur.u) / 2;
      if (midU < 0.45) {
        const dy = cur.y - prev.y;
        expect(dy).toBeGreaterThan(0.5);
        ascentDeltas.push({ u: midU, dy });
      }
    }
    const earlyAvg =
      ascentDeltas.filter((d) => d.u < 0.2).reduce((sum, d) => sum + d.dy, 0) /
      ascentDeltas.filter((d) => d.u < 0.2).length;
    const lateAvg =
      ascentDeltas
        .filter((d) => d.u >= 0.25 && d.u < 0.45)
        .reduce((sum, d) => sum + d.dy, 0) /
      ascentDeltas.filter((d) => d.u >= 0.25 && d.u < 0.45).length;
    expect(earlyAvg).toBeGreaterThan(lateAvg * 1.5);

    // Medium jump sways after 860 ms and keeps swaying across longer wins (e.g. 2-line / special wins past 2200 ms).
    let maxTilt = 0;
    for (let t = f.mediumJumpMs + 50; t < winRules.lengths.medium; t += 50) {
      const m = momentAt(motion, medium, t)!;
      const topLeft = m.parts[0]!.points[0]!;
      const topRight = m.parts[0]!.points[1]!;
      maxTilt = Math.max(maxTilt, Math.abs(topRight[1] - topLeft[1]));
    }
    expect(maxTilt).toBeGreaterThan(1);

    const big = clips.find((c) => c.name === "win-big")!;
    const wayBack = clips.find((c) => c.name === "way-back")!;
    for (const [name, clip] of [
      ["win-medium", medium],
      ["win-big", big],
    ] as const) {
      let lateTilt = 0;
      let lateTiltTime = 0;
      for (let t = 2800; t <= 4000; t += 50) {
        const m = momentAt(motion, clip, t)!;
        expect(m.parts[0]!.picture, `${name} keeps cheer at ${t}ms`).toBe(
          "cheer",
        );
        const tilt = Math.abs(
          m.parts[0]!.points[1]![1] - m.parts[0]!.points[0]![1],
        );
        if (tilt > lateTilt) {
          lateTilt = tilt;
          lateTiltTime = t;
        }
      }
      expect(
        lateTilt,
        `${name} keeps swaying past 2800 ms (longer two-line / special wins)`,
      ).toBeGreaterThan(1);

      // Stopping mid-sway and starting way-back starts from the exact current pose (zero jump).
      const beforeWayBack = momentAt(motion, clip, lateTiltTime)!;
      const atWayBackStart = momentAt(motion, wayBack, 0, {
        earlier: [{ clip, start: -lateTiltTime, stop: 0 }],
      })!;
      expect(
        atWayBackStart.parts[0]!.points,
        `${name} -> way-back starts from mid-sway pose without jumping`,
      ).toEqual(beforeWayBack.parts[0]!.points);
    }
  });

  it("reads the real made-folder joint and keeps feet within 1 px in both layouts at 16 and 50 ms", async () => {
    const opened = await readGameFolder(sampleSixDir);
    const scene = scenesOf(opened)["pocket-table"]!;
    const motionSha = scene.document.animation?.motion;
    expect(motionSha).toBeDefined();
    const doc = readMotion(
      JSON.parse(
        await readFile(join(sampleSixDir, motionFileName(motionSha!)), "utf8"),
      ),
    );
    const figRigs = doc.rigs.filter(
      (r) => r.target.kind === "element" && r.target.id === "piece-gardener",
    );
    expect(figRigs.length).toBeGreaterThanOrEqual(1);
    for (const figRig of figRigs) {
      const feetBone = figRig.bones.find((b) => b.id === "feet")!;
      const outH = figRig.variant.crop.output.height;
      // Joint must lie on the trimmed picture's bottom edge, not below it (e.g. 209 vs 195).
      expect(Math.abs(feetBone.joint.y - outH)).toBeLessThanOrEqual(0.5);
      for (const clipName of [
        "win-small",
        "win-medium",
        "win-big",
        "way-back",
      ] as const) {
        const clip = doc.clips.find(
          (c) =>
            c.kind === "movement" &&
            c.name === clipName &&
            c.target.kind === "element" &&
            c.target.id === "piece-gardener",
        )!;
        if (clip.kind !== "movement") continue;
        for (const step of [16, 50]) {
          for (let t = 0; t <= clip.length; t += step) {
            const m = momentAt(doc, clip, t)!;
            const part = m.parts[0]!;
            const footY = (part.points[2]![1] + part.points[3]![1]) / 2;
            const onGround =
              clipName === "win-small" ||
              clipName === "way-back" ||
              (clipName === "win-medium" &&
                (t <=
                  winRules.figure.mediumJumpMs * winRules.figure.windUpShare ||
                  t >=
                    winRules.figure.mediumJumpMs *
                      (1 - winRules.figure.landingShare)));
            if (onGround) {
              expect(Math.abs(footY - outH)).toBeLessThanOrEqual(1);
            }
          }
        }
      }
    }
    // figureOnWin and logoOnWin start on win-rules-evaluated (with the first box), not award-applied.
    expect(opened.game.frontend.orchestrations["figureOnWin"]?.on).toEqual({
      round: "win-rules-evaluated",
    });
    expect(opened.game.frontend.orchestrations["logoOnWin"]?.on).toEqual({
      round: "win-rules-evaluated",
    });
  });

  it("changes only the picture at strength 0 when keepPictures is set and keeps idle still at strength 0", () => {
    const medium = clips.find((c) => c.name === "win-medium")!;
    const rest = momentAt(motion, medium, 0, { strength: 0 })!;
    const afterPush = momentAt(
      motion,
      medium,
      winRules.figure.mediumJumpMs * winRules.figure.windUpShare + 10,
      { strength: 0 },
    )!;
    expect(rest.parts[0]!.picture).toBeUndefined();
    expect(afterPush.parts[0]!.picture).toBe("cheer");
    expect(afterPush.parts[0]!.points).toEqual(rest.parts[0]!.points);

    const zeroClips = buildFigureClips("piece-gardener", 195, 160, true, 0);
    const zeroIdle = zeroClips.find((c) => c.name === "idle")!;
    expect(zeroIdle.strength).toBe(0);
    const zeroMotion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: zeroClips,
    });
    const idleStart = momentAt(zeroMotion, zeroIdle, 0)!;
    const idleMid = momentAt(
      zeroMotion,
      zeroIdle,
      winRules.figure.breatheMs / 2,
    )!;
    expect(idleMid.parts[0]!.points).toEqual(idleStart.parts[0]!.points);
  });

  it("can play a figure clip on a reel stop in a round without a win", async () => {
    const opened = await readGameFolder(sampleSixDir);
    const scene = scenesOf(opened)["pocket-table"]!;
    const game = structuredClone(opened.game);
    game.frontend.orchestrations["testReelClip"] = {
      title: "Play figure clip on reel stop",
      phase: "main",
      on: { target: "reelSet", event: "reelStopped" },
      do: [
        {
          block: "call",
          target: "stage",
          trigger: "playClip",
          wait: false,
          with: {
            element: { value: { scene: scene.id, element: "piece-gardener" } },
            clip: { value: "win-small" },
          },
        },
      ],
    };
    const { stage, clock, read, engine, input, network } = openHeadlessGame({
      game,
      scenes: { [scene.id]: scene },
      post: (path) =>
        path === "/api/session"
          ? Promise.resolve({
              sessionId: "b".repeat(32),
              balance: "10000",
              currency: "EUR",
              language: "en",
              rules: {
                betLevels: ["100"],
                minimumSpinMs: 0,
                autoplay: false,
                quickStop: false,
                turbo: false,
              },
            })
          : Promise.resolve({}),
    });
    network.start(engine);
    for (let i = 0; i < 40; i++) {
      if (read("lifecycle") === "idle") break;
      clock.advance(16);
      await Promise.resolve();
    }
    const loss = [...opened.rounds.values()].find((r) => r.total === "0")!;
    engine.wait();
    engine.present({
      outcome: "settled",
      requestId: "r1",
      bet: loss.wager,
      balance: "10000",
      round: loss,
    });
    void input;
    let sawSmall = false;
    for (let i = 0; i < 120; i++) {
      const playing = stage.snapshot().playing as { clip?: string }[];
      if (playing.some((p) => p.clip === "win-small")) sawSmall = true;
      clock.advance(16);
      await Promise.resolve();
    }
    expect(sawSmall).toBe(true);
    engine.stop();
    network.stop();
  });

  it("builds particle sequences (16, 44, 96) with half behind board, delayed front on big win, and <= 1/3 cell size", () => {
    const clips = buildParticleClips(20, "#ffc64a");
    const doc = readMotion({ schemaVersion: 1, rigs: [], clips });
    const byId = new Map(doc.clips.map((c) => [c.id, c]));
    for (const [size, total] of [
      ["small", 16],
      ["medium", 44],
      ["big", 96],
    ] as const) {
      const seq = byId.get(`particles-${size}`)!;
      expect(seq.kind).toBe("sequence");
      if (seq.kind !== "sequence") continue;
      const back = byId.get(seq.blocks[0]!.clipId)!;
      const front = byId.get(seq.blocks[1]!.clipId)!;
      expect(back.kind).toBe("effect");
      expect(front.kind).toBe("effect");
      if (back.kind === "effect" && front.kind === "effect") {
        expect(back.place).toEqual({ kind: "element", id: "game-background" });
        expect(front.place).toEqual({ kind: "screen" });
        if (
          back.recipe.kind === "particles" &&
          front.recipe.kind === "particles" &&
          back.recipe.emission.kind === "burst" &&
          front.recipe.emission.kind === "burst"
        ) {
          expect(back.recipe.emission.count + front.recipe.emission.count).toBe(
            total,
          );
          expect(back.recipe.emission.count).toBe(total / 2);
          expect(back.recipe.edge).toBe("top");
          expect(front.recipe.edge).toBe("top");
          expect(back.recipe.sway).toBeDefined();
          for (const [, s] of back.recipe.size) {
            expect(s).toBeLessThanOrEqual(20);
          }
        }
      }
      expect(seq.blocks[1]!.start).toBe(size === "big" ? 1000 : 0);
    }
  });

  it("builds a centered logo rig and 14% swell clip", () => {
    const logoVariant = {
      id: "game-logo-1",
      assetId: "game-logo",
      sourceId: "game-logo-1",
      crop: {
        source: { width: 200, height: 60 },
        region: { x: 0, y: 0, width: 200, height: 60 },
        output: { width: 200, height: 60 },
      },
      pivot: { x: 100, y: 30 },
    };
    const rig = buildLogoRig("game-logo", logoVariant);
    const clip = buildLogoClip("game-logo");
    const doc = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
    const peak = momentAt(doc, clip, clip.length * 0.4)!;
    const w = peak.parts[0]!.points[1]![0] - peak.parts[0]!.points[0]![0];
    expect(w / 200).toBeCloseTo(1 + winRules.logoSwell, 4);
  });

  it("builds a figure without winPose via the figure field, keeps secondPicture on a figure, and builds a custom wins.particle PNG", async () => {
    const temp = await mkdtemp(join(tmpdir(), "mechanaria-fig-lists-"));
    try {
      const basePics = join(sampleSixDir, "pictures");

      // 1. Figure named by `figure` without `winPose`: gets rig, breathing, and jumps with its single picture.
      const noPosePics = join(temp, "no-pose-pics");
      const noPoseGame = join(temp, "no-pose-game");
      await cp(basePics, noPosePics, { recursive: true });
      const listNoPose = JSON.parse(
        await readFile(join(noPosePics, "pictures.json"), "utf8"),
      ) as Record<string, unknown> & {
        landscape: Record<string, unknown>;
        portrait: Record<string, unknown>;
      };
      delete listNoPose.landscape["winPose"];
      delete listNoPose.portrait["winPose"];
      listNoPose["figure"] = "gardener";
      await writeFile(
        join(noPosePics, "pictures.json"),
        JSON.stringify(listNoPose, null, 2),
      );
      await makeGame(noPosePics, noPoseGame, () => {});
      const openedNoPose = await readGameFolder(noPoseGame);
      const sceneNoPose = scenesOf(openedNoPose)["pocket-table"]!;
      const noPoseDoc = readMotion(
        JSON.parse(
          await readFile(
            join(
              noPoseGame,
              motionFileName(sceneNoPose.document.animation!.motion),
            ),
            "utf8",
          ),
        ),
      );
      const noPoseRig = noPoseDoc.rigs.find(
        (r) => r.target.kind === "element" && r.target.id === "piece-gardener",
      )!;
      expect(noPoseRig).toBeDefined();
      expect(noPoseRig.parts[0]!.pictures).toBeUndefined();
      const noPoseClipNames = noPoseDoc.clips
        .filter(
          (c) =>
            c.kind === "movement" &&
            c.target.kind === "element" &&
            c.target.id === "piece-gardener",
        )
        .map((c) => c.name);
      expect(noPoseClipNames).toEqual(
        expect.arrayContaining([
          "idle",
          "win-small",
          "win-medium",
          "win-big",
          "way-back",
        ]),
      );
      expect(
        openedNoPose.game.frontend.orchestrations["figureOnWin"],
      ).toBeDefined();

      // Rejects `figure` naming a missing piece.
      const badList = structuredClone(listNoPose);
      badList["figure"] = "nonexistent";
      expect(checkPicturesList(badList).ok).toBe(false);

      // 2. Figure with `secondPicture` AND custom 12x12 `wins.particle` PNG.
      const secondAndParticlePics = join(temp, "second-particle-pics");
      const secondAndParticleGame = join(temp, "second-particle-game");
      await cp(basePics, secondAndParticlePics, { recursive: true });
      await sharp({
        create: {
          width: 12,
          height: 12,
          channels: 4,
          background: { r: 255, g: 200, b: 80, alpha: 1 },
        },
      })
        .png()
        .toFile(join(secondAndParticlePics, "petal.png"));
      const listSecond = JSON.parse(
        await readFile(join(secondAndParticlePics, "pictures.json"), "utf8"),
      ) as {
        wins?: Record<string, unknown>;
        landscape: { pieces: Record<string, unknown>[] };
        portrait: { pieces: Record<string, unknown>[] };
      };
      listSecond.wins = { ...(listSecond.wins ?? {}), particle: "petal.png" };
      for (const layout of [listSecond.landscape, listSecond.portrait]) {
        const g = layout.pieces.find((p) => p["id"] === "gardener")!;
        g["secondPicture"] = "gardener-cheers.png";
      }
      await writeFile(
        join(secondAndParticlePics, "pictures.json"),
        JSON.stringify(listSecond, null, 2),
      );
      await makeGame(secondAndParticlePics, secondAndParticleGame, () => {});
      const openedSecond = await readGameFolder(secondAndParticleGame);
      const sceneSecond = scenesOf(openedSecond)["pocket-table"]!;
      const specialLook = sceneSecond.document.looks?.find(
        (l) => l.id === "second",
      );
      expect(specialLook?.pictures?.["piece-gardener"]).toBe(
        "piece-gardener-second",
      );
      expect(sceneSecond.document.animation?.pictures).toContain(
        "win-particle-1",
      );
      expect(openedSecond.manifest.images["win-particle-1"]).toBeDefined();
      const secondDoc = readMotion(
        JSON.parse(
          await readFile(
            join(
              secondAndParticleGame,
              motionFileName(sceneSecond.document.animation!.motion),
            ),
            "utf8",
          ),
        ),
      );
      expect(
        secondDoc.rigs.some(
          (r) =>
            r.target.kind === "element" &&
            r.target.id === "piece-gardener" &&
            r.variant.id === "piece-gardener-second",
        ),
      ).toBe(true);
      const particleEffect = secondDoc.clips.find(
        (c) => c.kind === "effect" && c.id === "particles-small-front",
      );
      expect(
        particleEffect?.kind === "effect" &&
          particleEffect.recipe.kind === "particles" &&
          particleEffect.recipe.sprite,
      ).toEqual({
        kind: "picture",
        pictureId: "win-particle-1",
      });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("keeps way-back running to its full 360 ms when a spin starts immediately after a win, and stops only particle clips", async () => {
    const opened = await readGameFolder(sampleSixDir);
    const scene = scenesOf(opened)["pocket-table"]!;

    // Verify stopParticles and particlesOnWin only target particle clips, never figure/logo/symbol clips.
    const checkOnlyParticleStops = (orchName: string) => {
      const orch = opened.game.frontend.orchestrations[orchName]!;
      const stopClips: Record<string, unknown>[] = [];
      const walk = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walk(item);
          return;
        }
        const rec = node as Record<string, unknown>;
        if (rec["trigger"] === "stopClip") stopClips.push(rec);
        for (const v of Object.values(rec)) walk(v);
      };
      walk(orch);
      expect(stopClips.length).toBeGreaterThan(0);
      for (const call of stopClips) {
        const w = call["with"] as
          Record<string, { value?: unknown }> | undefined;
        expect(
          ["particles-small", "particles-medium", "particles-big"],
          `${orchName} stopClip must name a particle clip`,
        ).toContain(w?.["clip"]?.value);
      }
    };
    checkOnlyParticleStops("stopParticles");
    checkOnlyParticleStops("particlesOnWin");

    // Run a natural small win followed immediately by a losing spin: way-back must survive spin-started.
    const { stage, clock, read, engine, network } = openHeadlessGame({
      game: opened.game,
      scenes: { [scene.id]: scene },
      post: (path) =>
        path === "/api/session"
          ? Promise.resolve({
              sessionId: "c".repeat(32),
              balance: "10000",
              currency: "EUR",
              language: "en",
              rules: {
                betLevels: ["100"],
                minimumSpinMs: 0,
                autoplay: false,
                quickStop: false,
                turbo: false,
              },
            })
          : Promise.resolve({}),
    });
    network.start(engine);
    for (let i = 0; i < 40 && read("lifecycle") !== "idle"; i++) {
      clock.advance(16);
      await Promise.resolve();
    }
    const smallWin = opened.rounds.get("small-win")!;
    const loss = [...opened.rounds.values()].find((r) => r.total === "0")!;
    engine.wait();
    engine.present({
      outcome: "settled",
      requestId: "r-win",
      bet: smallWin.wager,
      balance: "10200",
      round: smallWin,
    });
    for (let i = 0; i < 300; i++) {
      clock.advance(16);
      await Promise.resolve();
      if (read("lifecycle") === "idle") break;
    }
    expect(read("lifecycle")).toBe("idle");
    const playingAtEnd = stage.snapshot().playing as { clip?: string }[];
    expect(playingAtEnd.some((p) => p.clip === "way-back")).toBe(true);

    // Start a new losing spin immediately while way-back is running (spin-started fires stopParticles).
    engine.wait();
    engine.present({
      outcome: "settled",
      requestId: "r-loss",
      bet: loss.wager,
      balance: "10100",
      round: loss,
    });
    // At 32 ms and 304 ms into the spin, way-back must still be active (never stopped by stopParticles).
    clock.advance(32);
    await Promise.resolve();
    expect(
      (stage.snapshot().playing as { clip?: string }[]).some(
        (p) => p.clip === "way-back",
      ),
      "way-back still running 32 ms into immediate spin",
    ).toBe(true);
    clock.advance(272);
    await Promise.resolve();
    expect(
      (stage.snapshot().playing as { clip?: string }[]).some(
        (p) => p.clip === "way-back",
      ),
      "way-back still running at 304 ms (not cut at 300 ms by stopParticles)",
    ).toBe(true);
    // After 360 ms total (32 + 272 + 80 = 384 ms), way-back finishes naturally.
    clock.advance(80);
    await Promise.resolve();
    expect(
      (stage.snapshot().playing as { clip?: string }[]).some(
        (p) => p.clip === "way-back",
      ),
    ).toBe(false);

    engine.stop();
    network.stop();
  });
});
