import { mustPass, type Library } from "mechanaria-engine-core/contract";
import type { Game } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAssets } from "mechanaria-engine-core/systems/frontend/assets";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInInput } from "mechanaria-engine-core/systems/frontend/input";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { createEngine } from "mechanaria-engine-core/walk";
import { roundProblems } from "mechanaria-engine-core/wire";
import {
  reelStripPadding,
  restBoxes,
  type Scene,
} from "mechanaria-engine-frontend/scene";
import {
  createNetwork,
  type Post,
} from "mechanaria-engine-frontend/systems/network";
import { registry } from "./registry.ts";

/** Lets microtasks that wait for no clock settle. */
export const settleMicrotasks = async (turns = 40) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

function elementVisibleAtRest(
  elements: Scene["elements"],
  id: string,
): boolean | undefined {
  for (const el of elements) {
    if (el.id === id) return el.placement.visible;
    if (el.children.length > 0) {
      const nested = elementVisibleAtRest(el.children, id);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function collectParts(
  elements: Scene["elements"],
): Record<string, Record<string, string>> {
  const parts: Record<string, Record<string, string>> = {};
  const walk = (list: Scene["elements"]) => {
    for (const el of list) {
      if (el.children.length > 0) {
        const map: Record<string, string> = {};
        let level: readonly Scene["elements"][number][] = el.children;
        while (level.length > 0) {
          const byName = new Map<string, string[]>();
          for (const child of level) {
            const ids = byName.get(child.name) ?? [];
            ids.push(child.id);
            byName.set(child.name, ids);
          }
          for (const [name, ids] of byName) {
            if (!(name in map) && ids.length === 1) {
              map[name] = ids[0]!;
            }
          }
          level = level.flatMap((child) => child.children);
        }
        if (Object.keys(map).length > 0) parts[el.id] = map;
        walk(el.children);
      }
    }
  };
  walk(elements);
  return parts;
}

export interface HeadlessGameOptions {
  readonly game: Game;
  readonly scenes: Readonly<Record<string, Scene>>;
  readonly post: Post;
  readonly libraries?: readonly Library[];
  readonly reelsCellsByScene?: ReadonlyMap<string, string>;
  readonly kept?: Map<string, string>;
}

/**
 * Opens any Mechanaria game with its real modules and network on stand-in systems
 * driven by a controllable clock.
 */
export function openHeadlessGame({
  game,
  scenes,
  post,
  libraries = registry,
  reelsCellsByScene,
  kept = new Map<string, string>(),
}: HeadlessGameOptions) {
  const clock = createStandInClock();
  const failures: unknown[] = [];
  const report = (failure: unknown) => failures.push(failure);
  const stage = createStandInStage(
    clock.system,
    Object.fromEntries(
      Object.entries(scenes).map(([id, scene]) => {
        const boxes = [...restBoxes(scene)];
        const { opening, columns, rows } = scene.grid;
        const { above, below, blurAbove, blurBelow } = reelStripPadding(scene);
        const reelsEl =
          reelsCellsByScene?.get(id) ??
          (boxes.some(([name]) => name === "reel-cells")
            ? "reel-cells"
            : boxes[0]![0]);
        const portraitBoxes = scene.portrait
          ? restBoxes(scene.portrait)
          : undefined;
        const hasFullPortrait =
          scene.portrait !== undefined &&
          portraitBoxes !== undefined &&
          boxes.every(([name]) => portraitBoxes.has(name));
        return [
          id,
          {
            size: {
              x: 0,
              y: 0,
              width: scene.size.width,
              height: scene.size.height,
            },
            elements: Object.fromEntries(
              boxes.map(([name, { own }]) => [
                name,
                {
                  ...own,
                  visible: elementVisibleAtRest(scene.elements, name) ?? true,
                },
              ]),
            ),
            ...(hasFullPortrait &&
              scene.portrait &&
              portraitBoxes && {
                portrait: {
                  ...(scene.portrait.grid.opening.height !== opening.height && {
                    reelOpening: scene.portrait.grid.opening,
                  }),
                  size: {
                    x: 0,
                    y: 0,
                    width: scene.portrait.size.width,
                    height: scene.portrait.size.height,
                  },
                  elements: Object.fromEntries(
                    boxes.map(([name]) => {
                      const own = portraitBoxes.get(name)!.own;
                      return [
                        name,
                        {
                          ...own,
                          visible:
                            elementVisibleAtRest(
                              scene.portrait!.elements,
                              name,
                            ) ?? true,
                        },
                      ];
                    }),
                  ),
                },
              }),
            reels: {
              element: reelsEl,
              opening,
              columns,
              rows,
              symbols: [...scene.symbols.keys()],
              materials: Object.fromEntries(
                [...scene.symbols].flatMap(([id, { material }]) =>
                  material ? [[id, material]] : [],
                ),
              ),
              stripPadding: { above, below, blurAbove, blurBelow },
            },
            parts: collectParts(scene.elements),
            ...(scene.looks && { looks: [...scene.looks.keys()] }),
            ...(scene.clips && { clips: scene.clips }),
          },
        ];
      }),
    ),
    game.stage,
  );
  const input = createStandInInput();
  const audio = createStandInAudio(clock.system, game.sounds, {
    scenes: game.scenes,
    stage,
  });
  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
    }),
    report,
    validateRound: roundProblems,
    post,
  });
  const graph = mustPass(
    "The graph",
    buildGraph({
      game,
      side: "frontend",
      libraries,
      systems: [clock, stage, audio, input, network, createStandInAssets({})],
      engineFields,
      scenes,
      report,
    }),
  );
  const engine = createEngine({ graph, clock: clock.system, report });
  input.running.listen((event) => {
    if (event === "skipPressed") engine.skip();
  });
  const read = (field: string) => graph.model.reader.read(field);
  return {
    engine,
    network,
    input,
    audio,
    stage,
    graph,
    clock,
    failures,
    model: graph.model.reader,
    read,
    /** Every field of the model. */
    all: () =>
      Object.fromEntries(
        Object.keys(graph.model.fields).map((name) => [name, read(name)]),
      ),
    /** Lets time pass until something is so. Fails when that takes a minute. */
    until: async (isSo: () => boolean) => {
      for (let passed = 0; passed < 60_000; passed += 16) {
        await settleMicrotasks();
        if (isSo()) return;
        clock.advance(16);
      }
      throw new Error("This never comes.");
    },
  };
}
