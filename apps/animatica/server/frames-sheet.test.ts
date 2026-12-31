import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  framesColumnsForCount,
  framesLengthMs,
  makePictureId,
  pickSourceFrameIndices,
} from "@slotbench/animatica-document";
import type { Frames, LiveEffect, MotionDocument } from "@slotbench/motion";
import { DELIVERY_WEBP_OPTIONS, type PixelPicture } from "@slotbench/pictures";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  applyBurstEdgeFade,
  applyBurstLastThirdFade,
  buildSheetFromSource,
  burstFrameOpacityFactor,
  checkBurstSourceQuality,
  checkTurnSourceQuality,
  decodePngToPixels,
  FRAMES_FAILURE_LIMITS,
  packBurstSource,
  packTurnSource,
} from "./frames-sheet.ts";
import { sha256Buffer } from "./json-file.ts";
import { openSceneFolder } from "./scene-folder.ts";
import {
  ask,
  makePocketLinesRepo,
  startServer,
} from "./studio.test-support.ts";

function makeSyntheticTurnCutout(
  side: number,
  radiusFraction: number,
): PixelPicture {
  const data = new Uint8Array(side * side * 4);
  const cx = side / 2;
  const cy = side / 2;
  const r = side * radiusFraction;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.hypot(dx, dy);
      if (d <= r) {
        const idx = (y * side + x) * 4;
        const sheen = Math.max(0, 1 - d / Math.max(1, r));
        data[idx] = Math.round(210 + 40 * sheen);
        data[idx + 1] = Math.round(160 + 50 * sheen);
        data[idx + 2] = Math.round(35 + 20 * sheen);
        data[idx + 3] = 255;
      }
    }
  }
  return { width: side, height: side, data };
}

function drawBurstDisk(radius: number, brightness = 255): PixelPicture {
  const side = 101;
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      if (Math.hypot(x - 50, y - 50) <= radius) {
        data[(y * side + x) * 4] = brightness;
      }
    }
  }
  return { width: side, height: side, data };
}

function makeSyntheticBurstFrames(
  side: number,
  frameCount: number,
  options?: { readonly staticFlame?: boolean; readonly blank?: boolean },
): readonly PixelPicture[] {
  const frames: PixelPicture[] = [];
  const cx = side / 2;
  const cy = side / 2;
  for (let f = 0; f < frameCount; f += 1) {
    const data = new Uint8Array(side * side * 4);
    const t = frameCount <= 1 ? 0 : f / (frameCount - 1);
    for (let y = 0; y < side; y += 1) {
      for (let x = 0; x < side; x += 1) {
        const idx = (y * side + x) * 4;
        data[idx + 3] = 255;
        if (options?.blank) continue;
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const d = Math.hypot(dx, dy);
        if (options?.staticFlame) {
          // Almost stationary small glow (hardly differs between frames).
          const r = side * (0.2 + 0.005 * Math.sin(t * Math.PI * 2));
          if (d < r) {
            const v = Math.round(230 * (1 - d / r));
            data[idx] = v;
            data[idx + 1] = Math.round(v * 0.7);
            data[idx + 2] = Math.round(v * 0.2);
          }
        } else {
          // Expanding radial explosion reaching the border so edge fade is exercised too.
          const outer = side * (0.14 + 0.52 * t);
          const inner = side * Math.max(0, 0.36 * t - 0.06);
          if (d <= outer && d >= inner) {
            const ringPos =
              1 -
              Math.abs(d - (outer + inner) / 2) /
                Math.max(1, (outer - inner) / 2);
            const v = Math.min(255, Math.round(255 * Math.max(0.25, ringPos)));
            data[idx] = v;
            data[idx + 1] = Math.round(v * 0.72);
            data[idx + 2] = Math.round(v * 0.22);
          }
        }
      }
    }
    frames.push({ width: side, height: side, data });
  }
  return frames;
}

