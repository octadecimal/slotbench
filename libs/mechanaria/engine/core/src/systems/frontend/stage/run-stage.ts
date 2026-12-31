import {
  check,
  createRunning,
  mustPass,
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
  | { readonly kind: "rest" }
  | {
      readonly kind: "target";
      readonly sceneId: string;
      readonly target: MoveToTarget;
    }
  | ({ readonly kind: "pose" } & Point);

interface Motion {
  /** Stops it where it is, and never says that it finished. */
  readonly cancel: () => void;
  readonly end: () => void;
  readonly velocity?: () => Point;
}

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
  const lookMotions = new Map<string, Motion>();
  const arrivedMoveTo = new Map<
    RestingElement,
    { readonly sceneId: string; readonly target: MoveToTarget }
  >();
  const activeMoveTo = new Map<RestingElement, () => void>();
  const layoutUnsubscribes = new Map<RestingElement, () => void>();
  const replayedMove = new Set<RestingElement>();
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

  const smoothstep = (t: number) => t * t * (3 - 2 * t);

  const sceneCenterOf = (
    part: RestingElement,
    pose: { readonly x: number; readonly y: number } = part.pose,
  ) =>
    part.sceneCenter
      ? part.sceneCenter(pose)
      : { x: -part.scene.x + pose.x, y: -part.scene.y + pose.y };

  const poseForCenterOf = (
    part: RestingElement,
    target: { readonly x: number; readonly y: number },
  ) => {
    if (part.poseForSceneCenter) return part.poseForSceneCenter(target);
    const restCenter = sceneCenterOf(part, { x: 0, y: 0 });
    return { x: target.x - restCenter.x, y: target.y - restCenter.y };
  };

  const resolveMoveToTarget = (
    sceneId: string,
    movingElementId: string,
    rawTarget: Json | undefined,
  ): MoveToTarget => {
    const parsed = parseMoveToTarget(rawTarget);
    if (!parsed.ok) throw new Error(parsed.problem);
    const { target } = parsed;
    if ("element" in target) {
      if (target.scene !== undefined && target.scene !== sceneId) {
        throw new Error(
          `The moveTo target "${target.element}" must be in scene "${sceneId}".`,
        );
      }
      if (target.element === movingElementId) {
        throw new Error(`Cannot move element "${movingElementId}" to itself.`);
      }
      find({ scene: sceneId, element: target.element });
      return target;
    }
    const reels = parts.findReels?.(sceneId);
    if (!reels) {
      throw new Error(`The scene "${sceneId}" has no reels.`);
    }
    if (target.column >= reels.grid.columns || target.row >= reels.grid.rows) {
      throw new Error(
        `Reel cell (${target.column}, ${target.row}) is outside the reels of "${sceneId}".`,
      );
    }
    return target;
  };

  const targetSceneCenter = (sceneId: string, target: MoveToTarget) => {
    if ("element" in target) {
      const targetPart = find({ scene: sceneId, element: target.element });
      return sceneCenterOf(targetPart);
    }
    const reels = parts.findReels?.(sceneId);
    if (!reels) {
      throw new Error(`The scene "${sceneId}" has no reels.`);
    }
    if (reels.cellCenter) {
      return reels.cellCenter(target.column, target.row);
    }
    const cell = reels.grid.cells[target.column]?.[target.row];
    if (!cell) {
      throw new Error(
        `Reel cell (${target.column}, ${target.row}) is outside the reels of "${sceneId}".`,
      );
    }
    const reelsCenter = sceneCenterOf(reels);
    const reelsLocalMidX = reels.rest.x + reels.rest.width / 2;
    const reelsLocalMidY = reels.rest.y + reels.rest.height / 2;
    return {
      x: reelsCenter.x + (cell.x + cell.width / 2 - reelsLocalMidX),
      y: reelsCenter.y + (cell.y + cell.height / 2 - reelsLocalMidY),
    };
  };

  const syncAllMoveTos = () => {
    // Two passes ensure chained targets (A -> B -> C) settle to the new layout's final positions.
    for (let pass = 0; pass < 2; pass += 1) {
      for (const [part, { sceneId, target }] of arrivedMoveTo) {
        const pose = poseForCenterOf(part, targetSceneCenter(sceneId, target));
        part.move(pose.x, pose.y);
      }
      for (const update of activeMoveTo.values()) update();
    }
  };

  const watchLayout = (part: RestingElement) => {
    if (layoutUnsubscribes.has(part)) return;
    layoutUnsubscribes.set(part, part.onLayout(syncAllMoveTos));
  };

  const parseMoveToCall = (data: Data) => {
    const reference = mustPass(
      "The element",
      check(referenceTargetSchema, data["element"]),
    );
    if (!("element" in reference)) {
      throw new Error("moveTo requires a scene element.");
    }
    const part = find(reference);
    changed.move.add(part);
    const target = resolveMoveToTarget(
      reference.scene,
      reference.element,
      data["target"],
    );
    return { reference, part, target };
  };

  const moveToNow = (
    part: RestingElement,
    sceneId: string,
    target: MoveToTarget,
  ) => {
    motions.move.get(part)?.end();
    arrivedMoveTo.delete(part);
    watchLayout(part);
    const pose = poseForCenterOf(part, targetSceneCenter(sceneId, target));
    part.move(pose.x, pose.y);
    arrivedMoveTo.set(part, { sceneId, target });
  };

  const originSceneCenter = (
    part: RestingElement,
    origin: MoveOrigin,
  ): Point =>
    origin.kind === "rest"
      ? sceneCenterOf(part, { x: 0, y: 0 })
      : origin.kind === "target"
        ? targetSceneCenter(origin.sceneId, origin.target)
        : sceneCenterOf(part, origin);

  /** The element of a trigger, and what its event carries. */
  const change = (kind: keyof typeof changed, { element }: Data) => {
    const target = mustPass(
      "The element",
      check(referenceTargetSchema, element),
    );
    const part = find(target);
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
        const share = Math.min(1, Math.max(0, (now - start) / ms));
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
    if (!(ms > 0)) {
      step(1);
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const start = clock.now();
      let settled = false;
      const cancelFrame = clock.eachFrame((now) => {
        const share = Math.min(1, Math.max(0, (now - start) / ms));
        step(share);
        if (share === 1) finish(true);
      });
      const cancel = () => {
        cancelFrame();
        if (motions[kind].get(part) === motion) motions[kind].delete(part);
      };
      const finish = (completed: boolean) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve(completed);
      };
      const motion: Motion = {
        cancel,
        end: () => finish(false),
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
          await animate(
            "move",
            part,
            ms,
            (share) => part.move(x + (toX - x) * share, y + (toY - y) * share),
            ms > 0
              ? () => {
                  const s = sceneCenterOf(part, { x, y });
                  const e = sceneCenterOf(part, { x: toX, y: toY });
                  return { x: (e.x - s.x) / ms, y: (e.y - s.y) / ms };
                }
              : undefined,
          );
          return element;
        },
        async moveTo(data) {
          const { reference, part, target } = parseMoveToCall(data);
          const arc = (data["arc"] as number | undefined) ?? 0;
          const requestedMs = (data["ms"] as number | undefined) ?? 0;
          const ms = reducedMotion() ? 0 : requestedMs;
          const prevMotion = motions.move.get(part);
          const prevArrived = arrivedMoveTo.get(part);
          const v0 = prevMotion?.velocity?.() ?? { x: 0, y: 0 };
          const origin: MoveOrigin = prevMotion
            ? { kind: "pose", x: part.pose.x, y: part.pose.y }
            : prevArrived
              ? {
                  kind: "target",
                  sceneId: prevArrived.sceneId,
                  target: prevArrived.target,
                }
              : part.pose.x === 0 && part.pose.y === 0
                ? { kind: "rest" }
                : { kind: "pose", x: part.pose.x, y: part.pose.y };
          if (!(ms > 0)) {
            moveToNow(part, reference.scene, target);
            return { element: data["element"] as Data };
          }
          prevMotion?.end();
          arrivedMoveTo.delete(part);
          watchLayout(part);
          let lastShare = 0;
          let lastStart = originSceneCenter(part, origin);
          let lastEnd = targetSceneCenter(reference.scene, target);
          const stepAt = (share: number) => {
            lastShare = share;
            const e = smoothstep(share);
            const h10 = share * (1 - share) * (1 - share);
            lastStart = originSceneCenter(part, origin);
            lastEnd = targetSceneCenter(reference.scene, target);
            const dist = Math.hypot(
              lastEnd.x - lastStart.x,
              lastEnd.y - lastStart.y,
            );
            const x =
              lastStart.x + (lastEnd.x - lastStart.x) * e + v0.x * ms * h10;
            const y =
              lastStart.y +
              (lastEnd.y - lastStart.y) * e +
              v0.y * ms * h10 -
              arc * dist * 4 * e * (1 - e);
            const pose = poseForCenterOf(part, { x, y });
            part.move(pose.x, pose.y);
          };
          const velocity = (): Point => {
            const u = lastShare;
            const deDt = (6 * u * (1 - u)) / ms;
            const dh10Factor = (1 - u) * (1 - 3 * u);
            const dx = lastEnd.x - lastStart.x;
            const dy = lastEnd.y - lastStart.y;
            const e = smoothstep(u);
            const dist = Math.hypot(dx, dy);
            const arcDyDt = -arc * dist * 4 * (1 - 2 * e) * deDt;
            return {
              x: dx * deDt + v0.x * dh10Factor,
              y: dy * deDt + v0.y * dh10Factor + arcDyDt,
            };
          };
          const update = () => stepAt(lastShare);
          activeMoveTo.set(part, update);
          let completed: boolean;
          try {
            completed =
              (await animate("move", part, ms, stepAt, velocity)) === true;
          } finally {
            if (activeMoveTo.get(part) === update) activeMoveTo.delete(part);
          }
          if (completed) {
            arrivedMoveTo.set(part, { sceneId: reference.scene, target });
          }
          return { element: data["element"] as Data };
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
        for (const running of Object.values(motions)) {
          for (const { cancel } of running.values()) cancel();
          running.clear();
        }
        activeMoveTo.clear();
        for (const [part] of [...arrivedMoveTo]) {
          if (!replayedMove.has(part)) arrivedMoveTo.delete(part);
        }
        for (const [scene, { cancel }] of [...lookMotions]) {
          cancel();
          parts.showLook?.(scene, display.looks.get(scene));
        }
        lookMotions.clear();
        for (const part of changed.move) {
          if (!replayedMove.has(part)) part.move(0, 0);
        }
        for (const part of changed.fade) part.fade(1);
        for (const part of changed.show) part.resetVisibility();
        for (const [key, set] of Object.entries(changed)) {
          if (key === "move") {
            for (const part of [...set]) {
              if (!replayedMove.has(part)) set.delete(part);
            }
          } else {
            set.clear();
          }
        }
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
      for (const running of Object.values(motions)) {
        for (const { cancel } of running.values()) cancel();
        running.clear();
      }
      activeMoveTo.clear();
      arrivedMoveTo.clear();
      for (const unsub of layoutUnsubscribes.values()) unsub();
      layoutUnsubscribes.clear();
      for (const { cancel } of [...lookMotions.values()]) cancel();
      lookMotions.clear();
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
            for (const { cancel } of motions.move.values()) cancel();
            motions.move.clear();
            activeMoveTo.clear();
            for (const part of changed.move) {
              const prev = beforeMoved.get(part);
              part.move(prev?.x ?? 0, prev?.y ?? 0);
              if (!prev) changed.move.delete(part);
            }
            arrivedMoveTo.clear();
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
            const { reference, part, target } = parseMoveToCall(data);
            moveToNow(part, reference.scene, target);
            replayedMove.add(part);
          } else if (trigger === "move") {
            const [part] = change("move", data);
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
