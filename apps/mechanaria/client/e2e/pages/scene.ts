import pictures from "@slotbench/scene/fixtures/images.json" with { type: "json" };
import fixture from "@slotbench/scene/fixtures/pocket-table.json" with { type: "json" };
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import wholeGamePictures from "@slotbench/scene/fixtures/whole-game-images.json" with { type: "json" };
import { readScene } from "mechanaria-engine-frontend/scene";
import { createAssets } from "mechanaria-engine-frontend/systems/assets";
import { createClock } from "mechanaria-engine-frontend/systems/clock";
import {
  createStage,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";

declare global {
  interface Window {
    fixtureStage: PageStage;
  }
}

async function showScene(
  source: unknown,
  pictures: Readonly<Record<string, string>>,
  withSymbols = false,
) {
  const canvas = document.querySelector("canvas");
  if (!canvas) throw new Error("The page has no canvas.");
  const scene = readScene(source);
  const manifest = {
    images: Object.fromEntries(
      Object.entries(pictures).map(([id, file]) => [
        id,
        { levels: [{ file }] },
      ]),
    ),
    sounds: {},
  };
  const folder = new URL(
    "../../../../../libs/shared/scene/fixtures/images.json",
    import.meta.url,
  );
  const assets = createAssets(manifest, folder.href);
  await assets.load();
  const stage = await createStage({
    canvas,
    clock: createClock().system,
    assets: assets.system,
    scenes: { [scene.id]: scene },
    onStage: [scene.id],
  });
  if (withSymbols) {
    const findReels = (
      elements: readonly (typeof scene.elements)[number][],
    ): (typeof scene.elements)[number] | undefined => {
      for (const el of elements) {
        if (el.kind === "reels") return el;
        const inside = findReels(el.children);
        if (inside) return inside;
      }
      return undefined;
    };
    const reelsElement = findReels(scene.elements);
    if (reelsElement) {
      const area = stage.system.element({
        scene: scene.id,
        element: reelsElement.id,
      });
      const { cells, rest } = area.grid;
      for (const [col, columnCells] of cells.entries()) {
        const part = area.reel(col);
        for (const [row, cell] of columnCells.entries()) {
          const id = rest[col]?.[row];
          if (id && area.grid.symbols.has(id)) {
            part
              .attachSymbol({
                x: cell.x + cell.width / 2,
                y: cell.y + cell.height / 2,
              })
              .show(id);
          }
        }
      }
      stage.draw();
    }
  }
  return stage;
}

try {
  const params = new URL(location.href).searchParams;
  window.fixtureStage = params.has("whole-game")
    ? await showScene(wholeGame, wholeGamePictures, params.has("symbols"))
    : await showScene(fixture, pictures);
  document.querySelector("progress")?.remove();
  document.title = "Ready";
} catch (error) {
  const { showFailure } = await import("../../src/start-systems.ts");
  showFailure(document, error);
}
