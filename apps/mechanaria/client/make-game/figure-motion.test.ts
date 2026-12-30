import { fileURLToPath } from "node:url";
import { momentAt, readMotion } from "mechanaria-engine-frontend/motion";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it, vi } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame } from "../src/headless-game.ts";
import { buildFigureClips, buildFigureRig } from "./figure-motion.ts";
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
            t <= clip.length * winRules.figure.windUpShare
          ) {
            expect(Math.abs(footY - feet.y)).toBeLessThanOrEqual(1);
          }
          if (
            clipName === "win-medium" &&
            t >= clip.length * (1 - winRules.figure.landingShare)
          ) {
            expect(Math.abs(footY - feet.y)).toBeLessThanOrEqual(1);
          }
        }
        if (clipName === "win-medium" || clipName === "win-big") {
          expect(sawLowestSquash).toBe(true);
          expect(firstAirTime).toBeGreaterThan(0);
        }
        if (clipName !== "way-back") expect(sawCheer).toBe(true);
      }
    },
  );

  it("changes only the picture at strength 0 when keepPictures is set", () => {
    const medium = clips.find((c) => c.name === "win-medium")!;
    const rest = momentAt(motion, medium, 0, { strength: 0 })!;
    const afterPush = momentAt(
      motion,
      medium,
      medium.length * winRules.figure.windUpShare + 10,
      { strength: 0 },
    )!;
    expect(rest.parts[0]!.picture).toBeUndefined();
    expect(afterPush.parts[0]!.picture).toBe("cheer");
    expect(afterPush.parts[0]!.points).toEqual(rest.parts[0]!.points);
  });

  it("can play a figure clip on a reel stop in a round without a win", async () => {
    const opened = await readGameFolder(sampleSixDir);
    const scene = scenesOf(opened)["pocket-table"]!;
    const game = structuredClone(opened.game);
    game.frontend.orchestrations["testReelClip"] = {
      title: "Play figure clip on reel stop",
      on: { round: "grid-revealed" },
      phase: "main",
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
});
