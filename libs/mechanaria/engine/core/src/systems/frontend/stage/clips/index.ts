import {
  check,
  referenceTargetSchema,
  sameJson,
  type Data,
  type Json,
  type ReferenceTarget,
} from "../../../../contract/index.ts";
import type { Clock } from "../../../clock/index.ts";
import {
  matchingElementClips,
  matchingSceneClips,
  matchingSymbolClips,
  parseReelPosition,
  type ClipFact,
  type ClipMarkerFact,
  type ClipSubject,
  type SymbolClipMarkerPayload,
  type SymbolClipPayload,
  type SymbolClipResult,
} from "../contract.ts";

export interface StageMotionPlay {
  readonly clip: string;
  readonly subject: ClipSubject;
  readonly start: number;
  readonly position?: { readonly column: number; readonly row: number };
  readonly blend?: number;
  readonly strength?: number;
  readonly idle?: boolean;
}

/** Hooks that connect stage clip timing and events to the real Pixi player. */
export interface StageMotionHooks {
  /** Starts a clip in the player (including background idle clips). */
  play(scene: string, play: number, options: StageMotionPlay): void;
  /** Stops a clip in the player. Omit `time` on snap/sceneOff/dispose for an immediate cut.
   * Pass `redraw = false` when batching stops to defer drawing.
   * Returns the time until which any movement still eases to rest, or undefined. */
  stop(
    scene: string,
    play: number,
    time?: number,
    redraw?: boolean,
    fadeMs?: number,
  ): number | undefined;
  /** Called when a clip request is refused because the clip needs a reel position from the game and got none. */
  missingPosition?(scene: string, clip: string, subject: ClipSubject): void;
  /** Cuts any lingering symbol ease-out pose on a grid cell or reel columns without emitting an event.
   * Returns `{ remaining }` with the latest remaining ease-out time in the scene after `time`,
   * or `undefined` when nothing was cut. */
  cutSymbolEase?(
    scene: string,
    target:
      | { readonly column: number; readonly row: number }
      | { readonly columns: readonly number[] },
    time: number,
  ): { readonly remaining?: number | undefined } | undefined;
  /** Releases tracking for a clip that ended naturally (keeping its blend-out in the player). */
  end?(scene: string, play: number): void;
  /** Clears all playing clips and retained blend history for one scene or all scenes. */
  clear?(scene?: string): void;
  /** Called after markers and ends up to `now` have been dispatched; schedules one draw. */
  step(now: number): void;
}

export interface StageClipDeps {
  readonly clock: Clock;
  readonly isOnStage: (scene: string) => boolean;
  readonly onStage: () => readonly string[];
  readonly find: (target: ReferenceTarget) => unknown;
  readonly announce: (event: string, data?: Data) => void;
  readonly report?: ((failure: Error) => void) | undefined;
  readonly reducedMotion?: () => boolean;
  /** Called when a grid cell's lifted state changes (true while any symbol clip plays there). */
  readonly setSymbolLifted?:
    | ((
        scene: string,
        position: { readonly column: number; readonly row: number },
        lifted: boolean,
      ) => void)
    | undefined;
}

export interface StageSymbolClipRequest {
  readonly scene: string;
  readonly symbol: string | null;
  readonly position: { readonly column: number; readonly row: number };
  readonly clip: string;
  readonly blend?: number;
  readonly strength?: number;
  readonly dedupe?: boolean;
  readonly onStarted?: (payload: SymbolClipPayload) => void;
  readonly onMarker?: (payload: SymbolClipMarkerPayload) => void;
}

export interface StageClipConfig {
  readonly clips: ReadonlyMap<string, readonly ClipFact[]>;
  readonly idle?: ReadonlyMap<string, Readonly<Record<string, string | null>>>;
  readonly grids?: ReadonlyMap<
    string,
    { readonly columns: number; readonly rows: number }
  >;
  readonly motion?: StageMotionHooks;
  readonly reducedMotion?: () => boolean;
}

