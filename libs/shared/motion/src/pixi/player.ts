import {
  drawScene,
  type BuiltScene,
  type Matrix as SceneMatrix,
} from "@slotbench/scene";
import { Container, Matrix, type Texture } from "pixi.js";
import { clipEnd } from "../clip-end.js";
import type { Clip } from "../clip.js";
import type { MotionDocument } from "../document.js";
import {
  blendMs,
  clipIndex,
  compose,
  drawMovement,
  leafAt,
  movementStarts,
  rigKey,
  type MovementMoment,
  type MomentOptions,
} from "../moment.js";
import { sequenceEntries } from "../sequence-sample.js";
import { placeKey } from "../place-sample.js";
import { resolvePlace } from "../place-layout.js";
import type { PlacedAt, ReelPosition } from "../place.js";
import { targetKey } from "../rig-sample.js";
import type { Rig, RigTarget } from "../rig.js";
import { picturesFromDrawn, visibleSceneForLayout } from "../scene-pictures.js";
import { outlineDrawing } from "./outline.js";
import { frameDrawing, particleDrawing } from "./pictures.js";
import { createRigDrawing, type RigLayer } from "./rig-drawing.js";

/** The caller destroys the player before its containers and pictures. */
export type MotionScene = {
  layout: BuiltScene;
  pictures: ReadonlyMap<string, Texture>;
  draw?: {
    layout?: "landscape" | "portrait" | undefined;
    look?: string | undefined;
  };
  /** In a transformed group, give this slot the inverse of the group's rest
   * world transform so that its local coordinates are scene pixels. */
  front(elementId?: string): Container | undefined;
  /** Local coordinates are artwork output pixels. A half-size texture uses resolution 0.5. */
  artwork(place: PlacedAt): Container | undefined;
  /** For a symbol without a position, return the slot for its isolated rig. */
  rig(
    rig: Rig,
    position?: ReelPosition,
  ):
    | { parent: Container; rest: Container; layers: readonly RigLayer[] }
    | undefined;
};

export type PlayOptions = Pick<MomentOptions, "position" | "seed"> & {
  target?: RigTarget;
};

export type MotionPlayer = {
  play(name: string, start: number, options?: PlayOptions): number | undefined;
  draw(time: number): void;
  stop(id: number, time?: number): void;
  /** Release expired playings. Earlier times can no longer be sought. */
  forget(time: number): void;
  /** Keep playing clip IDs and refresh scene bindings and artwork. */
  update(motion: MotionDocument): void;
  destroy(): void;
};

type Visual =
  | { kind: "frames"; view: ReturnType<typeof frameDrawing> }
  | { kind: "particles"; view: NonNullable<ReturnType<typeof particleDrawing>> }
  | { kind: "outline"; view: ReturnType<typeof outlineDrawing> };
type Started = {
  clip: Clip;
  start: number;
  stop?: number;
  end: number;
  position?: ReelPosition;
  seed?: number;
  visuals: Map<string, Visual>;
};
type RigView = {
  rig: Rig;
  position: ReelPosition | undefined;
  place: string | undefined;
  drawing: ReturnType<typeof createRigDrawing>;
  rest: Container;
  renderable: boolean;
};
type Effect = NonNullable<ReturnType<typeof leafAt>>;

type Follower = {
  target: string;
  elementId: string;
  restLocal: SceneMatrix;
  toLocal: SceneMatrix;
  fromCaster: SceneMatrix;
};

function inv(m: SceneMatrix): SceneMatrix | undefined {
  const det = m.a * m.d - m.b * m.c;
  return det && Number.isFinite(det)
    ? {
        a: m.d / det,
        b: -m.b / det,
        c: -m.c / det,
        d: m.a / det,
        tx: (m.c * m.ty - m.d * m.tx) / det,
        ty: (m.b * m.tx - m.a * m.ty) / det,
      }
    : undefined;
}

