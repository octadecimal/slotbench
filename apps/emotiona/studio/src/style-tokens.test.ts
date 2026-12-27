// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { resolve, sep } from "node:path";
import { expect, it } from "vitest";

it("sets the Emotiona theme above every page and its portals", () => {
  const studio = resolve(import.meta.dirname, "..");
  const pages = [
    ...readdirSync(studio),
    ...readdirSync(resolve(studio, "e2e"), {
      recursive: true,
      encoding: "utf8",
    }).map((file) => `e2e/${file}`),
  ].filter((file) => file.endsWith(".html"));
  expect(pages).toContain("index.html");
  for (const page of pages) {
    expect(readFileSync(resolve(studio, page), "utf8"), page).toMatch(
      /<html\b[^>]*\sdata-theme="emotiona"/u,
    );
  }
});

// Art and serialized defaults carry their own palettes. The starter allowance
// covers only the colour field of each symbol.
const artwork = new Set([
  "src/showcase/landscape.tsx",
  "src/showcase/payout-landscape.tsx",
  "src/showcase/symbol-vectors.tsx",
  "src/skyline-art.tsx",
]);
const starterSymbols = new Set([
  "src/model/lines-starter.ts",
  "src/model/starters/cascade-temple.ts",
  "src/model/starters/prism-clusters.ts",
  "src/model/starters/solar-ways.ts",
  "src/model/starters/vault-hold-spin.ts",
]);
const hexColour = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/iu;

it("keeps hard-coded presentation colours in styles.css", () => {
  const studio = resolve(import.meta.dirname, "..");
  const violations: string[] = [];
  for (const directory of ["src", "public"]) {
    const root = resolve(studio, directory);
    for (const file of readdirSync(root, {
      recursive: true,
      encoding: "utf8",
    }).sort()) {
      const path = `${directory}/${file.split(sep).join("/")}`;
      if (
        !/\.(?:css|tsx?)$/u.test(path) ||
        /\.test\.tsx?$/u.test(path) ||
        path === "src/styles.css" ||
        artwork.has(path)
      )
        continue;
      const css = path.endsWith(".css");
      const source = readFileSync(resolve(root, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//gu, (comment) =>
          comment.replace(/[^\n]/gu, " "),
        )
        .replace(
          css ? /url\(\s*['"]?#[\w-]+['"]?\s*\)/gu : /^\s*\/\/[^\n]*/gmu,
          "",
        );
      // In CSS, a hash followed by a block opener belongs to a selector.
      const pattern = new RegExp(
        hexColour.source + (css ? "(?=[^{}]*[;}])" : ""),
        "giu",
      );
      for (const match of source.matchAll(pattern)) {
        const preceding = source.slice(0, match.index);
        const themeHexExample =
          path === "src/editor/theme-kit-panel.tsx" &&
          match[0] === "#22e5ff" &&
          preceding.endsWith("<FieldError>Enter # and six digits, such as ") &&
          source.startsWith(".</FieldError>", match.index + match[0].length);
        if (
          themeHexExample ||
          (starterSymbols.has(path) && /\bcolor:\s*"$/u.test(preceding)) ||
          (path === "src/model/theme-kit.ts" &&
            /\b(?:cabinetBg|cabinetBorder|reelBg|cellBg|cellBorder|accentColor|winGlowColor|featureAccentColor):\s*"$/u.test(
              preceding,
            ))
        )
          continue;
        const line = preceding.split("\n").length;
        violations.push(`${path}:${line} ${match[0]}`);
      }
    }
  }
  expect(violations).toEqual([]);
});
