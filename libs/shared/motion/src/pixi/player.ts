import type { BuiltScene } from "@slotbench/scene";
import { Container, Matrix, Sprite, type Texture } from "pixi.js";
import { clipEnd } from "../clip-end.js";
import type { Clip } from "../clip.js";
import { clipSubject } from "../clip-subject.js";
import type { MotionDocument } from "../document.js";
import {
  checkBlend,
  checkStrength,
  chooseRig,
  clipIndex,
  drawMovement,
  leafAt,
  movementStarts,
  planSubject,
  rigKey,
  subjectBoneIds,
  type MovementMoment,
  type MovementStart,
  type MomentOptions,
} from "../moment.js";
import { sequenceEntries } from "../sequence-sample.js";
import { placeKey } from "../place-sample.js";
import { resolvePlace } from "../place-layout.js";
import type { PlacedAt, ReelPosition } from "../place.js";
import { targetKey } from "../rig-sample.js";
import type { Rig, RigTarget } from "../rig.js";
import {
  buildGlowTexture,
  fitRigTransform,
  glowDrawing,
  glowKey,
  type GlowEntry,
} from "./glow.js";
import { outlineDrawing } from "./outline.js";
import { frameDrawing, particleDrawing } from "./pictures.js";
import {
  checkRigPictures,
  createRigDrawing,
  rigPictureIds,
  type RigLayer,
} from "./rig-drawing.js";

