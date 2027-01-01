// A symbol that sinks behind a waterline: it is drawn down to the line, and just above
// it ever fainter. That is the picture itself in parts, without a mask or a surface.
import { Matrix, Rectangle, Sprite, Texture } from "pixi.js";

const steps = 6;

export interface Submerged {
  /**
   * Draws the sprite no lower than `line`, fading over `soft` above it. The line rises
   * into place from below the picture: `ramp` goes from 0 to 1. `line` and `soft` are in
   * the coordinates of the sprite's parent. Call it after the sprite was placed.
   */
  cut(line: number, soft: number, ramp: number): void;
  /** Hides the parts. The sprite's own picture is for the caller to restore. */
  whole(): void;
  destroy(): void;
}

/** Makes the parts for `sprite`, once, directly behind it in its parent. */
export function createSubmerged(sprite: Sprite): Submerged {
  // Each has a frame of its own from the start: without one it would take its
  // source's whole size at every update.
  const part = () =>
    new Texture({
      frame: new Rectangle(0, 0, 1, 1),
      orig: new Rectangle(0, 0, 1, 1),
      dynamic: true,
      // It gets the symbol's source when it is cut, so it needs none of its own.
      source: Texture.EMPTY.source,
    });
  const top = part();
  const strips = Array.from({ length: steps }, () => {
    const texture = part();
    const strip = new Sprite({ texture, visible: false });
    return { texture, strip };
  });
  const parent = sprite.parent!;
  const at = parent.getChildIndex(sprite) + 1;
  for (const [i, { strip }] of strips.entries()) {
    parent.addChildAt(strip, at + i);
  }
  const placed = new Matrix();
  const moved = new Matrix();
  /** Shows the rows of the picture from `from` to `to`, counted from its top. */
  const slice = (
    texture: Texture,
    base: Texture,
    from: number,
    to: number,
  ): boolean => {
    if (to - from <= 0) return false;
    const { x, y, width } = base.frame;
    texture.source = base.source;
    texture.frame.x = x;
    texture.frame.y = y + from;
    texture.frame.width = width;
    texture.frame.height = to - from;
    texture.orig.width = width;
    texture.orig.height = to - from;
    texture.update();
    return true;
  };
  return {
    cut(line, soft, ramp) {
      const base = sprite.texture;
      sprite.updateLocalTransform();
      placed.copyFrom(sprite.localTransform);
      const height = base.frame.height;
      /** The row of the picture that lies at this height in the parent. */
      const row = (y: number) =>
        Math.min(height, Math.max(0, (y - placed.ty) / placed.d));
      // At no ramp all of it is above the soft edge, also what hangs out of its cell.
      const below = placed.ty + placed.d * height + soft;
      const now = below + (line - below) * ramp;
      const full = row(now - soft);
      // Nothing of it reaches the line.
      if (full >= height - 0.01) return;
      if (slice(top, base, 0, full)) sprite.texture = top;
      else sprite.visible = false;
      for (const [i, { texture, strip }] of strips.entries()) {
        const from = row(now - soft + (soft * i) / steps);
        const to = row(now - soft + (soft * (i + 1)) / steps);
        strip.visible = slice(texture, base, from, to);
        if (!strip.visible) continue;
        strip.texture = texture;
        strip.tint = sprite.tint;
        strip.alpha = sprite.alpha * (1 - (i + 1) / (steps + 1));
        strip.renderable = sprite.renderable;
        moved.copyFrom(placed);
        moved.tx += placed.c * from;
        moved.ty += placed.d * from;
        strip.setFromMatrix(moved);
      }
    },
    whole() {
      for (const { strip } of strips) strip.visible = false;
    },
    destroy() {
      for (const { strip, texture } of [...strips, { texture: top }]) {
        strip?.destroy();
        // The source belongs to the symbol's own picture.
        texture.destroy(false);
      }
    },
  };
}