function setupSceneState(
  layout: BuiltScene,
  layoutName: "landscape" | "portrait",
  look?: string,
) {
  const selected = layout.layouts[layoutName];
  if (
    !selected ||
    (look !== undefined && !layout.looks?.some((l) => l.id === look))
  ) {
    return { picturesByTarget: new Map<string, string>(), followers: [] };
  }
  const drawn = drawScene(visibleSceneForLayout(layout, layoutName), 0, {
    layout: layoutName,
    look,
    lighting: false,
  });
  const picturesByTarget = picturesFromDrawn(layout, drawn, look);
  const elements = layout.hierarchy.elements;
  const ownEffects = elements.filter(
    (e) => (e.kind === "shadow" || e.kind === "glow") && "variantId" in e,
  );
  if (!ownEffects.length) return { picturesByTarget, followers: [] };
  const byId = new Map(elements.map((e) => [e.id, e]));
  const parentOf = new Map<string, (typeof elements)[number]>();
  for (const e of elements) {
    if ("children" in e) {
      for (const childId of e.children) parentOf.set(childId, e);
    }
  }
  const spritesById = new Map(
    drawn.sprites
      .filter((s) => s.kind !== "reels" && s.kind !== "symbolShadow")
      .map((s) => [s.elementId, s]),
  );
  const rootWorld: SceneMatrix = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    tx: selected.safeArea.x,
    ty: selected.safeArea.y,
  };
  const followers: Follower[] = [];
  for (const el of ownEffects) {
    const parent = parentOf.get(el.id);
    const casterId =
      "castBy" in el && el.castBy !== undefined
        ? el.castBy
        : parent?.kind === "prop"
          ? parent.id
          : undefined;
    const caster = casterId ? byId.get(casterId) : undefined;
    const casterSpriteId =
      caster?.kind === "prop"
        ? caster.children.find((id) => byId.get(id)?.kind === "artwork")
        : casterId;
    const casterSprite = casterSpriteId
      ? spritesById.get(casterSpriteId)
      : undefined;
    const shadowSprite = spritesById.get(el.id);
    if (!casterId || !casterSprite || !shadowSprite) continue;
    const parentInv = inv(
      parent ? (drawn.nodes.get(parent.id)?.world ?? rootWorld) : rootWorld,
    );
    const casterInv = inv(casterSprite.transform);
    if (!parentInv || !casterInv) continue;
    followers.push({
      target: targetKey({ kind: "element", id: casterId }),
      elementId: el.id,
      restLocal: compose(parentInv, shadowSprite.transform),
      toLocal: compose(parentInv, casterSprite.transform),
      fromCaster: compose(casterInv, shadowSprite.transform),
    });
  }
  return { picturesByTarget, followers };
}

function checkTime(time: number) {
  if (!Number.isFinite(time)) throw new RangeError("Invalid motion time");
}