/** The caller destroys the player before its containers and pictures. */
export type MotionScene = {
  layout: BuiltScene;
  pictures: ReadonlyMap<string, Texture>;
  /** Optional map from subject key to the shown variant id (from `scenePictures(...)`).
   * Without it, a subject with one rig plays it and one with several rests.
   * Slice 12 will pass kept prop variants here so a kept prop shows its earlier picture. */
  shownPictures?: ReadonlyMap<string, string> | undefined;
  /** Active layout and look for placing effects and frame sheets. */
  view?:
    | {
        layout?: "landscape" | "portrait" | undefined;
        look?: string | undefined;
      }
    | undefined;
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

export type PlayOptions = Pick<
  MomentOptions,
  "position" | "seed" | "blend" | "strength"
> & {
  target?: RigTarget;
};

export type MotionPlayer = {
  play(name: string, start: number, options?: PlayOptions): number | undefined;
  draw(time: number): void;
  stop(id: number, time?: number, redraw?: boolean): number | undefined;
  /** Drop ended movements and easing for one subject up to `time`, leaving active plays untouched.
   * Pass `redraw = false` when batching cuts to defer drawing until the final cut.
   * Returns the latest remaining ease-out time in the player after `time`, or undefined. */
  cut(
    target: RigTarget,
    time: number,
    position?: ReelPosition,
    redraw?: boolean,
  ): number | undefined;
  /** Release every playing and retained history. */
  clear(): void;
  /** Release expired playings. Earlier times can no longer be sought. */
  forget(time: number): void;
  /** Keep playing clip IDs and refresh scene bindings and artwork. */
  update(motion: MotionDocument): void;
  /** Prebuilt soft glow textures currently held by this player. */
  glowTextures(): readonly Texture[];
  destroy(): void;
};

type Visual =
  | { kind: "frames"; view: ReturnType<typeof frameDrawing> }
  | { kind: "particles"; view: NonNullable<ReturnType<typeof particleDrawing>> }
  | { kind: "outline"; view: ReturnType<typeof outlineDrawing> }
  | { kind: "glow"; view: ReturnType<typeof glowDrawing> };
type Started = {
  clip: Clip;
  start: number;
  stop?: number;
  end: number;
  position?: ReelPosition;
  seed?: number;
  blend?: number;
  strength?: number;
  visuals: Map<string, Visual>;
};
type Follower = {
  container: Container;
  rigParent: Container;
  layerMatrix: Matrix;
  originalLocal: Matrix;
  origPos: { x: number; y: number };
  origScale: { x: number; y: number };
  origRotation: number;
  origSkew: { x: number; y: number };
  active: boolean;
};
type RigView = {
  rig: Rig;
  position: ReelPosition | undefined;
  place: string | undefined;
  parent: Container;
  layers: string;
  artTransform: Matrix;
  pictures: readonly [string, Texture | undefined][];
  drawing: ReturnType<typeof createRigDrawing>;
  rest: Container;
  renderable: boolean;
  subjectBones: ReadonlySet<string>;
  followers: Follower[];
};
type Effect = NonNullable<ReturnType<typeof leafAt>>;

function commonAncestor(a: Container, b: Container): Container | null {
  const ancestors = new Set<Container>();
  for (let cur: Container | null = a; cur; cur = cur.parent) {
    ancestors.add(cur);
  }
  for (let cur: Container | null = b; cur; cur = cur.parent) {
    if (ancestors.has(cur)) return cur;
  }
  return null;
}

function matrixToAncestor(
  node: Container | null,
  ancestor: Container | null,
): Matrix {
  const chain: Container[] = [];
  for (
    let cur: Container | null = node;
    cur && cur !== ancestor;
    cur = cur.parent
  ) {
    chain.push(cur);
  }
  const m = new Matrix();
  for (let i = chain.length - 1; i >= 0; i--) {
    chain[i]!.updateLocalTransform();
    m.append(chain[i]!.localTransform);
  }
  return m;
}

function checkTime(time: number) {
  if (!Number.isFinite(time)) throw new RangeError("Invalid motion time");
}

export function playMotion(
  scene: MotionScene,
  motion: MotionDocument,
): MotionPlayer {
  const plays = new Map<number, Started>();
  const cuts = new Map<string, number>();
  const rigs = new Map<string, RigView>();
  const boxes = new Map<string, ReturnType<typeof resolvePlace>>();
  const glows = new Map<string, GlowEntry>();
  const order = new WeakMap<Container, [number, number]>();
  const shown = new Set<Visual>();
  let nextId = 0;
  let lastTime: number | undefined;
  let recheck = false;
  let destroyed = false;
  let clips = clipIndex(motion);

  function findSprite(container: Container | undefined): Sprite | undefined {
    if (!container) return undefined;
    if (container instanceof Sprite) return container;
    return container.children.find(
      (child): child is Sprite =>
        child instanceof Sprite && child.blendMode !== "add",
    );
  }

  function getOrBuildGlow(
    source: Texture,
    radius: number,
  ): GlowEntry | undefined {
    const key = glowKey(source, radius);
    let entry = glows.get(key);
    if (!entry) {
      entry = buildGlowTexture(source, radius);
      if (entry) glows.set(key, entry);
    }
    return entry;
  }

  function prewarmGlows(doc: MotionDocument) {
    const needed = new Set<string>();
    const add = (tex: Texture | undefined, radius: number) => {
      if (!tex) return;
      needed.add(glowKey(tex, radius));
      getOrBuildGlow(tex, radius);
    };
    const { hierarchy, looks, symbols } = scene.layout;
    for (const clip of doc.clips) {
      const items =
        clip.kind === "sequence"
          ? clip.blocks.flatMap((b) => {
              const c = clips.get(b.clipId);
              return c?.kind === "effect" && c.recipe.kind === "glow"
                ? [{ place: b.place ?? c.place, radius: c.recipe.radius }]
                : [];
            })
          : clip.kind === "effect" && clip.recipe.kind === "glow"
            ? [{ place: clip.place, radius: clip.recipe.radius }]
            : [];
      for (const { place, radius } of items) {
        if (place.kind !== "game")
          add(findSprite(scene.artwork(place))?.texture, radius);
        const ids: (string | undefined)[] = [];
        if (place.kind === "element") {
          const el = hierarchy.elements.find((e) => e.id === place.id);
          if (el && "variantId" in el) ids.push(el.variantId);
          for (const l of looks ?? [])
            ids.push(l.pictures?.[place.id], l.portraitPictures?.[place.id]);
        } else {
          for (const s of symbols ?? []) ids.push(s.variantId);
          for (const l of looks ?? [])
            for (const s of l.symbols ?? []) ids.push(s.variantId);
        }
        for (const id of ids) if (id) add(scene.pictures.get(id), radius);
      }
    }
    for (const [key, entry] of glows) {
      if (!needed.has(key)) {
        entry.texture.destroy(true);
        glows.delete(key);
      }
    }
  }

  function rigForTarget(target: RigTarget) {
    return chooseRig(motion.rigs, target, scene.shownPictures);
  }

  function collectFollowers(
    rig: Rig,
    rigParent: Container,
    layers: readonly RigLayer[],
  ): Follower[] {
    if (rig.target.kind !== "element") return [];
    const elements = scene.layout.hierarchy.elements;
    const propOf = new Map<string, string>();
    for (const e of elements) {
      if (e.kind === "prop") {
        for (const childId of e.children) propOf.set(childId, e.id);
      }
    }
    const artLayer = layers.find((l) => l.kind === "artwork") ?? layers[0];
    if (!artLayer) return [];
    const { a, b, c, d, tx, ty } = artLayer.transform;
    const layerMatrix = new Matrix(a, b, c, d, tx, ty);
    const result: Follower[] = [];
    for (const el of elements) {
      if (
        (el.kind !== "shadow" && el.kind !== "glow") ||
        !("variantId" in el)
      ) {
        continue;
      }
      const casterId =
        "castBy" in el && el.castBy !== undefined
          ? el.castBy
          : propOf.get(el.id);
      if (casterId !== rig.target.id) continue;
      const container = scene.artwork({ kind: "element", id: el.id });
      if (!container) continue;
      container.updateLocalTransform();
      result.push({
        container,
        rigParent,
        layerMatrix,
        originalLocal: container.localTransform.clone(),
        origPos: { x: container.position.x, y: container.position.y },
        origScale: { x: container.scale.x, y: container.scale.y },
        origRotation: container.rotation,
        origSkew: { x: container.skew.x, y: container.skew.y },
        active: false,
      });
    }
    return result;
  }

  function bind(rig: Rig, position?: ReelPosition) {
    const key = rigKey(rig.target, position);
    const cached = rigs.get(key);
    const alive = cached && !cached.parent.destroyed && !cached.rest.destroyed;
    if (alive && !recheck) return cached;
    const binding = scene.rig(rig, position);
    if (cached) {
      if (
        alive &&
        binding?.parent === cached.parent &&
        binding.rest === cached.rest
      )
        return cached;
      unbind(key, cached);
    }
    if (!binding?.layers.length) return;
    const place =
      rig.target.kind === "element"
        ? targetKey(rig.target)
        : position && placeKey({ kind: "reel", ...position });
    const artLayer = binding.layers.find((l) => l.kind === "artwork");
    const artTransform = artLayer
      ? new Matrix(
          artLayer.transform.a,
          artLayer.transform.b,
          artLayer.transform.c,
          artLayer.transform.d,
          artLayer.transform.tx,
          artLayer.transform.ty,
        )
      : new Matrix();
    const view: RigView = {
      rig,
      position,
      place,
      parent: binding.parent,
      layers: JSON.stringify(binding.layers),
      artTransform,
      pictures: [...rigPictureIds(rig)].map((id) => [
        id,
        scene.pictures.get(id),
      ]),
      drawing: createRigDrawing(
        binding.parent,
        scene.pictures,
        rig,
        binding.layers,
      ),
      rest: binding.rest,
      renderable: binding.rest.renderable,
      subjectBones: subjectBoneIds(motion, rig.target),
      followers: collectFollowers(rig, binding.parent, binding.layers),
    };
    rigs.set(key, view);
    return view;
  }

  function unbind(key: string, view: RigView) {
    showRig(view, undefined);
    view.drawing.destroy();
    rigs.delete(key);
  }

  function checkAll(doc: MotionDocument) {
    for (const rig of doc.rigs) checkRigPictures(scene.pictures, rig);
  }

  function bindElements() {
    const done = new Set<string>();
    for (const rig of motion.rigs) {
      if (rig.target.kind !== "element") continue;
      const rKey = rigKey(rig.target);
      if (done.has(rKey)) continue;
      done.add(rKey);
      const chosen = rigForTarget(rig.target);
      if (!chosen) continue;
      let view = rigs.get(rKey);
      if (!view) {
        view = bind(chosen);
        if (!view) continue;
        showRig(view, drawMovement(chosen, [], 0));
      }
      for (const [k, other] of rigs) {
        if (k === rKey) break;
        if (other.parent === view.parent && !done.has(k)) unbind(k, other);
      }
    }
  }

  function isIdentity({ a, b, c, d, tx, ty }: MovementMoment["whole"]) {
    return a === 1 && b === 0 && c === 0 && d === 1 && tx === 0 && ty === 0;
  }

  function restoreFollower(follower: Follower) {
    const { container, origPos, origScale, origSkew } = follower;
    container.position.set(origPos.x, origPos.y);
    container.scale.set(origScale.x, origScale.y);
    container.rotation = follower.origRotation;
    container.skew.set(origSkew.x, origSkew.y);
    follower.active = false;
  }

  function invertible(m: Matrix) {
    const det = m.a * m.d - m.b * m.c;
    const norm = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
    return Number.isFinite(det) && Math.abs(det) > 1e-12 * norm;
  }

  function showRig(view: RigView, moment: MovementMoment | undefined) {
    view.rest.renderable = !moment && view.renderable;
    view.drawing.draw(moment);
    const moveWhole = moment !== undefined && !isIdentity(moment.whole);
    for (const follower of view.followers) {
      if (moveWhole) {
        const { a, b, c, d, tx, ty } = moment.whole;
        const whole = new Matrix(a, b, c, d, tx, ty);
        const anc = follower.container.parent
          ? commonAncestor(follower.rigParent, follower.container.parent)
          : null;
        const cMat = matrixToAncestor(follower.rigParent, anc).append(
          follower.layerMatrix,
        );
        const pMat = matrixToAncestor(follower.container.parent, anc);
        if (!invertible(cMat) || !invertible(pMat)) {
          if (follower.active) restoreFollower(follower);
          continue;
        }
        const next = pMat
          .clone()
          .invert()
          .append(cMat)
          .append(whole)
          .append(cMat.clone().invert())
          .append(pMat)
          .append(follower.originalLocal);
        follower.container.setFromMatrix(next);
        follower.container.updateLocalTransform();
        follower.container.position.x +=
          next.tx - follower.container.localTransform.tx;
        follower.container.position.y +=
          next.ty - follower.container.localTransform.ty;
        follower.active = true;
      } else if (follower.active) {
        restoreFollower(follower);
      }
    }
  }

  function release(play: Started) {
    for (const visual of play.visuals.values()) {
      shown.delete(visual);
      visual.view.destroy();
    }
    play.visuals.clear();
  }

  function releasePlays() {
    for (const play of plays.values()) release(play);
  }

  function reset() {
    releasePlays();
    for (const [key, view] of rigs) unbind(key, view);
    boxes.clear();
  }

  function subjectMovements(maxStart = Infinity, all = false) {
    const bySubject = new Map<string, MovementStart[]>();
    for (const [id, play] of plays) {
      if (play.start > maxStart) continue;
      for (const m of movementStarts(clips, [play])) {
        const key = rigKey(m.clip.target, m.position);
        if (!all && m.end <= (cuts.get(key) ?? -Infinity)) continue;
        m.id = id;
        const list = bySubject.get(key);
        if (list) list.push(m);
        else bySubject.set(key, [m]);
      }
    }
    return bySubject;
  }

  function easeAfter(time: number, playId?: number) {
    let until: number | undefined;
    for (const list of subjectMovements().values()) {
      if (playId !== undefined && !list.some((m) => m.id === playId)) continue;
      for (const m of planSubject(list, time)[0]) {
        if (m.rest && m.end > (until ?? time)) until = m.end;
      }
    }
    return until;
  }

  function draw(time: number) {
    if (destroyed) return;
    checkTime(time);
    lastTime = time;

    const bySubject = subjectMovements(time);
    for (const list of bySubject.values()) {
      const { clip, position } = list[0]!;
      if (clip.target.kind === "symbol" && planSubject(list, time)[1]) {
        const rig = rigForTarget(clip.target);
        if (rig) bind(rig, position);
      }
    }
    recheck = false;
    const animated = new Map<
      string,
      { view: RigView; moment: MovementMoment }
    >();
    for (const [key, view] of rigs) {
      const { rig, position, place, subjectBones } = view;
      const moment = drawMovement(
        rig,
        bySubject.get(key) ?? [],
        time,
        position,
        subjectBones,
      );
      showRig(view, moment);
      if (moment && place) animated.set(place, { view, moment });
    }
    for (const visual of shown) {
      if (visual.kind === "outline" || visual.kind === "glow")
        visual.view.hide();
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
    const tmpMat = new Matrix();
    for (const entry of effects.sort((a, b) => compare(a.order, b.order))) {
      const { play, key, moment, order: at } = entry;
      const place = placeKey(moment.place);
      let resolved = boxes.get(place);
      if (!resolved) {
        resolved = resolvePlace(
          scene.layout,
          moment.place,
          undefined,
          scene.view?.layout,
          scene.view?.look,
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
      } else if (moment.recipe.kind === "glow") {
        const rigEntry = animated.get(place);
        const rigArt = rigEntry?.view.drawing.artwork;
        const restSprite = findSprite(scene.artwork(moment.place));
        const tex = rigArt
          ? (restSprite?.texture ??
            scene.pictures.get(rigEntry.view.rig.parts[0]?.pictureId ?? ""))
          : restSprite?.texture;
        const glowEntry = tex && getOrBuildGlow(tex, moment.recipe.radius);
        const before = rigArt ?? restSprite;
        if (!glowEntry || !before?.parent || !tex) continue;
        if (visual?.kind !== "glow")
          visual = { kind: "glow", view: glowDrawing() };
        let base: Matrix;
        let cx: number;
        let cy: number;
        if (rigArt) {
          base = fitRigTransform(
            rigEntry.view.rig,
            rigEntry.moment,
            tmpMat,
          ).prepend(rigEntry.view.artTransform);
          cx = tex.frame.width / 2;
          cy = tex.frame.height / 2;
        } else if (restSprite) {
          restSprite.updateLocalTransform();
          base = restSprite.localTransform;
          cx = (0.5 - restSprite.anchor.x) * tex.frame.width;
          cy = (0.5 - restSprite.anchor.y) * tex.frame.height;
        } else {
          continue;
        }
        visual.view.draw(
          glowEntry,
          moment.recipe.color,
          moment.recipe.opacity,
          before.parent,
          before,
          base,
          cx,
          cy,
        );
      } else {
        const rigArt = animated.get(place)?.view.drawing.artwork;
        const artwork = rigArt ?? scene.artwork(moment.place);
        if (!artwork) continue;
        if (visual?.kind !== "outline")
          visual = { kind: "outline", view: outlineDrawing() };
        visual.view.draw(artwork, moment.recipe);
      }
      play.visuals.set(key, visual);
      shown.add(visual);
      if (visual.kind !== "outline" && visual.kind !== "glow") {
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

  checkAll(motion);
  bindElements();
  prewarmGlows(motion);
  return {
    play(name, start, options = {}) {
      if (destroyed) return;
      checkTime(start);
      const seed = options.seed ?? 0;
      if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
        throw new RangeError("Invalid motion seed");
      const blend = checkBlend(options.blend);
      const strength = checkStrength(options.strength);
      const target = options.target && targetKey(options.target);
      const [clip, duplicate] = motion.clips.filter((clip) => {
        const subject = clipSubject(clip);
        return (
          clip.name === name &&
          (subject.kind === "scene" ? !target : targetKey(subject) === target)
        );
      });
      if (!clip || duplicate) return;
      const id = ++nextId;
      const play: Started = {
        clip,
        start,
        end: start + clipEnd(clip),
        visuals: new Map(),
      };
      if (options.seed !== undefined) play.seed = seed;
      if (options.blend !== undefined) play.blend = blend;
      if (options.strength !== undefined) play.strength = strength;
      if (options.position) play.position = { ...options.position };
      recheck = true;
      plays.set(id, play);
      return id;
    },
    draw,
    stop(id, time, redraw = true) {
      const play = plays.get(id);
      if (!play) return;
      let easeUntil: number | undefined;
      if (time === undefined) {
        release(play);
        plays.delete(id);
      } else {
        checkTime(time);
        play.stop = Math.min(play.stop ?? Infinity, time);
        play.end = Math.min(play.end, time);
        easeUntil = easeAfter(play.stop, id);
      }
      if (redraw && lastTime !== undefined) draw(lastTime);
      return easeUntil;
    },
    cut(target, time, position, redraw = true) {
      if (destroyed) return;
      checkTime(time);
      const key = rigKey(target, position);
      cuts.set(key, Math.max(cuts.get(key) ?? -Infinity, time));
      if (!redraw) return;
      if (lastTime !== undefined) draw(lastTime);
      return easeAfter(time);
    },
    clear() {
      releasePlays();
      plays.clear();
      cuts.clear();
      if (lastTime !== undefined) draw(lastTime);
    },
    forget(time) {
      checkTime(time);
      const live = new Set<number>();
      for (const [key, list] of subjectMovements()) {
        const cut = planSubject(list, time, true)[2];
        if (cut > (cuts.get(key) ?? -Infinity)) cuts.set(key, cut);
        for (const m of list) if (m.end > cut) live.add(m.id!);
      }
      for (const [id, play] of plays) {
        if (live.has(id) || (play.clip.kind !== "movement" && play.end > time))
          continue;
        release(play);
        plays.delete(id);
      }
      const used = subjectMovements(Infinity, true);
      for (const key of cuts.keys()) if (!used.has(key)) cuts.delete(key);
    },
    update(next) {
      if (destroyed) return;
      checkAll(next);
      releasePlays();
      motion = next;
      clips = clipIndex(next);
      boxes.clear();
      for (const [key, view] of rigs) {
        const chosen =
          view.rig.target.kind === "element"
            ? rigForTarget(view.rig.target)
            : undefined;
        const binding = chosen === view.rig ? scene.rig(chosen) : undefined;
        if (
          binding &&
          binding.parent === view.parent &&
          binding.rest === view.rest &&
          JSON.stringify(binding.layers) === view.layers &&
          view.pictures.every(([id, tex]) => scene.pictures.get(id) === tex)
        ) {
          for (const follower of view.followers) {
            if (follower.active) restoreFollower(follower);
          }
          view.followers = collectFollowers(
            view.rig,
            binding.parent,
            binding.layers,
          );
          view.subjectBones = subjectBoneIds(motion, view.rig.target);
          continue;
        }
        unbind(key, view);
      }
      bindElements();
      prewarmGlows(next);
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
    glowTextures() {
      return [...glows.values()].map((entry) => entry.texture);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      reset();
      for (const entry of glows.values()) entry.texture.destroy(true);
      glows.clear();
      plays.clear();
    },
  };
}
