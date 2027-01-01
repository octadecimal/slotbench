import type { BuiltScene } from "../src/index.js";

/** Add fractional portrait rows and optional scene lighting to the whole-game fixture. */
export function portraitRowsFixture(
  base: BuiltScene,
  lighting: "none" | "lamp" | "night",
): BuiltScene {
  const scene = structuredClone(base);
  scene.grid.opening.height = 105;
  scene.layouts.portrait!.rowScale = 1.25;
  if (lighting === "night") {
    scene.night = { amount: 0.6, tint: "#334466", reels: 0.7 };
  }
  if (lighting !== "lamp") return scene;

  const lamp = {
    kind: "light",
    id: "portrait-lamp",
    name: "Lantern",
    tint: "#ffb254",
    reach: 110,
    height: 65,
  } as const;
  scene.hierarchy.elements.push(lamp);
  scene.hierarchy.roots.unshift(lamp.id);
  const placement = {
    position: { x: 70, y: 100 },
    opacity: 0.8,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    visible: true,
  };
  scene.layouts.landscape.placements[lamp.id] = placement;
  scene.layouts.portrait!.placements[lamp.id] = placement;
  return scene;
}
