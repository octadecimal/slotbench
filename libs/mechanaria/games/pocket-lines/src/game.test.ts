import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

it("keeps landscape placements and existing art identical to origin/main", () => {
  const pkgRoot = join(import.meta.dirname, "..");
  try {
    execFileSync("git", ["rev-parse", "--verify", "origin/main"], {
      cwd: pkgRoot,
      stdio: "ignore",
    });
  } catch {
    return;
  }
  const mainScene = JSON.parse(
    execFileSync(
      "git",
      [
        "show",
        "origin/main:libs/mechanaria/games/pocket-lines/scene/scene.json",
      ],
      { cwd: pkgRoot, encoding: "utf8" },
    ),
  ) as { layouts: { landscape: unknown } };
  const curScene = JSON.parse(
    readFileSync(join(pkgRoot, "scene/scene.json"), "utf8"),
  ) as { layouts: { landscape: unknown } };
  expect(curScene.layouts.landscape).toEqual(mainScene.layouts.landscape);

  const mainArtFiles = execFileSync(
    "git",
    [
      "ls-tree",
      "-r",
      "--name-only",
      "origin/main",
      "--",
      "libs/mechanaria/games/pocket-lines/scene/art",
    ],
    { cwd: pkgRoot, encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(
      (f) =>
        f &&
        !f.endsWith("table-upright.svg") &&
        !f.endsWith("table-upright.png"),
    );
  for (const file of mainArtFiles) {
    const mainBytes = execFileSync("git", ["show", `origin/main:${file}`], {
      cwd: pkgRoot,
    });
    const rel = file.replace("libs/mechanaria/games/pocket-lines/", "");
    expect(readFileSync(join(pkgRoot, rel))).toEqual(mainBytes);
  }
});
