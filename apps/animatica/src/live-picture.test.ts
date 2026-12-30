import type { MotionDocument } from "@slotbench/motion";
import { Container, Sprite, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import {
  countVisibleRigDrawings,
  loopStartFor,
  resolvePreviewMotion,
  restoreSoloTiming,
  soloProgressMs,
} from "./live-picture.ts";
import {
  applyColumnSpin,
  buildColumnSpinGeometry,
  resetColumnSpin,
} from "./moment-playback.ts";

describe("countVisibleRigDrawings", () => {
  it("counts only visible moving rig containers and ignores resting and glow Sprites in the cell", () => {
    const cell = new Container();
    const rest = new Container();
    const glowSprite = new Sprite(Texture.EMPTY);
    cell.addChild(rest, glowSprite);

    expect(countVisibleRigDrawings(cell, rest)).toBe(0);

    const rigRoot = new Container();
    cell.addChild(rigRoot);
    expect(countVisibleRigDrawings(cell, rest)).toBe(1);

    rigRoot.visible = false;
    expect(countVisibleRigDrawings(cell, rest)).toBe(0);

    rigRoot.visible = true;
    glowSprite.visible = true;
    expect(countVisibleRigDrawings(cell, rest)).toBe(1);
  });
});

describe("resolvePreviewMotion", () => {
  it("resolves inherited game places from each clip's own example, explicit game blocks to the middle, and never mutates the input document", () => {
    const original: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "movement",
          id: "crown-win",
          name: "win",
          target: { kind: "symbol", id: "crown" },
          length: 1000,
          strength: 1,
          hold: 0,
          easing: "even",
          bones: [],
        },
        {
          kind: "effect",
          id: "fx-a",
          name: "sparkle A",
          place: { kind: "game" },
          length: 1000,
          recipe: { kind: "glow", color: 0xffc53a, opacity: 0.6, radius: 60 },
        },
        {
          kind: "effect",
          id: "fx-b",
          name: "sparkle B",
          place: { kind: "game" },
          length: 1000,
          recipe: { kind: "glow", color: 0x7fdcf0, opacity: 0.6, radius: 60 },
        },
        {
          kind: "sequence",
          id: "seq-mixed",
          name: "mixed",
          length: 2400,
          blocks: [
            {
              id: "b-crown-game",
              clipId: "crown-win",
              start: 0,
              length: 1000,
              place: { kind: "game" },
            },
            {
              id: "b-a-inherit",
              clipId: "fx-a",
              start: 0,
              length: 1000,
            },
            {
              id: "b-b-inherit",
              clipId: "fx-b",
              start: 1200,
              length: 1000,
            },
            {
              id: "b-a-explicit-game",
              clipId: "fx-a",
              start: 1200,
              length: 1000,
              place: { kind: "game" },
            },
            {
              id: "b-crown-reel",
              clipId: "crown-win",
              start: 1200,
              length: 1000,
              place: { kind: "reel", column: 1, row: 0 },
            },
          ],
          markers: [],
        },
      ],
    };
    const beforeJson = JSON.stringify(original);
    const examples = new Map([
      ["fx-a", { column: 4, row: 2 }],
      ["fx-b", { column: 0, row: 0 }],
    ]);
    const middle = { column: 2, row: 1 };

    const preview = resolvePreviewMotion(
      original,
      middle,
      (id) => examples.get(id) ?? middle,
    );

    // Original document is completely untouched
    expect(JSON.stringify(original)).toBe(beforeJson);

    const leafA = preview.clips.find((c) => c.id === "fx-a");
    const leafB = preview.clips.find((c) => c.id === "fx-b");
    expect(leafA?.kind === "effect" ? leafA.place : null).toEqual({
      kind: "reel",
      column: 4,
      row: 2,
    });
    expect(leafB?.kind === "effect" ? leafB.place : null).toEqual({
      kind: "reel",
      column: 0,
      row: 0,
    });

    const seq = preview.clips.find((c) => c.id === "seq-mixed");
    expect(seq?.kind).toBe("sequence");
    if (seq?.kind === "sequence") {
      expect(seq.blocks.map((b) => [b.id, b.place])).toEqual([
        ["b-crown-game", { kind: "reel", column: 2, row: 1 }],
        ["b-a-inherit", { kind: "reel", column: 4, row: 2 }],
        ["b-b-inherit", { kind: "reel", column: 0, row: 0 }],
        ["b-a-explicit-game", { kind: "reel", column: 2, row: 1 }],
        ["b-crown-reel", { kind: "reel", column: 1, row: 0 }],
      ]);
    }
  });
});

