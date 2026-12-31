import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createReadyEffect } from "@slotbench/animatica-document";
import type { Frames, LiveEffect, MotionDocument } from "@slotbench/motion";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import {
  startFakePictureMaker,
  type FakePictureMakerFailMode,
} from "./fake-picture-maker.ts";
import {
  buildFramesPrompt,
  stripOutlinesForBurst,
} from "./picture-maker-prompt.ts";
import {
  createPictureMakerService,
  type PictureMakerService,
  type PictureMakerStateResponse,
} from "./picture-maker.ts";
import { openSceneFolder } from "./scene-folder.ts";
import { configuredPictureMaker } from "./settings.ts";
import {
  ask,
  makePocketLinesRepo,
  startServer,
  verifyFolderConsistency,
} from "./studio.test-support.ts";

const FAST_MAKER_OPTIONS = {
  pollQueueMs: 25,
  queueCheckTimeoutMs: 1_500,
  jobTimeoutMs: 15_000,
  turnGenSize: { width: 128, height: 128 },
  burstGenSize: { width: 128, height: 128 },
} as const;

const stateRespSchema = z.custom<PictureMakerStateResponse>(
  (v): v is PictureMakerStateResponse => typeof v === "object" && v !== null,
);

const okRunRespSchema = z.looseObject({
  ok: z.literal(true),
  run: z.looseObject({
    runId: z.string(),
    status: z.string(),
    stopReason: z.string().optional(),
    versions: z.array(
      z.looseObject({
        index: z.number(),
        seed: z.number(),
        status: z.string(),
        error: z.string().optional(),
        bytes: z.number().optional(),
        previewUrl: z.string().optional(),
      }),
    ),
  }),
});

const openRevSchema = z.looseObject({
  revision: z.string(),
  motion: z.custom<MotionDocument | undefined>(() => true),
});

