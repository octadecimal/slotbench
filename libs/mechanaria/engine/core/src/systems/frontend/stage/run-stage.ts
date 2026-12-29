import {
  check,
  createRunning,
  mustPass,
  referenceTargetSchema,
  type Data,
  type RunningSystem,
} from "../../../contract/index.ts";
import type { Clock } from "../../clock/index.ts";
import {
  stage,
  type Stage,
  type StageElement,
  type StagePart,
} from "./contract.ts";
import type { elementFinder } from "./find.ts";

export interface RestingElement extends StageElement {
  show(visible: boolean, byTrigger?: boolean): void;
  resetVisibility(): void;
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
  report?(failure: Error): void;
  readonly reducedMotion?: () => boolean;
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
}

interface Motion {
  /** Stops it where it is, and never says that it finished. */
  readonly cancel: () => void;
  readonly end: () => void;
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
    const others = display.onStage.filter((id) => id !== scene);
    arrange(others.toSpliced(position, 0, scene));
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

  for (const [scene, look] of parts.initialLooks ?? []) setLook(scene, look);
  for (const scene of parts.onStage.toReversed()) place(scene, 0);

  return {
    contract: stage,
    system: {
      element: find,
      get reducedMotion() {
        return parts.reducedMotion?.() ?? false;
      },
    },
    followScenes(listener) {
      listener(display.onStage);
      following.add(listener);
      return () => following.delete(listener);
    },
    running: {
      ...createRunning(stage.descriptor, () => ({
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
            mustBeOn(scene as string);
            arrange(display.onStage.filter((id) => id !== scene));
            return { scene: scene as string };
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
        },
        reads: {
          scenes: () => display.onStage,
          look: ({ scene }) => display.looks.get(scene as string) ?? null,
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
        },
      })),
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