export interface StageClipRunner {
  playClip(data: Data): Data | Promise<Data>;
  playSceneClip(data: Data): Data | Promise<Data>;
  playSymbolClip(request: StageSymbolClipRequest): Promise<SymbolClipResult>;
  stopSymbolClips(
    scene: string,
    target?:
      | { readonly column: number; readonly row: number }
      | { readonly columns: readonly number[] },
    clip?: string,
    cut?: boolean,
  ): void;
  cutSymbolEase(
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
  stopClip(data: Data): Data;
  playing(): Json;
  idle(): Json;
  onSceneOn(scene: string): void;
  onSceneOff(scene: string): void;
  syncIdles?(): void;
  snap(): void;
  dispose(): void;
}

interface ActivePlay {
  readonly play: number;
  readonly scene: string;
  readonly clip: ClipFact;
  readonly position?: { readonly column: number; readonly row: number };
  readonly start: number;
  readonly end: number;
  readonly payload: {
    readonly clip: string;
    readonly subject: Json;
    readonly position: Json;
    readonly play: number;
  };
  readonly announceEnd?: boolean;
  readonly onMarker?: (payload: SymbolClipMarkerPayload) => void;
  markerCursor: number;
  done: boolean;
  readonly resolve: (data: SymbolClipResult) => void;
}

interface ActiveIdle {
  readonly play: number;
  readonly scene: string;
  readonly element: string;
  readonly clip: string;
  readonly end: number;
  readonly reduced: boolean;
}

function validateBlendAndStrength(
  blend: unknown,
  strength: unknown,
): string | undefined {
  if (
    blend !== undefined &&
    (typeof blend !== "number" || !Number.isFinite(blend) || blend < 0)
  ) {
    return "Blend must be a non-negative finite number of milliseconds.";
  }
  if (
    strength !== undefined &&
    (typeof strength !== "number" ||
      !Number.isFinite(strength) ||
      strength < 0 ||
      strength > 1)
  ) {
    return "Strength must be a number from 0 to 1.";
  }
  return undefined;
}

/**
 * Runs stage clip playback, markers, idles, and snap/sceneOff cancellation.
 * Loaded lazily alongside the motion player so games without animations do not pay for it.
 */
export function createStageClips(
  config: StageClipConfig,
  deps: StageClipDeps,
): StageClipRunner {
  const { clock, isOnStage, onStage, find, announce, report, setSymbolLifted } =
    deps;
  let nextPlay = 0;
  let motionEpoch = 0;
  const easeUntilByScene = new Map<string, number>();
  let stopMotionTicker: (() => void) | undefined;
  const activePlays = new Map<number, ActivePlay>();
  const idlesByScene = new Map<string, Map<string, ActiveIdle>>();
  const liftedCells = new Set<string>();
  const liftedEaseUntil = new Map<
    string,
    {
      readonly scene: string;
      readonly position: { readonly column: number; readonly row: number };
      readonly until: number;
    }
  >();

  const recordEaseUntil = (scene: string, until: number) => {
    const prev = easeUntilByScene.get(scene) ?? -Infinity;
    if (until > prev) easeUntilByScene.set(scene, until);
  };
  const applyCutResult = (
    scene: string,
    result: { readonly remaining?: number | undefined } | undefined,
  ) => {
    if (!result) return;
    if (result.remaining !== undefined) {
      easeUntilByScene.set(scene, result.remaining);
    } else {
      easeUntilByScene.delete(scene);
    }
  };
  const hasActiveEase = (now: number) => {
    for (const until of easeUntilByScene.values()) {
      if (now < until) return true;
    }
    return false;
  };

  const cellKey = (
    scene: string,
    pos: { readonly column: number; readonly row: number },
  ) => `${scene}\0${pos.column}\0${pos.row}`;

  const syncLifted = (
    scene: string,
    pos: { readonly column: number; readonly row: number },
    now = clock.now(),
  ) => {
    const hasActive = [...activePlays.values()].some(
      (active) =>
        !active.done &&
        active.scene === scene &&
        active.clip.subject.kind === "symbol" &&
        active.position?.column === pos.column &&
        active.position?.row === pos.row,
    );
    const key = cellKey(scene, pos);
    const ease = liftedEaseUntil.get(key);
    const easing = ease !== undefined && now < ease.until;
    if (ease !== undefined && !easing) liftedEaseUntil.delete(key);
    const shouldLift = hasActive || easing;
    const wasLifted = liftedCells.has(key);
    if (shouldLift && !wasLifted) {
      liftedCells.add(key);
      setSymbolLifted?.(scene, pos, true);
    } else if (!shouldLift && wasLifted) {
      liftedCells.delete(key);
      setSymbolLifted?.(scene, pos, false);
    }
  };

  const clearLiftedEase = (
    predicate: (entry: {
      readonly scene: string;
      readonly position: { readonly column: number; readonly row: number };
    }) => boolean,
  ) => {
    for (const [key, entry] of [...liftedEaseUntil]) {
      if (!predicate(entry)) continue;
      liftedEaseUntil.delete(key);
      syncLifted(entry.scene, entry.position);
    }
  };

  const pruneEase = (now: number) => {
    for (const [scene, until] of easeUntilByScene) {
      if (now >= until) easeUntilByScene.delete(scene);
    }
    for (const [key, entry] of [...liftedEaseUntil]) {
      if (now >= entry.until) {
        liftedEaseUntil.delete(key);
        syncLifted(entry.scene, entry.position, now);
      }
    }
  };

  const syncTicker = () => {
    const needed =
      activePlays.size > 0 ||
      idlesByScene.size > 0 ||
      hasActiveEase(clock.now());
    if (needed && !stopMotionTicker) {
      stopMotionTicker = clock.eachFrame((now) => tickMotion(now));
    } else if (!needed && stopMotionTicker) {
      stopMotionTicker();
      stopMotionTicker = undefined;
    }
  };

  const terminatePlay = (
    active: ActivePlay,
    outcome:
      | { readonly kind: "finished" }
      | {
          readonly kind: "stopped" | "sceneOff";
          readonly time?: number;
          readonly keepLifted?: boolean;
          readonly redraw?: boolean;
          readonly fadeMs?: number;
        }
      | { readonly kind: "silent" },
  ): number | undefined => {
    if (active.done) return undefined;
    active.done = true;
    activePlays.delete(active.play);
    if (outcome.kind === "finished") {
      if (active.clip.subject.kind === "symbol" && active.position) {
        syncLifted(active.scene, active.position);
      }
      config.motion?.end?.(active.scene, active.play);
      const result: SymbolClipResult = {
        ...active.payload,
        reason: "finished",
      };
      active.resolve(result);
      if (active.announceEnd) announce("clipEnded", { ...result });
      return undefined;
    } else if (outcome.kind === "silent") {
      if (active.clip.subject.kind === "symbol" && active.position) {
        liftedEaseUntil.delete(cellKey(active.scene, active.position));
        syncLifted(active.scene, active.position);
      }
      config.motion?.stop(active.scene, active.play);
      return undefined;
    } else {
      const easeUntil = config.motion?.stop(
        active.scene,
        active.play,
        outcome.time,
        outcome.redraw,
        outcome.fadeMs,
      );
      if (active.clip.subject.kind === "symbol" && active.position) {
        const key = cellKey(active.scene, active.position);
        if (
          outcome.kind === "stopped" &&
          outcome.time !== undefined &&
          outcome.keepLifted !== false
        ) {
          if (easeUntil !== undefined && easeUntil > outcome.time) {
            const prev = liftedEaseUntil.get(key)?.until ?? -Infinity;
            liftedEaseUntil.set(key, {
              scene: active.scene,
              position: active.position,
              until: Math.max(prev, easeUntil),
            });
          }
        } else {
          liftedEaseUntil.delete(key);
        }
        syncLifted(active.scene, active.position);
      }
      const result: SymbolClipResult = {
        ...active.payload,
        reason: outcome.kind,
      };
      active.resolve(result);
      if (active.announceEnd) announce("clipEnded", { ...result });
      return easeUntil;
    }
  };

  const readReducedMotion = () =>
    deps.reducedMotion?.() ?? config.reducedMotion?.() ?? false;
  // Reads the stage's round-latched reducedMotion (live when idle) and keeps that strength until the clip ends.
  const strengthForStart = (strength?: number): number | undefined =>
    readReducedMotion() ? 0 : strength;

  const startIdleForScene = (scene: string) => {
    if (!isOnStage(scene)) return;
    const sceneClips = config.clips.get(scene);
    if (!sceneClips?.length) return;
    const elements = new Set<string>();
    for (const clip of sceneClips) {
      if (clip.subject.kind === "element") elements.add(clip.subject.id);
    }
    if (elements.size === 0) return;
    let sceneIdles = idlesByScene.get(scene);
    if (!sceneIdles) {
      sceneIdles = new Map();
      idlesByScene.set(scene, sceneIdles);
    }
    const override = config.idle?.get(scene);
    const now = clock.now();
    let startedAny = false;
    for (const elementId of elements) {
      if (sceneIdles.has(elementId)) continue;
      const wanted =
        override && Object.hasOwn(override, elementId)
          ? override[elementId]
          : "idle";
      if (!wanted) continue;
      const matches = matchingElementClips(sceneClips, elementId, wanted);
      if (matches.length !== 1) continue;
      const clip = matches[0]!;
      if (!clip.repeating && clip.length <= 0) continue;
      const play = ++nextPlay;
      const reduced = readReducedMotion();
      const idleStrength = reduced ? 0 : undefined;
      sceneIdles.set(elementId, {
        play,
        scene,
        element: elementId,
        clip: clip.name,
        end: clip.repeating ? Infinity : now + clip.length,
        reduced,
      });
      config.motion?.play(scene, play, {
        clip: clip.name,
        subject: clip.subject,
        start: now,
        idle: true,
        ...(idleStrength !== undefined && { strength: idleStrength }),
      });
      startedAny = true;
    }
    if (sceneIdles.size === 0) idlesByScene.delete(scene);
    if (startedAny) {
      config.motion?.step(now);
      syncTicker();
    }
  };

  const stopIdleForScene = (scene: string) => {
    const sceneIdles = idlesByScene.get(scene);
    if (!sceneIdles) return;
    for (const idle of sceneIdles.values()) {
      config.motion?.stop(scene, idle.play);
    }
    idlesByScene.delete(scene);
  };

  const tickMotion = (now: number) => {
    const epoch = motionEpoch;
    for (const [scene, sceneIdles] of idlesByScene) {
      for (const [elementId, idle] of sceneIdles) {
        if (now >= idle.end) {
          sceneIdles.delete(elementId);
          config.motion?.end?.(scene, idle.play);
        }
      }
      if (sceneIdles.size === 0) idlesByScene.delete(scene);
    }
    type Due =
      | {
          readonly at: number;
          readonly order: 0;
          readonly play: ActivePlay;
          readonly marker: ClipMarkerFact;
        }
      | {
          readonly at: number;
          readonly order: 1;
          readonly play: ActivePlay;
        };
    const due: Due[] = [];
    for (const active of [...activePlays.values()]) {
      if (active.done) continue;
      const elapsed = now - active.start;
      const clamped = Math.min(elapsed, active.clip.length);
      if (active.clip.markers?.length) {
        for (const marker of active.clip.markers) {
          if (active.markerCursor < marker.at && marker.at <= clamped) {
            due.push({
              at: active.start + marker.at,
              order: 0,
              play: active,
              marker,
            });
          }
        }
      }
      active.markerCursor = Math.max(active.markerCursor, clamped);
      if (now >= active.end) {
        due.push({ at: active.end, order: 1, play: active });
      }
    }
    if (due.length === 0) {
      config.motion?.step(now);
      pruneEase(now);
      syncTicker();
      return;
    }
    due.sort(
      (a, b) => a.at - b.at || a.order - b.order || a.play.play - b.play.play,
    );
    const deliverFrom = (index: number) => {
      for (let i = index; i < due.length; i += 1) {
        if (epoch !== motionEpoch) return;
        const item = due[i]!;
        if (item.play.done) continue;
        if (item.order === 0) {
          const markerPayload: SymbolClipMarkerPayload = {
            ...item.play.payload,
            marker: item.marker.name,
            at: item.marker.at,
          };
          announce("clipMarker", { ...markerPayload });
          if (epoch === motionEpoch && !item.play.done) {
            item.play.onMarker?.(markerPayload);
          }
        } else {
          terminatePlay(item.play, { kind: "finished" });
          if (i + 1 < due.length) {
            void Promise.resolve().then(() => deliverFrom(i + 1));
            return;
          }
        }
      }
      if (epoch === motionEpoch) {
        config.motion?.step(now);
        pruneEase(now);
        syncTicker();
      }
    };
    deliverFrom(0);
  };

  const refuseClip = (
    clip: string,
    subject: Json,
    position: Json,
    play: number,
    reason: "missing" | "refused",
    problem: string,
  ): Data => {
    report?.(new Error(problem));
    return { clip, subject, position, play, reason, problem };
  };

  const startClip = (
    scene: string,
    clip: ClipFact,
    subject: Json,
    position: { readonly column: number; readonly row: number } | undefined,
    play: number,
    blend: number | undefined,
    strength: number | undefined,
    extra?: {
      readonly announceEnd?: boolean;
      readonly onStarted?: (payload: SymbolClipPayload) => void;
      readonly onMarker?: (payload: SymbolClipMarkerPayload) => void;
    },
  ): Promise<SymbolClipResult> => {
    const epoch = motionEpoch;
    const start = clock.now();
    const end = clip.repeating ? Infinity : start + clip.length;
    const payload = {
      clip: clip.name,
      subject,
      position: position ?? null,
      play,
    };
    let resolvePlay!: (data: SymbolClipResult) => void;
    const promise = new Promise<SymbolClipResult>((resolve) => {
      resolvePlay = resolve;
    });
    const active: ActivePlay = {
      play,
      scene,
      clip,
      ...(position && { position }),
      start,
      end,
      payload,
      ...(extra?.announceEnd && { announceEnd: true }),
      ...(extra?.onMarker && { onMarker: extra.onMarker }),
      markerCursor: 0,
      done: false,
      resolve: resolvePlay,
    };
    // Register, lift (if a symbol), and start the play before announcing `clipStarted`
    // or any marker at 0, so listeners can immediately stop it, start another, take
    // the scene off, or snap.
    activePlays.set(play, active);
    if (clip.subject.kind === "symbol" && position) {
      syncLifted(scene, position);
    }
    const playStrength = strengthForStart(strength);
    config.motion?.play(scene, play, {
      clip: clip.name,
      subject: clip.subject,
      start,
      ...(position && { position }),
      ...(blend !== undefined && { blend }),
      ...(playStrength !== undefined && { strength: playStrength }),
    });
    syncTicker();
    announce("clipStarted", payload);
    if (epoch === motionEpoch && !active.done) extra?.onStarted?.(payload);
    if (active.done) return promise;
    if (clip.markers?.length) {
      for (const marker of clip.markers) {
        if (marker.at !== 0) continue;
        if (active.done) return promise;
        const markerPayload: SymbolClipMarkerPayload = {
          ...payload,
          marker: marker.name,
          at: marker.at,
        };
        announce("clipMarker", { ...markerPayload });
        if (epoch === motionEpoch && !active.done) {
          extra?.onMarker?.(markerPayload);
        }
      }
      if (active.done) return promise;
    }
    if (!clip.repeating && clip.length <= 0) {
      terminatePlay(active, { kind: "finished" });
    }
    config.motion?.step(start);
    syncTicker();
    return promise;
  };

  const cancelAll = (restartIdles: boolean) => {
    motionEpoch += 1;
    easeUntilByScene.clear();
    for (const active of [...activePlays.values()]) {
      terminatePlay(active, { kind: "silent" });
    }
    clearLiftedEase(() => true);
    for (const scene of [...idlesByScene.keys()]) {
      stopIdleForScene(scene);
    }
    config.motion?.clear?.();
    if (restartIdles) {
      for (const scene of onStage()) startIdleForScene(scene);
    }
    config.motion?.step(clock.now());
    syncTicker();
  };

  return {
    playClip(data) {
      const play = ++nextPlay;
      const clipName = data["clip"] as string;
      const checked = check(referenceTargetSchema, data["element"]);
      const target =
        checked.ok && "element" in checked.value ? checked.value : undefined;
      const subject: Json = target
        ? { kind: "element", scene: target.scene, element: target.element }
        : null;
      if (!target) {
        return refuseClip(
          clipName,
          subject,
          null,
          play,
          "refused",
          "playClip requires a scene element.",
        );
      }
      const optionProblem = validateBlendAndStrength(
        data["blend"],
        data["strength"],
      );
      if (optionProblem) {
        return refuseClip(
          clipName,
          subject,
          null,
          play,
          "refused",
          optionProblem,
        );
      }
      if (!isOnStage(target.scene)) {
        return refuseClip(
          clipName,
          subject,
          null,
          play,
          "refused",
          `The scene "${target.scene}" is not on stage.`,
        );
      }
      try {
        find(target);
      } catch (error) {
        return refuseClip(
          clipName,
          subject,
          null,
          play,
          "refused",
          error instanceof Error ? error.message : String(error),
        );
      }
      const matches = matchingElementClips(
        config.clips.get(target.scene),
        target.element,
        clipName,
      );
      if (matches.length === 0) {
        return refuseClip(
          clipName,
          subject,
          null,
          play,
          "missing",
          `The element "${target.element}" in scene "${target.scene}" has no clip "${clipName}".`,
        );
      }
      if (matches.length > 1) {
        return refuseClip(
          clipName,
          subject,
          null,
          play,
          "refused",
          `Multiple clips named "${clipName}" exist on element "${target.element}".`,
        );
      }
      return startClip(
        target.scene,
        matches[0]!,
        subject,
        undefined,
        play,
        data["blend"] as number | undefined,
        data["strength"] as number | undefined,
      );
    },
    playSceneClip(data) {
      const play = ++nextPlay;
      const scene = data["scene"] as string;
      const clipName = data["clip"] as string;
      const subject: Json = { kind: "scene", scene };
      const parsedPos = parseReelPosition(data["position"]);
      if (!parsedPos.ok) {
        return refuseClip(
          clipName,
          subject,
          data["position"] ?? null,
          play,
          "refused",
          parsedPos.problem,
        );
      }
      const position = parsedPos.position;
      const positionJson: Json = position ?? null;
      const optionProblem = validateBlendAndStrength(
        data["blend"],
        data["strength"],
      );
      if (optionProblem) {
        return refuseClip(
          clipName,
          subject,
          positionJson,
          play,
          "refused",
          optionProblem,
        );
      }
      if (!isOnStage(scene)) {
        return refuseClip(
          clipName,
          subject,
          positionJson,
          play,
          "refused",
          `The scene "${scene}" is not on stage.`,
        );
      }
      const grid = config.grids?.get(scene);
      if (
        position &&
        grid &&
        (position.column >= grid.columns || position.row >= grid.rows)
      ) {
        return refuseClip(
          clipName,
          subject,
          positionJson,
          play,
          "refused",
          `Position (${position.column}, ${position.row}) is outside the scene grid.`,
        );
      }
      const sceneClips = config.clips.get(scene) ?? [];
      const matches = matchingSceneClips(sceneClips, clipName);
      if (matches.length === 0) {
        const symbolClip = sceneClips.find(
          (clip) => clip.subject.kind === "symbol" && clip.name === clipName,
        );
        return refuseClip(
          clipName,
          subject,
          positionJson,
          play,
          symbolClip ? "refused" : "missing",
          symbolClip
            ? `Symbol clip "${clipName}" is not supported on the stage yet.`
            : `The scene "${scene}" has no clip "${clipName}".`,
        );
      }
      if (matches.length > 1) {
        return refuseClip(
          clipName,
          subject,
          positionJson,
          play,
          "refused",
          `Multiple clips named "${clipName}" exist on scene "${scene}".`,
        );
      }
      const found = matches[0]!;
      if (found.needsPosition && !position) {
        config.motion?.missingPosition?.(scene, found.name, found.subject);
        return refuseClip(
          clipName,
          subject,
          positionJson,
          play,
          "refused",
          `The clip "${clipName}" needs a reel position.`,
        );
      }
      return startClip(
        scene,
        found,
        subject,
        position,
        play,
        data["blend"] as number | undefined,
        data["strength"] as number | undefined,
      );
    },
    playSymbolClip(request) {
      const {
        scene,
        symbol,
        position,
        clip: clipName,
        blend,
        strength,
        dedupe,
        onStarted,
        onMarker,
      } = request;
      const play = ++nextPlay;
      const subject: Json = { kind: "symbol", scene, symbol };
      const finishImmediate = (
        reason: "missing" | "refused",
        problem: string,
      ): Promise<SymbolClipResult> => {
        const result: SymbolClipResult = {
          clip: clipName,
          subject,
          position,
          play,
          reason,
          problem,
        };
        announce("clipEnded", { ...result });
        return Promise.resolve(result);
      };
      const optionProblem = validateBlendAndStrength(blend, strength);
      if (optionProblem) {
        return finishImmediate("refused", optionProblem);
      }
      if (!isOnStage(scene)) {
        return finishImmediate(
          "refused",
          `The scene "${scene}" is not on stage.`,
        );
      }
      const grid = config.grids?.get(scene);
      if (
        !Number.isInteger(position.column) ||
        !Number.isInteger(position.row) ||
        position.column < 0 ||
        position.row < 0 ||
        (grid && (position.column >= grid.columns || position.row >= grid.rows))
      ) {
        return finishImmediate(
          "refused",
          `Position (${position.column}, ${position.row}) is outside the scene grid.`,
        );
      }
      if (symbol === null) {
        return finishImmediate(
          "missing",
          `Cell (${position.column}, ${position.row}) has no symbol to animate.`,
        );
      }
      if (dedupe) {
        const alreadyPlaying = [...activePlays.values()].some(
          (active) =>
            !active.done &&
            active.scene === scene &&
            active.clip.subject.kind === "symbol" &&
            active.clip.subject.id === symbol &&
            active.clip.name === clipName &&
            active.position?.column === position.column &&
            active.position?.row === position.row,
        );
        if (alreadyPlaying) {
          return finishImmediate(
            "refused",
            `Symbol "${symbol}" at (${position.column}, ${position.row}) is already playing "${clipName}".`,
          );
        }
      }
      const matches = matchingSymbolClips(
        config.clips.get(scene),
        symbol,
        clipName,
      );
      if (matches.length === 0) {
        return finishImmediate(
          "missing",
          `Symbol "${symbol}" in scene "${scene}" has no clip "${clipName}".`,
        );
      }
      if (matches.length > 1) {
        return finishImmediate(
          "refused",
          `Multiple clips named "${clipName}" exist on symbol "${symbol}".`,
        );
      }
      return startClip(
        scene,
        matches[0]!,
        subject,
        position,
        play,
        blend,
        strength,
        {
          announceEnd: true,
          ...(onStarted && { onStarted }),
          ...(onMarker && { onMarker }),
        },
      );
    },
    stopSymbolClips(scene, target, clip, cut) {
      const now = clock.now();
      const columnSet =
        target && "columns" in target ? new Set(target.columns) : undefined;
      const position = target && !("columns" in target) ? target : undefined;
      if (target && (cut || columnSet !== undefined)) {
        clearLiftedEase(
          (entry) =>
            entry.scene === scene &&
            (columnSet !== undefined
              ? columnSet.has(entry.position.column)
              : entry.position.column === position?.column &&
                entry.position.row === position?.row),
        );
      }
      // Stop symbol plays and standalone reel/game glow or sheen plays on the target
      // columns/cell; sequences with a block on them run on until they end or are stopped.
      const matched = [...activePlays.values()].filter((active) => {
        if (active.done || active.scene !== scene) return false;
        if (clip !== undefined && active.clip.name !== clip) return false;
        let pos: { readonly column: number; readonly row: number } | undefined;
        if (active.clip.subject.kind === "symbol") {
          pos = active.position;
        } else if (active.clip.reelPlace !== undefined) {
          pos =
            active.clip.reelPlace.kind === "reel"
              ? active.clip.reelPlace
              : active.position;
        } else {
          return false;
        }
        return (
          target === undefined ||
          (columnSet !== undefined
            ? pos !== undefined && columnSet.has(pos.column)
            : pos?.column === position?.column && pos?.row === position?.row)
        );
      });
      if (matched.length === 0) {
        if (cut && target) {
          applyCutResult(
            scene,
            config.motion?.cutSymbolEase?.(scene, target, now),
          );
          config.motion?.step(now);
          syncTicker();
        }
        return;
      }
      const epoch = motionEpoch;
      const keepLifted = !cut && columnSet === undefined;
      const willCut = Boolean(cut && target);
      for (let i = 0; i < matched.length; i += 1) {
        const active = matched[i]!;
        const redraw = !willCut && i === matched.length - 1;
        const easeUntil = terminatePlay(
          active,
          cut
            ? { kind: "stopped", redraw }
            : { kind: "stopped", time: now, keepLifted, redraw },
        );
        if (easeUntil !== undefined && epoch === motionEpoch) {
          recordEaseUntil(scene, easeUntil);
        }
      }
      if (willCut && target && epoch === motionEpoch) {
        applyCutResult(
          scene,
          config.motion?.cutSymbolEase?.(scene, target, now),
        );
      }
      config.motion?.step(now);
      syncTicker();
    },
    cutSymbolEase(scene, position) {
      clearLiftedEase(
        (entry) =>
          entry.scene === scene &&
          entry.position.column === position.column &&
          entry.position.row === position.row,
      );
      const now = clock.now();
      applyCutResult(
        scene,
        config.motion?.cutSymbolEase?.(scene, position, now),
      );
      syncTicker();
    },
    endSymbolClip({ scene, clip, symbol, position, reason, problem }) {
      const play = ++nextPlay;
      const result: SymbolClipResult = {
        clip,
        subject: { kind: "symbol", scene, symbol },
        position,
        play,
        reason,
        problem,
      };
      announce("clipEnded", { ...result });
      return result;
    },
    stopClip(data) {
      const now = clock.now();
      const playNumber = data["play"] as number | undefined;
      if (playNumber !== undefined) {
        const active = activePlays.get(playNumber);
        if (!active) {
          const problem = `No active clip playing #${playNumber}.`;
          report?.(new Error(problem));
          return {
            clip: (data["clip"] as string | undefined) ?? "",
            subject: null,
            position: null,
            play: playNumber,
            problem,
          };
        }
        const epoch = motionEpoch;
        const easeUntil = terminatePlay(active, {
          kind: "stopped",
          time: now,
        });
        if (easeUntil !== undefined && epoch === motionEpoch) {
          recordEaseUntil(active.scene, easeUntil);
        }
        config.motion?.step(now);
        syncTicker();
        return active.payload;
      }
      const rawElement = data["element"];
      const checkedEl =
        rawElement !== undefined
          ? check(referenceTargetSchema, rawElement)
          : undefined;
      const targetEl =
        checkedEl?.ok && "element" in checkedEl.value
          ? checkedEl.value
          : undefined;
      const targetScene = data["scene"] as string | undefined;
      const targetClip = data["clip"] as string | undefined;
      const quiet = data["quiet"] === true;
      const fadeMs =
        typeof data["fadeMs"] === "number" && data["fadeMs"] > 0
          ? data["fadeMs"]
          : undefined;
      const rawPos = data["position"];
      const parsedPos =
        rawPos !== undefined ? parseReelPosition(rawPos) : undefined;
      const targetPos: Json | undefined =
        parsedPos?.ok && parsedPos.position ? parsedPos.position : rawPos;
      const matched = [...activePlays.values()].filter((active) => {
        if (targetEl) {
          if (
            active.clip.subject.kind !== "element" ||
            active.scene !== targetEl.scene ||
            active.clip.subject.id !== targetEl.element
          ) {
            return false;
          }
        }
        if (targetScene !== undefined && active.scene !== targetScene) {
          return false;
        }
        if (targetClip !== undefined && active.clip.name !== targetClip) {
          return false;
        }
        if (
          targetPos !== undefined &&
          !sameJson(active.payload.position, targetPos)
        ) {
          return false;
        }
        return true;
      });
      if (matched.length === 0) {
        const subject = targetEl
          ? {
              kind: "element" as const,
              scene: targetEl.scene,
              element: targetEl.element,
            }
          : targetScene !== undefined
            ? { kind: "scene" as const, scene: targetScene }
            : null;
        if (quiet) {
          return {
            clip: targetClip ?? "",
            subject,
            position: targetPos ?? null,
            play: 0,
          };
        }
        const problem = "No matching clip is playing.";
        report?.(new Error(problem));
        return {
          clip: targetClip ?? "",
          subject,
          position: targetPos ?? null,
          play: 0,
          problem,
        };
      }
      const epoch = motionEpoch;
      for (const active of matched) {
        const easeUntil = terminatePlay(active, {
          kind: "stopped",
          time: now,
          ...(fadeMs !== undefined && { fadeMs }),
        });
        if (easeUntil !== undefined && epoch === motionEpoch) {
          recordEaseUntil(active.scene, easeUntil);
        }
      }
      config.motion?.step(now);
      syncTicker();
      return matched[matched.length - 1]!.payload;
    },
    playing: () =>
      [...activePlays.values()].map(({ payload }) => ({ ...payload })),
    idle: () =>
      [...idlesByScene.values()].flatMap((map) =>
        [...map.values()].map(({ scene, element, clip }) => ({
          scene,
          element,
          clip,
        })),
      ),
    onSceneOn: startIdleForScene,
    onSceneOff(scene) {
      const onScene = [...activePlays.values()].filter(
        (active) => active.scene === scene,
      );
      stopIdleForScene(scene);
      easeUntilByScene.delete(scene);
      for (const active of onScene) {
        terminatePlay(active, { kind: "sceneOff" });
      }
      clearLiftedEase((entry) => entry.scene === scene);
      config.motion?.clear?.(scene);
      config.motion?.step(clock.now());
      syncTicker();
    },
    syncIdles() {
      const reduced = readReducedMotion();
      for (const scene of onStage()) {
        const sceneIdles = idlesByScene.get(scene);
        if (!sceneIdles) continue;
        let mismatch = false;
        for (const idle of sceneIdles.values()) {
          if (idle.reduced !== reduced) {
            mismatch = true;
            break;
          }
        }
        if (mismatch) {
          stopIdleForScene(scene);
          startIdleForScene(scene);
        }
      }
    },
    snap: () => cancelAll(true),
    dispose: () => cancelAll(false),
  };
}
