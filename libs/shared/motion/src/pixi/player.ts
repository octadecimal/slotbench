import type { Container, Texture } from "pixi.js";
import type { Clip } from "../clip.js";
import type { MotionDocument } from "../document.js";
import {
  momentAt,
  type LeafMoment,
  type MomentOptions,
  type MovementMoment,
} from "../moment.js";
import { placedAt, placeKey } from "../place-sample.js";
import type { PlaceBox, PlacedAt, ReelPosition } from "../place.js";
import { targetKey } from "../rig-sample.js";
import type { Rig, RigTarget } from "../rig.js";
import { outlineDrawing } from "./outline.js";
import { frameDrawing, particleDrawing } from "./pictures.js";
import { createRigDrawing, type RigLayer } from "./rig-drawing.js";

/** Bind the player's output to the caller's existing scene and depth order. */
export type MotionScene = {
  pictures: ReadonlyMap<string, Texture>;
  /** Use resolvePlace with the current scene layout. front uses scene pixel coordinates. */
  place(
    place: PlacedAt,
  ): { box: PlaceBox; front: Container; artwork?: Container } | undefined;
  /** Return the fitted rig's layer slot, or undefined when the rig cannot be shown. */
  rig(
    rig: Rig,
    position?: ReelPosition,
  ):
    | {
        parent: Container;
        rest: Container;
        artwork?: Container;
        layers: readonly RigLayer[];
      }
    | undefined;
};

export type PlayOptions = Pick<MomentOptions, "position" | "seed"> & {
  /** Movement names are scoped to their rig. Omit the target for scene clips. */
  target?: RigTarget;
};

export type MotionPlayer = {
  /** Schedule a named clip at a caller-clock time in milliseconds. */
  play(name: string, start: number, options?: PlayOptions): number | undefined;
  /** Publish the scene at a caller-clock time in milliseconds. Seeking is allowed. */
  draw(time: number): void;
  /** Release one play and redraw the remaining clips at the last drawn time. */
  stop(id: number): void;
  /** Release the player and its draws. The caller retains the scene and its pictures. */
  destroy(): void;
};

type RigDrawing = {
  drawing: ReturnType<typeof createRigDrawing>;
  rest: Container;
  artwork: Container;
  renderable?: boolean;
};
type Visual =
  | { kind: "frames"; view: ReturnType<typeof frameDrawing> }
  | { kind: "particles"; view: NonNullable<ReturnType<typeof particleDrawing>> }
  | { kind: "outline"; view: ReturnType<typeof outlineDrawing> };
type Started = {
  clip: Clip;
  start: number;
  options: PlayOptions;
  visuals: Map<string, Visual>;
};
type SceneEffect = {
  playback: Started;
  key: string;
  place: PlacedAt;
  moment: Exclude<LeafMoment, MovementMoment>;
};