describe("frames-sheet deterministic build, fades, and failure limits", () => {
  it("refuses more than 1% of bright edge pixels even in a frame outside the motion sample", () => {
    function qualityWithEdge(count: number) {
      const frames = [16, 23, 30, 37, 27, 17, 0].map((radius) =>
        drawBurstDisk(radius),
      );
      const frame = frames[3];
      if (!frame)
        throw new Error("Expected the frame omitted by the motion sample");
      for (let x = 0; x < 20; x += 1) {
        // With the default brightness floor of 12, these become alpha 64 and 63.
        frame.data[x * 4] = x < count ? 76 : 75;
      }
      return checkBurstSourceQuality(frames);
    }

    // A 101x101 image has 400 perimeter pixels, with corners counted once.
    expect(qualityWithEdge(3).ok).toBe(true);
    expect(qualityWithEdge(4).ok).toBe(true);
    expect(qualityWithEdge(5)).toMatchObject({
      ok: false,
      reason: "It was cut off at the edge.",
    });
  });

  it("requires 30% radial growth, ignoring black and very faint frames before the burst", () => {
    const burst = (peak: number) =>
      [30, peak, 18, 0].map((radius) => drawBurstDisk(radius));
    // For uniformly lit disks the 90% radii are about 28.4, 36.0, and 37.9 pixels.
    expect(checkBurstSourceQuality(burst(38))).toMatchObject({
      ok: false,
      reason: "It didn’t spread out.",
    });
    expect(checkBurstSourceQuality(burst(40)).ok).toBe(true);
    expect(
      checkBurstSourceQuality([
        drawBurstDisk(0, 0),
        drawBurstDisk(40, 13),
        drawBurstDisk(16),
        drawBurstDisk(35),
        drawBurstDisk(5),
        drawBurstDisk(0, 0),
      ]).ok,
    ).toBe(true);
  });

  it("refuses a moving light confined to the middle pixel of a 3×3 frame", () => {
    const frames = [255, 12, 255, 12].map((brightness) => {
      const data = new Uint8Array(36);
      data[16] = brightness;
      return { width: 3, height: 3, data };
    });
    expect(checkBurstSourceQuality(frames)).toMatchObject({
      ok: false,
      reason: "It didn’t spread out.",
    });
  });

  it("refuses a burst that only gets dimmer", () => {
    const frames = [255, 176, 92, 0].map((brightness) =>
      drawBurstDisk(35, brightness),
    );
    expect(checkBurstSourceQuality(frames)).toMatchObject({
      ok: false,
      reason: "It didn’t spread out.",
    });
  });

  it("rebuilds turn and burst sheets 8 -> 5 -> 8 and 160 -> 64 -> 160 byte-for-byte identical in PNG and WebP", async () => {
    const turnCutout = makeSyntheticTurnCutout(256, 0.38);
    const { sourcePng: turnSrc, sourceMeta: turnMeta } =
      await packTurnSource(turnCutout);

    const turn8a = await buildSheetFromSource({
      kind: "turn",
      sourcePng: turnSrc,
      sourceMeta: turnMeta,
      count: 8,
      size: 160,
      fps: 16,
    });
    const turn5 = await buildSheetFromSource({
      kind: "turn",
      sourcePng: turnSrc,
      sourceMeta: turnMeta,
      count: 5,
      size: 160,
      fps: 10,
    });
    const turn8b = await buildSheetFromSource({
      kind: "turn",
      sourcePng: turnSrc,
      sourceMeta: turnMeta,
      count: 8,
      size: 160,
      fps: 16,
    });
    expect(turn5.storedPng.equals(turn8a.storedPng)).toBe(false);
    expect(turn8b.storedPng.equals(turn8a.storedPng)).toBe(true);
    expect(turn8b.deliveryWebp.equals(turn8a.deliveryWebp)).toBe(true);

    const turn64 = await buildSheetFromSource({
      kind: "turn",
      sourcePng: turnSrc,
      sourceMeta: turnMeta,
      count: 8,
      size: 64,
      fps: 16,
    });
    const turn160b = await buildSheetFromSource({
      kind: "turn",
      sourcePng: turnSrc,
      sourceMeta: turnMeta,
      count: 8,
      size: 160,
      fps: 16,
    });
    expect(turn64.storedPng.equals(turn8a.storedPng)).toBe(false);
    expect(turn160b.storedPng.equals(turn8a.storedPng)).toBe(true);
    expect(turn160b.deliveryWebp.equals(turn8a.deliveryWebp)).toBe(true);

    // Burst: 22 full-size source frames
    const burstRaw = makeSyntheticBurstFrames(192, 22);
    const { sourcePng: burstSrc, sourceMeta: burstMeta } =
      await packBurstSource(burstRaw);

    const burst8a = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSrc,
      sourceMeta: burstMeta,
      count: 8,
      size: 160,
      fps: 12,
    });
    const burst5 = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSrc,
      sourceMeta: burstMeta,
      count: 5,
      size: 160,
      fps: 8,
    });
    const burst8b = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSrc,
      sourceMeta: burstMeta,
      count: 8,
      size: 160,
      fps: 12,
    });
    expect(burst5.storedPng.equals(burst8a.storedPng)).toBe(false);
    expect(burst8b.storedPng.equals(burst8a.storedPng)).toBe(true);
    expect(burst8b.deliveryWebp.equals(burst8a.deliveryWebp)).toBe(true);

    const burst64 = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSrc,
      sourceMeta: burstMeta,
      count: 8,
      size: 64,
      fps: 12,
    });
    const burst160b = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSrc,
      sourceMeta: burstMeta,
      count: 8,
      size: 160,
      fps: 12,
    });
    expect(burst64.storedPng.equals(burst8a.storedPng)).toBe(false);
    expect(burst160b.storedPng.equals(burst8a.storedPng)).toBe(true);
    expect(burst160b.deliveryWebp.equals(burst8a.deliveryWebp)).toBe(true);

    // Size is capped to source's maxVisibleSide.
    const cappedTurn = await buildSheetFromSource({
      kind: "turn",
      sourcePng: turnSrc,
      sourceMeta: turnMeta,
      count: 8,
      size: 320,
      fps: 16,
    });
    expect(cappedTurn.effectiveSize).toBeLessThanOrEqual(
      turnMeta.maxVisibleSide,
    );
  });

  it("rebuilds through HTTP /scene-store/frames/rebuild byte-for-byte after reload and server restart, syncing effects", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo({
      withoutAnimation: true,
    });
    const turnCutout = makeSyntheticTurnCutout(200, 0.38);
    const { sourcePng, sourceMeta } = await packTurnSource(turnCutout);
    const initial = await buildSheetFromSource({
      kind: "turn",
      sourcePng,
      sourceMeta,
      count: 8,
      size: 128,
      fps: 16,
    });
    const initialSheetId = makePictureId(
      { kind: "scene" },
      sha256Buffer(initial.storedPng),
    );
    const coinClip: Frames = {
      kind: "frames",
      id: "coin",
      name: "coin turn",
      place: { kind: "reel", column: 1, row: 1 },
      length: framesLengthMs(8, 16),
      sheet: initialSheetId,
      count: 8,
      columns: framesColumnsForCount(8),
      fps: 16,
      repeat: true,
    };
    const fxClip: LiveEffect = {
      kind: "effect",
      id: "shower",
      name: "coin shower",
      place: { kind: "screen" },
      length: 3000,
      recipe: {
        kind: "particles",
        emission: { kind: "stream", rate: 20, duration: 1500 },
        life: [1000, 1500],
        speed: [50, 100],
        angle: [1.2, 1.9],
        drag: 0.2,
        gravity: 240,
        spin: [-4, 4],
        spread: [800, 400],
        size: [
          [0, 32],
          [1, 32],
        ],
        opacity: [
          [0, 1],
          [1, 0],
        ],
        color: [[0, 0xffc53a]],
        sprite: {
          kind: "frames",
          sheet: initialSheetId,
          count: 8,
          columns: framesColumnsForCount(8),
          fps: 16,
        },
      },
    };
    const initialMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [coinClip, fxClip],
    };

    const store0 = await openSceneFolder(repository, gameFolder);
    const opened0 = await store0.open();
    const added = await store0.addPictures({
      revision: opened0.revision,
      pictures: [
        {
          subject: { kind: "scene" },
          png: initial.storedPng,
          deliveryFormat: "webp",
          framesRecord: {
            kind: "turn",
            subject: "A gold coin",
            art: { style: "Cartoon with soft shading." },
            seed: 452101,
            count: 8,
            size: 128,
            sourcePng,
            source: sourceMeta,
          },
        },
      ],
      motion: initialMotion,
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const webpBefore = await readFile(
      join(gameFolder, "assets", "images", `${initialSheetId}.webp`),
    );
    const pngBefore = await readFile(
      join(gameFolder, "scene", "art", `${initialSheetId}.png`),
    );

    const openRevSchema = z.looseObject({
      revision: z.string(),
      motion: z.custom<MotionDocument>(
        (v): v is MotionDocument => typeof v === "object" && v !== null,
      ),
    });
    const buildRespSchema = z.looseObject({
      ok: z.literal(true),
      sheetId: z.string(),
      pngBase64: z.string(),
      count: z.number(),
      columns: z.number(),
      effectiveSize: z.number(),
      framesRecord: z.record(z.string(), z.unknown()),
    });
    const addRespSchema = z.looseObject({
      ok: z.literal(true),
      revision: z.string(),
      motion: z.custom<MotionDocument>(
        (v): v is MotionDocument => typeof v === "object" && v !== null,
      ),
    });

    // Server instance 1: pure read-only build 8 -> 5 and size 128 -> 64, then apply via POST /scene-store/pictures.
    let sheet5Id: string;
    const server1 = await startServer({ repository, gameFolder });
    try {
      const openResp = await ask(server1.port, { method: "GET" });
      expect(openResp.status).toBe(200);
      const opened1 = openRevSchema.parse(JSON.parse(openResp.body));

      const r1 = await ask(server1.port, {
        method: "POST",
        path: "/scene-store/frames/rebuild",
        body: JSON.stringify({
          sheetId: initialSheetId,
          count: 5,
          size: 64,
        }),
      });
      expect(r1.status, r1.body).toBe(200);
      const built1 = buildRespSchema.parse(JSON.parse(r1.body));
      sheet5Id = built1.sheetId;

      // Pure build touched NOTHING on disk or in the document.
      const checkUnchanged = openRevSchema.parse(
        JSON.parse((await ask(server1.port, { method: "GET" })).body),
      );
      expect(checkUnchanged.revision).toBe(opened1.revision);

      // Apply via normal POST /scene-store/pictures save.
      const apply1 = await ask(server1.port, {
        method: "POST",
        path: "/scene-store/pictures",
        body: JSON.stringify({
          revision: opened1.revision,
          pictures: [
            {
              subject: { kind: "scene" },
              pngBase64: built1.pngBase64,
              deliveryFormat: "webp",
              framesRecord: built1.framesRecord,
            },
          ],
          motion: {
            ...opened1.motion,
            clips: opened1.motion.clips.map((c) => {
              if (c.kind === "frames" && c.id === "coin") {
                return {
                  ...c,
                  sheet: built1.sheetId,
                  count: built1.count,
                  columns: built1.columns,
                  fps: 10,
                };
              }
              if (
                c.kind === "effect" &&
                c.recipe.kind === "particles" &&
                c.recipe.sprite.kind === "frames"
              ) {
                return {
                  ...c,
                  recipe: {
                    ...c.recipe,
                    sprite: {
                      ...c.recipe.sprite,
                      sheet: built1.sheetId,
                      count: built1.count,
                      columns: built1.columns,
                      fps: 10,
                    },
                  },
                };
              }
              return c;
            }),
          },
        }),
      });
      expect(apply1.status, apply1.body).toBe(200);
      const body1 = addRespSchema.parse(JSON.parse(apply1.body));
      const updatedCoin = body1.motion.clips.find(
        (c): c is Frames => c.id === "coin" && c.kind === "frames",
      );
      const updatedFx = body1.motion.clips.find(
        (c): c is LiveEffect => c.id === "shower" && c.kind === "effect",
      );
      expect(updatedCoin?.count).toBe(5);
      expect(
        updatedFx?.recipe.kind === "particles" &&
          updatedFx.recipe.sprite.kind === "frames"
          ? updatedFx.recipe.sprite.sheet
          : undefined,
      ).toBe(updatedCoin?.sheet);
    } finally {
      await server1.server.close();
    }

    // Server instance 2 (fresh restart!): build back 5 -> 8 and 64 -> 128 and apply.
    const server2 = await startServer({ repository, gameFolder });
    try {
      const openResp = await ask(server2.port, { method: "GET" });
      expect(openResp.status).toBe(200);
      const opened2 = openRevSchema.parse(JSON.parse(openResp.body));

      const r2 = await ask(server2.port, {
        method: "POST",
        path: "/scene-store/frames/rebuild",
        body: JSON.stringify({
          sheetId: sheet5Id,
          count: 8,
          size: 128,
        }),
      });
      expect(r2.status, r2.body).toBe(200);
      const built2 = buildRespSchema.parse(JSON.parse(r2.body));
      expect(built2.sheetId).toBe(initialSheetId);

      const apply2 = await ask(server2.port, {
        method: "POST",
        path: "/scene-store/pictures",
        body: JSON.stringify({
          revision: opened2.revision,
          pictures: [
            {
              subject: { kind: "scene" },
              pngBase64: built2.pngBase64,
              deliveryFormat: "webp",
              framesRecord: built2.framesRecord,
            },
          ],
          motion: initialMotion,
        }),
      });
      expect(apply2.status, apply2.body).toBe(200);
      const body2 = addRespSchema.parse(JSON.parse(apply2.body));
      const restoredCoin = body2.motion.clips.find(
        (c): c is Frames => c.id === "coin" && c.kind === "frames",
      );
      expect(restoredCoin?.sheet).toBe(initialSheetId);
    } finally {
      await server2.server.close();
    }

    // Byte-for-byte identical stored PNG AND delivery WebP after reload + server restart!
    expect(
      await readFile(
        join(gameFolder, "assets", "images", `${initialSheetId}.webp`),
      ),
    ).toEqual(webpBefore);
    expect(
      await readFile(join(gameFolder, "scene", "art", `${initialSheetId}.png`)),
    ).toEqual(pngBefore);
  });

  it("applies burst outer 8% edge fade to zero and last-third opacity fade to rest across counts", () => {
    const solid: PixelPicture = {
      width: 100,
      height: 100,
      data: new Uint8Array(100 * 100 * 4).fill(255),
    };
    const edged = applyBurstEdgeFade(solid);
    // Outermost 1-px border must all have alpha === 0.
    for (let x = 0; x < 100; x += 1) {
      expect(edged.data[(0 * 100 + x) * 4 + 3]).toBe(0);
      expect(edged.data[(99 * 100 + x) * 4 + 3]).toBe(0);
    }
    for (let y = 0; y < 100; y += 1) {
      expect(edged.data[(y * 100 + 0) * 4 + 3]).toBe(0);
      expect(edged.data[(y * 100 + 99) * 4 + 3]).toBe(0);
    }
    // Center stays full opacity.
    expect(edged.data[(50 * 100 + 50) * 4 + 3]).toBe(255);
    // Inside the 8% border (e.g. x=4, y=50) is partially faded (0 < a < 255).
    const midEdgeAlpha = edged.data[(50 * 100 + 4) * 4 + 3] ?? 0;
    expect(midEdgeAlpha).toBeGreaterThan(0);
    expect(midEdgeAlpha).toBeLessThan(255);

    // Last-third fade for counts 4, 6, 8, 12.
    for (const count of [4, 6, 8, 12]) {
      expect(burstFrameOpacityFactor(0, count)).toBe(1);
      expect(
        burstFrameOpacityFactor(Math.floor((count - 1) * 0.5), count),
      ).toBe(1);
      expect(burstFrameOpacityFactor(count - 1, count)).toBeCloseTo(0.12, 4);
      const faded = applyBurstLastThirdFade(solid, count - 1, count);
      expect(faded.data[3]).toBe(Math.round(255 * 0.12));
    }
  });

  it("enforces all three failure limits with a failing case and a good neighbor just inside each limit", () => {
    // 1. Nothing visible: minVisiblePixelFraction = 0.005 (0.5% of 100x100 = 50 pixels).
    const makePixelsWithVisibleCount = (visPixels: number): PixelPicture => {
      const data = new Uint8Array(100 * 100 * 4);
      let placed = 0;
      for (let y = 20; y < 80 && placed < visPixels; y += 1) {
        for (let x = 20; x < 80 && placed < visPixels; x += 1) {
          const idx = (y * 100 + x) * 4;
          data[idx] = 250;
          data[idx + 1] = 200;
          data[idx + 2] = 40;
          data[idx + 3] = 255;
          placed += 1;
        }
      }
      return { width: 100, height: 100, data };
    };
    const failNothing = checkTurnSourceQuality(makePixelsWithVisibleCount(49));
    const goodNothing = checkTurnSourceQuality(makePixelsWithVisibleCount(50));
    expect(failNothing.ok).toBe(false);
    expect(failNothing.code).toBe("nothing-visible");
    expect(goodNothing.ok).toBe(true);

    // 2. Turn touches edge: maxTurnEdgeVisibleFraction = 0.01 (1% of 396 perimeter pixels = 3.96 -> 3 ok, 4 fail).
    const makeEdgeTouchPic = (edgePixels: number): PixelPicture => {
      const pic = makeSyntheticTurnCutout(100, 0.35);
      for (let x = 10; x < 10 + edgePixels; x += 1) {
        const idx = (0 * 100 + x) * 4;
        pic.data[idx] = 255;
        pic.data[idx + 1] = 200;
        pic.data[idx + 2] = 40;
        pic.data[idx + 3] = 255;
      }
      return pic;
    };
    const goodEdge = checkTurnSourceQuality(makeEdgeTouchPic(3));
    const failEdge = checkTurnSourceQuality(makeEdgeTouchPic(4));
    expect(goodEdge.ok).toBe(true);
    expect(failEdge.ok).toBe(false);
    expect(failEdge.code).toBe("touches-edge");

    // 3. Burst hardly differs: minBurstNeighborDiff = 0.05.
    // Construct 6-frame bursts where an exact area toggles brightness between neighbor frames.
    const makeBurstWithToggleFraction = (
      toggleFrac: number,
    ): readonly PixelPicture[] => {
      const side = 100;
      const frames: PixelPicture[] = [];
      // Inner safe box [12..87] (76x76 = 5776 pixels) avoids outer 8% edge fade.
      const togglePixels = Math.round(side * side * toggleFrac);
      for (let f = 0; f < 6; f += 1) {
        const data = new Uint8Array(side * side * 4);
        for (let i = 3; i < data.length; i += 4) data[i] = 255;
        // Static bright core so visibility easily passes.
        for (let y = 40; y < 60; y += 1) {
          for (let x = 40; x < 60; x += 1) {
            const idx = (y * side + x) * 4;
            data[idx] = 255;
            data[idx + 1] = 220;
            data[idx + 2] = 100;
          }
        }
        // Start with the core alone. The alternating region then changes alpha by ~243/255 per pixel.
        if (f % 2 === 1) {
          let placed = 0;
          for (let y = 12; y < 88 && placed < togglePixels; y += 1) {
            for (let x = 12; x < 88 && placed < togglePixels; x += 1) {
              if (x >= 40 && x < 60 && y >= 40 && y < 60) continue;
              const idx = (y * side + x) * 4;
              data[idx] = 255;
              data[idx + 1] = 255;
              data[idx + 2] = 255;
              placed += 1;
            }
          }
        }
        frames.push({ width: side, height: side, data });
      }
      return frames;
    };
    const failStatic = checkBurstSourceQuality(
      makeBurstWithToggleFraction(0.048),
    );
    const goodMoving = checkBurstSourceQuality(
      makeBurstWithToggleFraction(0.056),
    );
    expect(failStatic.ok).toBe(false);
    expect(failStatic.code).toBe("hardly-differs");
    expect(failStatic.meanNeighborDiff).toBeLessThan(
      FRAMES_FAILURE_LIMITS.minBurstNeighborDiff,
    );
    expect(goodMoving.ok).toBe(true);
    expect(goodMoving.meanNeighborDiff).toBeGreaterThanOrEqual(
      FRAMES_FAILURE_LIMITS.minBurstNeighborDiff,
    );

    // Blank burst fails nothing-visible.
    const failBlankBurst = checkBurstSourceQuality(
      makeSyntheticBurstFrames(64, 6, { blank: true }),
    );
    expect(failBlankBurst.ok).toBe(false);
    expect(failBlankBurst.code).toBe("nothing-visible");
  });

  it("matches the trial evidence calibration and WebP delivery savings when trial folder is present", async () => {
    const trialEffects = "C:\\code\\animatica-trial\\evidence\\effects";
    const coinPath = join(trialEffects, "coin-mask-12-0.png");
    if (!existsSync(coinPath)) return;

    // 1. Trial coin cutout passes checkTurnSourceQuality and delivers ~47 KB WebP at 12 x 128 px.
    const coinPixels = await decodePngToPixels(await readFile(coinPath));
    const coinQ = checkTurnSourceQuality(coinPixels);
    expect(coinQ.ok).toBe(true);
    expect(coinQ.edgeVisibleFraction).toBe(0);
    const { sourcePng: coinSrc, sourceMeta: coinMeta } =
      await packTurnSource(coinPixels);
    const coinSheet12 = await buildSheetFromSource({
      kind: "turn",
      sourcePng: coinSrc,
      sourceMeta: coinMeta,
      count: 12,
      size: 128,
      fps: 24,
    });
    expect(coinSheet12.deliveryWebp.byteLength).toBeLessThan(
      coinSheet12.storedPng.byteLength * 0.4,
    );

    // 2. Trial failed burst take 1 (explosion-10-*.png) fails hardly-differs.
    const badFrames: PixelPicture[] = [];
    for (let i = 0; i < 10; i += 1) {
      badFrames.push(
        await decodePngToPixels(
          await readFile(
            join(trialEffects, `explosion-10-${i.toString()}.png`),
          ),
        ),
      );
    }
    const badQ = checkBurstSourceQuality(badFrames);
    expect(badQ.ok).toBe(false);
    expect(badQ.code).toBe("hardly-differs");

    // 3. The new checks reject the clipped trial burst. Its saved source still rebuilds.
    const goodFrames: PixelPicture[] = [];
    for (let i = 3; i < 25; i += 1) {
      goodFrames.push(
        await decodePngToPixels(
          await readFile(
            join(trialEffects, `explosion-2-10-${i.toString()}.png`),
          ),
        ),
      );
    }
    const goodQ = checkBurstSourceQuality(goodFrames);
    expect(goodQ.code).toBe("touches-edge");
    const { sourcePng: burstSrc, sourceMeta: burstMeta } =
      await packBurstSource(goodFrames);
    const burstSheet6 = await buildSheetFromSource({
      kind: "burst",
      sourcePng: burstSrc,
      sourceMeta: burstMeta,
      count: 6,
      size: 160,
      fps: 12,
    });
    expect(burstSheet6.deliveryWebp.byteLength).toBeLessThan(
      burstSheet6.storedPng.byteLength * 0.6,
    );
    const meta = await sharp(burstSheet6.deliveryWebp).metadata();
    expect(meta.format).toBe("webp");
    expect(pickSourceFrameIndices(10, 6)).toEqual([0, 2, 4, 5, 7, 9]);
  });

  it("assembles burst WebP with distinct source frames, last-third fade in output alpha, and exact DELIVERY_WEBP_OPTIONS bytes", async () => {
    // Build 12 deterministic frames: every frame has a central core plus a bright marker band
    // at a distinct vertical y-position (moving downward from frame 0 to frame 11), all inside
    // the inner safe zone away from the 8% outer edge fade.
    const side = 96;
    const frames: PixelPicture[] = Array.from({ length: 12 }, (_, f) => {
      const data = new Uint8Array(side * side * 4);
      // Black background (brightness = 0 -> transparent after extractBrightnessAlpha).
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      // Fixed central core (bright white) for clean alpha fade measurement across all frames.
      for (let y = 44; y < 52; y += 1) {
        for (let x = 44; x < 52; x += 1) {
          const idx = (y * side + x) * 4;
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
        }
      }
      // Distinct marker band at y = 14 + f * 5 (from y=14 on frame 0 down to y=69 on frame 11).
      const bandY = 14 + f * 5;
      for (let y = bandY; y < bandY + 6; y += 1) {
        for (let x = 20; x < 38; x += 1) {
          const idx = (y * side + x) * 4;
          data[idx] = 255;
          data[idx + 1] = 220;
          data[idx + 2] = 120;
        }
      }
      return { width: side, height: side, data };
    });

    const { sourcePng, sourceMeta } = await packBurstSource(frames);
    const built = await buildSheetFromSource({
      kind: "burst",
      sourcePng,
      sourceMeta,
      count: 6,
      size: 64,
      fps: 12,
    });

    // Decode the delivered WebP directly (not helper outputs!).
    const decoded = await sharp(built.deliveryWebp)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(decoded.info.width).toBe(built.width);
    expect(decoded.info.height).toBe(built.height);

    const cellW = built.cellWidth;
    const cellH = built.cellHeight;
    const cols = built.columns;

    const cellStats = (frameIndex: number) => {
      const col = frameIndex % cols;
      const row = Math.floor(frameIndex / cols);
      const x0 = col * cellW;
      const y0 = row * cellH;
      // Marker vertical centroid in the left strip of the cell (x in [0..40%]).
      let markerWeightedY = 0;
      let markerWeight = 0;
      for (let y = 0; y < cellH; y += 1) {
        for (let x = 0; x < Math.floor(cellW * 0.45); x += 1) {
          const idx = ((y0 + y) * decoded.info.width + (x0 + x)) * 4;
          const a = decoded.data[idx + 3] ?? 0;
          if (a > 10) {
            markerWeightedY += y * a;
            markerWeight += a;
          }
        }
      }
      // Peak alpha anywhere in the cell (directly measures last-third temporal opacity fade: 1.0 vs 0.12).
      let maxAlpha = 0;
      for (let y = 0; y < cellH; y += 1) {
        for (let x = 0; x < cellW; x += 1) {
          const idx = ((y0 + y) * decoded.info.width + (x0 + x)) * 4;
          const a = decoded.data[idx + 3] ?? 0;
          if (a > maxAlpha) maxAlpha = a;
        }
      }
      return {
        markerY: markerWeight > 0 ? markerWeightedY / markerWeight : -1,
        maxAlpha,
      };
    };

    const first = cellStats(0);
    const middle = cellStats(2);
    const last = cellStats(5);

    // 1. Distinct source frames selected: marker moves clearly downward from cell 0 -> cell 2 -> cell 5.
    expect(first.markerY).toBeGreaterThanOrEqual(0);
    expect(middle.markerY).toBeGreaterThan(first.markerY + 8);
    expect(last.markerY).toBeGreaterThan(middle.markerY + 12);

    // 2. Last-third temporal opacity fade actually reaches the assembled WebP output!
    expect(first.maxAlpha).toBeGreaterThan(220);
    expect(middle.maxAlpha).toBeGreaterThan(220);
    expect(last.maxAlpha).toBeGreaterThan(15);
    expect(last.maxAlpha).toBeLessThan(55);

    // 3. Delivered WebP matches exact shared DELIVERY_WEBP_OPTIONS byte for byte!
    const storedPixels = await decodePngToPixels(built.storedPng);
    const expectedWebp = await sharp(Buffer.from(storedPixels.data), {
      raw: {
        width: storedPixels.width,
        height: storedPixels.height,
        channels: 4,
      },
    })
      .webp(DELIVERY_WEBP_OPTIONS)
      .toBuffer();
    expect(built.deliveryWebp.equals(expectedWebp)).toBe(true);
  });
});