async function pollUntilSettled(
  port: number,
  timeoutMs = 15_000,
): Promise<PictureMakerStateResponse> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const resp = await ask(port, {
      method: "GET",
      path: "/picture-maker/state",
    });
    expect(resp.status).toBe(200);
    const state = stateRespSchema.parse(JSON.parse(resp.body));
    if (
      state.run &&
      (state.run.status === "ready" || state.run.status === "stopped")
    ) {
      return state;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for picture maker run to settle; last state: ${JSON.stringify(state)}`,
      );
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function pollUntil(
  port: number,
  predicate: (state: PictureMakerStateResponse) => boolean,
  timeoutMs = 10_000,
): Promise<PictureMakerStateResponse> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const resp = await ask(port, {
      method: "GET",
      path: "/picture-maker/state",
    });
    expect(resp.status).toBe(200);
    const state = stateRespSchema.parse(JSON.parse(resp.body));
    if (predicate(state)) return state;
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for predicate; last state: ${JSON.stringify(state)}`,
      );
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function waitForRunStatus(
  service: PictureMakerService,
  runId: string,
  expected: "ready" | "stopped",
  timeoutMs = 15_000,
): Promise<PictureMakerStateResponse> {
  const deadline = Date.now() + timeoutMs;
  let last = await service.getState(runId);
  while (last.run?.status !== expected) {
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out after ${timeoutMs.toString()} ms waiting for run ${runId} to reach "${expected}"; last status=${String(last.run?.status)}, slots=${JSON.stringify(last.run?.versions.map((v) => v.status) ?? [])}`,
      );
    }
    await new Promise((r) => setTimeout(r, 20));
    last = await service.getState(runId);
  }
  return last;
}

describe("configuredPictureMaker loopback validation", () => {
  it("accepts unset and bare loopback origins and refuses non-loopback or paths with a sentence", () => {
    expect(configuredPictureMaker(undefined)).toBeUndefined();
    expect(configuredPictureMaker("")).toBeUndefined();
    expect(configuredPictureMaker("   ")).toBeUndefined();
    expect(configuredPictureMaker("http://127.0.0.1:8188")).toBe(
      "http://127.0.0.1:8188",
    );
    expect(configuredPictureMaker("http://localhost:8188/")).toBe(
      "http://localhost:8188",
    );
    expect(configuredPictureMaker("http://[::1]:8188")).toBe(
      "http://[::1]:8188",
    );
    expect(configuredPictureMaker("https://127.0.0.1:8443")).toBe(
      "https://127.0.0.1:8443",
    );

    for (const bad of [
      "http://192.168.1.50:8188",
      "https://example.com",
      "http://127.0.0.1:8188/api",
      "http://127.0.0.1:8188/?q=1",
      "http://user:pass@127.0.0.1:8188",
      "ftp://127.0.0.1:8188",
      "not-a-url",
    ]) {
      expect(() => configuredPictureMaker(bad)).toThrow(
        /ANIMATICA_PICTURE_MAKER/,
      );
    }
  });

  it("refuses server startup when ANIMATICA_PICTURE_MAKER is not loopback", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    await expect(
      startServer({
        repository,
        gameFolder,
        pictureMakerOrigin: "http://192.168.1.99:8188",
      }),
    ).rejects.toThrow(/ANIMATICA_PICTURE_MAKER/);
  });
});

describe("buildFramesPrompt word-for-word", () => {
  const turnTail =
    " Its front shows exactly what is described here, large and clear, and nothing else. Center it, seen straight from the front unless described otherwise, fully visible with clear room around it on all sides. Isolate it on a plain flat cool gray background (#82898c), with no floor or cast shadow. No added letters, numbers, text, currency signs or symbols. Style: Cartoon.";
  const burstTail =
    " The center is empty black at first. Then the burst starts small and opens quickly outward in all directions. Pieces fly apart, then thin out and go out like light, leaving pure black. Fixed camera. At its largest the burst fills about two thirds of the picture, with wide empty black space on all four sides. Keep the entire burst inside the frame on a pure black background with no floor or horizon. No added fire, smoke, ashes or text. Style: Cartoon. Everything is made of light and color, without outlines.";

  it("builds the exact turn request", () => {
    expect(
      buildFramesPrompt({
        kind: "turn",
        subject: "A gold coin with a honeycomb on it",
        style: "Cartoon.",
      }),
    ).toEqual({
      ok: true,
      subject: "A gold coin with a honeycomb on it",
      style: "Cartoon.",
      prompt:
        "One object: A gold coin with a honeycomb on it. Its front shows exactly what is described here, large and clear, and nothing else. Center it, seen straight from the front unless described otherwise, fully visible with clear room around it on all sides. Isolate it on a plain flat cool gray background (#82898c), with no floor or cast shadow. No added letters, numbers, text, currency signs or symbols. Style: Cartoon.",
    });
  });

  it("builds the exact burst request, including the negative prompt", () => {
    expect(
      buildFramesPrompt({
        kind: "burst",
        subject: "A puff of dust",
        style: "Cartoon.",
      }),
    ).toEqual({
      ok: true,
      subject: "A puff of dust",
      style: "Cartoon.",
      prompt:
        "One burst: A puff of dust. The center is empty black at first. Then the burst starts small and opens quickly outward in all directions. Pieces fly apart, then thin out and go out like light, leaving pure black. Fixed camera. At its largest the burst fills about two thirds of the picture, with wide empty black space on all four sides. Keep the entire burst inside the frame on a pure black background with no floor or horizon. No added fire, smoke, ashes or text. Style: Cartoon. Everything is made of light and color, without outlines.",
      negativePrompt:
        "persistent candle flame, fire droplet, emoji, fire logo, outline, solid colored background, camera movement, repeated burst, captions, watermark, outlines, dark outlines, black outlines",
    });
  });

  it.each([
    "fireworks",
    "a fireball exploding",
    "flaming rings",
    "stardust",
    "777s",
    "a die showing six",
    "an ace of spades",
    "a sign saying WIN",
    "a crown at an angle",
    "a 4-leaf clover",
    "a coin with a dollar sign",
  ])("leaves the instructions around %s the same", (subject) => {
    const style = "Cartoon.";
    expect(buildFramesPrompt({ kind: "turn", subject, style })).toMatchObject({
      subject,
      prompt: ["One object: ", subject, ".", turnTail].join(""),
    });
    expect(buildFramesPrompt({ kind: "burst", subject, style })).toMatchObject({
      subject,
      prompt: ["One burst: ", subject, ".", burstTail].join(""),
    });
  });

  it("refuses empty subject, empty style, and text over 200 / 240 characters", () => {
    expect(
      buildFramesPrompt({ kind: "turn", subject: "   ", style: "Flat shapes." })
        .ok,
    ).toBe(false);
    expect(
      buildFramesPrompt({ kind: "turn", subject: "A coin", style: "   " }).ok,
    ).toBe(false);
    expect(
      buildFramesPrompt({
        kind: "turn",
        subject: "a".repeat(201),
        style: "Flat shapes.",
      }).ok,
    ).toBe(false);
    expect(
      buildFramesPrompt({
        kind: "turn",
        subject: "A coin",
        style: "b".repeat(241),
      }).ok,
    ).toBe(false);
  });
});

describe("picture maker server state machine and fake host scenarios", () => {
  it("reports away when unconfigured, enforces origin/form checks, and never exposes an address", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const studio = await startServer({ repository, gameFolder });

    const stateResp = await ask(studio.port, {
      method: "GET",
      path: "/picture-maker/state",
    });
    expect(stateResp.status).toBe(200);
    expect(stateResp.body).not.toContain("127.0.0.1");
    expect(stateResp.body).not.toContain("8188");
    const state = stateRespSchema.parse(JSON.parse(stateResp.body));
    expect(state).toEqual({
      configured: false,
      hostState: "away",
      run: null,
    });

    // Rejects cross-origin and foreign fields like `address`.
    const badOrigin = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      headers: { origin: "http://evil.example" },
      body: JSON.stringify({
        kind: "turn",
        clipName: "coin",
        subject: "A coin",
        style: "Flat shapes.",
      }),
    });
    expect(badOrigin.status).toBe(403);

    const extraAddress = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "turn",
        clipName: "coin",
        subject: "A coin",
        style: "Flat shapes.",
        address: "http://127.0.0.1:8188",
      }),
    });
    expect(extraAddress.status).toBe(400);

    const startUnconfigured = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "turn",
        clipName: "coin",
        subject: "A coin",
        style: "Flat shapes.",
      }),
    });
    expect(startUnconfigured.status).toBe(503);
  });

  it("refuses empty style without sending a single request to the image host", async () => {
    const fake = await startFakePictureMaker();
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const studio = await startServer({
      repository,
      gameFolder,
      pictureMakerOrigin: fake.origin,
      pictureMakerOptions: FAST_MAKER_OPTIONS,
    });

    const resp = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "turn",
        clipName: "coin",
        subject: "A gold coin",
        style: "   ",
      }),
    });
    expect(resp.status).toBe(400);
    expect(fake.getStats().totalPromptPosts).toBe(0);
    expect(fake.getStats().queueReads).toBe(0);
  });

  it("generates 4 distinct turn versions in memory without touching the game folder until kept, and updates target effect in one step", async () => {
    const fake = await startFakePictureMaker();
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const studio = await startServer({
      repository,
      gameFolder,
      pictureMakerOrigin: fake.origin,
      pictureMakerOptions: FAST_MAKER_OPTIONS,
    });

    const artBefore = await readdir(join(gameFolder, "scene", "art")).catch(
      () => [] as string[],
    );
    const imagesBefore = await readdir(join(gameFolder, "assets", "images"));

    // Pocket Lines has a particles effect `win-sparkle` we can target with forEffectId.
    const started = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "turn",
        clipName: "gold coin",
        subject: "A gold coin with a honeycomb on it",
        style: "Cartoon with soft shading.",
        forEffectId: "win-sparkle",
      }),
    });
    expect(started.status).toBe(200);
    const startBody = okRunRespSchema.parse(JSON.parse(started.body));

    const settled = await pollUntilSettled(studio.port);
    expect(settled.run?.status).toBe("ready");
    expect(settled.run?.versions).toHaveLength(4);
    const seeds = new Set(settled.run?.versions.map((v) => v.seed));
    expect(seeds.size).toBe(4);
    for (const v of settled.run?.versions ?? []) {
      expect(v.status).toBe("ready");
      expect(v.bytes).toBeGreaterThan(100);
      expect(v.previewUrl).toBeDefined();
    }

    // Exactly 1 generation submission per version (4 total) and 0 interrupts/queue writes.
    const stats = fake.getStats();
    expect(stats.generationSubmissions).toHaveLength(4);
    expect(stats.backgroundRemovalSubmissions).toHaveLength(4);
    expect(stats.interruptRequests).toBe(0);
    expect(stats.queueMutateRequests).toBe(0);

    // Candidate preview is served as image/webp from memory while game folder is STILL untouched!
    const v1 = settled.run?.versions[1];
    expect(v1?.previewUrl).toBeDefined();
    if (v1?.previewUrl) {
      const prevResp = await ask(studio.port, {
        method: "GET",
        path: v1.previewUrl,
      });
      expect(prevResp.status).toBe(200);
      expect(prevResp.headers["content-type"]).toBe("image/webp");
      expect(prevResp.rawBody.byteLength).toBe(v1.bytes);
    }
    const artDuring = await readdir(join(gameFolder, "scene", "art")).catch(
      () => [] as string[],
    );
    const imagesDuring = await readdir(join(gameFolder, "assets", "images"));
    expect(artDuring).toEqual(artBefore);
    expect(imagesDuring).toEqual(imagesBefore);

    // Keep version 1 -> writes sheet, record, source, WebP, new frames clip AND updates win-sparkle in one step!
    const openResp = await ask(studio.port, { method: "GET" });
    const opened = openRevSchema.parse(JSON.parse(openResp.body));
    const keepResp = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/keep",
      body: JSON.stringify({
        runId: startBody.run.runId,
        index: 1,
        revision: opened.revision,
      }),
    });
    expect(keepResp.status, keepResp.body).toBe(200);
    const kept = z
      .looseObject({
        ok: z.literal(true),
        clipId: z.string(),
        sheetId: z.string(),
        motion: z.custom<MotionDocument>(
          (v): v is MotionDocument => typeof v === "object" && v !== null,
        ),
      })
      .parse(JSON.parse(keepResp.body));

    const newFrames = kept.motion.clips.find(
      (c): c is Frames => c.id === kept.clipId && c.kind === "frames",
    );
    const updatedFx = kept.motion.clips.find(
      (c): c is LiveEffect => c.id === "win-sparkle" && c.kind === "effect",
    );
    expect(newFrames?.sheet).toBe(kept.sheetId);
    expect(newFrames?.repeat).toBe(true);
    expect(
      updatedFx?.recipe.kind === "particles" &&
        updatedFx.recipe.sprite.kind === "frames"
        ? updatedFx.recipe.sprite.sheet
        : undefined,
    ).toBe(kept.sheetId);

    const verified = await verifyFolderConsistency(repository, gameFolder);
    expect(verified.framesRecords?.[kept.sheetId]?.seed).toBe(
      settled.run?.versions[1]?.seed,
    );
  });

  it.each([
    { kind: "embers", before: 10, after: 48 },
    { kind: "burst", before: 34, after: 62.76923076923077 },
    { kind: "sparkle", before: 24, after: 48 },
    { kind: "coins", before: 48, after: 48 },
  ] as const)(
    "preserves $kind Size when keeping a new picture",
    async ({ kind, before, after }) => {
      const fake = await startFakePictureMaker();
      onTestFinished(() => fake.close());
      const { repository, gameFolder } = await makePocketLinesRepo();
      const store = await openSceneFolder(repository, gameFolder);
      const service = createPictureMakerService({
        store,
        origin: fake.origin,
        ...FAST_MAKER_OPTIONS,
      });
      onTestFinished(() => {
        service.dispose();
      });

      const effect = createReadyEffect(kind, kind, kind);
      if (effect.recipe.kind !== "particles")
        throw new Error("Expected particles");
      if (kind === "embers") {
        effect.recipe.sprite = { kind: "shape", shape: "circle" };
        effect.recipe.size = [
          [0, 6],
          [0.2, 10],
          [1, 2],
        ];
        effect.recipe.edge = "bottom";
        effect.recipe.sway = [15, 2000];
      }
      expect(Math.max(...effect.recipe.size.map(([, size]) => size))).toBe(
        before,
      );

      const opened = await store.open();
      const motion = opened.motion ?? {
        schemaVersion: 1 as const,
        rigs: [],
        clips: [],
      };
      const saved = await store.saveAnimations({
        revision: opened.revision,
        motion: { ...motion, clips: [...motion.clips, effect] },
        pictures: opened.scene.animation?.pictures ?? [],
        fitted: opened.scene.animation?.fitted ?? [],
      });
      if (!saved.ok) throw new Error(saved.message);
      const started = await service.start({
        kind: "turn",
        clipName: "gold coin",
        subject: "A gold coin",
        style: "Flat shapes.",
        forEffectId: effect.id,
      });
      if (!started.ok) throw new Error(started.message);
      const runId = started.run.runId;
      await waitForRunStatus(service, runId, "ready");
      const kept = await service.keep({
        runId,
        index: 0,
        revision: saved.revision,
      });
      if (!kept.ok) throw new Error(kept.message);

      const reopened = await store.open();
      const updated = reopened.motion?.clips.find(
        (clip) => clip.id === effect.id,
      );
      if (updated?.kind !== "effect" || updated.recipe.kind !== "particles")
        throw new Error("Expected the saved particle effect");
      const frames = reopened.motion?.clips.find(
        (clip) => clip.id === kept.clipId,
      );
      if (frames?.kind !== "frames")
        throw new Error("Expected the saved frames clip");
      expect(
        Math.max(...updated.recipe.size.map(([, size]) => size)),
      ).toBeCloseTo(after, 10);
      expect(updated.recipe.size.map(([at]) => at)).toEqual(
        effect.recipe.size.map(([at]) => at),
      );
      expect(updated).toEqual({
        ...effect,
        recipe: {
          ...effect.recipe,
          size: updated.recipe.size,
          sprite: {
            kind: "frames",
            sheet: kept.sheetId,
            count: frames.count,
            columns: frames.columns,
            fps: frames.fps,
          },
        },
      });
      expect(
        reopened.motion?.clips.filter(
          (clip) => clip.id !== effect.id && clip.id !== frames.id,
        ),
      ).toEqual(motion.clips);
    },
  );

  it("handles slow host, busy queue that drains automatically, second-tab busy refusal, stop, and resume without extra submissions", async () => {
    const fake = await startFakePictureMaker({
      delayMs: 80,
      queueDepth: 1,
      queueDrainAfterPolls: 3,
    });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const studio = await startServer({
      repository,
      gameFolder,
      pictureMakerOrigin: fake.origin,
      pictureMakerOptions: FAST_MAKER_OPTIONS,
    });

    // Host queue is busy -> start enters waiting-queue and polls read-only GET /queue.
    const started = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "burst",
        clipName: "honey splash",
        subject: "A splash of warm honey",
        style: "Cartoon with dark outlines.",
      }),
    });
    expect(started.status).toBe(200);
    const runId = okRunRespSchema.parse(JSON.parse(started.body)).run.runId;

    const initialState = await ask(studio.port, {
      method: "GET",
      path: "/picture-maker/state",
    });
    expect(
      stateRespSchema.parse(JSON.parse(initialState.body)).run?.status,
    ).toBe("waiting-queue");

    // Second tab trying to start gets 409 busy and sends 0 extra submissions.
    const tab2 = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "turn",
        clipName: "other",
        subject: "Another coin",
        style: "Flat shapes.",
      }),
    });
    expect(tab2.status).toBe(409);

    // Wait until queue drains and version 0 completes, then Stop!
    const afterOne = await pollUntil(
      studio.port,
      (s) => s.run?.versions.filter((v) => v.status === "ready").length === 1,
    );
    expect(afterOne.run?.versions[0]?.status).toBe("ready");

    const stopped = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/stop",
      body: JSON.stringify({ runId }),
    });
    expect(stopped.status).toBe(200);
    const stopBody = okRunRespSchema.parse(JSON.parse(stopped.body));
    expect(stopBody.run.status).toBe("stopped");
    expect(stopBody.run.stopReason).toBe("user");
    expect(fake.getStats().interruptRequests).toBe(0);
    expect(fake.getStats().queueMutateRequests).toBe(0);

    const subsAtStop = fake.getStats().generationSubmissions.length;
    expect(subsAtStop).toBeLessThanOrEqual(2);
    const pendingCount = stopBody.run.versions.filter(
      (v) => v.status === "pending",
    ).length;
    expect(pendingCount).toBe(3);

    // Resume ("Make the other 3") submits ONLY the remaining pending versions.
    fake.setDelayMs(0);
    const resumed = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/resume",
      body: JSON.stringify({ runId }),
    });
    expect(resumed.status).toBe(200);

    const settled = await pollUntilSettled(studio.port);
    expect(settled.run?.status).toBe("ready");
    expect(
      settled.run?.versions.filter((v) => v.status === "ready"),
    ).toHaveLength(4);
    expect(fake.getStats().generationSubmissions.length).toBe(
      subsAtStop + pendingCount,
    );
    expect(fake.getStats().interruptRequests).toBe(0);
    expect(fake.getStats().queueMutateRequests).toBe(0);
  });

  it("handles away-start, away-mid, and lost-answer without ever resubmitting by itself", async () => {
    for (const mode of [
      "away-start",
      "away-mid",
      "lost-answer",
    ] as const satisfies readonly FakePictureMakerFailMode[]) {
      const fake = await startFakePictureMaker({ failMode: mode });
      onTestFinished(() => fake.close());
      const { repository, gameFolder } = await makePocketLinesRepo();
      const studio = await startServer({
        repository,
        gameFolder,
        pictureMakerOrigin: fake.origin,
        pictureMakerOptions: FAST_MAKER_OPTIONS,
      });

      const started = await ask(studio.port, {
        method: "POST",
        path: "/picture-maker/start",
        body: JSON.stringify({
          kind: "burst",
          clipName: "splash",
          subject: "A splash of honey",
          style: "Soft painting.",
        }),
      });

      if (mode === "away-start") {
        expect(started.status).toBe(503);
        expect(fake.getStats().generationSubmissions).toHaveLength(0);
        continue;
      }

      expect(started.status).toBe(200);
      const settled = await pollUntilSettled(studio.port);
      expect(settled.run?.status).toBe("stopped");
      expect(settled.run?.stopReason).toBe("connection-lost");
      expect(settled.run?.versions[0]?.status).toBe("ready");

      if (mode === "away-mid") {
        expect(fake.getStats().generationSubmissions).toHaveLength(1);
      } else {
        // lost-answer: version 1 succeeded (1), version 2 submitted ONCE then dropped on /history (2).
        expect(fake.getStats().generationSubmissions).toHaveLength(2);
      }
      expect(fake.getStats().interruptRequests).toBe(0);
    }
  });

  it("marks wrong-picture, too-large, blank, edge-cut, and still versions failed while keeping the other 3, and single-version retry submits once", async () => {
    const cases: readonly {
      readonly kind: "turn" | "burst";
      readonly mode: FakePictureMakerFailMode;
      readonly expectedReason: RegExp;
    }[] = [
      {
        kind: "turn",
        mode: "wrong-picture",
        expectedReason: /wrong size/i,
      },
      {
        kind: "turn",
        mode: "too-large",
        expectedReason: /too large/i,
      },
      {
        kind: "turn",
        mode: "blank-version-3",
        expectedReason: /nothing visible/i,
      },
      {
        kind: "turn",
        mode: "edge-version-3",
        expectedReason: /edge/i,
      },
      {
        kind: "burst",
        mode: "still-version-3",
        expectedReason: /hardly moved/i,
      },
    ];

    for (const c of cases) {
      const fake = await startFakePictureMaker({ failMode: c.mode });
      onTestFinished(() => fake.close());
      const { repository, gameFolder } = await makePocketLinesRepo();
      const studio = await startServer({
        repository,
        gameFolder,
        pictureMakerOrigin: fake.origin,
        pictureMakerOptions: FAST_MAKER_OPTIONS,
      });

      const started = await ask(studio.port, {
        method: "POST",
        path: "/picture-maker/start",
        body: JSON.stringify({
          kind: c.kind,
          clipName: "test",
          subject: c.kind === "turn" ? "A gold coin" : "A splash of honey",
          style: "Flat shapes.",
        }),
      });
      expect(started.status).toBe(200);
      const runId = okRunRespSchema.parse(JSON.parse(started.body)).run.runId;

      const settled = await pollUntilSettled(studio.port);
      expect(settled.run?.status).toBe("ready");
      expect(settled.run?.versions[0]?.status).toBe("ready");
      expect(settled.run?.versions[1]?.status).toBe("ready");
      expect(settled.run?.versions[2]?.status).toBe("failed");
      expect(settled.run?.versions[2]?.error ?? "").toMatch(c.expectedReason);
      expect(settled.run?.versions[3]?.status).toBe("ready");
      expect(fake.getStats().generationSubmissions).toHaveLength(4);

      // Retry only version 3 with mode fixed -> exactly 1 more submission and new seed!
      const failedSeed = settled.run?.versions[2]?.seed;
      fake.setFailMode("none");
      const retried = await ask(studio.port, {
        method: "POST",
        path: "/picture-maker/retry",
        body: JSON.stringify({ runId, index: 2 }),
      });
      expect(retried.status).toBe(200);
      const afterRetry = await pollUntilSettled(studio.port);
      expect(afterRetry.run?.versions[2]?.status).toBe("ready");
      expect(afterRetry.run?.versions[2]?.seed).not.toBe(failedSeed);
      expect(fake.getStats().generationSubmissions).toHaveLength(5);
    }
  }, 30_000);

  it("protects finished pictures when an automatic start has a stale run ID", async () => {
    const fake = await startFakePictureMaker();
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const studio = await startServer({
      repository,
      gameFolder,
      pictureMakerOrigin: fake.origin,
      pictureMakerOptions: FAST_MAKER_OPTIONS,
    });
    const turn = {
      kind: "turn",
      clipName: "Coin",
      subject: "Gold coin",
      style: "Flat shapes.",
    };
    const first = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify(turn),
    });
    expect(first.status).toBe(200);
    const id = okRunRespSchema.parse(JSON.parse(first.body)).run.runId;
    const finished = await pollUntilSettled(studio.port);
    expect(finished.run?.versions.map(({ status }) => status)).toEqual([
      "ready",
      "ready",
      "ready",
      "ready",
    ]);

    const stale = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({ ...turn, expectedRunId: null }),
    });
    expect(stale.status).toBe(409);
    expect((await pollUntilSettled(studio.port)).run).toMatchObject({
      runId: id,
      status: "ready",
      versions: finished.run?.versions,
    });
    expect(fake.getStats().generationSubmissions).toHaveLength(4);
  });

  it("reports exact reasons for clipped and non-spreading generated bursts", async () => {
    const fake = await startFakePictureMaker({
      burstVariants: ["edge", "no-spread"],
    });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const studio = await startServer({
      repository,
      gameFolder,
      pictureMakerOrigin: fake.origin,
      pictureMakerOptions: FAST_MAKER_OPTIONS,
    });
    const started = await ask(studio.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "burst",
        clipName: "Honey splash",
        subject: "Honey splashing out from the middle",
        style: "Soft painting",
      }),
    });
    expect(started.status).toBe(200);
    const settled = await pollUntilSettled(studio.port);
    expect(settled.run?.status).toBe("ready");
    expect(
      settled.run?.versions.map(({ status, error }) => ({ status, error })),
    ).toEqual([
      { status: "failed", error: "It was cut off at the edge." },
      { status: "failed", error: "It didn’t spread out." },
      { status: "ready", error: undefined },
      { status: "ready", error: undefined },
    ]);
  });

  it("reports restarted and sends zero submissions after a server restart", async () => {
    const fake = await startFakePictureMaker({ delayMs: 80 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();

    const server1 = await startServer({
      repository,
      gameFolder,
      pictureMakerOrigin: fake.origin,
      pictureMakerOptions: FAST_MAKER_OPTIONS,
    });
    const started = await ask(server1.port, {
      method: "POST",
      path: "/picture-maker/start",
      body: JSON.stringify({
        kind: "burst",
        clipName: "splash",
        subject: "A honey splash",
        style: "Flat shapes.",
      }),
    });
    const runId = okRunRespSchema.parse(JSON.parse(started.body)).run.runId;
    await server1.server.close();

    const subsAfterStop = fake.getStats().generationSubmissions.length;
    const server2 = await startServer({
      repository,
      gameFolder,
      pictureMakerOrigin: fake.origin,
      pictureMakerOptions: FAST_MAKER_OPTIONS,
    });
    const stateResp = await ask(server2.port, {
      method: "GET",
      path: `/picture-maker/state?runId=${encodeURIComponent(runId)}`,
    });
    expect(stateResp.status).toBe(200);
    const state = stateRespSchema.parse(JSON.parse(stateResp.body));
    expect(state.run).toBeNull();
    expect(state.restarted).toBe(true);
    expect(fake.getStats().generationSubmissions.length).toBe(subsAfterStop);
  });

  it("Finding 2a: reserves concurrent starts synchronously before awaiting /queue", async () => {
    const fake = await startFakePictureMaker({ delayMs: 0 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    fake.holdQueue();
    const startP1 = service.start({
      kind: "turn",
      clipName: "coin 1",
      subject: "A gold coin",
      style: "Flat shapes.",
    });
    const startP2 = service.start({
      kind: "turn",
      clipName: "coin 2",
      subject: "A silver coin",
      style: "Flat shapes.",
    });
    await fake.waitForHeldQueue(1);
    fake.releaseQueue();
    const [r1, r2] = await Promise.all([startP1, startP2]);
    expect([r1.ok, r2.ok]).toEqual([true, false]);
    expect(!r2.ok ? r2.why : undefined).toBe("busy");
    if (!r1.ok) return;

    await waitForRunStatus(service, r1.run.runId, "ready");
    expect(fake.getStats().generationSubmissions).toHaveLength(4);
  });

  it("Finding 2b: reserves concurrent retries synchronously before awaiting /queue", async () => {
    const fake = await startFakePictureMaker({ delayMs: 0 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    const started = await service.start({
      kind: "turn",
      clipName: "coin 1",
      subject: "A gold coin",
      style: "Flat shapes.",
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const runId = started.run.runId;
    await waitForRunStatus(service, runId, "ready");
    expect(fake.getStats().generationSubmissions).toHaveLength(4);

    fake.holdQueue();
    const retryP1 = service.retry(runId, 0);
    const retryP2 = service.retry(runId, 0);
    await fake.waitForHeldQueue(1);
    fake.releaseQueue();
    const [rt1, rt2] = await Promise.all([retryP1, retryP2]);
    expect([rt1.ok, rt2.ok]).toEqual([true, false]);
    expect(!rt2.ok ? rt2.why : undefined).toBe("busy");
    await waitForRunStatus(service, runId, "ready");
    expect(fake.getStats().generationSubmissions).toHaveLength(5);
  });

  it("Finding 2c: Stop works immediately during initial /queue probe with zero submissions", async () => {
    const fake = await startFakePictureMaker({ delayMs: 0 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    fake.holdQueue();
    const startP = service.start({
      kind: "turn",
      clipName: "stop early",
      subject: "A gold coin",
      style: "Flat shapes.",
    });
    await fake.waitForHeldQueue(1);
    const stateDuringProbe = await service.getState();
    expect(stateDuringProbe.run).not.toBeNull();
    const earlyRunId = stateDuringProbe.run?.runId ?? "";
    const stoppedEarly = service.stop(earlyRunId);
    expect(stoppedEarly.ok).toBe(true);
    fake.releaseQueue();
    await startP;
    const afterEarlyStop = await service.getState(earlyRunId);
    expect(afterEarlyStop.run?.status).toBe("stopped");
    expect(fake.getStats().generationSubmissions).toHaveLength(0);
  });

  it("Finding 2d: reserves concurrent resumes synchronously before awaiting /queue", async () => {
    const fake = await startFakePictureMaker({ delayMs: 0 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    // Stop during initial /queue probe so all 4 slots are pending.
    fake.holdQueue();
    const startP = service.start({
      kind: "turn",
      clipName: "resume target",
      subject: "A gold coin",
      style: "Flat shapes.",
    });
    await fake.waitForHeldQueue(1);
    const earlyRunId = (await service.getState()).run?.runId ?? "";
    expect(service.stop(earlyRunId).ok).toBe(true);
    fake.releaseQueue();
    await startP;
    expect(fake.getStats().generationSubmissions).toHaveLength(0);

    fake.holdQueue();
    const resumeP1 = service.resume(earlyRunId);
    const resumeP2 = service.resume(earlyRunId);
    await fake.waitForHeldQueue(1);
    fake.releaseQueue();
    const [res1, res2] = await Promise.all([resumeP1, resumeP2]);
    expect([res1.ok, res2.ok]).toEqual([true, false]);
    expect(!res2.ok ? res2.why : undefined).toBe("busy");
    await waitForRunStatus(service, earlyRunId, "ready");
    expect(fake.getStats().generationSubmissions).toHaveLength(4);
  });

  it("Finding 2 (queue retry): retries read-only GET /queue once on a dropped connection, reports away on two drops, and never retries submissions", async () => {
    const fake = await startFakePictureMaker({ delayMs: 0 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    // 1 transient socket drop on GET /queue -> retried once and succeeds.
    fake.dropNextQueueSockets(1);
    const stateAfterOneDrop = await service.getState();
    expect(stateAfterOneDrop.hostState).toBe("ready");
    expect(fake.getStats().queueReads).toBe(2);

    // 2 consecutive socket drops -> reports away without looping.
    fake.resetStats();
    fake.dropNextQueueSockets(2);
    const stateAfterTwoDrops = await service.getState();
    expect(stateAfterTwoDrops.hostState).toBe("away");
    expect(fake.getStats().queueReads).toBe(2);
    expect(fake.getStats().generationSubmissions).toHaveLength(0);

    // waitForHeldQueue rejects with a clear sentence instead of waiting forever when no request arrives.
    fake.holdQueue();
    await expect(fake.waitForHeldQueue(1, 50)).rejects.toThrow(
      /Timed out after 50 ms waiting for 1 held \/queue request/,
    );
    fake.releaseQueue();
  });

  it("Finding 2 (superseded loop): stopping an in-flight run and resuming immediately never lets the old loop overwrite the new run", async () => {
    const fake = await startFakePictureMaker({ delayMs: 0 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    // Hold version 1 in flight by using a long generation delay, then stop and immediately resume.
    fake.setDelayMs(2_000);
    let submittedResolve: (() => void) | undefined;
    const submitted = new Promise<void>((resolve) => {
      submittedResolve = resolve;
    });
    fake.onGenerationSubmit(() => {
      submittedResolve?.();
    });

    const started = await service.start({
      kind: "turn",
      clipName: "stop-resume",
      subject: "A gold coin",
      style: "Flat shapes.",
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const runId = started.run.runId;
    await submitted;
    fake.onGenerationSubmit(null);

    // Stop while slot 0 is in flight, drop delay to 0, and resume immediately without awaiting old loop teardown.
    expect(service.stop(runId).ok).toBe(true);
    fake.setDelayMs(0);
    const resumed = await service.resume(runId);
    expect(resumed.ok).toBe(true);

    const settled = await waitForRunStatus(service, runId, "ready");
    expect(settled.run?.versions.map((v) => v.status)).toEqual([
      "ready",
      "ready",
      "ready",
      "ready",
    ]);
  });

  it("Finding 8: away-mid resets slot to pending (never stuck working) and resume finishes all 4; queue is checked before each version", async () => {
    const fake = await startFakePictureMaker({
      delayMs: 0,
      failMode: "away-mid",
    });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    const started = await service.start({
      kind: "burst",
      clipName: "splash",
      subject: "A splash of warm honey",
      style: "Flat shapes.",
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const runId = started.run.runId;

    // Wait for away-mid stop.
    const stoppedState = await waitForRunStatus(service, runId, "stopped");
    expect(stoppedState.run?.status).toBe("stopped");
    expect(stoppedState.run?.versions.map((v) => v.status)).toEqual([
      "ready",
      "pending",
      "pending",
      "pending",
    ]);

    // Host comes back -> resume finishes all 4 slots (never leaves slot 1 stuck working).
    fake.setFailMode("none");
    // Also set queue busy right after submission 2 so version 3 MUST wait on the queue!
    let sawWaitingBetweenVersions = false;
    fake.onGenerationSubmit((count) => {
      if (count === 2) {
        fake.setQueueDepth(1);
      }
    });
    const resumed = await service.resume(runId);
    expect(resumed.ok).toBe(true);

    const deadline = Date.now() + 15_000;
    for (;;) {
      const st = await service.getState(runId);
      if (st.run?.status === "waiting-queue") {
        sawWaitingBetweenVersions = true;
        fake.setQueueDepth(0);
      }
      if (st.run?.status === "ready") break;
      if (Date.now() > deadline) {
        throw new Error(
          `Timed out waiting for Finding 8 resume to settle; last status=${String(st.run?.status)}`,
        );
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(sawWaitingBetweenVersions).toBe(true);
    const finalState = await service.getState(runId);
    expect(finalState.run?.status).toBe("ready");
    expect(finalState.run?.versions.map((v) => v.status)).toEqual([
      "ready",
      "ready",
      "ready",
      "ready",
    ]);
    expect(fake.getStats().generationSubmissions).toHaveLength(4);
  });

  it("Finding 12: enforces streaming byte cap and strict entry shape on /queue answers", async () => {
    const fake = await startFakePictureMaker({ delayMs: 5 });
    onTestFinished(() => fake.close());
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const service = createPictureMakerService({
      store,
      origin: fake.origin,
      ...FAST_MAKER_OPTIONS,
    });
    onTestFinished(() => {
      service.dispose();
    });

    // 1 MiB padded queue reply exceeds IMAGE_HOST_LIMITS.maxJsonBytes (512 KiB) -> refused as away.
    const oversized = JSON.stringify({
      queue_running: [],
      queue_pending: [],
      pad: "x".repeat(1024 * 1024),
    });
    fake.setRawQueueBody(oversized);
    const stOversized = await service.getState();
    expect(stOversized.hostState).toBe("away");

    // Malformed queue_pending entry [null] -> refused as away (never busy).
    fake.setRawQueueBody(
      JSON.stringify({ queue_running: [], queue_pending: [null] }),
    );
    const stMalformed = await service.getState();
    expect(stMalformed.hostState).toBe("away");
  });

  it("Finding 13: strips all burst outline forms, keeps light and color words, ends with fixed no-outlines sentence, names outlines in negative prompt, and preserves record style", () => {
    // All four review wordings leave no outline clause behind.
    for (const style of [
      "heavy outlines",
      "outlined in black",
      "no outlines",
      "bold outlines",
    ]) {
      expect(stripOutlinesForBurst(style), style).toBe("");
      const built = buildFramesPrompt({
        kind: "burst",
        subject: "sparks",
        style,
      });
      expect(built.ok).toBe(true);
      if (!built.ok) continue;
      // Record keeps person's own text.
      expect(built.style).toBe(style);
      // Prompt omits Style clause when nothing remains, and ends with fixed light-and-color sentence.
      expect(built.prompt).not.toContain("Style:");
      expect(
        built.prompt.endsWith(
          "Everything is made of light and color, without outlines.",
        ),
      ).toBe(true);
      expect(built.negativePrompt?.toLowerCase()).toContain("outlines");
    }

    // Two wordings with light and color words around outline phrases keep light/color intact with no loose words.
    const kept1 = stripOutlinesForBurst(
      "Cartoon with heavy dark outlines, warm golden light, vibrant colors.",
    );
    expect(kept1).toBe("Cartoon, warm golden light, vibrant colors.");

    const kept2 = stripOutlinesForBurst(
      "Soft watercolor, outlined in thick black ink, bright rim light, rich amber colors.",
    );
    expect(kept2).toBe("Soft watercolor, bright rim light, rich amber colors.");
  });
});
