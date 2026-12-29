import type { MotionDocument } from "@slotbench/motion";
import { Container, Sprite, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import {
  countVisibleRigDrawings,
  resolvePreviewMotion,
} from "./live-picture.ts";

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
