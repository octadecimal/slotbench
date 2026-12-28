import type { Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import pocketTable from "mechanaria-pocket-lines/scene/scene.json" with { type: "json" };

export async function givePocketLinesPortrait(page: Page) {
  const scene = BuiltScene.parse(pocketTable);
  const portrait = structuredClone(scene.layouts.landscape);
  portrait.size.height = 1800;
  portrait.safeArea.height = 1200;
  portrait.placements["table"]!.scaleY = 2;
  portrait.placements["spin-button"]!.position.x = 230;
  portrait.placements["bet-plus"]!.position.x = 1070;
  scene.layouts.portrait = portrait;
  await page.route("**/pocket-lines/scene/scene.json*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export default ${JSON.stringify(scene)};`,
    }),
  );
}
