import {
  drawScene,
  gridSprites,
  provisionalSymbols,
  type BuiltScene,
} from "@slotbench/scene";

export function visibleSceneForLayout(
  scene: BuiltScene,
  layout: "landscape" | "portrait" = "landscape",
): BuiltScene {
  const selected = scene.layouts[layout];
  if (!selected) return scene;
  const placements = Object.fromEntries(
    Object.entries(selected.placements).map(([id, p]) => [
      id,
      { ...p, visible: true },
    ]),
  );
  return {
    ...scene,
    layouts: { ...scene.layouts, [layout]: { ...selected, placements } },
    grid: scene.symbols
      ? scene.grid
      : {
          ...scene.grid,
          symbols: scene.grid.symbols.map(() => provisionalSymbols[0]!),
        },
  };
}

export function picturesFromDrawn(
  scene: BuiltScene,
  drawn: ReturnType<typeof drawScene>,
  look?: string,
): Map<string, string> {
  const pictures = new Map<string, string>();
  const byElement = new Map(
    drawn.sprites
      .filter((s) => s.kind !== "reels" && s.kind !== "symbolShadow")
      .map((s) => [s.elementId, s.imageId]),
  );
  const byId = new Map(scene.hierarchy.elements.map((e) => [e.id, e]));
  for (const el of scene.hierarchy.elements) {
    const srcId =
      el.kind === "prop"
        ? el.children.find((id) => byId.get(id)?.kind === "artwork")
        : "variantId" in el
          ? el.id
          : undefined;
    const imageId = srcId && byElement.get(srcId);
    if (imageId) pictures.set(`element:${el.id}`, imageId);
  }
  const syms = scene.symbols;
  if (syms?.length) {
    const reelsId =
      scene.hierarchy.elements.find((e) => e.kind === "reels")?.id ?? "reels";
    const symSprites = gridSprites(
      {
        opening: { x: 0, y: 0, width: 100, height: 100 },
        columns: syms.length,
        rows: 1,
        symbols: syms.map((s) => s.id),
      },
      { width: 100, height: 100 },
      reelsId,
      0,
      undefined,
      1,
      {
        symbols: syms,
        variants: scene.variants,
        look: look ? scene.looks?.find((l) => l.id === look) : undefined,
      },
    ).filter((s) => s.kind === "reels" && s.stored && !s.extra);
    syms.forEach((sym, i) => {
      const sprite = symSprites[i];
      if (sprite) pictures.set(`symbol:${sym.id}`, sprite.imageId);
    });
  }
  return pictures;
}

/** Resolves the variantId currently shown for every element and stored symbol via @slotbench/scene. */
export function scenePictures(
  scene: BuiltScene,
  layout: "landscape" | "portrait" = "landscape",
  look?: string,
): Map<string, string> {
  if (
    !scene.layouts[layout] ||
    (look !== undefined && !scene.looks?.some((l) => l.id === look))
  ) {
    return new Map();
  }
  return picturesFromDrawn(
    scene,
    drawScene(visibleSceneForLayout(scene, layout), 0, {
      layout,
      look,
      lighting: false,
    }),
    look,
  );
}
