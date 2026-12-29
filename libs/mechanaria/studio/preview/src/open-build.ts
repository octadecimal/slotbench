import {
  mustPass,
  type Json,
  type Registry,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import { engineFields, type Lifecycle } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import {
  createStandInAssets,
  type Assets,
} from "mechanaria-engine-core/systems/frontend/assets";
import { createStandInInput } from "mechanaria-engine-core/systems/frontend/input";
import { createStandInNetwork } from "mechanaria-engine-core/systems/frontend/network";
import { createEngine } from "mechanaria-engine-core/walk";
import {
  attachSceneMotion,
  type Scene,
} from "mechanaria-engine-frontend/scene";
import { createClock } from "mechanaria-engine-frontend/systems/clock";
import {
  createStage,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";
import { endAll } from "./end-all.ts";
import type { OpenBuild } from "./run-preview.ts";
import type { previewSound } from "./sound.ts";

/** What has a settled and a shown form, as in `win`. */
const values = Object.keys(engineFields).flatMap((field) => {
  const [kind, name] = field.split(".");
  return kind === "settled" && name && `shown.${name}` in engineFields
    ? [name]
    : [];
});

export interface BuildParts {
  readonly place: HTMLElement;
  readonly libraries: Registry;
  readonly scenes: Readonly<Record<string, Scene>>;
  /** Optional raw motion documents by scene id. */
  readonly motions?: Readonly<Record<string, unknown>>;
  /** The files, which every build shares. */
  readonly load: () => Promise<Assets>;
  readonly audio: ReturnType<typeof previewSound>["build"];
  /** Attaches the preview's tools only while this picture is shown. */
  readonly onAppear?: (
    canvas: HTMLCanvasElement,
    stage: PageStage,
  ) => { refresh: () => void; stop: () => void };
}

/** Builds games with the real engine, each on a canvas of its own in `place`. */
export function buildsIn({
  place,
  libraries,
  scenes,
  motions,
  load,
  audio: openAudio,
  onAppear,
}: BuildParts): OpenBuild {
  let preparedScenes: Promise<Readonly<Record<string, Scene>>> | undefined;
  const loadScenes = () => {
    if (!motions) return Promise.resolve(scenes);
    preparedScenes ??= Promise.all(
      Object.entries(scenes).map(async ([id, scene]) => {
        if (!Object.hasOwn(motions, id)) return [id, scene] as const;
        const attached = await attachSceneMotion(scene, () =>
          Promise.resolve({ raw: motions[id] }),
        );
        return [id, attached] as const;
      }),
    ).then((entries) => Object.fromEntries(entries));
    return preparedScenes;
  };
  return async (game, round, changed) => {
    let tools: ReturnType<NonNullable<BuildParts["onAppear"]>> | undefined;
    const taken: (() => void)[] = [];
    // The last first, as each may need those before it.
    const stop = () => endAll(taken.splice(0).toReversed());
    try {
      const [files, readyScenes] = await Promise.all([load(), loadScenes()]);
      const canvas = place.ownerDocument.createElement("canvas");
      // At its full size from the start, because the stage draws at the size it has.
      canvas.style.cssText =
        "position: absolute; inset: 0; width: 100%; height: 100%; visibility: hidden";
      place.prepend(canvas);
      taken.push(() => canvas.remove());

      const clock = createClock();
      taken.push(clock.stop);
      const assets: RunningSystem<Assets> = {
        ...createStandInAssets({}),
        system: files,
      };
      const idle = new Map<string, Readonly<Record<string, string | null>>>();
      for (const [id, entry] of Object.entries(game.scenes)) {
        if (entry.idle) idle.set(id, entry.idle);
      }
      const stage = await createStage({
        canvas,
        clock: clock.system,
        assets: files,
        scenes: readyScenes,
        onStage: game.stage,
        ...(idle.size > 0 && { idle }),
        afterDraw: () => tools?.refresh(),
      });
      taken.push(stage.stop);
      const audio = await openAudio(game, stage, files);
      taken.push(audio.stop, () => audio.cutRound());

      const report = (failure: unknown) => console.error(failure);
      const graph = mustPass(
        "The game",
        buildGraph({
          game,
          side: "frontend",
          libraries,
          systems: [
            clock,
            assets,
            stage,
            audio,
            // Nobody plays it by hand, so nothing here hears a press or asks for a round.
            createStandInInput(),
            createStandInNetwork(() => {}),
          ],
          engineFields,
          scenes: readyScenes,
          report,
        }),
      );
      const engine = createEngine({ graph, clock: clock.system, report });
      taken.push(() => engine.stop());
      engine.start(round.session);
      engine.resumeAt(round.answer, 0);

      const { reader } = graph.model;
      taken.push(
        reader.subscribe(
          [
            "lifecycle",
            "round.cursor",
            "round.events",
            ...values.flatMap((name) => [`settled.${name}`, `shown.${name}`]),
          ],
          () => {
            if (reader.read("lifecycle") === "idle") audio.finishRound();
            changed();
          },
        ),
      );
      taken.push(stage.followScenes(changed));

      return {
        round,
        now: () => ({
          lifecycle: reader.read("lifecycle") as Lifecycle,
          step: reader.read("round.cursor") as number,
          steps: (reader.read("round.events") as readonly Json[]).length,
          values: Object.fromEntries(
            values.map((name) => [
              name,
              {
                settled: reader.read(`settled.${name}`),
                shown: reader.read(`shown.${name}`),
              },
            ]),
          ),
          onStage: stage.running.read("scenes") as readonly string[],
        }),
        jumpTo(step) {
          audio.cutRound();
          engine.jumpTo(step);
        },
        cutSound: () => audio.cutRound(),
        walkOn() {
          if (reader.read("lifecycle") !== "presenting") return;
          audio.startRound();
          engine.walkOn();
        },
        appear() {
          stage.draw();
          canvas.style.removeProperty("visibility");
          if (onAppear) {
            tools = onAppear(canvas, stage);
            taken.push(() => {
              tools?.stop();
              tools = undefined;
            });
          }
        },
        stop,
      };
    } catch (error) {
      stop();
      throw error;
    }
  };
}
