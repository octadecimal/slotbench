import { expect, it } from "vitest";
import { BuiltScene as Frozen } from "../test-support/frozen-schema.js";
import { BuiltScene, drawScene } from "./index.js";
import { readFileSync } from "node:fs";

const base = BuiltScene.parse(
  JSON.parse(
    readFileSync(
      new URL("../fixtures/pocket-table.json", import.meta.url),
      "utf8",
    ),
  ),
);
const light = {
  kind: "light",
  id: "lamp",
  name: "Lamp",
  tint: "#ffb254",
  reach: 100,
  height: 30,
};
const placement = {
  position: { x: 40, y: 50 },
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  visible: true,
  opacity: 0.6,
};

function scene() {
  const input = structuredClone(base);
  input.hierarchy.roots.unshift(light.id);
  input.layouts.landscape.placements[light.id] = placement;
  return {
    ...input,
    hierarchy: {
      ...input.hierarchy,
      elements: [...input.hierarchy.elements, light],
    },
  };
}

it("accepts a sun alongside the lamp and applies each look to its own light", () => {
  const input = scene();
  input.hierarchy.roots.unshift("sun");
  input.hierarchy.elements.push({
    kind: "light",
    id: "sun",
    name: "Sun",
    sun: { direction: 90, rise: 45 },
  });
  input.layouts.landscape.placements.sun = placement;
  const doc = BuiltScene.parse({
    ...input,
    looks: [
      { id: "day", name: "Day", sun: { strength: 1 }, light: { strength: 0 } },
    ],
  });
  expect(
    drawScene(doc, 0, { look: "day" }).sprites.some(
      (s) => s.blend === "screen",
    ),
  ).toBe(false);
});

it("draws an optional light and preserves the serialized unlit scene", () => {
  expect(JSON.stringify(BuiltScene.parse(base))).toBe(
    JSON.stringify(Frozen.parse(base)),
  );
  const lit = BuiltScene.parse(scene());
  expect(Frozen.safeParse(lit).success).toBe(false);
  expect(drawScene(lit).smooth).toBe(true);
  expect(drawScene(lit).sprites.some((s) => s.kind === "lightEffect")).toBe(
    true,
  );
});

it("names duplicate lights, invalid light and ground values, and orphaned look overrides", () => {
  const input = scene();
  input.hierarchy.roots.unshift("extra");
  input.hierarchy.elements.push({ ...light, id: "extra" });
  expect(() => BuiltScene.parse(input)).toThrow(/lamp.*extra/);
  expect(() =>
    BuiltScene.parse({
      ...base,
      looks: [{ id: "night", name: "Night", light: { strength: 0 } }],
    }),
  ).toThrow(/night.*light/);
  expect(() =>
    BuiltScene.parse({
      ...base,
      layouts: {
        landscape: { ...base.layouts.landscape, ground: { top: 0, depth: 0 } },
      },
    }),
  ).toThrow(/ground/);
  expect(() =>
    BuiltScene.parse({
      ...scene(),
      hierarchy: {
        ...scene().hierarchy,
        elements: [...base.hierarchy.elements, { ...light, reach: 0 }],
      },
    }),
  ).toThrow(/reach/);
});

it("refuses a carried light on a lit prop and picture or tint overrides for a light", () => {
  const input = BuiltScene.parse(
    JSON.parse(
      readFileSync(
        new URL("../fixtures/scene-light.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  const carrier = input.hierarchy.elements.find(
    (e) => e.kind === "prop" && e.children.includes("lamp"),
  )!;
  expect(() =>
    BuiltScene.parse({
      ...input,
      hierarchy: {
        ...input.hierarchy,
        elements: input.hierarchy.elements.map((e) =>
          e.id === carrier.id ? { ...e, lit: { amount: 1 } } : e,
        ),
      },
    }),
  ).toThrow(/piece-3.*light/);
  for (const field of [
    { tints: { lamp: "#ffffff" } },
    { pictures: { lamp: "plate-1" } },
  ]) {
    expect(() =>
      BuiltScene.parse({
        ...input,
        looks: [{ id: "night", name: "Night", ...field }],
      }),
    ).toThrow(/night.*lamp/);
  }
  for (const light of [{}, { strength: 1.001 }, { tint: "white" }]) {
    expect(() =>
      BuiltScene.parse({
        ...input,
        looks: [{ id: "night", name: "Night", light }],
      }),
    ).toThrow(/light/);
  }
});

it("gives the pool full strength at half its depth, caps halo at 2/3 reach, and accepts preview height", () => {
  const input = scene();
  // top = 60 (180/3), depth = 0.3, reach = 100 -> pool depth = 30, half depth = 15
  // lamp y = 50 -> with height = 25, floorY = 75 -> floorY - top = 15 = 0.5 * reach * depth -> full strength (0.36 * 0.6)
  // halo diameter = min(2/3 * 100, 25 * 4) = 200/3
  const doc = BuiltScene.parse({
    ...input,
    layouts: {
      ...input.layouts,
      landscape: {
        ...input.layouts.landscape,
        ground: { top: 105, depth: 0.3 },
      },
    },
    hierarchy: {
      ...input.hierarchy,
      elements: input.hierarchy.elements.map((e) =>
        e.id === "lamp" ? { ...e, height: 25 } : e,
      ),
    },
  });
  const drawn = drawScene(doc);
  const effects = drawn.sprites.filter((s) => s.kind === "lightEffect");
  const pool = effects.find((s) => s.blend === "screen")!;
  const halo = effects.at(-1)!;
  expect(pool.opacity).toBeCloseTo(0.6 * 0.36, 6);
  expect(halo.transform.a * 64).toBeCloseTo((100 * 2) / 3, 6);

  const preview = drawScene(doc, 0, { height: 5 });
  const previewHalo = preview.sprites
    .filter((s) => s.kind === "lightEffect")
    .at(-1)!;
  expect(previewHalo.transform.a * 64).toBeCloseTo(20, 6);
  expect(() => drawScene(doc, 0, { height: 0 })).toThrow(/height/i);
});
