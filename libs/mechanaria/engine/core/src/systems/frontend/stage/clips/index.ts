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
  type ClipFact,
  type ClipMarkerFact,
  type ClipSubject,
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
  /** Stops a clip in the player. Omit `time` on snap/sceneOff/dispose for an immediate cut. */
  stop(scene: string, play: number, time?: number): void;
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
  stopClip(data: Data): Data;
  playing(): Json;
  idle(): Json;
  onSceneOn(scene: string): void;
  onSceneOff(scene: string): void;
  snap(): void;
  dispose(): void;
}

interface ActivePlay {
  readonly play: number;
  readonly scene: string;
  readonly clip: ClipFact;
  readonly start: number;
  readonly end: number;
  readonly payload: {
    readonly clip: string;
    readonly subject: Json;
    readonly position: Json;
    readonly play: number;
  };
  markerCursor: number;
  done: boolean;
  readonly resolve: (data: Data) => void;
}

interface ActiveIdle {
  readonly play: number;
  readonly scene: string;
  readonly element: string;
  readonly clip: string;
  readonly end: number;
}

function parsePosition(value: Json | undefined):
  | {
      readonly ok: true;
      readonly position?: { readonly column: number; readonly row: number };
    }
  | { readonly ok: false; readonly problem: string } {
  if (value === undefined || value === null) return { ok: true };
  let column: unknown;
  let row: unknown;
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    if (items.length !== 2) {
      return {
        ok: false,
        problem: "The reel position must be { column, row } or [column, row].",
      };
    }
    column = items[0];
    row = items[1];
  } else if (typeof value === "object") {
    ({ column, row } = value as Record<string, unknown>);
  } else {
    return {
      ok: false,
      problem: "The reel position must be { column, row } or [column, row].",
    };
  }
  if (
    typeof column !== "number" ||
    typeof row !== "number" ||
    !Number.isInteger(column) ||
    !Number.isInteger(row) ||
    column < 0 ||
    row < 0
  ) {
    return {
      ok: false,
      problem:
        "The reel position must have non-negative integer column and row.",
    };
  }
  return { ok: true, position: { column, row } };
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
  const { clock, isOnStage, onStage, find, announce, report } = deps;
  let nextPlay = 0;
  let motionEpoch = 0;
  let stopMotionTicker: (() => void) | undefined;
  const activePlays = new Map<number, ActivePlay>();
  const idlesByScene = new Map<string, Map<string, ActiveIdle>>();

  const syncTicker = () => {
    const needed = activePlays.size > 0 || idlesByScene.size > 0;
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
      | { readonly kind: "stopped" | "sceneOff"; readonly time?: number }
      | { readonly kind: "silent" },
  ) => {
    if (active.done) return;
    active.done = true;
    activePlays.delete(active.play);
    if (outcome.kind === "finished") {
      config.motion?.end?.(active.scene, active.play);
      active.resolve({ ...active.payload, reason: "finished" });
    } else if (outcome.kind === "silent") {
      config.motion?.stop(active.scene, active.play);
    } else {
      config.motion?.stop(active.scene, active.play, outcome.time);
      active.resolve({ ...active.payload, reason: outcome.kind });
    }
  };

  // A clip reads reducedMotion when it starts and keeps that strength until it ends; the stage knows no rounds.
  const strengthForStart = (strength?: number): number | undefined =>
    config.reducedMotion?.() ? 0 : strength;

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
      sceneIdles.set(elementId, {
        play,
        scene,
        element: elementId,
        clip: clip.name,
        end: clip.repeating ? Infinity : now + clip.length,
      });
      const idleStrength = strengthForStart();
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
          announce("clipMarker", {
            ...item.play.payload,
            marker: item.marker.name,
            at: item.marker.at,
          });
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
  ): Promise<Data> => {
    const start = clock.now();
    const end = clip.repeating ? Infinity : start + clip.length;
    const payload = {
      clip: clip.name,
      subject,
      position: position ?? null,
      play,
    };
    let resolvePlay!: (data: Data) => void;
    const promise = new Promise<Data>((resolve) => {
      resolvePlay = resolve;
    });
    const active: ActivePlay = {
      play,
      scene,
      clip,
      start,
      end,
      payload,
      markerCursor: 0,
      done: false,
      resolve: resolvePlay,
    };
    // Register and start the play before announcing `clipStarted` or any marker at 0,
    // so listeners can immediately stop it, start another, take the scene off, or snap.
    activePlays.set(play, active);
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
    if (active.done) return promise;
    if (clip.markers?.length) {
      for (const marker of clip.markers) {
        if (marker.at !== 0) continue;
        if (active.done) return promise;
        announce("clipMarker", {
          ...payload,
          marker: marker.name,
          at: marker.at,
        });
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
    for (const active of [...activePlays.values()]) {
      terminatePlay(active, { kind: "silent" });
    }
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
      const parsedPos = parsePosition(data["position"]);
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
        terminatePlay(active, { kind: "stopped", time: now });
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
      const targetPos = data["position"];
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
        const problem = "No matching clip is playing.";
        report?.(new Error(problem));
        return {
          clip: targetClip ?? "",
          subject: targetEl
            ? {
                kind: "element",
                scene: targetEl.scene,
                element: targetEl.element,
              }
            : targetScene !== undefined
              ? { kind: "scene", scene: targetScene }
              : null,
          position: targetPos ?? null,
          play: 0,
          problem,
        };
      }
      for (const active of matched) {
        terminatePlay(active, { kind: "stopped", time: now });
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
      for (const active of onScene) {
        terminatePlay(active, { kind: "sceneOff" });
      }
      config.motion?.clear?.(scene);
      config.motion?.step(clock.now());
      syncTicker();
    },
    snap: () => cancelAll(true),
    dispose: () => cancelAll(false),
  };
}
