// @vitest-environment node
import { colorNames } from "@slotbench/ui/color-names";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

/** The colors a sheet sets, which it does in one block under the theme's attribute. */
function colorsIn(file: string): Map<string, string> {
  const sheet = postcss.parse(
    readFileSync(join(import.meta.dirname, file), "utf8"),
  );
  const blocks = sheet.nodes.filter((node) => node.type !== "comment");
  expect(blocks.map((node) => node.type === "rule" && node.selector)).toEqual([
    '[data-theme="mechanaria"]',
  ]);
  const colors = new Map<string, string>();
  sheet.walkDecls(({ prop, value }) => {
    expect(colors.has(prop), `${prop} is set twice`).toBe(false);
    colors.set(prop, value);
  });
  return colors;
}

const theme = colorsIn("mechanaria.css");

it("defines exactly the listed color names", () => {
  expect([...theme.keys()].sort()).toEqual([...colorNames].sort());
});

it("keeps the colors only Mechanaria uses out of the theme's names", () => {
  const own = [...colorsIn("product-colors.css").keys()];
  expect(own).toEqual([
    "--color-scenaria",
    "--color-scenaria-label",
    "--color-scenaria-soft",
    "--color-emotiona",
    "--color-emotiona-soft",
    "--color-cream",
    "--color-block-text",
  ]);
  expect(own.filter((name) => theme.has(name))).toEqual([]);
});

type ColorName = (typeof colorNames)[number];

/** How light a color looks, as WCAG defines it. */
function luminance(name: ColorName): number {
  const value = theme.get(name) ?? "";
  if (!/^#[\da-f]{6}$/u.test(value)) {
    throw new Error(`${name} is "${value}", not a color such as #0c0b13`);
  }
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const channel = parseInt(value.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(text: ColorName, background: ColorName): number {
  const [light = 0, dark = 0] = [luminance(text), luminance(background)].sort(
    (a, b) => b - a,
  );
  return (light + 0.05) / (dark + 0.05);
}

// What text lies on: the page, its areas, and a row or a control in each state.
const surfaces: readonly ColorName[] = [
  "--color-canvas",
  "--color-chrome",
  "--color-card",
  "--color-input",
  "--color-raised",
  "--color-raised-hover",
  "--color-row-hover",
  "--color-action-soft",
];

const text: readonly ColorName[] = [
  "--color-foreground",
  "--color-secondary",
  "--color-muted",
];

// A button's label and what it lies on, as button.css sets them. A disabled button
// needs no contrast.
const buttons: readonly (readonly [ColorName, ColorName])[] = [
  ["--color-action-ink", "--color-action"],
  ["--color-action-ink", "--color-action-hover"],
  ["--color-foreground", "--color-raised"],
  ["--color-foreground", "--color-raised-hover"],
  // Quiet and danger buttons have no background of their own.
  ["--color-secondary", "--color-canvas"],
  ["--color-secondary", "--color-chrome"],
  ["--color-secondary", "--color-card"],
  ["--color-danger", "--color-canvas"],
  ["--color-danger", "--color-chrome"],
  ["--color-danger", "--color-card"],
];

const pairs = [
  ...text.flatMap((color) =>
    surfaces.map((surface) => [color, surface] as const),
  ),
  ...buttons,
];

describe("text can be read", () => {
  it.each(pairs)("%s on %s", (color, background) => {
    expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5);
  });
});
