import pictures from "@slotbench/scene/fixtures/images.json" with { type: "json" };
import fixture from "@slotbench/scene/fixtures/pocket-table.json" with { type: "json" };
import { readScene } from "mechanaria-engine-frontend/scene";
import { createAssets } from "mechanaria-engine-frontend/systems/assets";
import { createClock } from "mechanaria-engine-frontend/systems/clock";
import { createStage } from "mechanaria-engine-frontend/systems/stage";

async function showScene(source: unknown) {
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
  await createStage({
    canvas,
    clock: createClock().system,
    assets: assets.system,
    scenes: { [scene.id]: scene },
    onStage: [scene.id],
  });
  document.querySelector("progress")?.remove();
}

await showScene(fixture);
