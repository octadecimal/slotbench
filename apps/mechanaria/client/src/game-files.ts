import { check, mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import { attachSceneMotion, readScene } from "mechanaria-engine-frontend/scene";
import type { GameFiles } from "./game-parts.ts";

export interface PageGame extends GameFiles {
  readonly assetsAt: string;
  /** Unvalidated raw `page.json` parsed lazily by `page-host.ts` when present. */
  readonly rawPage?: unknown;
}

/** Reads the documents again at the browser boundary. */
export async function loadPageGame(
  page: Document,
  base = new URL("./game/", page.baseURI),
): Promise<PageGame> {
  const read = async <Value>(
    file: string,
    accept: (json: unknown) => Value,
  ): Promise<Value> => {
    try {
      const response = await fetch(new URL(file, base));
      if (!response.ok) throw new Error(`The server says ${response.status}.`);
      return accept(await response.json());
    } catch (cause) {
      throw new Error(
        `${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }
  };
  const [game, rawPage, baseScene, facts, manifest] = await Promise.all([
    read("game.json", (json) => mustPass("The game", checkGame(json))),
    page.querySelector('link[href="./game/page.json"]')
      ? read("page.json", (json) => json)
      : undefined,
    read("scene/scene.json", readScene),
    read("math/facts.json", (json) =>
      mustPass("The math facts", checkMathFacts(json)),
    ),
    read("assets/manifest.json", (json) =>
      mustPass("The asset manifest", check(assetManifestSchema, json)),
    ),
  ]);
  const scene = await attachSceneMotion(baseScene, async (motionFile) => {
    try {
      const response = await fetch(new URL(motionFile, base));
      if (!response.ok) {
        return { readProblem: `The server says ${response.status}.` };
      }
      return { raw: await response.json() };
    } catch (error) {
      return {
        readProblem: error instanceof Error ? error.message : String(error),
      };
    }
  });
  return {
    game,
    ...(rawPage !== undefined && { rawPage }),
    scene,
    facts,
    manifest,
    assetsAt: new URL("assets/", base).href,
  };
}
