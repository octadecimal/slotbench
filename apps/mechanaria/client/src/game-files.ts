import { check, mustPass } from "mechanaria-engine-core/contract";
import { checkGame, checkPage } from "mechanaria-engine-core/document";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { attachSceneMotion, readScene } from "mechanaria-engine-frontend/scene";
import type { GameFiles } from "./game-parts.ts";

export interface PageGame extends GameFiles {
  readonly assetsAt: string;
}

/** Reads the documents again at the browser boundary. */
export async function loadPageGame(
  page: Document,
  base = new URL("./game/", page.baseURI),
): Promise<PageGame> {
  const read = async <Value>(
    file: string,
    accept: (json: unknown) => Value,
  ) => {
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
  const readOptional = async <Value>(
    file: string,
    accept: (json: unknown) => Value,
  ): Promise<Value | undefined> => {
    try {
      const response = await fetch(new URL(file, base));
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`The server says ${response.status}.`);
      return accept(await response.json());
    } catch (cause) {
      throw new Error(
        `${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }
  };
  const hasPage = page.querySelector('link[href="./game/page.json"]') !== null;
  const [game, pageConfig, baseScene, facts, manifest] = await Promise.all([
    read("game.json", (json) => mustPass("The game", checkGame(json))),
    hasPage
      ? readOptional("page.json", (json) =>
          mustPass("The page", checkPage(json)),
        )
      : Promise.resolve(undefined),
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
    ...(pageConfig !== undefined && { page: pageConfig }),
    scene,
    facts,
    manifest,
    assetsAt: new URL("assets/", base).href,
  };
}

/** The workbench's rehearsals are included only on its own page. */
export function loadRecordedRounds(
  page: Document,
): Record<string, RecordedRound> {
  const json: unknown = JSON.parse(
    page.querySelector("#recorded-rounds")?.textContent ?? "{}",
  );
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new Error("The recorded rounds must be listed by name.");
  }
  return Object.fromEntries(
    Object.entries(json).map(([name, round]: [string, unknown]) => [
      name,
      mustPass(`math/rounds/${name}.json`, checkRecordedRound(round)),
    ]),
  );
}
