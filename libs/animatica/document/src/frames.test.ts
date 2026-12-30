import type { Frames, LiveEffect, MotionDocument } from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import {
  applyCommand,
  clampFramesSize,
  effectsUsingSheet,
  FRAMES_DEFAULTS,
  framesClipUsers,
  framesColumnsForCount,
  framesLengthMs,
  framesPhoneMemoryBytes,
  framesSizeSliderMax,
  framesTimingForCount,
  framesTimingForSpeed,
  openDocument,
  pickSourceFrameIndices,
  readSceneArtStyle,
  repeatingFramesClips,
  type FramesSheetRecord,
  type PictureFile,
  type SceneStore,
} from "./index.js";

function makeBaseScene(): BuiltScene {
  return {
    projectId: "p1",
    sceneId: "s1",
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    hierarchy: {
      roots: ["reels", "bg"],
      elements: [
        { id: "reels", name: "Reels", kind: "reels" },
        {
          id: "bg",
          name: "Sky",
          kind: "background",
          assetId: "bg",
          variantId: "bg-1",
        },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 1280, height: 720 },
        safeArea: { x: 0, y: 0, width: 1280, height: 720 },
        placements: {
          reels: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          bg: {
            position: { x: 640, y: 360 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
        },
      },
    },
    grid: {
      opening: { x: 300, y: 120, width: 600, height: 420 },
      columns: 5,
      rows: 3,
      symbols: Array<string>(15).fill("a"),
      symbolScale: 0.9,
    },
    variants: [
      {
        id: "bg-1",
        assetId: "bg",
        sourceId: "bg-1",
        crop: {
          source: { width: 1280, height: 720 },
          region: { x: 0, y: 0, width: 1280, height: 720 },
          output: { width: 1280, height: 720 },
        },
        pivot: { x: 640, y: 360 },
      },
    ],
  };
}

function makeFramesClip(
  id: string,
  name: string,
  sheet: string,
  opts: Partial<Frames> = {},
): Frames {
  const count = opts.count ?? FRAMES_DEFAULTS.turn.count;
  const fps = opts.fps ?? FRAMES_DEFAULTS.turn.fps;
  return {
    kind: "frames",
    id,
    name,
    place: { kind: "reel", column: 2, row: 1 },
    length: opts.length ?? framesLengthMs(count, fps),
    sheet,
    count,
    columns: opts.columns ?? framesColumnsForCount(count),
    fps,
    repeat: opts.repeat ?? true,
  };
}

function makeEffectUsingSheet(
  id: string,
  name: string,
  sheet: string,
  count: number,
  columns: number,
  fps: number,
): LiveEffect {
  return {
    kind: "effect",
    id,
    name,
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
      sprite: { kind: "frames", sheet, count, columns, fps },
    },
  };
}

function makeRecord(
  overrides: Partial<FramesSheetRecord> = {},
): FramesSheetRecord {
  return {
    schemaVersion: 1,
    sheet: "animatica-scene-12345678",
    kind: "turn",
    subject: "A gold coin with a honeycomb on it",
    art: { style: "Soft painting without outlines." },
    seed: 12345,
    source: {
      file: "animatica-source-12345678.png",
      frames: 1,
      columns: 1,
      frameWidth: 512,
      frameHeight: 512,
      maxVisibleSide: 320,
    },
    count: 8,
    size: 64,
    ...overrides,
  };
}

