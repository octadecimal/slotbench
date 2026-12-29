import {
  check,
  createRunning,
  mustPass,
  referenceTargetSchema,
  sameJson,
  type Data,
  type Json,
  type RunningSystem,
} from "../../../contract/index.ts";
import type { Clock } from "../../clock/index.ts";
import {
  stage,
  type ClipFact,
  type ClipMarkerFact,
  type ClipSubject,
  type Stage,
  type StageElement,
  type StagePart,
} from "./contract.ts";
import type { elementFinder } from "./find.ts";

export interface RestingElement extends StageElement {
  show(visible: boolean, byTrigger?: boolean): void;
  resetVisibility(): void;
}

export interface StageMotionPlay {
  readonly clip: string;
  readonly subject: ClipSubject;
  readonly start: number;
  readonly position?: { readonly column: number; readonly row: number };
  readonly blend?: number;
  readonly strength?: number;
  readonly idle?: boolean;
}

/** Hooks that connect `runStage`'s clip timing and events to the real Pixi player. */
export interface StageMotionHooks {
  /** Starts a clip in the player (including background idle clips). */
  play(scene: string, play: number, options: StageMotionPlay): void;
  /** Stops a clip in the player. Omit `time` on snap/sceneOff/dispose for an immediate cut. */
  stop(scene: string, play: number, time?: number): void;
  /** Releases tracking for a clip that ended naturally (keeping its blend-out in the player). */
  end?(scene: string, play: number): void;
  /** Called after markers and ends up to `now` have been dispatched; schedules one draw. */
  step(now: number): void;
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
  showLook?(scene: string, look: string | undefined): void;
  /** Plain clip facts for each scene that carries animations. */
  readonly clips?: ReadonlyMap<string, readonly ClipFact[]>;
  /** Per-scene idle clip overrides by element id. Null disables idle; omitted defaults to `idle`. */
  readonly idle?: ReadonlyMap<string, Readonly<Record<string, string | null>>>;
  /** Grid dimensions per scene, for checking reel positions on scene clips. */
  readonly grids?: ReadonlyMap<
    string,
    { readonly columns: number; readonly rows: number }
  >;
  readonly motion?: StageMotionHooks;
  report?(failure: Error): void;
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
  /** Stops all motions, clips and idle loops without restarting idles. */
  readonly dispose?: () => void;
}

interface Motion {
  /** Stops it where it is, and never says that it finished. */
  readonly cancel: () => void;
  readonly end: () => void;
}

interface ActivePlay {
  readonly play: number;
  readonly scene: string;
  readonly clip: ClipFact;
  readonly start: number;
  readonly end: number;
  readonly position:
    { readonly column: number; readonly row: number } | undefined;
  readonly payload: {
    readonly clip: string;
    readonly subject: Json;
    readonly position: Json;
    readonly play: number;
  };
  markerCursor: number;
  done: boolean;
  readonly finish: (reason: string) => void;
}

interface ActiveIdle {
  readonly play: number;
  readonly scene: string;
  readonly element: string;
  readonly clip: string;
  readonly start: number;
}

function parsePosition(value: Json | undefined):
  | {
      readonly ok: true;
      readonly position?: { readonly column: number; readonly row: number };
    }
  | { readonly ok: false; readonly problem: string } {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "The reel position must be { column, row }." };
  }
  const { column, row } = value as Record<string, unknown>;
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

