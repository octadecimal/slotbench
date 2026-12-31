import {
  check,
  createRunning,
  mustPass,
  quietly,
  referenceTargetSchema,
  type Data,
  type Json,
  type RunningSystem,
} from "../../../contract/index.ts";
import type { Clock } from "../../clock/index.ts";
import type {
  StageClipDeps,
  StageClipRunner,
  StageSymbolClipRequest,
} from "./clips/index.ts";
import {
  parseMoveToTarget,
  stage,
  type MoveToTarget,
  type Stage,
  type StageElement,
  type StagePart,
  type SymbolClipResult,
} from "./contract.ts";
import type { elementFinder } from "./find.ts";

export interface RestingElement extends StageElement {
  show(visible: boolean, byTrigger?: boolean): void;
  resetVisibility(): void;
  readonly parent?: RestingElement | undefined;
  sceneCenter?(pose?: { readonly x: number; readonly y: number }): {
    readonly x: number;
    readonly y: number;
  };
  cellCenter?(
    column: number,
    row: number,
  ): { readonly x: number; readonly y: number };
  poseForSceneCenter?(target: { readonly x: number; readonly y: number }): {
    readonly x: number;
    readonly y: number;
  };
}

export interface SymbolClipHost {
  playSymbolClip(request: StageSymbolClipRequest): Promise<SymbolClipResult>;
  stopSymbolClips(
    scene: string,
    target?:
      | { readonly column: number; readonly row: number }
      | { readonly columns: readonly number[] },
    clip?: string,
    cut?: boolean,
  ): void;
  cutSymbolEase?(
    scene: string,
    position: { readonly column: number; readonly row: number },
  ): void;
  endSymbolClip(request: {
    readonly scene: string;
    readonly clip: string;
    readonly symbol: string | null;
    readonly position: Json;
    readonly reason: "missing" | "refused";
    readonly problem: string;
  }): SymbolClipResult;
}

/** What differs between the real stage and its stand-in. */
export interface StageParts {
  readonly element: ReturnType<typeof elementFinder<RestingElement>>;
  readonly clock: Clock;
  /** The ids of every scene that can be brought on. */
  readonly scenes: readonly string[];
  /** The scenes that are on stage from the start, front first. */
  readonly onStage: readonly string[];
  /** Shows these scenes and no others, front first. */
  arrange(onStage: readonly string[]): void;
  readonly looks?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly initialLooks?: ReadonlyMap<string, string>;
  showLook?(scene: string, look: string | undefined, progress?: number): void;
  /** Optional clip runner factory, provided only when at least one scene has animations. */
  createClips?(deps: StageClipDeps): StageClipRunner;
  /** Connects symbol nodes and reel elements to the stage's single clip runner. */
  bindSymbolClips?(host: SymbolClipHost): void;
  /** Called when a grid cell's lifted state changes (true while any symbol clip plays there). */
  setSymbolLifted?(
    scene: string,
    position: { readonly column: number; readonly row: number },
    lifted: boolean,
  ): void;
  report?(failure: Error): void;
  readonly reducedMotion?: () => boolean;
  readonly findReels?: (scene: string) => RestingElement | undefined;
}

