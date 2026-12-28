import { readFileSync } from "node:fs";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { expect, it } from "vitest";
import game from "../game.json" with { type: "json" };
import identity from "../math/identity.json" with { type: "json" };
import manifest from "../assets/manifest.json" with { type: "json" };

const checked = mustPass("The game", checkGame(game));

it("is made for the math package beside it", () => {
  expect(checked.math.identity).toBe(identity.mathHash);
});

it("has a file for each sound of its bank, and no other sound", () => {
  expect(Object.keys(checked.sounds).sort()).toEqual(
    Object.keys(manifest.sounds).sort(),
  );
});

// The core may import no game, so it keeps a copy.
it("equals the core's sample of it", () => {
  const sample: unknown = JSON.parse(
    readFileSync(
      new URL(
        "../../../engine/core/schemas/samples/valid/games/pocket-lines.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  expect({ ...game, $schema: "" }).toEqual({
    ...(sample as object),
    $schema: "",
  });
});
