// The clips of the tall picture of an open reel, drawn for each reel on its own time with
// what the motion library exports. The scene's own player leaves their elements alone.
import { createRigDrawing } from "@slotbench/motion/pixi";
import {
  tallClip,
  type ClipFact,
} from "mechanaria-engine-core/systems/frontend/stage";
import type { Matrix, Texture } from "pixi.js";
import { momentAt, type MotionDocument, type Rig } from "../../motion/index.ts";

import type { TallClips } from "./drawn-part.ts";

/** How the element's rig of one variant lies in the element, and its tint. */
export interface TallView {
  /** The variant that the current layout and look show. */
  readonly variant: string | undefined;
  readonly tintOf: (variant: string) => string;
}

const openingName = /^opens(-\d+)?$/;

export function createTallClips({
  motion,
  facts,
  elementId,
  textures,
  view,
  matrixOf,
}: {
  readonly motion: MotionDocument;
  readonly facts: readonly ClipFact[];
  readonly elementId: string;
  readonly textures: ReadonlyMap<string, Texture>;
  readonly view: () => TallView;
  readonly matrixOf: (rig: Rig) => Matrix;
}): TallClips | undefined {
  const rigs = motion.rigs.filter(
    (rig) =>
      rig.target.kind === "element" &&
      rig.target.id === elementId &&
      rig.parts.every(({ pictureId, pictures }) =>
        [pictureId, ...Object.values(pictures ?? {}).map((p) => p.pictureId)]
          .map((id) => textures.get(id))
          .every((texture) => texture !== undefined),
      ),
  );
  const clips = new Map(
    motion.clips.flatMap((clip) =>
      clip.kind === "movement" &&
      clip.target.kind === "element" &&
      clip.target.id === elementId &&
      openingName.test(clip.name)
        ? [[clip.name, clip] as const]
        : [],
    ),
  );
  if (rigs.length === 0 || clips.size === 0) return undefined;
  return {
    find: (row) => tallClip(facts, elementId, row),
    attach(into) {
      // One for each variant, made while the game loads.
      const drawings = rigs.map((rig) => {
        const drawing = createRigDrawing(into, textures, rig, [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ]);
        drawing.draw(undefined);
        return { rig, drawing };
      });
      const hide = () => {
        for (const { drawing } of drawings) drawing.draw(undefined);
      };
      return {
        draw(name, time) {
          const { variant, tintOf } = view();
          const clip = clips.get(name);
          const shown = drawings.find(({ rig }) => rig.variant.id === variant);
          hide();
          if (!clip || !shown) return undefined;
          const moment = momentAt(motion, clip, time, {
            pictures: new Map([[`element:${elementId}`, shown.rig.variant.id]]),
          });
          shown.drawing.draw(moment);
          return {
            matrix: matrixOf(shown.rig),
            tint: tintOf(shown.rig.variant.id),
          };
        },
        hide,
        destroy() {
          for (const { drawing } of drawings) drawing.destroy();
        },
      };
    },
  };
}
