import { describe, expect, it } from "vitest";
import {
  cellRigTestPrimitives,
  countVisibleRigDrawings,
} from "./live-picture.ts";

describe("countVisibleRigDrawings", () => {
  it("counts only visible moving rig containers and ignores resting and glow Sprites in the cell", () => {
    const { Container, Sprite, Texture } = cellRigTestPrimitives;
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