describe("frames-rules", () => {
  it("keeps length on count change, keeps count on speed change, and length/count/fps always agree", () => {
    const start = { count: 8, fps: 16, length: framesLengthMs(8, 16) };
    expect(start.length).toBe(500);

    // Count 8 -> 5 -> 8 keeps length = 500 ms and restores exact fps = 16.
    const at5 = framesTimingForCount(start, 5);
    expect(at5).toEqual({ count: 5, fps: 10, length: 500 });
    expect(Math.round((at5.count / at5.fps) * 1000)).toBe(at5.length);

    const back8 = framesTimingForCount(at5, 8);
    expect(back8).toEqual({ count: 8, fps: 16, length: 500 });

    // Non-integer fps ratio (8 -> 7 -> 8 at 800 ms) still agrees and round-trips cleanly.
    const start800 = { count: 8, fps: 10, length: 800 };
    const at7 = framesTimingForCount(start800, 7);
    expect(at7.length).toBe(800);
    expect(at7.fps).toBeCloseTo(8.75, 5);
    expect((at7.count / at7.fps) * 1000).toBeCloseTo(at7.length, 4);
    const back800 = framesTimingForCount(at7, 8);
    expect(back800).toEqual({ count: 8, fps: 10, length: 800 });

    // Finding 10: Pictures NEVER changes length, even when exact fps goes below 6 or above 30.
    const slow = { count: 8, fps: 6, length: framesLengthMs(8, 6) };
    expect(slow.length).toBe(1333);
    const at4 = framesTimingForCount(slow, 4);
    expect(at4.length).toBe(1333);
    expect(at4.fps).toBeCloseTo((4 * 1000) / 1333, 5);
    expect(Math.round(at4.fps)).toBe(3);
    const backSlow8 = framesTimingForCount(at4, 8);
    expect(backSlow8.length).toBe(1333);
    expect(backSlow8.fps).toBeCloseTo(6, 2);

    // Step-by-step down and back (8 -> 7 -> 6 -> 5 -> 4 -> 5 -> 6 -> 7 -> 8) never drifts length.
    let cur = slow;
    for (const c of [7, 6, 5, 4, 5, 6, 7, 8]) {
      cur = framesTimingForCount(cur, c);
      expect(cur.length).toBe(1333);
    }
    expect(cur.count).toBe(8);
    expect(cur.fps).toBeCloseTo(6, 2);

    // Upper limit: 4 pictures at 30/s -> 12 pictures keeps length 133 ms (exact fps > 30) and returns cleanly.
    const fast = { count: 4, fps: 30, length: framesLengthMs(4, 30) };
    expect(fast.length).toBe(133);
    const at12 = framesTimingForCount(fast, 12);
    expect(at12.length).toBe(133);
    expect(at12.fps).toBeCloseTo((12 * 1000) / 133, 5);
    const backFast4 = framesTimingForCount(at12, 4);
    expect(backFast4.length).toBe(133);
    expect(backFast4.fps).toBeCloseTo((4 * 1000) / 133, 5);
    expect(Math.round(backFast4.fps)).toBe(30);

    // Speed change keeps count and updates length.
    const faster = framesTimingForSpeed(start, 24);
    expect(faster).toEqual({ count: 8, fps: 24, length: 333 });
    const slower = framesTimingForSpeed(faster, 16);
    expect(slower).toEqual({ count: 8, fps: 16, length: 500 });
  });

  it("snaps starting/clamped size to the 8-px Size slider grid so the slider can always stand on it", () => {
    expect(clampFramesSize(160, 46)).toBe(40);
    expect(clampFramesSize(160, 46) % 8).toBe(0);
    expect(clampFramesSize(64, 70)).toBe(64);
    expect(clampFramesSize(320, 195)).toBe(192);
  });

  it("picks source frame indices from count alone, always including first and last", () => {
    for (let count = 4; count <= 12; count += 1) {
      const idx = pickSourceFrameIndices(22, count);
      expect(idx).toHaveLength(count);
      expect(idx[0]).toBe(0);
      expect(idx.at(-1)).toBe(21);
      for (let i = 1; i < idx.length; i += 1) {
        const cur = idx[i];
        const prev = idx[i - 1];
        expect(cur).toBeDefined();
        expect(prev).toBeDefined();
        if (cur !== undefined && prev !== undefined) {
          expect(cur).toBeGreaterThan(prev);
        }
      }
    }
    expect(pickSourceFrameIndices(22, 6)).toEqual([0, 4, 8, 13, 17, 21]);
  });

  it("caps size to source visible side and computes exact phone RGBA memory", () => {
    expect(framesSizeSliderMax(200)).toBe(200);
    expect(framesSizeSliderMax(195)).toBe(192);
    expect(framesSizeSliderMax(512)).toBe(320);
    expect(clampFramesSize(256, 160)).toBe(160);
    expect(clampFramesSize(160, 320)).toBe(160);
    expect(framesPhoneMemoryBytes(204, 136)).toBe(110_976);
    expect(framesPhoneMemoryBytes(492, 328)).toBe(645_504);
  });

  it("reads scene art through one function: scene.art > newest kept record > stored fallback", () => {
    const base = makeBaseScene();
    const rec1 = makeRecord({ art: { style: "Older style" } });
    const rec2 = makeRecord({ art: { style: "Newest kept style" } });
    const motion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [
        makeFramesClip("c1", "first", "animatica-scene-11111111"),
        makeFramesClip("c2", "second", "animatica-scene-22222222"),
      ],
    };

    expect(
      readSceneArtStyle(
        base,
        {
          "animatica-scene-11111111": rec1,
          "animatica-scene-22222222": rec2,
        },
        motion,
        "Browser fallback",
      ),
    ).toBe("Newest kept style");

    expect(readSceneArtStyle(base, {}, undefined, "Browser fallback")).toBe(
      "Browser fallback",
    );
    expect(readSceneArtStyle(base, {}, undefined, undefined)).toBeUndefined();

    // Future optional scene.art takes priority with no other code changes.
    const sceneWithArt = {
      ...base,
      art: {
        style: "Painted storybook",
        light: "warm lantern glow",
      },
    } as BuiltScene;
    expect(
      readSceneArtStyle(
        sceneWithArt,
        { "animatica-scene-22222222": rec2 },
        motion,
        "Browser fallback",
      ),
    ).toBe("Painted storybook warm lantern glow");
  });

  it("offers only repeating frames clips for effects and updates every effect sharing a sheet in one step", () => {
    const sheet1 = "animatica-scene-aaaaaaaa";
    const sheet2 = "animatica-scene-bbbbbbbb";
    const burstSheet = "animatica-scene-cccccccc";
    const coinClip = makeFramesClip("coin", "coin spin", sheet1, {
      count: 8,
      columns: 3,
      fps: 16,
      repeat: true,
    });
    const splashClip = makeFramesClip("splash", "honey splash", burstSheet, {
      count: 6,
      columns: 3,
      fps: 12,
      repeat: false,
    });
    const fx1 = makeEffectUsingSheet("fx1", "coin shower", sheet1, 8, 3, 16);
    const fx2 = makeEffectUsingSheet("fx2", "win coins", sheet1, 8, 3, 16);
    const motion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [coinClip, splashClip, fx1, fx2],
    };

    expect(repeatingFramesClips(motion).map((c) => c.id)).toEqual(["coin"]);
    expect(effectsUsingSheet(motion, sheet1).map((c) => c.id)).toEqual([
      "fx1",
      "fx2",
    ]);
    expect(framesClipUsers(motion, coinClip)).toEqual([
      { clipId: "fx1", name: "coin shower", kind: "effect", count: 1 },
      { clipId: "fx2", name: "win coins", kind: "effect", count: 1 },
    ]);

    const pictureFiles: Record<string, PictureFile> = {
      [sheet1]: { file: `images/${sheet1}.webp`, bytes: 11_000 },
      [sheet2]: { file: `images/${sheet2}.webp`, bytes: 7_500 },
      [burstSheet]: { file: `images/${burstSheet}.webp`, bytes: 70_000 },
    };

    const res = applyCommand(
      motion,
      {
        kind: "update-frames-clip",
        clipId: "coin",
        sheet: sheet2,
        count: 5,
        columns: 3,
        fps: 10,
        length: 500,
      },
      { pictureFiles },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || !res.motion) return;

    const updatedCoin = res.motion.clips.find((c) => c.id === "coin");
    const updatedFx1 = res.motion.clips.find((c) => c.id === "fx1");
    const updatedFx2 = res.motion.clips.find((c) => c.id === "fx2");
    expect(updatedCoin).toMatchObject({
      sheet: sheet2,
      count: 5,
      columns: 3,
      fps: 10,
      length: 500,
    });
    for (const fx of [updatedFx1, updatedFx2]) {
      expect(fx?.kind).toBe("effect");
      if (fx?.kind === "effect" && fx.recipe.kind === "particles") {
        expect(fx.recipe.sprite).toEqual({
          kind: "frames",
          sheet: sheet2,
          count: 5,
          columns: 3,
          fps: 10,
        });
      }
    }
  });

  it("keeps a shared sheet until its last user is removed, and Undo restores everything", async () => {
    const sheet1 = "animatica-scene-dddddddd";
    const coinClip = makeFramesClip("coin", "coin spin", sheet1, {
      count: 8,
      columns: 3,
      fps: 16,
      repeat: true,
    });
    const fx1 = makeEffectUsingSheet("fx1", "coin shower", sheet1, 8, 3, 16);
    const fx2 = makeEffectUsingSheet("fx2", "win coins", sheet1, 8, 3, 16);
    const baseScene: BuiltScene = {
      ...makeBaseScene(),
      animation: {
        motion: "0".repeat(64),
        pictures: [sheet1],
        fitted: [],
      },
    };
    const initialMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [coinClip, fx1, fx2],
    };
    const pictureFiles: Record<string, PictureFile> = {
      "bg-1": { file: "images/bg-1.png", bytes: 100_000 },
      [sheet1]: {
        file: `images/${sheet1}.webp`,
        bytes: 11_200,
        width: 204,
        height: 204,
      },
    };
    const framesRecords: Record<string, FramesSheetRecord> = {
      [sheet1]: makeRecord(),
    };
    let rev = 1;
    const store: SceneStore = {
      open() {
        return Promise.resolve({
          scene: baseScene,
          motion: initialMotion,
          motionChecksum: "0".repeat(64),
          revision: `r${rev.toString()}`,
          pictureFiles,
          framesRecords,
        });
      },
      readPicture() {
        return Promise.resolve(new Uint8Array());
      },
      saveAnimations(req) {
        rev += 1;
        const nextScene: BuiltScene = req.motion
          ? {
              ...baseScene,
              animation: {
                motion: "1".repeat(64),
                pictures: [...req.pictures],
                fitted: [...req.fitted],
              },
            }
          : makeBaseScene();
        return Promise.resolve({
          ok: true,
          revision: `r${rev.toString()}`,
          scene: nextScene,
          motion: req.motion,
          motionChecksum: req.motion ? "1".repeat(64) : undefined,
          pictureFiles,
          framesRecords,
        });
      },
      addPictures() {
        return Promise.resolve({
          ok: false,
          why: "refused",
          message: "unused",
        });
      },
      replacePicture() {
        return Promise.resolve({
          ok: false,
          why: "refused",
          message: "unused",
        });
      },
    };

    const doc = await openDocument(store, { autoSave: false });
    // Remove frames clip -> both effects keep sheet1.
    expect(doc.run({ kind: "remove-clip", clipId: "coin" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().scene.animation?.pictures).toEqual([sheet1]);

    // Remove first effect -> second effect still keeps sheet1.
    expect(doc.run({ kind: "remove-clip", clipId: "fx1" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().scene.animation?.pictures).toEqual([sheet1]);

    // Remove last effect -> sheet1 is pruned from scene.animation.
    expect(doc.run({ kind: "remove-clip", clipId: "fx2" })).toEqual({
      ok: true,
      changed: true,
    });
    expect(doc.read().scene.animation).toBeUndefined();

    // Undo all 3 steps -> restores fx2, fx1, coin, and sheet1.
    expect(doc.undo()).toBe(true);
    expect(doc.read().scene.animation?.pictures).toEqual([sheet1]);
    expect(doc.undo()).toBe(true);
    expect(doc.undo()).toBe(true);
    expect(doc.read().motion?.clips.map((c) => c.id)).toEqual([
      "coin",
      "fx1",
      "fx2",
    ]);
    expect(doc.read().scene.animation?.pictures).toEqual([sheet1]);
  });

  it("Finding 6: keeps sibling frames clips and effects on one sheet equal in sheet, count, columns, speed, and length in one Undo step, and lists sibling frames clips in Used by", async () => {
    const oldSheet = "animatica-scene-1111aaaa";
    const newSheet = "animatica-scene-2222bbbb";
    const first = makeFramesClip("first", "first coin", oldSheet, {
      count: 8,
      columns: 3,
      fps: 16,
      repeat: true,
    });
    const second = makeFramesClip("second", "second coin", oldSheet, {
      count: 8,
      columns: 3,
      fps: 16,
      repeat: true,
    });
    const fx = makeEffectUsingSheet("fx", "coin shower", oldSheet, 8, 3, 16);
    const seq: MotionDocument["clips"][number] = {
      kind: "sequence",
      id: "seq",
      name: "win seq",
      length: 1000,
      blocks: [
        { id: "b1", clipId: "first", start: 0, length: 500 },
        { id: "b2", clipId: "second", start: 500, length: 500 },
      ],
      markers: [],
    };
    const motion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [first, second, fx, seq],
    };

    const users = framesClipUsers(motion, first);
    expect(users.map((u) => [u.clipId, u.kind])).toEqual([
      ["second", "frames"],
      ["fx", "effect"],
      ["seq", "sequence"],
    ]);

    const pictureFiles: Record<string, PictureFile> = {
      [oldSheet]: { file: `images/${oldSheet}.webp`, bytes: 10_000 },
      [newSheet]: { file: `images/${newSheet}.webp`, bytes: 7_000 },
    };
    const baseScene: BuiltScene = {
      ...makeBaseScene(),
      animation: {
        motion: "0".repeat(64),
        pictures: [oldSheet],
        fitted: [],
      },
    };
    let rev = 1;
    const store: SceneStore = {
      open: () =>
        Promise.resolve({
          scene: baseScene,
          motion,
          motionChecksum: "0".repeat(64),
          revision: `r${rev.toString()}`,
          pictureFiles,
        }),
      readPicture: () => Promise.resolve(new Uint8Array()),
      saveAnimations: (req) => {
        rev += 1;
        return Promise.resolve({
          ok: true,
          revision: `r${rev.toString()}`,
          scene: req.motion
            ? {
                ...baseScene,
                animation: {
                  motion: "1".repeat(64),
                  pictures: [...req.pictures],
                  fitted: [...req.fitted],
                },
              }
            : makeBaseScene(),
          motion: req.motion,
          motionChecksum: req.motion ? "1".repeat(64) : undefined,
          pictureFiles,
        });
      },
      addPictures: () =>
        Promise.resolve({ ok: false, why: "refused", message: "unused" }),
      replacePicture: () =>
        Promise.resolve({ ok: false, why: "refused", message: "unused" }),
    };

    const doc = await openDocument(store, { autoSave: false });
    const res = doc.run({
      kind: "update-frames-clip",
      clipId: "first",
      sheet: newSheet,
      count: 5,
      columns: 3,
      fps: 10,
      length: 500,
    });
    expect(res).toEqual({ ok: true, changed: true });

    const after = doc.read().motion;
    const afterFirst = after?.clips.find((c) => c.id === "first");
    const afterSecond = after?.clips.find((c) => c.id === "second");
    const afterFx = after?.clips.find((c) => c.id === "fx");
    const afterSeq = after?.clips.find((c) => c.id === "seq");
    expect(afterFirst).toMatchObject({
      sheet: newSheet,
      count: 5,
      columns: 3,
      fps: 10,
      length: 500,
    });
    expect(afterSecond).toMatchObject({
      sheet: newSheet,
      count: 5,
      columns: 3,
      fps: 10,
      length: 500,
    });
    expect(
      afterFx?.kind === "effect" && afterFx.recipe.kind === "particles"
        ? afterFx.recipe.sprite
        : undefined,
    ).toEqual({
      kind: "frames",
      sheet: newSheet,
      count: 5,
      columns: 3,
      fps: 10,
    });
    expect(
      afterSeq?.kind === "sequence"
        ? afterSeq.blocks.map((b) => b.clipId)
        : undefined,
    ).toEqual(["first", "second"]);

    // One Undo restores both frames clips and the effect together.
    expect(doc.undo()).toBe(true);
    const undone = doc.read().motion;
    expect(undone?.clips.find((c) => c.id === "first")).toMatchObject({
      sheet: oldSheet,
      count: 8,
      fps: 16,
    });
    expect(undone?.clips.find((c) => c.id === "second")).toMatchObject({
      sheet: oldSheet,
      count: 8,
      fps: 16,
    });
    const undoneFx = undone?.clips.find((c) => c.id === "fx");
    expect(
      undoneFx?.kind === "effect" && undoneFx.recipe.kind === "particles"
        ? undoneFx.recipe.sprite
        : undefined,
    ).toEqual({
      kind: "frames",
      sheet: oldSheet,
      count: 8,
      columns: 3,
      fps: 16,
    });
  });
});