/** Gives a stage its triggers. */
export function runStage(parts: StageParts): StageRun {
  const { element: find, clock } = parts;
  const display = {
    onStage: [] as readonly string[],
    looks: new Map<string, string>(),
  };
  const following = new Set<(onStage: readonly string[]) => void>();
  const motions = {
    move: new Map<StagePart, Motion>(),
    fade: new Map<StagePart, Motion>(),
  };
  // What a snap returns to rest. The rest is as a module placed it.
  const changed = {
    move: new Set<RestingElement>(),
    fade: new Set<RestingElement>(),
    show: new Set<RestingElement>(),
  };

  let nextPlay = 0;
  let motionEpoch = 0;
  let stopMotionTicker: (() => void) | undefined;
  let announceEvent: (event: string, data?: Data) => void = () => {};
  const activePlays = new Map<number, ActivePlay>();
  const idlesByScene = new Map<string, Map<string, ActiveIdle>>();

  const totalIdles = () => {
    let count = 0;
    for (const map of idlesByScene.values()) count += map.size;
    return count;
  };

  const syncTicker = () => {
    const needed = activePlays.size > 0 || totalIdles() > 0;
    if (needed && !stopMotionTicker) {
      stopMotionTicker = clock.eachFrame((now) => tickMotion(now));
    } else if (!needed && stopMotionTicker) {
      stopMotionTicker();
      stopMotionTicker = undefined;
    }
  };

  const finishActive = (active: ActivePlay, reason: string) => {
    if (active.done) return;
    active.done = true;
    activePlays.delete(active.play);
    parts.motion?.end?.(active.scene, active.play);
    active.finish(reason);
  };

  const stopActive = (active: ActivePlay, time?: number) => {
    if (active.done) return;
    active.done = true;
    activePlays.delete(active.play);
    parts.motion?.stop(active.scene, active.play, time);
    active.finish(time === undefined ? "snapped" : "stopped");
  };

  const findElementClips = (scene: string, elementId: string, name: string) =>
    (parts.clips?.get(scene) ?? []).filter(
      (clip) =>
        clip.subject.kind === "element" &&
        clip.subject.id === elementId &&
        clip.name === name,
    );

  const startIdleForScene = (scene: string) => {
    if (!display.onStage.includes(scene)) return;
    const sceneClips = parts.clips?.get(scene);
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
    const override = parts.idle?.get(scene);
    const now = clock.now();
    let startedAny = false;
    for (const elementId of elements) {
      if (sceneIdles.has(elementId)) continue;
      const wanted =
        override && Object.hasOwn(override, elementId)
          ? override[elementId]
          : "idle";
      if (!wanted) continue;
      const matches = findElementClips(scene, elementId, wanted);
      if (matches.length !== 1) continue;
      const clip = matches[0]!;
      const play = ++nextPlay;
      const idle: ActiveIdle = {
        play,
        scene,
        element: elementId,
        clip: clip.name,
        start: now,
      };
      sceneIdles.set(elementId, idle);
      parts.motion?.play(scene, play, {
        clip: clip.name,
        subject: clip.subject,
        start: now,
        idle: true,
      });
      startedAny = true;
    }
    if (sceneIdles.size === 0) idlesByScene.delete(scene);
    if (startedAny) {
      parts.motion?.step(now);
      syncTicker();
    }
  };

  const stopIdleForScene = (scene: string) => {
    const sceneIdles = idlesByScene.get(scene);
    if (!sceneIdles) return;
    for (const idle of sceneIdles.values()) {
      parts.motion?.stop(scene, idle.play);
    }
    idlesByScene.delete(scene);
  };

  const tickMotion = (now: number) => {
    const epoch = motionEpoch;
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
      parts.motion?.step(now);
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
          announceEvent("clipMarker", {
            ...item.play.payload,
            marker: item.marker.name,
            at: item.marker.at,
          });
        } else {
          finishActive(item.play, "finished");
          if (i + 1 < due.length) {
            // Let `createRunning` announce this clip's `clipEnded` before any later
            // marker or end in the same frame runs.
            void Promise.resolve().then(() => deliverFrom(i + 1));
            return;
          }
        }
      }
      if (epoch === motionEpoch) {
        parts.motion?.step(now);
        syncTicker();
      }
    };
    deliverFrom(0);
  };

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
    if (!wasOn) startIdleForScene(scene);
  };
  const mustBeOn = (scene: string) => {
    if (!display.onStage.includes(scene)) {
      throw new Error(`The scene "${scene}" is not on stage.`);
    }
  };

  const setLook = (scene: string, look: string | undefined): Data => {
    const data = { scene, ...(look === undefined ? {} : { look }) };
    const problem = !parts.scenes.includes(scene)
      ? `There is no scene "${scene}".`
      : look !== undefined && !parts.looks?.get(scene)?.has(look)
        ? `The scene "${scene}" has no look "${look}".`
        : undefined;
    if (problem) {
      parts.report?.(new Error(problem));
      return { ...data, problem };
    }
    if (look !== display.looks.get(scene)) {
      parts.showLook?.(scene, look);
      if (look === undefined) display.looks.delete(scene);
      else display.looks.set(scene, look);
    }
    return data;
  };

  /** Calls `step` with 0 to 1 as time passes. A new motion ends the one before it. */
  const animate = (
    kind: keyof typeof motions,
    part: StagePart,
    ms: number,
    step: (share: number) => void,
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
        motions[kind].delete(part);
        resolve();
      };
      motions[kind].set(part, { cancel, end });
    });
  };

  const refuseClip = (
    clip: string,
    subject: Json,
    position: Json,
    play: number,
    reason: "missing" | "refused",
    problem: string,
  ): Data => {
    parts.report?.(new Error(problem));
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
  ): Data | Promise<Data> => {
    const start = clock.now();
    const end = clip.repeating ? Infinity : start + clip.length;
    const payload = {
      clip: clip.name,
      subject,
      position: position ?? null,
      play,
    };
    parts.motion?.play(scene, play, {
      clip: clip.name,
      subject: clip.subject,
      start,
      ...(position && { position }),
      ...(blend !== undefined && { blend }),
      ...(strength !== undefined && { strength }),
    });
    announceEvent("clipStarted", payload);
    if (clip.markers?.length) {
      for (const marker of clip.markers) {
        if (marker.at === 0) {
          announceEvent("clipMarker", {
            ...payload,
            marker: marker.name,
            at: marker.at,
          });
        }
      }
    }
    if (!clip.repeating && clip.length <= 0) {
      parts.motion?.end?.(scene, play);
      parts.motion?.step(start);
      return { ...payload, reason: "finished" };
    }
    return new Promise<Data>((resolve) => {
      const active: ActivePlay = {
        play,
        scene,
        clip,
        start,
        end,
        position,
        payload,
        markerCursor: 0,
        done: false,
        finish(reason) {
          resolve({ ...payload, reason });
        },
      };
      activePlays.set(play, active);
      parts.motion?.step(start);
      syncTicker();
    });
  };

  const validateBlendAndStrength = (
    blend: unknown,
    strength: unknown,
  ): string | undefined => {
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
  };

  const cancelAllClips = (restartIdles: boolean) => {
    motionEpoch += 1;
    for (const active of [...activePlays.values()]) {
      stopActive(active);
    }
    for (const scene of [...idlesByScene.keys()]) {
      stopIdleForScene(scene);
    }
    if (restartIdles) {
      for (const scene of display.onStage) startIdleForScene(scene);
    }
    parts.motion?.step(clock.now());
    syncTicker();
  };

  const running = createRunning(stage.descriptor, (announce) => {
    announceEvent = announce;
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
          for (const active of [...activePlays.values()]) {
            if (active.scene !== id) continue;
            active.done = true;
            activePlays.delete(active.play);
            parts.motion?.stop(id, active.play);
            active.finish("sceneOff");
          }
          stopIdleForScene(id);
          arrange(display.onStage.filter((other) => other !== id));
          parts.motion?.step(clock.now());
          syncTicker();
          return { scene: id };
        },
        reorder({ scene, position }) {
          mustBeOn(scene as string);
          place(scene as string, position as number);
          return { scene: scene as string };
        },
        setLook({ scene, look }) {
          return setLook(scene as string, look as string | undefined);
        },
        async move(data) {
          const [part, element] = change("move", data);
          const { x, y } = part.pose;
          await animate("move", part, data["ms"] as number, (share) =>
            part.move(
              x + ((data["x"] as number) - x) * share,
              y + ((data["y"] as number) - y) * share,
            ),
          );
          return element;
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
          const play = ++nextPlay;
          const clipName = data["clip"] as string;
          const checked = check(referenceTargetSchema, data["element"]);
          const target =
            checked.ok && "element" in checked.value
              ? checked.value
              : undefined;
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
          if (!display.onStage.includes(target.scene)) {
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
          const matches = findElementClips(
            target.scene,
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
          if (!display.onStage.includes(scene)) {
            return refuseClip(
              clipName,
              subject,
              positionJson,
              play,
              "refused",
              `The scene "${scene}" is not on stage.`,
            );
          }
          const grid = parts.grids?.get(scene);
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
          const sceneClips = parts.clips?.get(scene) ?? [];
          const matches = sceneClips.filter(
            (clip) => clip.subject.kind === "scene" && clip.name === clipName,
          );
          if (matches.length === 0) {
            const symbolClip = sceneClips.find(
              (clip) =>
                clip.subject.kind === "symbol" && clip.name === clipName,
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
              parts.report?.(new Error(problem));
              return {
                clip: (data["clip"] as string | undefined) ?? "",
                subject: null,
                position: null,
                play: playNumber,
                problem,
              };
            }
            stopActive(active, now);
            parts.motion?.step(now);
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
            parts.report?.(new Error(problem));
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
          for (const active of matched) stopActive(active, now);
          parts.motion?.step(now);
          syncTicker();
          return matched[matched.length - 1]!.payload;
        },
      },
      reads: {
        scenes: () => display.onStage,
        look: ({ scene }) => display.looks.get(scene as string) ?? null,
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
      },
      snap() {
        for (const running of Object.values(motions)) {
          for (const { cancel } of running.values()) cancel();
          running.clear();
        }
        for (const part of changed.move) part.move(0, 0);
        for (const part of changed.fade) part.fade(1);
        for (const part of changed.show) part.resetVisibility();
        for (const parts of Object.values(changed)) parts.clear();
        cancelAllClips(true);
      },
    };
  });

  for (const [scene, look] of parts.initialLooks ?? []) setLook(scene, look);
  for (const scene of parts.onStage.toReversed()) place(scene, 0);

  return {
    contract: stage,
    system: { element: find },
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
      cancelAllClips(false);
    },
    running: {
      ...running,
      replay: {
        remember() {
          const before = new Map(display.looks);
          return () => {
            for (const scene of new Set([
              ...display.looks.keys(),
              ...before.keys(),
            ])) {
              setLook(scene, before.get(scene));
            }
          };
        },
        apply(trigger, { scene, look }) {
          if (trigger === "setLook")
            setLook(scene as string, look as string | undefined);
        },
      },
    },
  };
}