export interface StageRun extends RunningSystem<Stage> {
  /**
   * Hears which scenes are on stage, now and at each change, front first. The events of
   * the triggers do not do for this, because a snap keeps them from being announced.
   * Returns how to stop hearing.
   */
  readonly followScenes: (
    listener: (onStage: readonly string[]) => void,
  ) => () => void;
  /**
   * Latches the live `reducedMotion` reading for the duration of a round, or releases
   * it back to live reading once no round is running.
   */
  readonly holdReducedMotion: (hold: boolean) => void;
  /** Re-syncs running idle clips to the current effective reducedMotion value. */
  readonly syncReducedMotion?: () => void;
  /** Notifies modules waiting for walking to resume after a snap. */
  readonly resumeWalk?: () => void;
  /** Stops all motions, clips and idle loops without restarting idles. */
  readonly dispose?: () => void;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

type MoveOrigin =
  { readonly sceneId: string; readonly target: MoveToTarget } | Point;

interface Motion {
  /** Stops it where it is, and never says that it finished. */
  readonly cancel: () => void;
  readonly end: () => void;
  readonly velocity?: () => Point;
}

interface MoveWay {
  readonly sceneId: string;
  readonly target: MoveToTarget;
  readonly origin: MoveOrigin;
  readonly start: number;
  readonly ms: number;
  readonly arc: number;
  readonly v0: Point;
  lastShare: number;
  lastStart: Point;
  lastEnd: Point;
  readonly finish: (arrived: boolean) => void;
}

const ZERO: Point = { x: 0, y: 0 };

/** Gives a stage its triggers. */
export function runStage(parts: StageParts): StageRun {
  const { element: find, clock } = parts;
  const display = {
    onStage: [] as readonly string[],
    looks: new Map<string, string>(),
  };
  const following = new Set<(onStage: readonly string[]) => void>();
  const walkListeners = new Set<() => void>();
  const motions = {
    move: new Map<StagePart, Motion>(),
    fade: new Map<StagePart, Motion>(),
  };
  const activeWays = new Map<RestingElement, MoveWay>();
  const lookMotions = new Map<string, Motion>();
  const arrivedMoveTo = new Map<
    RestingElement,
    {
      readonly sceneId: string;
      readonly target: MoveToTarget;
    }
  >();
  const layoutUnsubscribes = new Map<RestingElement, () => void>();
  const replayedMove = new Set<RestingElement>();
  let wayFrameCancel: (() => void) | undefined;
  // What a snap returns to rest. The rest is as a module placed it.
  const changed = {
    move: new Set<RestingElement>(),
    fade: new Set<RestingElement>(),
    show: new Set<RestingElement>(),
  };
  let clips: StageClipRunner | undefined;
  let fallbackPlay = 0;
  let heldReducedMotion: boolean | undefined;
  const reducedMotion = () =>
    heldReducedMotion ?? parts.reducedMotion?.() ?? false;

  const shareOf = (start: number, ms: number, now: number) =>
    Math.min(1, Math.max(0, (now - start) / ms));
  const cancelAll = (map: Map<unknown, Motion>) => {
    for (const { cancel } of map.values()) cancel();
    map.clear();
  };
  const sceneCenterOf = (part: RestingElement, pose: Point = part.pose) =>
    part.sceneCenter?.(pose) ?? {
      x: -part.scene.x + pose.x,
      y: -part.scene.y + pose.y,
    };
  const movePartToCenter = (part: RestingElement, target: Point) => {
    const rest = part.poseForSceneCenter ? ZERO : sceneCenterOf(part, ZERO);
    const pose = part.poseForSceneCenter?.(target) ?? {
      x: target.x - rest.x,
      y: target.y - rest.y,
    };
    part.move(pose.x, pose.y);
  };
  const targetPartOf = (sceneId: string, target: MoveToTarget) =>
    "element" in target
      ? find({ scene: sceneId, element: target.element })
      : parts.findReels?.(sceneId);
  const targetSceneCenter = (sceneId: string, target: MoveToTarget): Point => {
    if ("element" in target) {
      return sceneCenterOf(find({ scene: sceneId, element: target.element }));
    }
    const reels = parts.findReels?.(sceneId);
    if (!reels?.cellCenter) {
      throw new Error(`The scene "${sceneId}" has no reels.`);
    }
    return reels.cellCenter(target.column, target.row);
  };
  const originSceneCenter = (
    part: RestingElement,
    origin: MoveOrigin,
  ): Point =>
    "target" in origin
      ? targetSceneCenter(origin.sceneId, origin.target)
      : sceneCenterOf(part, origin);
  const stepWay = (
    part: RestingElement,
    way: MoveWay,
    share: number,
    prevTarget?: Point,
    prevOrigin?: Point,
  ) => {
    way.lastShare = share;
    const e = share * share * (3 - 2 * share);
    const h10 = share * (1 - share) * (1 - share);
    const s = (way.lastStart =
      prevOrigin ?? originSceneCenter(part, way.origin));
    const t = (way.lastEnd =
      prevTarget ?? targetSceneCenter(way.sceneId, way.target));
    const dx = t.x - s.x;
    const dy = t.y - s.y;
    movePartToCenter(part, {
      x: s.x + dx * e + way.v0.x * way.ms * h10,
      y:
        s.y +
        dy * e +
        way.v0.y * way.ms * h10 -
        way.arc * Math.hypot(dx, dy) * 4 * e * (1 - e),
    });
  };
  const wayVelocity = (way: MoveWay): Point => {
    const u = way.lastShare;
    const e = u * u * (3 - 2 * u);
    const de = (6 * u * (1 - u)) / way.ms;
    const dh = (1 - u) * (1 - 3 * u);
    const dx = way.lastEnd.x - way.lastStart.x;
    const dy = way.lastEnd.y - way.lastStart.y;
    return {
      x: dx * de + way.v0.x * dh,
      y:
        dy * de +
        way.v0.y * dh -
        way.arc * Math.hypot(dx, dy) * 4 * (1 - 2 * e) * de,
    };
  };
  const stopWayFrameIfIdle = () => {
    if (activeWays.size === 0 && wayFrameCancel) {
      wayFrameCancel();
      wayFrameCancel = undefined;
    }
  };
  const syncMoveTos = (now?: number) => {
    const prevEnd = new Map<RestingElement, Point>();
    const prevStart = new Map<RestingElement, Point>();
    if (now !== undefined) {
      for (const [part, way] of activeWays) {
        prevEnd.set(part, targetSceneCenter(way.sceneId, way.target));
        if ("target" in way.origin) {
          prevStart.set(
            part,
            targetSceneCenter(way.origin.sceneId, way.origin.target),
          );
        }
      }
    }
    const done = new Set<RestingElement>();
    const seen = new Set<RestingElement>();
    const visitAncestors = (p: RestingElement | undefined): boolean => {
      let cycle = false;
      for (let cur = p; cur; cur = cur.parent) {
        if (seen.has(cur)) cycle = true;
        else visit(cur);
      }
      return cycle;
    };
    const visit = (part: RestingElement) => {
      if (done.has(part)) return;
      const way = activeWays.get(part);
      const arrived =
        way || now !== undefined ? undefined : arrivedMoveTo.get(part);
      if (!way && !arrived) return;
      seen.add(part);
      visitAncestors(part.parent);
      const ref = way ?? arrived!;
      const targetCycle = visitAncestors(targetPartOf(ref.sceneId, ref.target));
      const originCycle =
        way && "target" in way.origin
          ? visitAncestors(targetPartOf(way.origin.sceneId, way.origin.target))
          : false;
      seen.delete(part);
      done.add(part);
      if (way) {
        const share =
          now === undefined ? way.lastShare : shareOf(way.start, way.ms, now);
        stepWay(
          part,
          way,
          share,
          targetCycle ? prevEnd.get(part) : undefined,
          originCycle ? prevStart.get(part) : undefined,
        );
        if (now !== undefined && share === 1) {
          arrivedMoveTo.set(part, { sceneId: way.sceneId, target: way.target });
          way.finish(true);
        }
      } else if (arrived) {
        movePartToCenter(
          part,
          targetSceneCenter(arrived.sceneId, arrived.target),
        );
      }
    };
    if (now === undefined) {
      for (const part of [...arrivedMoveTo.keys()]) visit(part);
    }
    for (const part of [...activeWays.keys()]) visit(part);
    stopWayFrameIfIdle();
  };
  const ensureWayFrame = () => {
    wayFrameCancel ??= (clock.afterEachFrame ?? clock.eachFrame)((now) => {
      syncMoveTos(now);
    });
  };
  const syncAllMoveTos = () => syncMoveTos();
  const watchLayout = (part: RestingElement) => {
    if (!layoutUnsubscribes.has(part)) {
      layoutUnsubscribes.set(part, part.onLayout(syncAllMoveTos));
    }
  };
  const readRef = (value: Json | undefined) =>
    mustPass("The element", check(referenceTargetSchema, value));
  const parseMoveToCall = (data: Data) => {
    const reference = readRef(data["element"]);
    if (!("element" in reference)) {
      throw new Error("moveTo requires a scene element.");
    }
    const part = find(reference);
    changed.move.add(part);
    const parsed = parseMoveToTarget(
      data["target"],
      reference.scene,
      reference.element,
    );
    if (!parsed.ok) throw new Error(parsed.problem);
    targetSceneCenter(reference.scene, parsed.target);
    return { reference, part, target: parsed.target };
  };
  const placeMoveTo = (data: Data) => {
    const { reference, part, target } = parseMoveToCall(data);
    motions.move.get(part)?.end();
    arrivedMoveTo.delete(part);
    watchLayout(part);
    movePartToCenter(part, targetSceneCenter(reference.scene, target));
    arrivedMoveTo.set(part, { sceneId: reference.scene, target });
    return part;
  };

  /** The element of a trigger, and what its event carries. */
  const change = (kind: keyof typeof changed, { element }: Data) => {
    const part = find(readRef(element));
    changed[kind].add(part);
    return [part, { element: element as Data }] as const;
  };

  const arrange = (scenes: readonly string[]) => {
    display.onStage = scenes;
    parts.arrange(scenes);
    for (const listener of following) listener(scenes);
  };
  const place = (scene: string, position: number) => {
    if (!parts.scenes.includes(scene)) {
      throw new Error(`There is no scene "${scene}".`);
    }
    const wasOn = display.onStage.includes(scene);
    const others = display.onStage.filter((id) => id !== scene);
    arrange(others.toSpliced(position, 0, scene));
    if (!wasOn) clips?.onSceneOn(scene);
  };
  const mustBeOn = (scene: string) => {
    if (!display.onStage.includes(scene)) {
      throw new Error(`The scene "${scene}" is not on stage.`);
    }
  };

  const beginLook = (
    scene: string,
    look: string | undefined,
  ): { readonly data: Data; readonly proceed: boolean } => {
    const data = { scene, ...(look === undefined ? {} : { look }) };
    const problem = !parts.scenes.includes(scene)
      ? `There is no scene "${scene}".`
      : look !== undefined && !parts.looks?.get(scene)?.has(look)
        ? `The scene "${scene}" has no look "${look}".`
        : undefined;
    if (problem) {
      parts.report?.(new Error(problem));
      return { data: { ...data, problem }, proceed: false };
    }
    const active = lookMotions.get(scene);
    if (look === display.looks.get(scene) && !active) {
      return { data, proceed: false };
    }
    active?.end();
    if (look === undefined) display.looks.delete(scene);
    else display.looks.set(scene, look);
    return { data, proceed: true };
  };

  const applyLookNow = (scene: string, look: string | undefined): Data => {
    const { data, proceed } = beginLook(scene, look);
    if (proceed) parts.showLook?.(scene, look);
    return data;
  };

  const setLook = (
    scene: string,
    look: string | undefined,
    ms?: number,
  ): Data | Promise<Data> => {
    if (!(ms !== undefined && ms > 0)) return applyLookNow(scene, look);
    const { data, proceed } = beginLook(scene, look);
    if (!proceed) return data;
    parts.showLook?.(scene, look, 0);
    return new Promise<Data>((resolve) => {
      const start = clock.now();
      const cancelFrame = clock.eachFrame((now) => {
        const share = shareOf(start, ms, now);
        parts.showLook?.(scene, look, share);
        if (share === 1) end();
      });
      const cancel = () => {
        cancelFrame();
        lookMotions.delete(scene);
      };
      const end = () => {
        cancel();
        resolve(data);
      };
      lookMotions.set(scene, { cancel, end });
    });
  };

  /** Calls `step` with 0 to 1 as time passes. A new motion ends the one before it. */
  const animate = (
    kind: keyof typeof motions,
    part: StagePart,
    ms: number,
    step: (share: number) => void,
    velocity?: () => Point,
  ) => {
    motions[kind].get(part)?.end();
    if (!(ms > 0)) return step(1);
    return new Promise<void>((resolve) => {
      const start = clock.now();
      const cancel = clock.eachFrame((now) => {
        const share = Math.min(1, (now - start) / ms);
        step(share);
        if (share === 1) end();
      });
      const end = () => {
        cancel();
        if (motions[kind].get(part) === motion) motions[kind].delete(part);
        resolve();
      };
      const motion: Motion = {
        cancel,
        end,
        ...(velocity && { velocity }),
      };
      motions[kind].set(part, motion);
    });
  };

  const missingNoClips = (
    clip: string,
    subject: Json,
    position: Json,
    problem: string,
  ): Data => {
    parts.report?.(new Error(problem));
    return {
      clip,
      subject,
      position,
      play: ++fallbackPlay,
      reason: "missing",
      problem,
    };
  };

  const running = createRunning(stage.descriptor, (announce) => {
    clips = parts.createClips?.({
      clock,
      isOnStage: (scene) => display.onStage.includes(scene),
      onStage: () => display.onStage,
      find,
      announce,
      report: parts.report ? (failure) => parts.report?.(failure) : undefined,
      reducedMotion,
      ...(parts.setSymbolLifted && {
        setSymbolLifted: (scene, pos, lifted) =>
          parts.setSymbolLifted?.(scene, pos, lifted),
      }),
    });
    const fallbackEndSymbol = (request: {
      readonly scene: string;
      readonly clip: string;
      readonly symbol: string | null;
      readonly position: Json;
      readonly reason: "missing" | "refused";
      readonly problem: string;
    }): SymbolClipResult => {
      const result: SymbolClipResult = {
        clip: request.clip,
        subject: {
          kind: "symbol",
          scene: request.scene,
          symbol: request.symbol,
        },
        position: request.position,
        play: ++fallbackPlay,
        reason: request.reason,
        problem: request.problem,
      };
      announce("clipEnded", { ...result });
      return result;
    };
    const symbolHost: SymbolClipHost = {
      playSymbolClip(request) {
        if (clips) return clips.playSymbolClip(request);
        return Promise.resolve(
          fallbackEndSymbol({
            ...request,
            reason: "missing",
            problem:
              request.symbol === null
                ? `Cell (${request.position.column}, ${request.position.row}) has no symbol to animate.`
                : `Symbol "${request.symbol}" in scene "${request.scene}" has no clip "${request.clip}".`,
          }),
        );
      },
      stopSymbolClips(scene, position, clip, cut) {
        clips?.stopSymbolClips(scene, position, clip, cut);
      },
      cutSymbolEase(scene, position) {
        clips?.cutSymbolEase(scene, position);
      },
      endSymbolClip(request) {
        return clips
          ? clips.endSymbolClip(request)
          : fallbackEndSymbol(request);
      },
    };
    parts.bindSymbolClips?.(symbolHost);
    return {
      triggers: {
        bringOn({ scene, position }) {
          if (display.onStage.includes(scene as string)) {
            throw new Error(
              `The scene "${scene as string}" is already on stage.`,
            );
          }
          place(scene as string, (position as number | undefined) ?? 0);
          return { scene: scene as string };
        },
        takeOff({ scene }) {
          const id = scene as string;
          mustBeOn(id);
          arrange(display.onStage.filter((other) => other !== id));
          clips?.onSceneOff(id);
          return { scene: id };
        },
        reorder({ scene, position }) {
          mustBeOn(scene as string);
          place(scene as string, position as number);
          return { scene: scene as string };
        },
        setLook({ scene, look, ms }) {
          return setLook(
            scene as string,
            look as string | undefined,
            ms as number | undefined,
          );
        },
        async move(data) {
          const [part, element] = change("move", data);
          arrivedMoveTo.delete(part);
          const { x, y } = part.pose;
          const toX = data["x"] as number;
          const toY = data["y"] as number;
          const ms = data["ms"] as number;
          const prevWay = activeWays.get(part);
          if (prevWay && ms > 0) {
            const vScene = wayVelocity(prevWay);
            const rest = part.poseForSceneCenter
              ? sceneCenterOf(part, ZERO)
              : ZERO;
            const vp =
              part.poseForSceneCenter?.({
                x: rest.x + vScene.x,
                y: rest.y + vScene.y,
              }) ?? vScene;
            let lastShare = 0;
            await animate(
              "move",
              part,
              ms,
              (u) => {
                lastShare = u;
                const e = u * u * (3 - 2 * u);
                const h10 = u * (1 - u) * (1 - u);
                part.move(
                  x + (toX - x) * e + vp.x * ms * h10,
                  y + (toY - y) * e + vp.y * ms * h10,
                );
              },
              () => {
                const u = lastShare;
                const de = (6 * u * (1 - u)) / ms;
                const dh = (1 - u) * (1 - 3 * u);
                const s = sceneCenterOf(part, { x, y });
                const e = sceneCenterOf(part, { x: toX, y: toY });
                return {
                  x: (e.x - s.x) * de + vScene.x * dh,
                  y: (e.y - s.y) * de + vScene.y * dh,
                };
              },
            );
            return element;
          }
          await animate(
            "move",
            part,
            ms,
            (share) => part.move(x + (toX - x) * share, y + (toY - y) * share),
            () => {
              const s = sceneCenterOf(part, { x, y });
              const e = sceneCenterOf(part, { x: toX, y: toY });
              return { x: (e.x - s.x) / ms, y: (e.y - s.y) / ms };
            },
          );
          return element;
        },
        async moveTo(data) {
          const ms = reducedMotion()
            ? 0
            : ((data["ms"] as number | undefined) ?? 0);
          if (!(ms > 0)) {
            placeMoveTo(data);
            return { element: data["element"] as Data };
          }
          const { reference, part, target } = parseMoveToCall(data);
          const prevMotion = motions.move.get(part);
          const prevArrived = arrivedMoveTo.get(part);
          const v0 = prevMotion?.velocity?.() ?? ZERO;
          const origin: MoveOrigin =
            !prevMotion && prevArrived
              ? prevArrived
              : { x: part.pose.x, y: part.pose.y };
          prevMotion?.end();
          arrivedMoveTo.delete(part);
          watchLayout(part);
          const start = clock.now();
          const arrived = await new Promise<boolean>((resolve) => {
            let settled = false;
            const cancel = () => {
              if (activeWays.get(part) === way) activeWays.delete(part);
              if (motions.move.get(part) === motion) motions.move.delete(part);
              stopWayFrameIfIdle();
            };
            const finish = (didArrive: boolean) => {
              if (settled) return;
              settled = true;
              cancel();
              resolve(didArrive);
            };
            const way: MoveWay = {
              sceneId: reference.scene,
              target,
              origin,
              start,
              ms,
              arc: (data["arc"] as number | undefined) ?? 0,
              v0,
              lastShare: 0,
              lastStart: ZERO,
              lastEnd: ZERO,
              finish,
            };
            const motion: Motion = {
              cancel,
              end: () => finish(false),
              velocity: () => wayVelocity(way),
            };
            activeWays.set(part, way);
            motions.move.set(part, motion);
            ensureWayFrame();
          });
          const result = { element: data["element"] as Data };
          return arrived ? result : quietly(result);
        },
        async fade(data) {
          const [part, element] = change("fade", data);
          const { opacity } = part.pose;
          await animate("fade", part, data["ms"] as number, (share) =>
            part.fade(opacity + ((data["to"] as number) - opacity) * share),
          );
          return element;
        },
        show(data) {
          const [part, element] = change("show", data);
          part.show(true, true);
          return element;
        },
        hide(data) {
          const [part, element] = change("show", data);
          part.show(false, true);
          return element;
        },
        playClip(data) {
          if (clips) return clips.playClip(data);
          const clipName = data["clip"] as string;
          const checked = check(referenceTargetSchema, data["element"]);
          const target =
            checked.ok && "element" in checked.value
              ? checked.value
              : undefined;
          const subject: Json = target
            ? { kind: "element", scene: target.scene, element: target.element }
            : null;
          return missingNoClips(
            clipName,
            subject,
            null,
            target
              ? `The element "${target.element}" in scene "${target.scene}" has no clip "${clipName}".`
              : `No clip "${clipName}" is available.`,
          );
        },
        playSceneClip(data) {
          if (clips) return clips.playSceneClip(data);
          const scene = data["scene"] as string;
          const clipName = data["clip"] as string;
          return missingNoClips(
            clipName,
            { kind: "scene", scene },
            data["position"] ?? null,
            `The scene "${scene}" has no clip "${clipName}".`,
          );
        },
        stopClip(data) {
          if (clips) return clips.stopClip(data);
          const problem = "No matching clip is playing.";
          parts.report?.(new Error(problem));
          return {
            clip: (data["clip"] as string | undefined) ?? "",
            subject: null,
            position: data["position"] ?? null,
            play: (data["play"] as number | undefined) ?? 0,
            problem,
          };
        },
      },
      reads: {
        scenes: () => display.onStage,
        look: ({ scene }) => display.looks.get(scene as string) ?? null,
        playing: () => clips?.playing() ?? [],
        idle: () => clips?.idle() ?? [],
      },
      snap() {
        cancelAll(motions.move);
        cancelAll(motions.fade);
        activeWays.clear();
        stopWayFrameIfIdle();
        for (const [scene, { cancel }] of [...lookMotions]) {
          cancel();
          parts.showLook?.(scene, display.looks.get(scene));
        }
        lookMotions.clear();
        for (const part of [...changed.move]) {
          if (!replayedMove.has(part)) {
            arrivedMoveTo.delete(part);
            part.move(0, 0);
            changed.move.delete(part);
          }
        }
        for (const part of changed.fade) part.fade(1);
        for (const part of changed.show) part.resetVisibility();
        changed.fade.clear();
        changed.show.clear();
        replayedMove.clear();
        clips?.snap();
      },
    };
  });

  for (const [scene, look] of parts.initialLooks ?? [])
    applyLookNow(scene, look);
  for (const scene of parts.onStage.toReversed()) place(scene, 0);

  return {
    contract: stage,
    system: {
      element: find,
      get reducedMotion() {
        return reducedMotion();
      },
      onWalk(listener) {
        walkListeners.add(listener);
        return () => walkListeners.delete(listener);
      },
    },
    holdReducedMotion(hold) {
      heldReducedMotion = hold ? (parts.reducedMotion?.() ?? false) : undefined;
      clips?.syncIdles?.();
    },
    syncReducedMotion() {
      clips?.syncIdles?.();
    },
    resumeWalk() {
      for (const listener of [...walkListeners]) listener();
    },
    followScenes(listener) {
      listener(display.onStage);
      following.add(listener);
      return () => following.delete(listener);
    },
    dispose() {
      cancelAll(motions.move);
      cancelAll(motions.fade);
      activeWays.clear();
      stopWayFrameIfIdle();
      arrivedMoveTo.clear();
      for (const unsub of layoutUnsubscribes.values()) unsub();
      layoutUnsubscribes.clear();
      cancelAll(lookMotions);
      clips?.dispose();
    },
    running: {
      ...running,
      replay: {
        remember() {
          const beforeLooks = new Map(display.looks);
          const beforeMoved = new Map(
            [...changed.move].map((part) => [
              part,
              { x: part.pose.x, y: part.pose.y },
            ]),
          );
          const beforeArrived = new Map(arrivedMoveTo);
          return () => {
            // Clear active clips silently before `setTo` rewinds model fields (like the grid)
            // so module subscriptions do not stop plays aloud during a skip or jump.
            clips?.snap();
            replayedMove.clear();
            cancelAll(motions.move);
            activeWays.clear();
            stopWayFrameIfIdle();
            arrivedMoveTo.clear();
            for (const part of changed.move) {
              const prev = beforeMoved.get(part);
              part.move(prev?.x ?? 0, prev?.y ?? 0);
              if (!prev) changed.move.delete(part);
            }
            for (const [part, target] of beforeArrived) {
              arrivedMoveTo.set(part, target);
            }
            for (const scene of new Set([
              ...display.looks.keys(),
              ...beforeLooks.keys(),
            ])) {
              applyLookNow(scene, beforeLooks.get(scene));
            }
          };
        },
        apply(trigger, data) {
          if (trigger === "setLook") {
            applyLookNow(
              data["scene"] as string,
              data["look"] as string | undefined,
            );
          } else if (trigger === "moveTo") {
            replayedMove.add(placeMoveTo(data));
          } else if (trigger === "move") {
            const part = find(readRef(data["element"]));
            if (!replayedMove.has(part) && !arrivedMoveTo.has(part)) return;
            changed.move.add(part);
            motions.move.get(part)?.end();
            arrivedMoveTo.delete(part);
            part.move(data["x"] as number, data["y"] as number);
            replayedMove.add(part);
          }
        },
      },
    },
  };
}
