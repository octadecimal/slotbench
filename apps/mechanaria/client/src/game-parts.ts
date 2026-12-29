import type { Game, Page } from "mechanaria-engine-core/document";
import type { MathFacts } from "mechanaria-engine-core/math";
import type { AssetManifest } from "mechanaria-engine-core/systems/frontend/assets";
import type { Scene } from "mechanaria-engine-frontend/scene";

export interface GameFiles {
  readonly game: Game;
  readonly page?: Page;
  readonly scene: Scene;
  readonly facts: MathFacts;
  readonly manifest: AssetManifest;
}

export function scenesOf({ scene }: Pick<GameFiles, "scene">) {
  return { [scene.id]: scene };
}
