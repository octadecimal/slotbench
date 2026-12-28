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
  return await createStage({
    canvas,
    clock: createClock().system,
    assets: assets.system,
    scenes: { [scene.id]: scene },
    onStage: [scene.id],
  });
}

try {
  window.fixtureStage = new URL(location.href).searchParams.has("whole-game")
    ? await showScene(wholeGame, wholeGamePictures)
    : await showScene(fixture, pictures);
  document.querySelector("progress")?.remove();
  document.title = "Ready";
} catch (error) {
  const { showFailure } = await import("../../src/start-systems.ts");
  showFailure(document, error);
}
