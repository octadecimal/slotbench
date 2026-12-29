import { readFileSync } from "node:fs";
import { colorNames } from "@slotbench/ui/color-names";
import postcss from "postcss";
import { expect, test } from "vitest";

test("Rose calm defines all the shared colors and just seven Animatica colors", () => {
  const css = readFileSync(new URL("./rose-calm.css", import.meta.url), "utf8");
  const root = postcss.parse(css);
  const productColors = [
    "--color-scenaria",
    "--color-scenaria-soft",
    "--color-mechanaria",
    "--color-mechanaria-soft",
    "--color-cream",
    "--color-part",
    "--color-mark",
  ];

  expect(root.nodes).toHaveLength(1);
  const declarations: string[] = [];
  root.walkRules((rule) => {
    expect(rule.selector).toBe('[data-theme="animatica"]');
    rule.walkDecls((declaration) => {
      expect(declaration.value).not.toBe("");
      declarations.push(declaration.prop);
    });
  });
  expect(declarations.sort()).toEqual([...colorNames, ...productColors].sort());
});
