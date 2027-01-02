import type {
  Checked,
  Fields,
  ModelReader,
  ModuleContext,
  Problem,
  Registry,
  Running,
  RunningSystem,
  SystemContract,
} from "../contract/index.ts";
import {
  faceOfGroup,
  own,
  type Game,
  type GraphSide,
  type World,
} from "../document/index.ts";
import { createModel, type Model } from "../model/index.ts";
import {
  createRunner,
  eventOf,
  type Run,
  type Scope,
  type Target,
} from "../orchestration/index.ts";
import { clock } from "../systems/clock/index.ts";
import { stage, type StageRun } from "../systems/frontend/stage/index.ts";
import {
  answersTo,
  inPhases,
  stepsOfAnswers,
  type Owned,
  type Phases,
  type RoundAnswers,
  type RoundEvent,
} from "./answers.ts";
import { fieldsSetByRound } from "./blocks-in.ts";
import {
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
} from "./resolve.ts";
import { runGroup, type GroupTarget } from "./run-group.ts";
import type { SceneTrees } from "./scene-tree.ts";

/** What an app gives to run its side of a game. */
export interface GraphParts {
  /** A document that `checkGame` has passed. */
  readonly game: Game;
  readonly side: GraphSide;
  /** The app's registry. */
  readonly libraries: Registry;
  /** Every system of the side, with the clock. No other graph may use them. */
  readonly systems: readonly RunningSystem<unknown>[];
  readonly engineFields: Fields;
  /** The tree of each scene that a reference names. The backend has none. */
  readonly scenes?: SceneTrees;
  /**
   * The player's language, once it is known. Until then a word is shown by its key. It is
   * the model's `session.language` when nothing is given.
   */
  readonly language?: () => string | undefined;
  /**
   * Hears of a failure that nobody else is told of: in what answers an event from
   * outside the round, in a trigger that nothing waits for, or in a snap. Also hears of
   * each word that the player's language lacks, once.
   */
  readonly report: (failure: unknown) => void;
}

/** One side of a game, running. */
export interface Graph {
  /** Only the engine and orchestrations write to it. */
  readonly model: Model;
  /** What the top group's orchestrations can reach, such as `reelSet` or `audio`. */
  readonly scope: Scope;
  /** The references that are not set. */
  readonly warnings: readonly Problem[];
  /** The model fields that the answers to the recorded round may set. */
  readonly fieldsSetByRound: readonly string[];
  /** Remembers the display state that a jump can replay from the start of a round. */
  rememberDisplay(): () => void;
  /**
   * What answers a recorded event, and how many of those that follow it claims. The
   * amounts in the events are already in minor units.
   */
  readonly answersTo: (
    event: RoundEvent,
    following?: readonly RoundEvent[],
  ) => RoundAnswers;
  /** Starts all answers, phase by phase, as one run. Whoever starts it handles `done`. */
  readonly start: (phases: Phases) => Run;
  /**
   * Draws every system and then every module from the model, each once no run has a
   * trigger going on it. What `first` stops and sets is drawn along with them, and not
   * one more time.
   */
  readonly snap: (first?: () => void) => void;
  /** Lets what rolls on without an end come to rest in its own way. */
  readonly rest: () => void;
  /** Ends every run and listens to nothing any more. It cannot start again. */
  readonly stop: () => void;
}

/** Turns one graph of a game document into running modules, or says what is wrong. */
export function buildGraph(parts: GraphParts): Checked<Graph> {
  const { game, side, libraries, systems, engineFields, scenes = {} } = parts;
  const world: World = {
    libraries,
    systems: systems.map(({ contract }) => contract.descriptor),
    engineFields,
  };
  const { top, fields, problems, warnings } = resolveGraph(
    game,
    side,
    world,
    scenes,
  );
  if (problems.length > 0) return { ok: false, problems };
  const model = createModel({ ...engineFields, ...fields });
  return { ok: true, value: runGraph(parts, world, top, model, warnings) };
}

