import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gameFiles } from "../game-files.mjs";

const clientRoot = fileURLToPath(new URL("../", import.meta.url));
const pocketLinesDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/pocket-lines", import.meta.url),
);
const sampleSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/sample-six", import.meta.url),
);

async function copySampleSix(dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  await Promise.all(
    ["game.json", "page.json", "assets", "scene", "math"].map((entry) =>
      cp(join(sampleSixDir, entry), join(dest, entry), { recursive: true }),
    ),
  );
}

describe("gameFiles plugin HTML and build validation", () => {
  let temp: string;
  let indexHtml: string;

  beforeAll(async () => {
    temp = await mkdtemp(join(tmpdir(), "mechanaria-game-files-"));
    indexHtml = await readFile(join(clientRoot, "index.html"), "utf8");
  });

  afterAll(async () => {
    if (temp) await rm(temp, { recursive: true, force: true });
  });

  it("builds no page without a server for falls that show only the amount", async () => {
    const folder = join(temp, "falls");
    const from = fileURLToPath(
      new URL("../../../../libs/mechanaria/games/falling-six", import.meta.url),
    );
    await Promise.all(
      ["game.json", "page.json", "assets", "scene", "math"].map((entry) =>
        cp(join(from, entry), join(folder, entry), { recursive: true }),
      ),
    );
    const file = join(folder, "game.json");
    const game = await readFile(file, "utf8");
    const changed = game.replace(
      '"highlight.maxTime"',
      '"highlight.quiet": "amount", "highlight.maxTime"',
    );
    expect(changed).not.toBe(game);
    await writeFile(file, changed);

    await expect(gameFiles({ folder, standalone: true })).rejects.toThrow(
      /wins\.quiet "amount" is only for games without falls/,
    );
  });

  it("omits viewport-fit=cover and page/standalone tags for a game without page.json", async () => {
    const plugin = await gameFiles({
      folder: pocketLinesDir,
      standalone: false,
    });
    const result = plugin.transformIndexHtml(indexHtml, {
      path: "/index.html",
    });
    if (!result || !("html" in result)) {
      throw new Error("Expected HTML transform result for /index.html.");
    }
    expect(result.html).not.toContain("viewport-fit=cover");
    expect(
      result.tags.some(
        (t) =>
          t.tag === "meta" &&
          (t.attrs?.["name"] === "robots" ||
            t.attrs?.["name"] === "mechanaria-standalone"),
      ),
    ).toBe(false);
    expect(
      result.tags.some((t) => t.attrs?.["id"] === "mechanaria-page-boot"),
    ).toBe(false);
    expect(
      result.tags.some(
        (t) =>
          t.tag === "link" &&
          typeof t.attrs?.["href"] === "string" &&
          t.attrs["href"].endsWith("/page.json"),
      ),
    ).toBe(false);

    const emitted: string[] = [];
    plugin.generateBundle.call({
      emitFile(asset) {
        emitted.push(asset.fileName);
      },
    });
    expect(emitted).not.toContain("game/standalone.json");
    expect(emitted.some((f) => f.endsWith(".tar"))).toBe(false);
  });

  it("omits robots noindex when page.json sets noIndex: false in a standalone build", async () => {
    const gameDir = join(temp, "indexable-s6");
    await copySampleSix(gameDir);
    const pageJson = JSON.parse(
      await readFile(join(gameDir, "page.json"), "utf8"),
    ) as Record<string, unknown>;
    await writeFile(
      join(gameDir, "page.json"),
      JSON.stringify({ ...pageJson, noIndex: false }),
    );

    const plugin = await gameFiles({ folder: gameDir, standalone: true });
    const result = plugin.transformIndexHtml(indexHtml, {
      path: "/index.html",
    });
    if (!result || !("html" in result)) {
      throw new Error("Expected HTML transform result for /index.html.");
    }
    expect(result.html).toContain("viewport-fit=cover");
    expect(
      result.tags.some(
        (t) =>
          t.tag === "meta" && t.attrs?.["name"] === "mechanaria-standalone",
      ),
    ).toBe(true);
    expect(
      result.tags.some(
        (t) => t.tag === "meta" && t.attrs?.["name"] === "robots",
      ),
    ).toBe(false);
  });

  it("refuses invalid bet levels and damaged math packages in standalone builds", async () => {
    const badDir = join(temp, "bad-s6");
    await copySampleSix(badDir);
    const badDoc = JSON.parse(
      await readFile(join(badDir, "game.json"), "utf8"),
    ) as {
      backend: {
        children: { operator: { settings: Record<string, unknown> } };
      };
    };
    badDoc.backend.children.operator.settings["betLevels"] = "500 100";
    await writeFile(join(badDir, "game.json"), JSON.stringify(badDoc));
    await expect(
      gameFiles({ folder: badDir, standalone: true }),
    ).rejects.toThrow(/What the settings make of a session/i);

    await writeFile(join(badDir, "math/sample-six.tar"), "damaged-archive");
    await expect(
      gameFiles({ folder: badDir, standalone: true }),
    ).rejects.toThrow(/damaged/i);
  });
});
