// The workbench with libraries that a test makes up, over the real systems.
import {
  createRunning,
  defineGroup,
  defineModule,
} from "mechanaria-engine-core/contract";
import { clock } from "mechanaria-engine-core/systems/clock";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import loss from "mechanaria-pocket-lines/math/rounds/loss.json" with { type: "json" };
import win from "mechanaria-pocket-lines/math/rounds/win.json" with { type: "json" };
import { scenesOf } from "../../src/game-parts.ts";
import { startSystems } from "../../src/start-systems.ts";
import { pocketLines } from "./pocket-lines.ts";
import { showWorkbench } from "../../src/workbench/show-workbench.ts";

const about = "Only for this test.";
const version = "0.1.0";

/** Shows an amount on its value, and takes its time to count to another. */
const readout = defineModule(
  {
    name: "mechanaria-readout-frontend",
    version,
    title: "Readout",
    about,
    settings: {
      amount: {
        type: "field",
        title: "Shows",
        of: "money",
        default: "shown.win",
      },
      ms: { type: "number", title: "Time to count", default: 0 },
      look: {
        type: "choice",
        title: "Color of the words",
        options: ["#ffffff", "#000000"],
        default: "#ffffff",
      },
    },
    references: {
      root: { kind: "element", title: "Root" },
      value: { kind: "element", title: "Value", part: "value" },
    },
    triggers: {
      tint: {
        with: { color: { type: "text" }, wide: { type: "boolean" } },
        finishes: "tinted",
      },
      count: { with: { to: { type: "money" } }, finishes: "counted" },
    },
    events: { tinted: { with: { color: { type: "text" } } }, counted: {} },
  },
  (context, descriptor) => {
    const { model, references, settings } = context;
    const amount = settings["amount"] as string;
    const value = context.system(stage).element(references["value"]);
    const drawing = value?.attachDrawing();
    const text = value?.attachText({
      size: 30,
      color: settings["look"] as string,
    });
    const write = () => text?.write(model.read(amount) as string);
    write();
    model.subscribe([amount], write);
    let callOff = () => {};
    return createRunning(descriptor, () => ({
      triggers: {
        tint({ color, wide }) {
          if (value && wide) {
            drawing?.draw([
              { shape: "rectangle", ...value.rest, fill: color as string },
            ]);
          }
          return { color: color as string };
        },
        async count({ to }) {
          await new Promise<void>((resolve) => {
            const ms = settings["ms"] as number;
            callOff = context.system(clock).after(ms, resolve);
          });
          text?.write(to as string);
        },
      },
      snap() {
        callOff();
        drawing?.draw([]);
        write();
      },
    }));
  },
);

const deaf = defineModule(
  { name: "mechanaria-deaf-frontend", version, title: "Deaf", about },
  (context, descriptor) => {
    context.system({ descriptor: { ...stage.descriptor, name: "smell" } });
    return createRunning(descriptor, () => ({ triggers: {} }));
  },
);

const inner = defineGroup({
  name: "mechanaria-inner-frontend",
  version,
  title: "Inner",
  about,
  children: { deep: { library: "mechanaria-readout-frontend", version } },
});

const call = (trigger: string, given: object) => ({
  block: "call",
  target: "left",
  trigger,
  with: given,
});
const both = defineGroup({
  name: "mechanaria-both-frontend",
  version,
  title: "Both",
  about,
  children: {
    left: {
      library: "mechanaria-readout-frontend",
      version,
      settings: { amount: "counted.win" },
    },
    right: { library: "mechanaria-inner-frontend", version },
  },
  // The engine alone sets `shown.win`.
  fields: { "counted.win": { type: "money", start: "0" } },
  triggers: { flash: { finishes: "flashed" } },
  exposes: {
    triggers: { tint: { child: "left", trigger: "tint" } },
    settings: { time: { child: "left", setting: "ms" } },
  },
  orchestrations: {
    flash: {
      title: "Flash",
      on: { trigger: "flash" },
      do: [
        call("tint", { color: { value: "#ff0000" }, wide: { value: true } }),
      ],
    },
    start: {
      title: "Start from nothing",
      on: { round: "spin-started" },
      do: [{ block: "set", field: "counted.win", to: { value: "0" } }],
    },
    reveal: {
      title: "Take the wins with the grid",
      on: { round: "grid-revealed", claims: ["win-rules-evaluated"] },
      do: [{ block: "wait-for-time", ms: 1 }],
    },
    award: {
      title: "Count an award",
      on: { round: "award-applied" },
      do: [
        {
          block: "set",
          field: "counted.win",
          to: { from: "event.runningTotal" },
        },
        call("count", { to: { from: "event.runningTotal" } }),
      ],
    },
  },
});

const lost = defineGroup({
  name: "mechanaria-lost-frontend",
  version,
  title: "Lost",
  about,
  children: { gone: { library: "mechanaria-gone-frontend", version } },
});

/** Has a name without a break in every place of its card. */
const long = "aNameThatIsMuchLongerThanAPhoneIsWideAndHasNoPlaceToBreak";
const wordy = defineModule(
  {
    name: "mechanaria-wordy-frontend",
    version,
    title: long,
    about: long,
    settings: { [long]: { type: "number", title: "Long", default: 0 } },
    references: { [long]: { kind: "sound", title: "Long" } },
    fields: { [long]: { type: "text", start: "" } },
    triggers: {
      [long]: { with: { [long]: { type: "text" } }, finishes: "ended" },
    },
    events: { ended: {} },
  },
  (_, descriptor) =>
    createRunning(descriptor, () => ({ triggers: { [long]: () => {} } })),
);

const files = await pocketLines(document);
showWorkbench({
  page: document,
  systems: Object.values(await startSystems(document, files)),
  registry: [readout, deaf, inner, both, lost, wordy],
  scenes: scenesOf(files),
  rounds: { win, loss },
});