function runGraph(
  { game, systems, language, report }: GraphParts,
  world: World,
  top: ResolvedGroup,
  model: Model,
  warnings: readonly Problem[],
): Graph {
  const system = <System>({ descriptor }: SystemContract<System>): System => {
    const found = systems.find(
      ({ contract }) => contract.descriptor.name === descriptor.name,
    );
    if (!found) throw new Error(`There is no system "${descriptor.name}".`);
    return found.system as System;
  };
  const runner = createRunner({ model, clock: system(clock), report });

  let stopped = false;
  /** What to call off when the graph stops. */
  const listening = new Set<() => void>();

  // Hold one reducedMotion value for each running round (waiting/presenting) across clips and modules;
  // live when idle, preserved on mid-round jumps, re-read on each new spin or replay of a finished round.
  const stageRun = systems.find(
    (entry): entry is StageRun =>
      entry.contract.descriptor.name === stage.descriptor.name &&
      "holdReducedMotion" in entry,
  );
  if (stageRun && own(model.fields, "lifecycle")) {
    let lastLifecycle = model.reader.read("lifecycle");
    const syncMotion = () => {
      const next = model.reader.read("lifecycle");
      if (next === "waiting") {
        stageRun.holdReducedMotion(true);
      } else if (next === "presenting") {
        if (lastLifecycle !== "waiting" && lastLifecycle !== "presenting") {
          stageRun.holdReducedMotion(true);
        }
      } else {
        stageRun.holdReducedMotion(false);
      }
      lastLifecycle = next;
    };
    syncMotion();
    listening.add(model.reader.subscribe(["lifecycle"], syncMotion));
    if (own(model.fields, "round.events")) {
      listening.add(
        model.reader.subscribe(["round.events"], () => {
          if (model.reader.read("lifecycle") === "presenting") {
            stageRun.holdReducedMotion(true);
          }
        }),
      );
    }
    listening.add(() => stageRun.holdReducedMotion(false));
  }

  const reader: ModelReader = Object.freeze({
    read: (field: string) => model.reader.read(field),
    subscribe(names: readonly string[], listener: () => void) {
      const stop = model.reader.subscribe(names, listener);
      listening.add(stop);
      return () => {
        listening.delete(stop);
        stop();
      };
    },
  });
  const languageNow = () => {
    if (language) return language() ?? "";
    const field = "session.language";
    const spoken = own(model.fields, field) && model.reader.read(field);
    return typeof spoken === "string" ? spoken : "";
  };
  const missing = new Set<string>();
  const word = (key: string) => {
    const spoken = languageNow();
    const found = own(own(game.text, spoken), key);
    if (found !== undefined || spoken === "") return found ?? key;
    const message = `The text table has no word "${key}" in "${spoken}".`;
    if (!missing.has(message)) report(new Error(message));
    missing.add(message);
    return key;
  };

  /** Every orchestration, the outer groups first. */
  const owned: Owned[] = [];

  const runModule = ({
    library,
    settings,
    references,
  }: ResolvedModule): Target => {
    const context: ModuleContext = {
      settings,
      references,
      model: reader,
      word,
      system,
    };
    return { offer: library.descriptor, running: library.create(context) };
  };

  /** Also gives everything that runs inside the group, groups before their modules. */
  const runInside = ({
    group,
    children: inside,
  }: ResolvedGroup): {
    target: GroupTarget;
    scope: Scope;
    everything: Running[];
  } => {
    const targets: Record<string, Target> = Object.fromEntries(
      systems.map(({ contract: { descriptor }, running }) => [
        descriptor.name,
        { offer: descriptor, running },
      ]),
    );
    const scope: Scope = { targets, orchestrations: group.orchestrations };
    const mine = Object.entries(group.orchestrations).map(
      ([name, orchestration]): Owned => ({ name, orchestration, scope }),
    );
    owned.push(...mine);

    const children: Record<string, Target> = {};
    const everything: Running[] = [];
    for (const [name, child] of Object.entries(inside)) {
      if ("library" in child) {
        const target = runModule(child);
        children[name] = target;
        targets[name] = target;
        everything.push(target.running);
      } else {
        const { target, everything: deeper } = runInside(child);
        children[name] = target;
        reachThrough(name, target, targets);
        everything.push(target.running, ...deeper);
      }
    }
    const target = runGroup({
      group,
      offer: faceOfGroup(group, world),
      children,
      everything,
      stepsFor: (trigger, data) =>
        stepsOfAnswers(
          inPhases(
            mine.filter(
              ({ orchestration: { on } }) =>
                on && "trigger" in on && on.trigger === trigger,
            ),
            () => ({ event: data }),
          ),
          model,
        ),
      runner,
    });
    listening.add(target.stop);
    return { target, scope, everything };
  };

  const { scope, everything } = runInside(top);
  const runPhases = (phases: Phases) =>
    runner.startSteps(stepsOfAnswers(phases, model));
  const start = (phases: Phases) => {
    stageRun?.resumeWalk?.();
    return runPhases(phases);
  };
  for (const [running, answered] of eventsOutsideTheRound(owned)) {
    const stop = running.listen((event, data) => {
      const answering = answered.get(event);
      if (!answering || stopped) return;
      const phases = inPhases(answering, () => ({ event: data }));
      runPhases(phases).done.catch(report);
    });
    listening.add(stop);
  }

  const drawn = [...systems.map(({ running }) => running), ...everything];

  return {
    model,
    scope,
    warnings,
    fieldsSetByRound: fieldsSetByRound(top),
    rememberDisplay() {
      const restore = drawn.flatMap(({ replay }) =>
        replay ? [replay.remember()] : [],
      );
      return () => {
        for (const one of restore) one();
      };
    },
    answersTo: (event, following = []) => answersTo(event, following, owned),
    start,
    snap: (first) => runner.snap(drawn, first),
    rest() {
      for (const running of drawn) {
        try {
          running.rest?.();
        } catch (failure) {
          report(failure);
        }
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const stop of listening) stop();
      runner.stop(drawn);
    },
  };
}

/** Names a group and the children it exposes, as in `winPresentation.counter`. */
function reachThrough(
  name: string,
  target: Target,
  targets: Record<string, Target>,
): void {
  targets[name] = target;
  for (const [inner, child] of Object.entries(target.behind?.children ?? {})) {
    reachThrough(`${name}.${inner}`, child, targets);
  }
}

/** The orchestrations that an event of a module or system starts, by who announces it. */
function eventsOutsideTheRound(
  owned: readonly Owned[],
): Map<Running, Map<string, Owned[]>> {
  const found = new Map<Running, Map<string, Owned[]>>();
  for (const one of owned) {
    const { on } = one.orchestration;
    if (!on || !("target" in on)) continue;
    const { running, event } = eventOf(on.target, on.event, one.scope);
    const events = found.get(running) ?? new Map<string, Owned[]>();
    events.set(event, [...(events.get(event) ?? []), one]);
    found.set(running, events);
  }
  return found;
}