describe("loopStartFor", () => {
  it("keeps the running cycle start when re-anchored across length edits and advances past ended cycles", () => {
    // Coins 3.6 s (cycle 4.1 s) at 60,000 ms -> cycle 14 started at 57,400 ms
    const before = loopStartFor(0, 3600, 60_000);
    expect(before).toEqual({ originAt: 0, startAt: 57_400 });

    // Re-anchor origin to running cycle start (57,400) before taking new length 3.7 s, 3.8 s, and Undo 3.6 s
    const at37 = loopStartFor(before.startAt, 3700, 60_000);
    expect(at37).toEqual({ originAt: 57_400, startAt: 57_400 });
    const at38 = loopStartFor(at37.startAt, 3800, 60_000);
    expect(at38).toEqual({ originAt: 57_400, startAt: 57_400 });
    const undone = loopStartFor(at38.startAt, 3600, 60_000);
    expect(undone).toEqual({ originAt: 57_400, startAt: 57_400 });

    // Next cycle counts from the re-anchored origin (57,400 + 3,800 + 500 = 61,700)
    expect(loopStartFor(57_400, 3800, 61_700)).toEqual({
      originAt: 57_400,
      startAt: 61_700,
    });

    // Shortening past elapsed (2.1 s -> cycle 2.6 s) immediately advances to next cycle at 60,000 ms
    expect(loopStartFor(57_400, 2100, 60_000)).toEqual({
      originAt: 57_400,
      startAt: 60_000,
    });

    // Jumping back in time before originAt still resolves from 0 for the current length
    expect(loopStartFor(57_400, 1000, 350)).toEqual({
      originAt: 0,
      startAt: 0,
    });
  });
});

describe("applyColumnSpin shadows", () => {
  it("moves shadowContainer and shadowWrapContainer identically with symbol slots and resets them on stop", () => {
    const slot0 = { y: 0 };
    const slot1 = { y: 0 };
    const wrap = { y: 0, visible: false };
    const shadow = { y: 0 };
    const shadowWrap = { y: 0, visible: false };
    const cols = buildColumnSpinGeometry(
      [
        {
          key: "0,0",
          container: slot0,
          box: { x: 0, y: 100, width: 100, height: 100 },
        },
        {
          key: "0,1",
          container: slot1,
          box: { x: 0, y: 210, width: 100, height: 100 },
        },
      ],
      new Map([[0, wrap]]),
      new Map([[0, shadow]]),
      new Map([[0, shadowWrap]]),
    );

    applyColumnSpin(cols, 480, [1100]);
    expect(slot0.y).toBeGreaterThan(0);
    expect(shadow.y).toBe(slot0.y);
    expect(shadowWrap.y).toBe(wrap.y);
    expect(shadowWrap.visible).toBe(true);

    resetColumnSpin(cols);
    expect(shadow.y).toBe(0);
    expect(shadowWrap.y).toBe(0);
    expect(shadowWrap.visible).toBe(false);
  });
});

describe("soloProgressMs & restoreSoloTiming", () => {
  it("preserves exact paused frame across arbitrary elapsed moment time for sequence, looping effect, and movement", () => {
    const effectClip: MotionDocument["clips"][number] = {
      kind: "effect",
      id: "fx-sparkle",
      name: "win-sparkle",
      place: { kind: "game" },
      length: 1000,
      recipe: { kind: "glow", color: 0xffc53a, opacity: 0.6, radius: 60 },
    };
    const effectSolo = {
      clip: effectClip,
      loop: true,
      originAt: 0,
      startAt: 0,
      endAt: 1000,
      cycleEnded: false,
    };
    // Paused 350 ms into effect (cycle 1500 ms -> at clock 1850 ms, progress is 350 ms).
    const pFx = soloProgressMs(effectSolo, 1850);
    expect(pFx).toBe(350);
    // Moment runs to clock 4800 ms, then restores.
    restoreSoloTiming(effectSolo, pFx, 4800);
    expect(effectSolo.startAt).toBe(4450);
    expect(effectSolo.originAt).toBe(4450);
    expect(loopStartFor(effectSolo.originAt, 1000, 4800)).toEqual({
      originAt: 4450,
      startAt: 4450,
    });

    const seqClip: MotionDocument["clips"][number] = {
      kind: "sequence",
      id: "seq-bw",
      name: "big win",
      length: 2600,
      blocks: [],
      markers: [],
    };
    const seqSolo = {
      clip: seqClip,
      loop: true,
      originAt: 0,
      startAt: 0,
      endAt: Infinity,
      cycleEnded: false,
    };
    const pSeq = soloProgressMs(seqSolo, 500);
    expect(pSeq).toBe(500);
    restoreSoloTiming(seqSolo, pSeq, 3900);
    expect(seqSolo.startAt).toBe(3400);
    expect(seqSolo.originAt).toBe(3400);
    expect(soloProgressMs(seqSolo, 3900)).toBe(500);

    // Looping movement in its second round preserves its looped local time
    const loopMovClip: MotionDocument["clips"][number] = {
      kind: "movement",
      id: "guardian-idle",
      name: "idle",
      target: { kind: "element", id: "guardian" },
      length: 2800,
      strength: 1,
      hold: 0,
      easing: "even",
      loop: { start: 0, end: 2800 },
      bones: [],
    };
    const loopMovSolo = {
      clip: loopMovClip,
      loop: true,
      originAt: 0,
      startAt: 0,
      endAt: Infinity,
      cycleEnded: false,
    };
    const pMov = soloProgressMs(loopMovSolo, 3500);
    expect(pMov).toBe(700);
    restoreSoloTiming(loopMovSolo, pMov, 6000);
    expect(loopMovSolo.startAt).toBe(5300);
    expect(soloProgressMs(loopMovSolo, 6000)).toBe(700);
  });
});
