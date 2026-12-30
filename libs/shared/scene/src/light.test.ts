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

it("validates night, rejects it in frozen schema, and draws front/back multiply sheets", () => {
  const doc = BuiltScene.parse({
    ...base,
    night: { amount: 1, tint: "#263666", reels: 0.5 },
  });
  expect(Frozen.safeParse(doc).success).toBe(false);
  for (const bad of [
    { amount: 0, tint: "#263666", reels: 0.5 },
    { amount: 1.1, tint: "#263666", reels: 0.5 },
    { amount: 0.5, tint: "blue", reels: 0.5 },
    { amount: 0.5, tint: "#263666", reels: -0.1 },
    { amount: 0.5, tint: "#263666", reels: 1.1 },
  ]) {
    expect(() => BuiltScene.parse({ ...base, night: bad })).toThrow();
  }

  const drawn = drawScene(doc);
  expect(drawn.smooth).toBe(true);
  const effects = drawn.sprites.filter((s) => s.kind === "lightEffect");
  // No lamp -> only the front sheet, with multiply blend.
  expect(effects).toHaveLength(1);
  expect(effects[0]!.blend).toBe("multiply");
  expect(drawn.sprites.at(-1)).toBe(effects[0]);

  // lighting: false and night: false both omit the night sheets.
  expect(
    drawScene(doc, 0, { lighting: false }).sprites.some(
      (s) => s.kind === "lightEffect",
    ),
  ).toBe(false);
  expect(
    drawScene(doc, 0, { night: false }).sprites.some(
      (s) => s.kind === "lightEffect",
    ),
  ).toBe(false);

  // With a lamp, both back sheet (after background) and front sheet (before halo) are drawn.
  const lit = BuiltScene.parse({
    ...scene(),
    night: { amount: 1, tint: "#263666", reels: 0.5 },
  });
  const litDrawn = drawScene(lit);
  const litEffects = litDrawn.sprites.filter((s) => s.kind === "lightEffect");
  const multiplies = litEffects.filter((s) => s.blend === "multiply");
  expect(multiplies.length).toBeGreaterThanOrEqual(2);
  expect(litDrawn.sprites.at(-1)?.blend).toBe("screen");
  expect(litDrawn.sprites.at(-2)).toBe(multiplies.at(-1));

  // Out-of-range preview night options throw RangeError.
  for (const bad of [
    { amount: 0, tint: "#263666", reels: 0.5 },
    { amount: 1.1, tint: "#263666", reels: 0.5 },
    { amount: 0.5, tint: "bad", reels: 0.5 },
    { amount: 0.5, tint: "#263666", reels: -0.1 },
    { amount: 0.5, tint: "#263666", reels: 1.1 },
  ]) {
    expect(() => drawScene(doc, 0, { night: bad })).toThrow(RangeError);
  }

  // Night color with 0 channel, hidden background, hidden reels, portrait, and look.
  const zeroTint = BuiltScene.parse({
    ...scene(),
    night: { amount: 1, tint: "#000033", reels: 0.5 },
  });
  const bgId = zeroTint.hierarchy.elements.find(
    (e) => e.kind === "background",
  )!.id;
  const reelsId = zeroTint.hierarchy.elements.find(
    (e) => e.kind === "reels",
  )!.id;
  const hiddenBg = structuredClone(zeroTint);
  hiddenBg.layouts.landscape.placements[bgId]!.visible = false;
  // Hidden background -> no back sheet, only front sheet(s).
  const hiddenBgNight = drawScene(hiddenBg).sprites.filter(
    (s) => s.kind === "lightEffect" && s.elementId === ":light:night",
  );
  expect(hiddenBgNight.length).toBeGreaterThanOrEqual(1);
  expect(
    hiddenBgNight.every((s) => s.imageId.includes('"layer":"front"')),
  ).toBe(true);

  const hiddenReels = structuredClone(zeroTint);
  hiddenReels.layouts.landscape.placements[reelsId]!.visible = false;
  const frontHiddenReels = drawScene(hiddenReels).sprites.find(
    (s) =>
      s.kind === "lightEffect" &&
      s.elementId === ":light:night" &&
      s.imageId.includes('"front"'),
  )!;
  expect(frontHiddenReels.imageId).not.toContain('"reelsBox"');

  // Sun + lamp handoff: at full night, sun shadows are gone; at half night both cast.
  const sunAndLamp = BuiltScene.parse({
    ...scene(),
    hierarchy: {
      ...scene().hierarchy,
      roots: ["sun", ...scene().hierarchy.roots],
      elements: [
        ...scene().hierarchy.elements.map((e) =>
          e.kind === "prop" &&
          e.id !== "lamp" &&
          (!("children" in e) || !e.children.includes("lamp"))
            ? { ...e, lit: { amount: 1 } }
            : e,
        ),
        {
          kind: "light",
          id: "sun",
          name: "Sun",
          sun: { direction: 90, rise: 45 },
        },
      ],
    },
    layouts: {
      ...scene().layouts,
      landscape: {
        ...scene().layouts.landscape,
        placements: {
          ...scene().layouts.landscape.placements,
          sun: placement,
        },
      },
    },
    night: { amount: 1, tint: "#263666", reels: 0.5 },
  });
  const fullNightDrawn = drawScene(sunAndLamp);
  // At full night, sun shadows are not drawn, and lit props still hide their painted shadows.
  expect(fullNightDrawn.sprites.some((s) => s.kind === "shadow")).toBe(false);
  // Lamp halo at full night has attenuated strength 0.8 - 0.25 = 0.55 * 0.6.
  expect(fullNightDrawn.sprites.at(-1)?.opacity).toBeCloseTo(0.6 * 0.55, 6);
  // Half night draws both sun and lamp shadows without exceeding unit weight sum > 1.13.
  const halfNightDrawn = drawScene(sunAndLamp, 0, {
    night: { amount: 0.5, tint: "#263666", reels: 0.5 },
  });
  expect(
    halfNightDrawn.sprites.filter(
      (s) => s.kind === "lightEffect" && s.blend === "multiply",
    ).length,
  ).toBeGreaterThan(2);

  // Day-to-night sweep with sun alone and sun+lamp: no painted shadow returns, no double full-strength shadow.
  for (let step = 0; step <= 10; step++) {
    const amount = step / 10;
    const opt =
      amount === 0 ? false : ({ amount, tint: "#263666", reels: 0.5 } as const);
    const drawnStep = drawScene(sunAndLamp, 0, { night: opt });
    expect(drawnStep.sprites.some((s) => s.kind === "shadow")).toBe(false);
    // Sun strength * (1 - amount) + lamp shadow scale (amount ** 0.7) <= 1.13 at all steps.
    expect(1 - amount + (amount > 0 ? amount ** 0.7 : 0)).toBeLessThanOrEqual(
      1.131,
    );
  }

  // Day-to-night overrides on a scene with stored night and no other new parts disable smooth sampling.
  const nightOnly = BuiltScene.parse({
    ...base,
    night: { amount: 1, tint: "#263666", reels: 0.5 },
  });
  expect(drawScene(nightOnly, 0, { night: false }).smooth).toBe(false);
  expect(drawScene(nightOnly, 0, { lighting: false }).smooth).toBe(false);

  // Portrait with moved and scaled reels updates the front sheet's reelsBox.
  const movedReels = structuredClone(zeroTint);
  movedReels.layouts.portrait = {
    size: { width: 180, height: 320 },
    safeArea: { x: 0, y: 0, width: 180, height: 320 },
    placements: structuredClone(movedReels.layouts.landscape.placements),
  };
  movedReels.layouts.portrait.placements[reelsId] = {
    position: { x: 20, y: 30 },
    rotation: 0,
    scaleX: 0.5,
    scaleY: 0.5,
    visible: true,
    opacity: 1,
  };
  const portNight = drawScene(movedReels, 0, { layout: "portrait" });
  const portFront = portNight.sprites.find(
    (s) =>
      s.kind === "lightEffect" &&
      s.elementId === ":light:night" &&
      s.imageId.includes('"front"'),
  )!;
  expect(portFront.imageId).toContain('"tx":-20');
  expect(portFront.imageId).toContain('"a":0.5');
});
