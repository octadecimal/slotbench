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
  framesFpsForLength,
  framesLengthMs,
  framesPhoneMemoryBytes,
  framesSizeSliderMax,
  framesTimingForCount,
  framesTimingForSpeed,
  openDocument,
  pickSourceFrameIndices,
  readSceneArtStyle,
  repeatingFramesClips,
  type BuiltFramesSheetForApply,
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
  const sheet = overrides.sheet ?? "animatica-scene-12345678";
  const sourceFile = overrides.source?.file ?? "animatica-source-12345678.png";
  const zeroSha = "0".repeat(64);
  return {
    schemaVersion: 1,
    sheet,
    kind: "turn",
    subject: "A gold coin with a honeycomb on it",
    art: { style: "Soft painting without outlines." },
    seed: 12345,
    source: {
      file: sourceFile,
      frames: 1,
      columns: 1,
      frameWidth: 512,
      frameHeight: 512,
      maxVisibleSide: 320,
    },
    count: 8,
    size: 64,
    files: {
      stored: { file: `${sheet}.png`, sha256: zeroSha },
      delivery: { file: `${sheet}.webp`, sha256: zeroSha },
      source: { file: sourceFile, sha256: zeroSha },
    },
    recordSha256: zeroSha,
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

    // Rule 2 (Fault 8): length is the only stored truth about time -> 8 at 6/s is the exact same triple however one gets there!
    const speedAt6 = framesTimingForSpeed({ count: 8 }, 6);
    const viaTwoDrags = framesTimingForCount(
      framesTimingForCount(speedAt6, 4),
      8,
    );
    let viaKeys = speedAt6;
    for (const c of [7, 6, 5, 4, 5, 6, 7, 8]) {
      viaKeys = framesTimingForCount(viaKeys, c);
    }
    expect(speedAt6).toEqual(viaTwoDrags);
    expect(viaKeys).toEqual(speedAt6);

    // Speed change keeps count and updates length.
    const faster = framesTimingForSpeed(start, 24);
    expect(faster.count).toBe(8);
    expect(faster.length).toBe(333);
    expect(faster.fps).toBe(Number(((8 * 1000) / 333).toFixed(6)));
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

  it("reads scene art through one function: newest kept record > stored fallback", () => {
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

  it("Rule 3 (Fault 4 & 5): orders pending sheets and edits by issue stepSeq and defers sheet apply until any active gesture ends or cancels", async () => {
    const sheetA = "animatica-scene-aaaa1111";
    const sheetB = "animatica-scene-bbbb2222";
    const sheetA7 = "animatica-scene-aaaa7777";
    const sheetB5 = "animatica-scene-bbbb5555";

    const createTwoClipHarness = async (options?: {
      readonly holdAddPictures?: boolean;
    }) => {
      const clipA = makeFramesClip("clip-a", "A", sheetA, {
        count: 8,
        columns: 3,
        fps: 16,
        length: 500,
      });
      const clipB = makeFramesClip("clip-b", "B", sheetB, {
        count: 6,
        columns: 3,
        fps: 12,
        length: 500,
      });
      let storedMotion: MotionDocument | undefined = {
        schemaVersion: 1,
        rigs: [],
        clips: [clipA, clipB],
      };
      let rev = 1;
      const revHex = (n: number): string => n.toString(16).padStart(64, "0");
      let storedScene: BuiltScene = {
        ...makeBaseScene(),
        animation: {
          motion: revHex(1),
          pictures: [sheetA, sheetB],
          fitted: [],
        },
      };
      const pictureFiles: Record<string, PictureFile> = {
        [sheetA]: {
          file: `images/${sheetA}.webp`,
          bytes: 8000,
          width: 192,
          height: 192,
        },
        [sheetB]: {
          file: `images/${sheetB}.webp`,
          bytes: 6000,
          width: 192,
          height: 128,
        },
      };
      const framesRecords: Record<string, FramesSheetRecord> = {
        [sheetA]: makeRecord({ sheet: sheetA, count: 8, size: 64 }),
        [sheetB]: makeRecord({ sheet: sheetB, count: 6, size: 64 }),
      };

      let addPicGate: (() => void) | undefined;
      let addPicEnteredResolve: (() => void) | undefined;
      const addPicEntered = new Promise<void>((r) => {
        addPicEnteredResolve = r;
      });
      const holdAdd = options?.holdAddPictures === true;

      const store: SceneStore = {
        open: () =>
          Promise.resolve({
            scene: storedScene,
            motion: storedMotion,
            motionChecksum: revHex(1),
            revision: `rev-${rev.toString()}`,
            pictureFiles: { ...pictureFiles },
            framesRecords: { ...framesRecords },
            title: "Test",
          }),
        saveAnimations: (req) => {
          rev += 1;
          storedMotion = req.motion;
          storedScene = {
            ...makeBaseScene(),
            ...(req.motion !== undefined
              ? {
                  animation: {
                    motion: revHex(rev),
                    pictures: [...req.pictures],
                    fitted: [...req.fitted],
                  },
                }
              : {}),
          };
          return Promise.resolve({
            ok: true,
            revision: `rev-${rev.toString()}`,
            scene: storedScene,
            motion: storedMotion,
            motionChecksum: revHex(rev),
            pictureFiles: { ...pictureFiles },
            framesRecords: { ...framesRecords },
          });
        },
        addPictures: async (req) => {
          if (holdAdd) {
            addPicEnteredResolve?.();
            await new Promise<void>((resolve) => {
              addPicGate = resolve;
            });
          }
          rev += 1;
          const addedClip = req.motion?.clips.find(
            (c): c is Frames =>
              c.kind === "frames" && c.sheet !== sheetA && c.sheet !== sheetB,
          );
          const addedId = addedClip?.sheet ?? sheetA7;
          const addedRec = makeRecord({
            sheet: addedId,
            count: req.pictures[0]?.framesRecord?.count ?? 7,
            size: req.pictures[0]?.framesRecord?.size ?? 64,
          });
          pictureFiles[addedId] = {
            file: `images/${addedId}.webp`,
            bytes: 7000,
            width: 192,
            height: 192,
          };
          framesRecords[addedId] = addedRec;
          storedMotion = req.motion;
          storedScene = {
            ...makeBaseScene(),
            animation: {
              motion: revHex(rev),
              pictures: [
                ...new Set([
                  ...(storedScene.animation?.pictures ?? []),
                  addedId,
                ]),
              ],
              fitted: [],
            },
          };
          return {
            ok: true,
            revision: `rev-${rev.toString()}`,
            scene: storedScene,
            motion: storedMotion,
            motionChecksum: revHex(rev),
            added: [
              {
                id: addedId,
                file: `scene/art/${addedId}.png`,
                bytes: 7000,
                width: 192,
                height: 192,
                deliveryFile: `images/${addedId}.webp`,
                deliveryBytes: 7000,
              },
            ],
            pictureFiles: { ...pictureFiles },
            framesRecords: { ...framesRecords },
          };
        },
        replacePicture: () =>
          Promise.resolve({ ok: false, why: "refused", message: "unused" }),
        readPicture: () => Promise.resolve(new Uint8Array()),
      };

      const doc = await openDocument(store, { autoSave: false });
      const makeBuilt = (
        newSheet: string,
        count: number,
        size = 64,
      ): BuiltFramesSheetForApply => ({
        ok: true,
        sheetId: newSheet,
        png: new Uint8Array([1, 2, 3]),
        count,
        columns: framesColumnsForCount(count),
        effectiveSize: size,
        framesRecord: {
          kind: "turn",
          subject: "Coin",
          art: { style: "Flat shapes." },
          seed: 1,
          count,
          size,
          source: {
            file: "animatica-source-12345678.png",
            frames: 1,
            columns: 1,
            frameWidth: 512,
            frameHeight: 512,
            maxVisibleSide: 320,
          },
        },
      });
      return {
        doc,
        makeBuilt,
        addPicEntered,
        releaseAddPic: () => {
          addPicGate?.();
        },
        getClip: (id: string): Frames | undefined =>
          doc
            .read()
            .motion?.clips.find(
              (c): c is Frames => c.id === id && c.kind === "frames",
            ),
      };
    };

    for (const rebuildStartsDuringGesture of [true, false]) {
      const h = await createTwoClipHarness();
      h.doc.run({ kind: "rename-clip", clipId: "clip-b", name: "B2" });
      h.doc.undo();
      expect(h.doc.read().canRedo).toBe(true);
      if (rebuildStartsDuringGesture) h.doc.beginGesture("hold");
      let complete!: () => void;
      const pending = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            complete = () => {
              resolve(h.makeBuilt(sheetA7, 7));
            };
          }),
      });
      expect(h.doc.read().canRedo).toBe(false);
      if (!rebuildStartsDuringGesture) {
        h.doc.beginGesture("hold");
        await h.doc.requestFramesRebuild({
          clipId: "clip-a",
          count: 8,
          size: 64,
          makeSheet: () => Promise.resolve(h.makeBuilt(sheetA7, 7)),
        });
        expect(h.doc.read().canRedo).toBe(true);
      }
      h.doc.endGesture("hold");
      const redoAtRelease = h.doc.read().canRedo;
      complete();
      await pending;
      expect
        .soft(
          redoAtRelease,
          `rebuild starts during gesture: ${String(rebuildStartsDuringGesture)}`,
        )
        .toBe(!rebuildStartsDuringGesture);
    }

    // Timeline 1 (Review Fault 4): A pending (8->7), B pending (6->5), A finishes first, Undo cancels B (keeps A at 7, no Redo!), then B arrives -> dropped.
    {
      const h = await createTwoClipHarness();
      let releaseA!: () => void;
      let releaseB!: () => void;
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseA = () => {
              resolve(h.makeBuilt(sheetA7, 7));
            };
          }),
      });
      const pB = h.doc.requestFramesRebuild({
        clipId: "clip-b",
        count: 5,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseB = () => {
              resolve(h.makeBuilt(sheetB5, 5));
            };
          }),
      });
      releaseA();
      await pA;
      expect(h.getClip("clip-a")?.count).toBe(7);
      expect(h.getClip("clip-b")?.count).toBe(6);

      expect(h.doc.undo()).toBe(true);
      expect(h.getClip("clip-a")?.count).toBe(7);
      expect(h.getClip("clip-b")?.count).toBe(6);
      expect(h.doc.read().canRedo).toBe(false);
      expect(h.doc.read().pendingRebuilds).toHaveLength(0);

      releaseB();
      await pB;
      expect(h.getClip("clip-a")?.count).toBe(7);
      expect(h.getClip("clip-b")?.count).toBe(6);
      expect(h.doc.read().canRedo).toBe(false);
    }

    // Timeline 2: A pending, step on another clip/element (B rename), Undo reverses B's step and keeps A pending!
    {
      const h = await createTwoClipHarness();
      let releaseA!: () => void;
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseA = () => {
              resolve(h.makeBuilt(sheetA7, 7));
            };
          }),
      });
      h.doc.run({ kind: "rename-clip", clipId: "clip-b", name: "B2" });
      expect(h.getClip("clip-b")?.name).toBe("B2");

      expect(h.doc.undo()).toBe(true);
      expect(h.getClip("clip-b")?.name).toBe("B");
      expect(h.doc.read().pendingRebuilds.map((p) => p.clipId)).toEqual([
        "clip-a",
      ]);

      releaseA();
      await pA;
      expect(h.getClip("clip-a")?.count).toBe(7);
      expect(h.getClip("clip-b")?.name).toBe("B");
    }

    // Timeline 3: A and B pending, B finishes first, Undo reverses B (newer stepSeq!) and keeps A pending!
    {
      const h = await createTwoClipHarness();
      let releaseA!: () => void;
      let releaseB!: () => void;
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseA = () => {
              resolve(h.makeBuilt(sheetA7, 7));
            };
          }),
      });
      const pB = h.doc.requestFramesRebuild({
        clipId: "clip-b",
        count: 5,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseB = () => {
              resolve(h.makeBuilt(sheetB5, 5));
            };
          }),
      });
      releaseB();
      await pB;
      expect(h.getClip("clip-b")?.count).toBe(5);
      expect(h.doc.undo()).toBe(true);
      expect(h.getClip("clip-b")?.count).toBe(6);
      expect(h.doc.read().pendingRebuilds.map((p) => p.clipId)).toEqual([
        "clip-a",
      ]);

      releaseA();
      await pA;
      expect(h.getClip("clip-a")?.count).toBe(7);
      expect(h.getClip("clip-b")?.count).toBe(6);
    }

    // Timeline 4 (Review Fault 5 drag commit): Speed drag while 7 is pending; sheet finishes while gesture is active -> waits, then applies after endGesture with drag's length!
    {
      const h = await createTwoClipHarness();
      let releaseA!: () => void;
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseA = () => {
              resolve(h.makeBuilt(sheetA7, 7));
            };
          }),
      });
      expect(h.doc.beginGesture("frames:clip-a:fps")).toBe(true);
      const dragLen = framesLengthMs(7, 23); // 304 ms
      h.doc.run(
        {
          kind: "update-frames-clip",
          clipId: "clip-a",
          length: dragLen,
          fps: framesFpsForLength(8, dragLen),
        },
        { gesture: "frames:clip-a:fps" },
      );

      releaseA();
      await new Promise((r) => setTimeout(r, 30));
      expect(h.doc.hasActiveGesture()).toBe(true);
      expect(h.getClip("clip-a")?.length).toBe(dragLen);

      h.doc.endGesture("frames:clip-a:fps");
      await pA;
      expect(h.getClip("clip-a")).toMatchObject({
        sheet: sheetA7,
        count: 7,
        length: dragLen,
        fps: framesFpsForLength(7, dragLen),
      });
      expect(h.doc.undo()).toBe(true);
      expect(h.getClip("clip-a")).toMatchObject({
        sheet: sheetA7,
        count: 7,
        length: 500,
        fps: framesFpsForLength(7, 500),
      });
      expect(h.doc.undo()).toBe(true);
      expect(h.getClip("clip-a")).toMatchObject({
        sheet: sheetA,
        count: 8,
        length: 500,
        fps: 16,
      });
    }

    // Timeline 5: Drag cancelled while a finished sheet is waiting -> sheet applies cleanly right after cancelGesture!
    {
      const h = await createTwoClipHarness();
      let releaseA!: () => void;
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseA = () => {
              resolve(h.makeBuilt(sheetA7, 7));
            };
          }),
      });
      expect(h.doc.beginGesture("frames:clip-a:fps")).toBe(true);
      const dragLen = framesLengthMs(7, 23);
      h.doc.run(
        {
          kind: "update-frames-clip",
          clipId: "clip-a",
          length: dragLen,
          fps: framesFpsForLength(8, dragLen),
        },
        { gesture: "frames:clip-a:fps" },
      );

      releaseA();
      await new Promise((r) => setTimeout(r, 30));
      expect(h.doc.hasActiveGesture()).toBe(true);

      h.doc.cancelGesture("frames:clip-a:fps");
      await pA;
      expect(h.getClip("clip-a")).toMatchObject({
        sheet: sheetA7,
        count: 7,
        length: 500,
        fps: framesFpsForLength(7, 500),
      });
    }

    // Timeline 6: Speed key pressed while the picture is being saved (store.addPictures in flight) -> both preserved in issue order!
    {
      const h = await createTwoClipHarness({ holdAddPictures: true });
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () => Promise.resolve(h.makeBuilt(sheetA7, 7)),
      });
      await h.addPicEntered;

      const speedLen = framesLengthMs(7, 15);
      h.doc.run({
        kind: "update-frames-clip",
        clipId: "clip-a",
        length: speedLen,
        fps: framesFpsForLength(8, speedLen),
      });

      h.releaseAddPic();
      await pA;
      expect(h.getClip("clip-a")).toMatchObject({
        sheet: sheetA7,
        count: 7,
        length: speedLen,
        fps: framesFpsForLength(7, speedLen),
      });
      expect(h.doc.undo()).toBe(true);
      expect(h.getClip("clip-a")).toMatchObject({
        sheet: sheetA7,
        count: 7,
        length: 500,
      });
      expect(h.doc.undo()).toBe(true);
      expect(h.getClip("clip-a")).toMatchObject({
        sheet: sheetA,
        count: 8,
        length: 500,
      });
    }
  });

  it("11d Repair 2: pending rebuild belongs to the sheet (not clip), so two clips on one sheet keep only the last choice in both completion orders (Undo -> 8, Redo -> 4), while different sheets keep issue-order Undo", async () => {
    const sharedSheet = "animatica-scene-1111aaaa";
    const sheet7 = "animatica-scene-7777aaaa";
    const sheet4 = "animatica-scene-4444aaaa";
    const otherSheet = "animatica-scene-2222bbbb";
    const otherSheet5 = "animatica-scene-5555bbbb";

    const createHarness = async (sameSheet: boolean) => {
      const clipA = makeFramesClip("clip-a", "A", sharedSheet, {
        count: 8,
        columns: 3,
        fps: 16,
        length: 500,
      });
      const clipB = makeFramesClip(
        "clip-b",
        "B",
        sameSheet ? sharedSheet : otherSheet,
        {
          count: sameSheet ? 8 : 6,
          columns: 3,
          fps: sameSheet ? 16 : 12,
          length: 500,
        },
      );
      let storedMotion: MotionDocument | undefined = {
        schemaVersion: 1,
        rigs: [],
        clips: [clipA, clipB],
      };
      let rev = 1;
      const revHex = (n: number): string => n.toString(16).padStart(64, "0");
      const initialPics = sameSheet ? [sharedSheet] : [sharedSheet, otherSheet];
      let storedScene: BuiltScene = {
        ...makeBaseScene(),
        animation: {
          motion: revHex(1),
          pictures: initialPics,
          fitted: [],
        },
      };
      const pictureFiles: Record<string, PictureFile> = {
        [sharedSheet]: {
          file: `images/${sharedSheet}.webp`,
          bytes: 8000,
          width: 192,
          height: 192,
        },
        ...(sameSheet
          ? {}
          : {
              [otherSheet]: {
                file: `images/${otherSheet}.webp`,
                bytes: 6000,
                width: 192,
                height: 128,
              },
            }),
      };
      const framesRecords: Record<string, FramesSheetRecord> = {
        [sharedSheet]: makeRecord({ sheet: sharedSheet, count: 8, size: 64 }),
        ...(sameSheet
          ? {}
          : {
              [otherSheet]: makeRecord({
                sheet: otherSheet,
                count: 6,
                size: 64,
              }),
            }),
      };

      const store: SceneStore = {
        open: () =>
          Promise.resolve({
            scene: storedScene,
            motion: storedMotion,
            motionChecksum: revHex(1),
            revision: `rev-${rev.toString()}`,
            pictureFiles: { ...pictureFiles },
            framesRecords: { ...framesRecords },
            title: "Test",
          }),
        saveAnimations: (req) => {
          rev += 1;
          storedMotion = req.motion;
          storedScene = {
            ...makeBaseScene(),
            ...(req.motion !== undefined
              ? {
                  animation: {
                    motion: revHex(rev),
                    pictures: [...req.pictures],
                    fitted: [...req.fitted],
                  },
                }
              : {}),
          };
          return Promise.resolve({
            ok: true,
            revision: `rev-${rev.toString()}`,
            scene: storedScene,
            motion: storedMotion,
            motionChecksum: revHex(rev),
            pictureFiles: { ...pictureFiles },
            framesRecords: { ...framesRecords },
          });
        },
        addPictures: (req) => {
          rev += 1;
          const addedClip = req.motion?.clips.find(
            (c): c is Frames =>
              c.kind === "frames" &&
              c.sheet !== sharedSheet &&
              c.sheet !== otherSheet &&
              !Object.hasOwn(pictureFiles, c.sheet),
          );
          const addedId = addedClip?.sheet ?? sheet7;
          const count = req.pictures[0]?.framesRecord?.count ?? 7;
          pictureFiles[addedId] = {
            file: `images/${addedId}.webp`,
            bytes: count * 1000,
            width: 192,
            height: 192,
          };
          framesRecords[addedId] = makeRecord({
            sheet: addedId,
            count,
            size: 64,
          });
          storedMotion = req.motion;
          storedScene = {
            ...makeBaseScene(),
            animation: {
              motion: revHex(rev),
              pictures: [
                ...new Set([
                  ...(storedScene.animation?.pictures ?? []),
                  addedId,
                ]),
              ],
              fitted: [],
            },
          };
          return Promise.resolve({
            ok: true,
            revision: `rev-${rev.toString()}`,
            scene: storedScene,
            motion: storedMotion,
            motionChecksum: revHex(rev),
            added: [
              {
                id: addedId,
                file: `scene/art/${addedId}.png`,
                bytes: count * 1000,
                width: 192,
                height: 192,
                deliveryFile: `images/${addedId}.webp`,
                deliveryBytes: count * 1000,
              },
            ],
            pictureFiles: { ...pictureFiles },
            framesRecords: { ...framesRecords },
          });
        },
        replacePicture: () =>
          Promise.resolve({ ok: false, why: "refused", message: "unused" }),
        readPicture: () => Promise.resolve(new Uint8Array()),
      };

      const doc = await openDocument(store, { autoSave: false });
      const makeBuilt = (
        newSheet: string,
        count: number,
      ): BuiltFramesSheetForApply => ({
        ok: true,
        sheetId: newSheet,
        png: new Uint8Array([count]),
        count,
        columns: framesColumnsForCount(count),
        effectiveSize: 64,
        framesRecord: {
          kind: "turn",
          subject: "Coin",
          art: { style: "Flat shapes." },
          seed: 1,
          count,
          size: 64,
          source: {
            file: "animatica-source-12345678.png",
            frames: 1,
            columns: 1,
            frameWidth: 512,
            frameHeight: 512,
            maxVisibleSide: 320,
          },
        },
      });
      return {
        doc,
        makeBuilt,
        counts: (): readonly [number | undefined, number | undefined] => [
          doc
            .read()
            .motion?.clips.find(
              (c): c is Frames => c.id === "clip-a" && c.kind === "frames",
            )?.count,
          doc
            .read()
            .motion?.clips.find(
              (c): c is Frames => c.id === "clip-b" && c.kind === "frames",
            )?.count,
        ],
      };
    };

    // Review timeline in BOTH orders for two clips sharing ONE sheet: A requests 7, B requests 4.
    for (const order of ["A-then-B", "B-then-A"] as const) {
      const h = await createHarness(true);
      let releaseA!: () => void;
      let releaseB!: () => void;
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseA = () => {
              resolve(h.makeBuilt(sheet7, 7));
            };
          }),
      });
      const pB = h.doc.requestFramesRebuild({
        clipId: "clip-b",
        count: 4,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseB = () => {
              resolve(h.makeBuilt(sheet4, 4));
            };
          }),
      });
      // Only one pending rebuild exists for the shared sheet (the newest request: 4).
      expect(h.doc.read().pendingRebuilds, order).toHaveLength(1);
      expect(h.doc.read().pendingRebuilds[0]?.targetCount, order).toBe(4);

      if (order === "A-then-B") {
        releaseA();
        await pA;
        expect(h.counts(), order).toEqual([8, 8]);
        releaseB();
        await pB;
      } else {
        releaseB();
        await pB;
        expect(h.counts(), order).toEqual([4, 4]);
        releaseA();
        await pA;
      }

      // Final choice is always (4, 4); ONE Undo gives (8, 8); Redo gives (4, 4)!
      expect(h.counts(), order).toEqual([4, 4]);
      expect(h.doc.undo(), order).toBe(true);
      expect(h.counts(), order).toEqual([8, 8]);
      expect(h.doc.read().canUndo, order).toBe(false);
      expect(h.doc.redo(), order).toBe(true);
      expect(h.counts(), order).toEqual([4, 4]);
    }

    // Different sheets (sheetA vs sheetB) finishing out of order (B before A) still need stepSeq insertion so Undo reverses B first, then A!
    {
      const h = await createHarness(false);
      let releaseA!: () => void;
      let releaseB!: () => void;
      const pA = h.doc.requestFramesRebuild({
        clipId: "clip-a",
        count: 7,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseA = () => {
              resolve(h.makeBuilt(sheet7, 7));
            };
          }),
      });
      const pB = h.doc.requestFramesRebuild({
        clipId: "clip-b",
        count: 5,
        size: 64,
        makeSheet: () =>
          new Promise((resolve) => {
            releaseB = () => {
              resolve(h.makeBuilt(otherSheet5, 5));
            };
          }),
      });
      expect(h.doc.read().pendingRebuilds).toHaveLength(2);
      releaseB();
      await pB;
      expect(h.counts()).toEqual([8, 5]);
      releaseA();
      await pA;
      expect(h.counts()).toEqual([7, 5]);
      // Undo #1 reverses B (requested second), Undo #2 reverses A (requested first)!
      expect(h.doc.undo()).toBe(true);
      expect(h.counts()).toEqual([7, 6]);
      expect(h.doc.undo()).toBe(true);
      expect(h.counts()).toEqual([8, 6]);
    }
  });
});
