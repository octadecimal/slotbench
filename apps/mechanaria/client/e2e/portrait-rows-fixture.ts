import { BuiltScene } from "@slotbench/scene";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };

export const portraitRows = BuiltScene.parse({
  ...wholeGame,
  grid: { ...wholeGame.grid, maskId: undefined },
  layouts: {
    ...wholeGame.layouts,
    portrait: { ...wholeGame.layouts.portrait, rowScale: 1.25 },
  },
});
