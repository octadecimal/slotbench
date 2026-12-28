import type { Box } from "mechanaria-engine-core/systems/frontend/stage";

type Size = Pick<Box, "width" | "height">;

/** The scale and top left of the picture in canvas pixels. */
export function fitScene(window: Size, scene: Size, safeArea?: Box) {
  const across = window.width / scene.width;
  const down = window.height / scene.height;
  const scale = safeArea
    ? Math.min(
        Math.max(across, down),
        window.width / safeArea.width,
        window.height / safeArea.height,
      )
    : Math.min(across, down);

  const position = (
    screen: number,
    full: number,
    start: number,
    safe: number,
  ) => {
    const space = screen - full * scale;
    if (!safeArea || space >= 0) return space / 2;
    const centered = screen / 2 - (start + safe / 2) * scale;
    return Math.min(0, Math.max(space, centered));
  };
  return {
    scale,
    x: position(
      window.width,
      scene.width,
      safeArea?.x ?? 0,
      safeArea?.width ?? 0,
    ),
    y: position(
      window.height,
      scene.height,
      safeArea?.y ?? 0,
      safeArea?.height ?? 0,
    ),
  };
}
