import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BuiltScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import { picturesSchema } from "./pictures.ts";

const games = join(import.meta.dirname, "../../../../libs/mechanaria/games");

describe("what a symbol is made of", () => {
  it("is refused by name in the list that makes a game", async () => {
    const text = await readFile(
      join(games, "sample-six/pictures/pictures.json"),
      "utf8",
    );
    const list = picturesSchema.safeParse(
      JSON.parse(text.replace('"heavy"', '"wood"')),
    );
    expect(list.error?.issues.map(({ message }) => message)).toEqual([
      'Unknown material "wood". Choose "light", "hanging", "heavy" or "ringing".',
    ]);
  });

  it.each(["sample-six", "falling-six"])(
    "is named once for each word in %s",
    async (game) => {
      const text = await readFile(
        join(games, game, "scene/scene.json"),
        "utf8",
      );
      const { symbols = [] } = BuiltScene.parse(JSON.parse(text));
      const named = symbols.flatMap(({ material }) => material ?? []);
      expect(named.toSorted()).toEqual([
        "hanging",
        "heavy",
        "light",
        "ringing",
      ]);
    },
  );
});
