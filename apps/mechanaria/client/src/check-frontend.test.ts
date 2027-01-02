import type { Game } from "mechanaria-engine-core/document";
import { readScene } from "mechanaria-engine-frontend/scene";
import { expect, it } from "vitest";
import { checkFrontend, checkFrontendErrors } from "./check-frontend.ts";
import { facts, game, scene } from "./game.test-support.ts";
import { statusWords } from "./status-line.ts";

const errorsOf = (change: Partial<Game>) =>
  checkFrontend({ game: { ...game, ...change }, facts, scene }).errors.map(
    ({ at }) => at,
  );

it("passes the finished game, with only the two known warnings", () => {
  const { errors, warnings } = checkFrontend({ game, facts, scene });
  expect(errors).toEqual([]);
  // The words and the outlines, which Scenaria cannot draw yet.
  expect(warnings.map(({ rule }) => rule)).toEqual([54, 54]);
});

it("refuses an unpictured math symbol outside the resting grid when opening the scaled game", () => {
  const document = structuredClone(scene.document);
  const lemon = document.symbols!.find(({ id }) => id === "lemon")!;
  document.grid.symbols = document.grid.symbols.map(() => "cherry");
  document.symbols = document.symbols!.filter(({ id }) => id !== "lemon");
  document.variants = document.variants.filter(
    ({ assetId }) =>
      assetId !== lemon.assetId && assetId !== lemon.shadow?.assetId,
  );
  delete document.animation;
  const portrait = document.layouts.portrait!;
  portrait.rowScale = 1;
  expect(
    checkFrontendErrors({ game, facts, scene: readScene(document) }),
  ).toEqual([]);
  portrait.rowScale = 1.25;
  expect(
    checkFrontendErrors({ game, facts, scene: readScene(document) }),
  ).toEqual([
    {
      rule: "schema",
      at: "scenes/pocket-table",
      message:
        'Mechanaria cannot draw layouts.portrait.rowScale because symbol "lemon" has no picture.',
    },
  ]);
});

it("refuses the game with other math, another scene or an event without an answer", () => {
  expect(errorsOf({ math: { identity: "0".repeat(64) } })).toEqual([
    "math/identity",
  ]);
  expect(
    errorsOf({ scenes: { "pocket-table": { revision: "3", plays: [] } } }),
  ).toEqual(["scenes/pocket-table/revision"]);
  const { drawn, ...others } = game.frontend.orchestrations;
  expect(drawn).toBeDefined();
  expect(
    errorsOf({ frontend: { ...game.frontend, orchestrations: others } }),
  ).toEqual(["frontend/orchestrations"]);
});

it("has every word that the page itself says, in each language", () => {
  for (const words of Object.values(game.text)) {
    expect(Object.keys(words)).toEqual(
      expect.arrayContaining(Object.values(statusWords)),
    );
  }
});

it("reports an unknown look at its call and includes the scene's drawing warnings", () => {
  const changed: Game = {
    ...game,
    frontend: {
      ...game.frontend,
      orchestrations: {
        ...game.frontend.orchestrations,
        lookAtStart: {
          title: "Change the look",
          on: { round: "round-started" },
          phase: "before",
          do: [
            {
              block: "call",
              target: "stage",
              trigger: "setLook",
              wait: true,
              with: {
                scene: { value: "pocket-table" },
                look: { value: "missing" },
              },
            },
          ],
        },
      },
    },
  };
  const check = checkFrontend({
    game: changed,
    facts,
    scene: {
      ...scene,
      warnings: [
        {
          kind: "missing-portrait-look-picture",
          elementId: "table",
          lookId: "bonus",
          message: "Missing upright bonus table.",
        },
      ],
    },
  });
  expect(check.errors).toContainEqual({
    rule: 18,
    at: "frontend/orchestrations/lookAtStart/do/0/with/look/value",
    message: 'The scene "pocket-table" has no look "missing".',
  });
  expect(check.warnings).toContainEqual({
    rule: "schema",
    at: "scenes/pocket-table",
    message: "Missing upright bonus table.",
  });
});

it("refuses a soft edge at reels that repeat their grid, as the scene is read", () => {
  const reelSet = game.frontend.children["reelSet"]!;
  if (!("settings" in reelSet)) throw new Error("The reel set has settings.");
  const soft: Game["frontend"] = {
    ...game.frontend,
    children: {
      ...game.frontend.children,
      reelSet: {
        ...reelSet,
        settings: { ...reelSet.settings, edgeFade: 0.3 },
      },
    },
  };
  // A scene that lists no symbol keeps its grid's provisional ones on its reels.
  const document = structuredClone(scene.document);
  const pictures = new Set(
    document.symbols!.flatMap(({ assetId, shadow }) =>
      shadow ? [assetId, shadow.assetId] : [assetId],
    ),
  );
  delete document.symbols;
  delete document.animation;
  document.grid.symbols = document.grid.symbols.map(() => "sun");
  document.variants = document.variants.filter(
    ({ assetId }) => !pictures.has(assetId),
  );

  expect(
    checkFrontendErrors({
      game: { ...game, frontend: soft },
      facts,
      scene: readScene(document),
    }).map(({ message }) => message),
  ).toContainEqual(expect.stringContaining("on reels that repeat their grid"));
});

/** What is refused of the sounds, with the reel stops' sound in this many files. */
function soundRefusals(files: number) {
  const { errors } = checkFrontend({
    game,
    facts,
    scene,
    manifest: {
      images: {},
      sounds: {
        "reel-stop": {
          variants: [Array.from({ length: files }, (_, at) => `${at}.wav`)],
          seconds: 1,
        },
      },
    },
  });
  return errors.map(({ message }) => message);
}

it("takes a file for each reel, and one file for all of them", () => {
  expect(soundRefusals(5)).toEqual([]);
  expect(soundRefusals(1)).toEqual([]);
});

it("refuses by name a sound that has no file for a reel", () => {
  expect(soundRefusals(4)).toEqual([
    'The sound "reel-stop" has 4 files for the 5 reels of "reelSet.reels". Give it one file, or one for each reel.',
  ]);
});
