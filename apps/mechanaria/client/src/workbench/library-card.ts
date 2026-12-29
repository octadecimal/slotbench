import {
  check,
  mustPass,
  published,
  type Json,
  type Library,
  type Registry,
  type RunningSystem,
  type Setting,
} from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph, type Graph } from "mechanaria-engine-core/graph";
import { clock, type Clock } from "mechanaria-engine-core/systems/clock";
import { createEngine } from "mechanaria-engine-core/walk";
import { checkRecordedRound, type Session } from "mechanaria-engine-core/wire";
import {
  card,
  controls,
  form,
  messageOf,
  valuesOf,
  type Note,
} from "./cards.ts";
import { element } from "./element.ts";
import { createField } from "./fields.ts";
import {
  child,
  choicesSchema,
  gameOf,
  rootsIn,
  workbenchLanguage,
  type Choices,
  type LibraryGame,
  type Scenes,
} from "./library-game.ts";
import {
  createRoundForm,
  writeRoundSettled,
  type Rounds,
} from "./round-form.ts";

export interface LibraryCardOptions {
  readonly page: Document;
  readonly systems: readonly RunningSystem<unknown>[];
  readonly registry: Registry;
  readonly scenes: Scenes;
  readonly rounds: Rounds;
  readonly note: Note;
}

const only = "only";

/** The session that every library starts in. Its fields can be set by hand after that. */
const session: Pick<Session, "balance" | "currency" | "language" | "rules"> = {
  balance: "100000",
  currency: "USD",
  language: workbenchLanguage,
  rules: {
    betLevels: ["100", "200", "500", "1000"],
    minimumSpinMs: 0,
    autoplay: false,
    turbo: false,
  },
};

/** Has the engine start the session, and leaves the graph to the card after that. */
function startSession(
  graph: Graph,
  { systems }: LibraryCardOptions,
  report: (failure: unknown) => void,
) {
  const time = systems.find(({ contract }) => contract === clock);
  if (!time) throw new Error("The page has no clock.");
  createEngine({ graph, clock: time.system as Clock, report }).start(session);
}

/** The library that a person chose to run, or null while all of them are listed. */
function chosenLibrary({ location }: Document) {
  return new URL(location.href).searchParams.get(only);
}

/** The libraries to show: all of them, or the one that runs. */
export function librariesToShow({ page, registry }: LibraryCardOptions) {
  const name = chosenLibrary(page);
  return registry.filter(
    (library) => name === null || published(library).name === name,
  );
}

/**
 * Runs a module or a group by itself, as the only library of a game. Only one can run at
 * a time, because no two graphs may use the same systems. The list of all starts none.
 */
export function libraryCard(library: Library, options: LibraryCardOptions) {
  const { page, systems, registry, scenes, note } = options;
  const { name, title, about } = published(library);
  if (chosenLibrary(page) === null) {
    return card(title, about, [link(page, "Run it", name)]);
  }
  const world = {
    libraries: registry,
    systems: systems.map(({ contract }) => contract.descriptor),
    engineFields,
  };
  const content: Node[] = [link(page, "Show every library", null)];
  // What the address has wrong must not keep a person from choosing again.
  const open = (choices: Choices) => gameOf(library, world, scenes, choices);
  const problem = (error: unknown) => {
    content.push(
      element("p", { role: "alert" }, `It cannot run. ${messageOf(error)}`),
    );
  };
  try {
    let opened: LibraryGame;
    try {
      opened = open(chosenIn(page, name));
    } catch (error) {
      content.push(...choicesForm(page, name, open(noChoices), scenes));
      throw error;
    }
    content.push(...choicesForm(page, name, opened, scenes));
    const report = (failure: unknown) =>
      note(title, `failed: ${messageOf(failure)}`);
    const graph = mustPass(
      "It",
      buildGraph({
        game: opened.game,
        side: "frontend",
        libraries: registry,
        systems,
        engineFields,
        scenes,
        report,
      }),
    );
    startSession(graph, options, report);
    content.push(...graphControls(title, graph, options));
  } catch (error) {
    problem(error);
  }
  return card(title, about, content);
}

