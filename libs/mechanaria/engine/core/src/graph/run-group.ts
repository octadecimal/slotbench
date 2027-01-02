import {
  createRunning,
  type Data,
  type Group,
  type Offer,
  type Running,
} from "../contract/index.ts";
import { nameOutside, own } from "../document/index.ts";
import type {
  Begun,
  Behind,
  Exposed,
  Run,
  Runner,
  Steps,
  Target,
} from "../orchestration/index.ts";

/** A group as something that an orchestration outside it can name. */
export interface GroupTarget extends Target {
  /** Stops passing on the events of its children. */
  readonly stop: () => void;
}

/**
 * Runs a group behind the same interface as a module. A run does not go through that
 * interface: `behind` takes it to the child, or to the group's own orchestrations.
 */
export function runGroup({
  group,
  offer,
  children,
  everything,
  stepsFor,
  runner,
}: {
  readonly group: Group;
  readonly offer: Offer;
  readonly children: Readonly<Record<string, Target>>;
  /** Every module and group inside it, at any depth, a group before what is in it. */
  readonly everything: readonly Running[];
  /** The steps of what answers one of the group's own triggers. */
  readonly stepsFor: (trigger: string, data: Data) => Steps;
  readonly runner: Runner;
}): GroupTarget {
  const { exposes } = group;
  const child = (name: string) => {
    const target = own(children, name);
    if (!target) throw new Error(`The group has no child "${name}".`);
    return target;
  };

  const triggers: Record<string, Exposed> = {};
  const events: Record<string, Exposed> = {};
  for (const [name, exposure] of Object.entries(exposes.events)) {
    events[name] = { target: child(exposure.child), name: exposure.event };
  }
  for (const [name, exposure] of Object.entries(exposes.triggers)) {
    const target = child(exposure.child);
    triggers[name] = { target, name: exposure.trigger };
    const finishes = own(target.offer.triggers, exposure.trigger)?.finishes;
    if (finishes === undefined) continue;
    events[nameOutside(group, exposure.child, finishes)] = {
      target,
      name: finishes,
    };
  }

  let announce: (event: string, data?: Data) => void = () => {};
  const outside = createRunning(offer, (say) => {
    announce = say;
    return {
      triggers: {},
      reads: Object.fromEntries(
        Object.entries(exposes.reads).map(([name, exposure]) => {
          const { running } = child(exposure.child);
          return [name, () => running.read(exposure.read)];
        }),
      ),
    };
  });
  const stops = Object.entries(events).map(([name, { target, name: inside }]) =>
    target.running.listen((event, data) => {
      if (event === inside) announce(name, data);
    }),
  );

  /** The calls of its own triggers that have not finished. */
  const going = new Set<Begun>();
  const callFor = (run: Run, finishes: string): Begun => {
    let snapped = false;
    const begun: Begun = {
      done: run.done.then(
        (how) => {
          going.delete(begun);
          if (snapped || how === "cancelled") {
            return new Promise<never>(() => {});
          }
          announce(finishes);
          return {};
        },
        (failure: unknown) => {
          going.delete(begun);
          if (snapped) return new Promise<never>(() => {});
          throw failure;
        },
      ),
      snap() {
        snapped = true;
        going.delete(begun);
        run.snap();
      },
    };
    going.add(begun);
    return begun;
  };

  const behind: Behind = {
    triggers,
    events,
    children: Object.fromEntries(
      Object.entries(exposes.children).map(([name, of]) => [name, child(of)]),
    ),
    answer(trigger, data) {
      const answered = own(group.triggers, trigger);
      if (!answered) throw new Error(`There is no trigger "${trigger}".`);
      return {
        steps: () => stepsFor(trigger, data),
        begin: (before) =>
          void runner.startSteps(stepsFor(trigger, data), (run) =>
            before(callFor(run, answered.finishes)),
          ),
      };
    },
  };
  return {
    offer,
    behind,
    running: {
      ...outside,
      call(trigger, data = {}) {
        const exposed = own(triggers, trigger);
        if (exposed) return exposed.target.running.call(exposed.name, data);
        return new Promise((resolve) =>
          behind.answer(trigger, data).begin(({ done }) => resolve(done)),
        );
      },
      snap() {
        runner.snap(everything, () => {
          for (const begun of going) begun.snap();
        });
      },
    },
    stop: () => stops.forEach((stop) => stop()),
  };
}