export function playMotion(
  scene: MotionScene,
  motion: MotionDocument,
): MotionPlayer {
  const plays = new Map<number, Started>();
  const rigs = new Map<string, RigDrawing>();
  let nextId = 0;
  let lastTime: number | undefined;
  let destroyed = false;

  function restRig({ drawing, rest, renderable }: RigDrawing) {
    drawing.draw(undefined);
    if (renderable !== undefined && !rest.destroyed)
      rest.renderable = renderable;
  }

  function draw(time: number) {
    if (destroyed) return;
    if (!Number.isFinite(time))
      throw new RangeError("Motion time must be finite");
    const active = [...plays.values()]
      .filter(({ start }) => start <= time)
      .sort((a, b) => a.start - b.start);
    const movements = new Map<
      string,
      { moment: MovementMoment; position?: ReelPosition }
    >();
    const effects: SceneEffect[] = [];
    for (const [index, playback] of active.entries()) {
      const { clip, start, options } = playback;
      const earlier = active
        .slice(0, index)
        .filter(
          ({ clip }) => clip.kind === "movement" || clip.kind === "sequence",
        )
        .slice(-3)
        .map((previous) => ({
          clip: previous.clip,
          start: previous.start - start,
          position: previous.options.position ?? null,
        }));
      const moment = momentAt(motion, clip, time - start, {
        ...options,
        earlier,
      });
      if (moment?.kind === "sequence") {
        for (const block of moment.blocks)
          collect(playback, block.id, block.moment, block.place);
      } else if (moment && moment.kind !== "refused") {
        const place =
          moment.kind !== "movement"
            ? moment.place
            : moment.target.kind === "element"
              ? ({ kind: "element", id: moment.target.id } as const)
              : placedAt({ kind: "game" }, options.position);
        collect(playback, "", moment, place);
      }
    }

    function collect(
      playback: Started,
      key: string,
      moment: LeafMoment,
      place: PlacedAt | undefined,
    ) {
      if (moment.kind !== "movement") {
        if (place) effects.push({ playback, key, place, moment });
        return;
      }
      const position = place?.kind === "reel" ? place : undefined;
      const keyForRig = JSON.stringify([
        targetKey(moment.target),
        position && placeKey(position),
      ]);
      movements.set(keyForRig, position ? { moment, position } : { moment });
    }

    lastTime = time;
    const artwork = new Map<Container, Container>();
    for (const [key, rig] of rigs) {
      if (!movements.has(key)) {
        restRig(rig);
        delete rig.renderable;
      }
    }
    for (const [key, { moment, position }] of movements) {
      let view = rigs.get(key);
      if (!view) {
        const rig = motion.rigs.find(
          ({ target }) => targetKey(target) === targetKey(moment.target),
        )!;
        const binding = scene.rig(rig, position);
        if (!binding?.layers.length) continue;
        view = {
          drawing: createRigDrawing(
            binding.parent,
            scene.pictures,
            rig,
            binding.layers,
          ),
          rest: binding.rest,
          artwork: binding.artwork ?? binding.rest,
        };
        rigs.set(key, view);
      }
      if (view.rest.destroyed) continue;
      view.renderable ??= view.rest.renderable;
      view.rest.renderable = false;
      view.drawing.draw(moment);
      if (view.drawing.artwork) artwork.set(view.artwork, view.drawing.artwork);
    }

    for (const { visuals } of plays.values()) {
      for (const visual of visuals.values()) {
        if (visual.kind === "outline") visual.view.hide();
        else if (!visual.view.view.destroyed) visual.view.view.visible = false;
      }
    }
    for (const { playback, key, place, moment } of effects) {
      const where = scene.place(place);
      if (!where || where.front.destroyed) continue;
      let visual = playback.visuals.get(key);
      if (moment.kind === "frames") {
        if (!visual) {
          const texture = scene.pictures.get(moment.sheet);
          if (!texture) continue;
          visual = { kind: "frames", view: frameDrawing(texture, moment) };
        }
        if (visual.kind !== "frames" || visual.view.view.destroyed) continue;
        visual.view.draw(moment.frame, where.box);
      } else if (moment.recipe.kind === "particles") {
        if (!visual) {
          const view = particleDrawing(moment.recipe.sprite, scene.pictures);
          if (!view) continue;
          visual = { kind: "particles", view };
        }
        if (visual.kind !== "particles" || visual.view.view.destroyed) continue;
        visual.view.draw(moment.recipe.particles, where.box);
      } else {
        const target =
          where.artwork && (artwork.get(where.artwork) ?? where.artwork);
        if (!target || target.destroyed) continue;
        visual ??= { kind: "outline", view: outlineDrawing() };
        if (visual.kind !== "outline") continue;
        visual.view.draw(target, moment.recipe);
      }
      playback.visuals.set(key, visual);
      if (visual.kind !== "outline") {
        const { view } = visual.view;
        view.visible = true;
        where.front.addChild(view);
      }
    }
  }

  function release(playback: Started) {
    for (const visual of playback.visuals.values()) visual.view.destroy();
  }

  return {
    play(name, start, options = {}) {
      if (destroyed) return;
      if (!Number.isFinite(start))
        throw new RangeError("Motion start must be finite");
      const target = options.target && targetKey(options.target);
      const [clip, duplicate] = motion.clips.filter(
        (clip) =>
          clip.name === name &&
          (clip.kind === "movement"
            ? targetKey(clip.target) === target
            : target === undefined),
      );
      if (!clip || duplicate) return;
      const id = ++nextId;
      const position = options.position && { ...options.position };
      plays.set(id, {
        clip,
        start,
        options: position ? { ...options, position } : { ...options },
        visuals: new Map(),
      });
      return id;
    },
    draw,
    stop(id) {
      const playback = plays.get(id);
      if (!playback) return;
      plays.delete(id);
      release(playback);
      if (lastTime !== undefined) draw(lastTime);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const playback of plays.values()) release(playback);
      plays.clear();
      for (const rig of rigs.values()) {
        restRig(rig);
        rig.drawing.destroy();
      }
      rigs.clear();
    },
  };
}