function graphControls(
  title: string,
  graph: Graph,
  { scenes, rounds, note }: LibraryCardOptions,
): Node[] {
  const target = graph.scope.targets[child];
  if (!target) throw new Error("Its graph is empty.");
  const firstCelebrated = Object.entries(rounds)
    .map(([name, json]) =>
      mustPass(`The round "${name}"`, checkRecordedRound(json)),
    )
    .find((r) => BigInt(r.total) > BigInt(r.wager));
  if (firstCelebrated) {
    writeRoundSettled(graph, firstCelebrated, "100");
  } else {
    const sample: Record<string, Json> = {};
    if ("settled.bet" in graph.model.fields) sample["settled.bet"] = "100";
    if ("settled.win" in graph.model.fields) sample["settled.win"] = "500";
    if ("settled.winMultiple" in graph.model.fields)
      sample["settled.winMultiple"] = { numerator: "5", denominator: "1" };
    if ("settled.celebrates" in graph.model.fields)
      sample["settled.celebrates"] = true;
    if (Object.keys(sample).length > 0) graph.model.writeMany(sample);
  }
  const say = (what: string) => note(title, what);
  const { form: sendRound, cut } = createRoundForm(graph, rounds, say);
  return [
    ...graph.warnings.map(({ at, message }) =>
      element("p", { className: "warning" }, `${message} (${at})`),
    ),
    ...controls(title, target.offer, target.running, scenes, note, () => {
      cut();
      graph.snap();
    }),
    ...(sendRound ? [sendRound] : []),
    modelFields(graph, scenes, say),
  ];
}

/** Shows every field of the model as it is now, and lets a person set it. */
function modelFields(
  { model }: Graph,
  scenes: Scenes,
  say: (what: string) => void,
) {
  const forms = Object.entries(model.fields).map(([name, { type, about }]) => {
    const field = createField(name, type, false, scenes);
    const show = () => field.set(model.reader.read(name));
    show();
    model.reader.subscribe([name], show);
    return form(`Set ${name}`, about, [field], () => {
      try {
        // Only text can be empty here.
        model.write(name, field.get() ?? "");
      } catch (error) {
        say(`Set ${name} failed: ${messageOf(error)}`);
      }
    });
  });
  return element("details", {}, element("summary", {}, "Model"), ...forms);
}

const noChoices: Choices = { settings: {}, references: {} };

// Nothing here can be taken down, so what a person chooses is in the address, and
// another choice loads the page again.
function chosenIn({ location }: Document, name: string): Choices {
  const chosen = new URL(location.href).searchParams.get(name);
  if (chosen === null) return noChoices;
  return mustPass(
    "What the address chooses",
    check(choicesSchema, JSON.parse(chosen)),
  );
}

/** The roots and the settings that a library shows. An empty one is as the library has it. */
function choicesForm(
  page: Document,
  name: string,
  { face, choices }: LibraryGame,
  scenes: Scenes,
): Node[] {
  if (!face) return [];
  const roots = rootsIn(face.references).map((root) =>
    createField(root, "element", true, scenes),
  );
  const settings = Object.entries(face.settings).map(([setting, about]) =>
    createField(setting, typeOf(about), true, scenes, about.title),
  );
  for (const field of roots) {
    const target = choices.references[field.name];
    if (target && "element" in target) {
      field.set({ scene: target.scene, element: target.element });
    }
  }
  for (const field of settings) {
    const value = choices.settings[field.name];
    if (value !== undefined) field.set(value);
  }
  const fields = [...roots, ...settings];
  if (fields.length === 0) return [];
  return [
    form("Start again", "With these roots and settings.", fields, () => {
      const chosen = {
        references: valuesOf(roots),
        settings: valuesOf(settings),
      };
      page.location.assign(addressWith(page, name, JSON.stringify(chosen)));
    }),
  ];
}

function typeOf(setting: Setting) {
  switch (setting.type) {
    case "choice":
      return setting.options;
    case "field":
    case "word":
      return "text";
    default:
      return setting.type;
  }
}

/** Leads to the page that runs this library, or to the list of all. */
function link(page: Document, words: string, library: string | null) {
  return element("a", { href: addressWith(page, only, library) }, words);
}

function addressWith(
  { location }: Document,
  name: string,
  value: string | null,
) {
  const address = new URL(location.href);
  if (value === null) address.searchParams.delete(name);
  else address.searchParams.set(name, value);
  return address.href;
}