export function playMotion(
  scene: MotionScene,
  motion: MotionDocument,
): MotionPlayer {
  const plays = new Map<number, Started>();
  const rigs = new Map<string, RigView>();
  const boxes = new Map<string, ReturnType<typeof resolvePlace>>();
  const order = new WeakMap<Container, [number, number]>();
  const shown = new Set<Visual>();
  let nextId = 0;
  let lastTime: number | undefined;
  let destroyed = false;
  let clips = clipIndex(motion);
  let { picturesByTarget, followers } = setupSceneState(
    scene.layout,
    scene.draw?.layout ?? "landscape",
    scene.draw?.look,
  );

  function rigForTarget(target: RigTarget) {
    const key = targetKey(target);
    const variantId = picturesByTarget.get(key);
    if (variantId !== undefined) {
      return motion.rigs.find(
        (rig) => targetKey(rig.target) === key && rig.variant.id === variantId,
      );
    }
    if (
      target.kind === "symbol" &&
      !scene.layout.symbols?.some((s) => s.id === target.id)
    ) {
      return motion.rigs.find((rig) => targetKey(rig.target) === key);
    }
    return undefined;
  }

  function bind(rig: Rig, position?: ReelPosition) {
    const target = targetKey(rig.target);
    const key = rigKey(rig.target, position);
    const cached = rigs.get(key);
    if (cached) return cached;
    const binding = scene.rig(rig, position);
    if (!binding?.layers.length) return;
    const place =
      rig.target.kind === "element"
        ? target
        : position && placeKey({ kind: "reel", ...position });
    const view = {
      rig,
      position,
      place,
      drawing: createRigDrawing(
        binding.parent,
        scene.pictures,
        rig,
        binding.layers,
      ),
      rest: binding.rest,
      renderable: binding.rest.renderable,
    };
    rigs.set(key, view);
    return view;
  }

  function bindElements() {
    for (const rig of motion.rigs) {
      if (rig.target.kind !== "element") continue;
      if (picturesByTarget.get(targetKey(rig.target)) !== rig.variant.id)
        continue;
      const view = bind(rig);
      if (view) showRig(view, drawMovement(rig, [], 0));
    }
  }

  function showRig(view: RigView, moment: MovementMoment | undefined) {
    view.rest.renderable = !moment && view.renderable;
    view.drawing.draw(moment);
  }

  function release(play: Started) {
    for (const visual of play.visuals.values()) {
      shown.delete(visual);
      visual.view.destroy();
    }
    play.visuals.clear();
  }

  function clear() {
    for (const play of plays.values()) release(play);
    for (const view of rigs.values()) {
      showRig(view, undefined);
      view.drawing.destroy();
    }
    for (const follower of followers) {
      const { a, b, c, d, tx, ty } = follower.restLocal;
      scene
        .artwork({ kind: "element", id: follower.elementId })
        ?.setFromMatrix(new Matrix(a, b, c, d, tx, ty));
    }
    rigs.clear();
    boxes.clear();
  }

  function draw(time: number) {
    if (destroyed) return;
    checkTime(time);
    lastTime = time;

    const starts = movementStarts(
      clips,
      [...plays.values()].filter(
        ({ start, end }) => start <= time && end + blendMs > time,
      ),
    );
    for (const { clip, start, end, position } of starts) {
      if (clip.target.kind === "symbol" && start <= time && time < end) {
        const rig = rigForTarget(clip.target);
        if (rig) bind(rig, position);
      }
    }
    const animated = new Map<string, Container>();
    const momentsByTarget = new Map<string, MovementMoment>();
    for (const view of rigs.values()) {
      const { rig, position, place, drawing } = view;
      const moment = drawMovement(rig, starts, time, position);
      showRig(view, moment);
      if (moment && rig.target.kind === "element") {
        momentsByTarget.set(targetKey(rig.target), moment);
      }
      if (moment && place && drawing.artwork)
        animated.set(place, drawing.artwork);
    }
    for (const follower of followers) {
      const container = scene.artwork({
        kind: "element",
        id: follower.elementId,
      });
      if (!container) continue;
      const moment = momentsByTarget.get(follower.target);
      const { a, b, c, d, tx, ty } = moment
        ? compose(compose(follower.toLocal, moment.whole), follower.fromCaster)
        : follower.restLocal;
      container.setFromMatrix(new Matrix(a, b, c, d, tx, ty));
    }
    for (const visual of shown) {
      if (visual.kind === "outline") visual.view.hide();
      else visual.view.view.visible = false;
    }
    shown.clear();

    const effects: {
      play: Started;
      key: string;
      moment: Effect;
      order: [number, number];
    }[] = [];
    for (const [id, play] of plays) {
      const { clip, start, position, end } = play;
      if (clip.kind === "movement" || start > time || time >= end) continue;
      if (clip.kind === "sequence") {
        const blocks = sequenceEntries(clips, clip, start, position) ?? [];
        for (const block of blocks) {
          if (
            block.clip.kind === "movement" ||
            time < block.start ||
            time >= block.end
          )
            continue;
          const moment = leafAt(
            block.clip,
            time - block.start,
            block.place,
            play,
          );
          if (moment)
            effects.push({
              play,
              key: block.id,
              moment,
              order: [block.start, id],
            });
        }
      } else {
        const moment = leafAt(clip, time - start, clip.place, play);
        if (moment) effects.push({ play, key: "", moment, order: [start, id] });
      }
    }
    const compare = (a: [number, number], b: [number, number]) =>
      a[0] - b[0] || a[1] - b[1];
    for (const entry of effects.sort((a, b) => compare(a.order, b.order))) {
      const { play, key, moment, order: at } = entry;
      const place = placeKey(moment.place);
      let resolved = boxes.get(place);
      if (!resolved) {
        resolved = resolvePlace(
          scene.layout,
          moment.place,
          undefined,
          scene.draw?.layout,
        );
        boxes.set(place, resolved);
      }
      if (resolved.kind !== "placed") continue;
      const { box, elementId } = resolved;
      let visual = play.visuals.get(key);
      if (moment.kind === "frames") {
        if (visual?.kind !== "frames") {
          const texture = scene.pictures.get(moment.sheet);
          if (!texture) continue;
          visual = { kind: "frames", view: frameDrawing(texture, moment) };
        }
        visual.view.draw(moment.frame, box);
      } else if (moment.recipe.kind === "particles") {
        if (visual?.kind !== "particles") {
          const view = particleDrawing(moment.recipe.sprite, scene.pictures);
          if (!view) continue;
          visual = { kind: "particles", view };
        }
        visual.view.draw(moment.recipe.particles, box);
      } else {
        const rigArt = animated.get(place);
        const artwork = rigArt ?? scene.artwork(moment.place);
        if (!artwork) continue;
        if (visual?.kind !== "outline")
          visual = { kind: "outline", view: outlineDrawing() };
        visual.view.draw(
          artwork,
          moment.recipe,
          rigArt?.children[0] ?? artwork,
        );
      }
      play.visuals.set(key, visual);
      shown.add(visual);
      if (visual.kind !== "outline") {
        const { view } = visual.view;
        if (!view.parent) {
          const front = scene.front(elementId);
          if (!front) continue;
          const index = front.children.findIndex((child) => {
            const other = order.get(child);
            return other !== undefined && compare(at, other) < 0;
          });
          order.set(view, at);
          front.addChildAt(view, index < 0 ? front.children.length : index);
        }
        view.visible = true;
      }
    }
  }

  bindElements();
  return {
    play(name, start, options = {}) {
      if (destroyed) return;
      checkTime(start);
      const seed = options.seed ?? 0;
      if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
        throw new RangeError("Invalid motion seed");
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
      const play: Started = {
        clip,
        start,
        end: start + clipEnd(clip),
        visuals: new Map(),
      };
      if (options.seed !== undefined) play.seed = seed;
      if (options.position) play.position = { ...options.position };
      plays.set(id, play);
      return id;
    },
    draw,
    stop(id, time) {
      const play = plays.get(id);
      if (!play) return;
      if (time === undefined) {
        release(play);
        plays.delete(id);
      } else {
        checkTime(time);
        play.stop = Math.min(play.stop ?? Infinity, time);
        play.end = Math.min(play.end, time);
      }
      if (lastTime !== undefined) draw(lastTime);
    },
    forget(time) {
      checkTime(time);
      for (const [id, play] of plays) {
        const blend =
          play.clip.kind === "movement" || play.clip.kind === "sequence"
            ? blendMs
            : 0;
        if (play.end + blend > time) continue;
        release(play);
        plays.delete(id);
      }
    },
    update(next) {
      if (destroyed) return;
      clear();
      motion = next;
      clips = clipIndex(next);
      ({ picturesByTarget, followers } = setupSceneState(
        scene.layout,
        scene.draw?.layout ?? "landscape",
        scene.draw?.look,
      ));
      bindElements();
      for (const [id, play] of plays) {
        const clip = clips.get(play.clip.id);
        if (clip) {
          play.clip = clip;
          play.end = Math.min(
            play.stop ?? Infinity,
            play.start + clipEnd(clip),
          );
        } else plays.delete(id);
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clear();
      plays.clear();
    },
  };
}
