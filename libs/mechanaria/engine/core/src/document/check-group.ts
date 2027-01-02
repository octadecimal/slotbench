import {
  fieldProblems,
  misfit,
  published,
  type Child,
  type Fields,
  type Group,
  sameJson,
  type LibraryGroup,
  type Link,
  type ModuleDescriptor,
  type Problem,
  type Setting,
} from "../contract/index.ts";
import {
  circularRuns,
  orchestrationProblems,
  type Orchestrations,
  type Scope,
} from "./check-orchestration.ts";
import {
  faceOf,
  facesInside,
  groupOf,
  linkedLibrary,
  nameOutside,
  own,
  settingBehind,
  type World,
} from "./face.ts";
import type { Game } from "./game.ts";
import { missingProblems } from "./missing.ts";

/** Checks a module's default orchestrations, and the fields its settings follow. */
export function moduleProblems(
  descriptor: ModuleDescriptor,
  world: World,
): Problem[] {
  const { fields, problems } = joinFields([["", descriptor.fields]], world);
  const scope: Scope = {
    children: { self: { ...descriptor, children: {} } },
    systems: world.systems,
    triggers: {},
    orchestrations: descriptor.orchestrations,
    engineFields: world.engineFields,
    fields,
    game: undefined,
  };
  return [
    ...problems,
    ...Object.entries(descriptor.settings).flatMap(([name, setting]) =>
      setting.type === "field"
        ? followProblems(
            setting,
            setting.default,
            `settings/${name}/default`,
            scope,
          )
        : [],
    ),
    ...orchestrationsProblems(descriptor.orchestrations, "", scope),
  ];
}

/** Checks a library group with the libraries it links to. */
export function libraryGroupProblems(
  group: LibraryGroup,
  world: World,
): Problem[] {
  const circles = circularLinks(group, "", world, [keyOf(group)]);
  return circles.length > 0 ? circles : groupProblems(group, "", world);
}

/** Checks a group and every group of its own inside it. */
export function groupProblems(
  group: Group,
  at: string,
  world: World,
  game?: Game,
): Problem[] {
  // Everything below follows links to their end, so a circle has to be found first.
  const circles = circularLinks(group, at, world, []);
  if (circles.length > 0) return circles;
  const { fields, problems } = joinFields(
    fieldsInside(group, at, world),
    world,
    game,
  );
  return [
    ...problems,
    ...problemsInside(group, group.orchestrations, at, world, fields, game),
  ].map(atLink);
}

/**
 * The place of what a link brings in. The document holds no more of it than the link,
 * so an empty step marks where the library begins.
 */
export function insideLink(at: string): string {
  return `${at}/`;
}

/** Moves a problem inside a library to the document's own link, and says where it was. */
export function atLink(problem: Problem): Problem {
  const [link = "", ...inside] = problem.at.split("//");
  if (inside.length === 0) return problem;
  const message = `Inside it, at ${inside.join("/")}: ${problem.message}`;
  return { rule: problem.rule, at: `${link}/library`, message };
}

function keyOf({ name, version }: { name: string; version: string }): string {
  return `${name}@${version}`;
}

/** The links that lead back to a library group that holds them. */
export function circularLinks(
  { children }: Group,
  at: string,
  world: World,
  above: readonly string[] = [],
): Problem[] {
  return Object.entries(children).flatMap(([name, child]) => {
    const where = join(at, `children/${name}`);
    if ("group" in child) {
      return circularLinks(child.group, `${where}/group`, world, above);
    }
    const key = keyOf({ name: child.library, version: child.version });
    const library = linkedLibrary(child, world);
    const circular =
      above.includes(key) ||
      (library !== undefined &&
        "group" in library &&
        circularLinks(library.group, where, world, [...above, key]).length > 0);
    const message = `${child.library} is inside itself.`;
    return circular ? [{ rule: 12, at: `${where}/library`, message }] : [];
  });
}

/**
 * What is wrong in a group and in what it links to. The document answers for the
 * orchestrations in `checked`, and the group may have others.
 */
function problemsInside(
  group: Group,
  checked: Orchestrations,
  at: string,
  world: World,
  fields: Fields,
  game: Game | undefined,
): Problem[] {
  const scope = scopeInside(group, world, fields, game);
  return [
    ...Object.entries(group.children).flatMap(([name, child]) => {
      const where = join(at, `children/${name}`);
      return [
        ...childNameProblems(name, where, world),
        ...("group" in child
          ? problemsInside(
              child.group,
              child.group.orchestrations,
              `${where}/group`,
              world,
              fields,
              game,
            )
          : linkProblems(child, where, world, fields, game)),
      ];
    }),
    ...exposureProblems(group, at, scope),
    ...answerProblems(group, at),
    ...orchestrationsProblems(checked, at, scope),
  ];
}

function scopeInside(
  group: Group,
  world: World,
  fields: Fields,
  game: Game | undefined,
): Scope {
  return {
    children: facesInside(group, world),
    systems: world.systems,
    triggers: group.triggers,
    orchestrations: group.orchestrations,
    engineFields: world.engineFields,
    fields,
    game,
  };
}

function join(at: string, path: string): string {
  return at === "" ? path : `${at}/${path}`;
}

function childNameProblems(name: string, at: string, world: World): Problem[] {
  const taken =
    name === "self" || world.systems.some((system) => system.name === name);
  const message = `"${name}" already means something else in an orchestration.`;
  return taken ? [{ rule: 5, at, message }] : [];
}

/** Checks some of a group's orchestrations. The scope holds all of them. */
function orchestrationsProblems(
  checked: Orchestrations,
  at: string,
  scope: Scope,
): Problem[] {
  const where = join(at, "orchestrations");
  const circular = circularRuns(scope.orchestrations);
  return Object.entries(checked).flatMap(([name, orchestration]) => [
    ...orchestrationProblems(orchestration, `${where}/${name}`, scope),
    ...(circular.includes(name)
      ? [
          {
            rule: 12,
            at: `${where}/${name}`,
            message: `"${name}" leads back to itself.`,
          },
        ]
      : []),
  ]);
}

/** A group's own trigger finishes when its answers do, so it needs one. */
function answerProblems(
  { triggers, orchestrations }: Group,
  at: string,
): Problem[] {
  const answered = Object.values(orchestrations).flatMap(({ on }) =>
    on && "trigger" in on ? [on.trigger] : [],
  );
  return Object.keys(triggers)
    .filter((name) => !answered.includes(name))
    .map((name) => ({
      rule: 16,
      at: join(at, `triggers/${name}`),
      message: `No orchestration of the group answers "${name}".`,
    }));
}

function linkProblems(
  link: Link,
  at: string,
  world: World,
  fields: Fields,
  game: Game | undefined,
): Problem[] {
  const { library: name } = link;
  const face = faceOf(link, world);
  if (!face) {
    const other = world.libraries
      .map(published)
      .find((library) => library.name === name);
    return [
      other
        ? {
            rule: 13,
            at: `${at}/version`,
            message: `The registry has version ${other.version} of ${name}.`,
          }
        : {
            rule: 13,
            at: `${at}/library`,
            message: `The registry has no library "${name}".`,
          },
    ];
  }

  const problems: Problem[] = [];
  const group = groupOf(link, world);
  const set = new Set<string>();
  for (const [key, value] of Object.entries(link.settings)) {
    const where = `${at}/settings/${key}`;
    const setting = own(face.settings, key);
    const message = setting && misfit(setting, value);
    const behind = settingBehind(group, key, world);
    if (set.has(behind)) {
      const twice = `The link already sets "${behind}" by another name.`;
      problems.push({ rule: 14, at: where, message: twice });
    }
    set.add(behind);
    if (!setting) {
      problems.push({
        rule: 14,
        at: where,
        message: `${name} shows no setting "${key}".`,
      });
    } else if (message) {
      problems.push({ rule: 2, at: where, message });
    } else if (setting.type === "field" && typeof value === "string") {
      problems.push(
        ...followProblems(setting, value, where, { ...world, fields }),
      );
    }
  }
  for (const [key, target] of Object.entries(link.references)) {
    const kind = own(face.references, key)?.kind;
    if (kind === ("sound" in target ? "sound" : "element")) continue;
    problems.push({
      rule: 14,
      at: `${at}/references/${key}`,
      message: kind
        ? `"${key}" is ${kind === "sound" ? "a sound" : "a scene element"}.`
        : `${name} has no reference "${key}".`,
    });
  }
  return [
    ...problems,
    ...replacementProblems(link, at, world, fields, game),
    ...libraryProblems(link, at, world, fields, game),
  ];
}

/** Checks what a link leaves as the library group has it. */
function libraryProblems(
  link: Link,
  at: string,
  world: World,
  fields: Fields,
  game: Game | undefined,
): Problem[] {
  const library = linkedLibrary(link, world);
  const group = groupOf(link, world);
  if (!group || !library || !("group" in library)) return [];
  const kept = Object.entries(library.group.orchestrations).filter(
    ([name]) => !own(link.orchestrations, name),
  );
  return problemsInside(
    group,
    Object.fromEntries(kept),
    insideLink(at),
    world,
    fields,
    game,
  );
}

/** Checks the orchestrations that a link puts in place of the library's own. */
function replacementProblems(
  link: Link,
  at: string,
  world: World,
  fields: Fields,
  game: Game | undefined,
): Problem[] {
  const library = linkedLibrary(link, world);
  const original = library && "group" in library ? library.group : undefined;
  const replaced = groupOf(link, world);
  const problems = Object.keys(link.orchestrations).flatMap((name) => {
    const where = `${at}/orchestrations/${name}`;
    if (original?.locked) {
      return [{ rule: 17, at: where, message: `${link.library} is locked.` }];
    }
    return own(original?.orchestrations, name)
      ? []
      : [
          {
            rule: 14,
            at: where,
            message: `${link.library} has no orchestration "${name}".`,
          },
        ];
  });
  if (problems.length > 0 || !replaced) return problems;
  return orchestrationsProblems(
    link.orchestrations,
    at,
    scopeInside(replaced, world, fields, game),
  );
}

function exposureProblems(
  group: Group,
  at: string,
  { children: inside }: Scope,
): Problem[] {
  const { exposes } = group;
  const problems: Problem[] = [];
  const report = (path: string, message: string) =>
    problems.push({ rule: 15, at: join(at, `exposes/${path}`), message });
  const need = (path: string, child: string, what: string, found: unknown) => {
    if (!own(group.children, child)) {
      report(path, `The group has no child "${child}".`);
    } else if (own(inside, child) && !found) {
      report(path, `"${child}" has no ${what}.`);
    }
  };

  // What each event outside stands for, so that no name stands for two.
  const events = new Map<string, string>();
  const show = (path: string, name: string, source: string) => {
    if ((events.get(name) ?? source) !== source) {
      report(path, `The group already shows another event "${name}".`);
    }
    events.set(name, source);
  };
  for (const { finishes } of Object.values(group.triggers)) {
    events.set(finishes, "");
  }
  const named = new Set<string>();
  for (const [name, { child, event }] of Object.entries(exposes.events)) {
    const source = `${child}.${event}`;
    if (named.has(source)) {
      report(`events/${name}`, `"${source}" already has a name outside.`);
    }
    named.add(source);
    const found = own(own(inside, child)?.events, event);
    need(`events/${name}`, child, `event "${event}"`, found);
    show(`events/${name}`, name, source);
  }
  for (const [name, { child, trigger }] of Object.entries(exposes.triggers)) {
    const path = `triggers/${name}`;
    const found = own(own(inside, child)?.triggers, trigger);
    need(path, child, `trigger "${trigger}"`, found);
    if (own(group.triggers, name)) {
      report(path, `The group has a trigger "${name}" of its own.`);
    }
    if (found) {
      const outside = nameOutside(group, child, found.finishes);
      show(path, outside, `${child}.${found.finishes}`);
    }
  }
  for (const [name, { child, read }] of Object.entries(exposes.reads)) {
    const found = own(own(inside, child)?.reads, read);
    need(`reads/${name}`, child, `value "${read}"`, found);
  }
  for (const [name, { child, setting }] of Object.entries(exposes.settings)) {
    const found = own(own(inside, child)?.settings, setting);
    need(`settings/${name}`, child, `setting "${setting}"`, found);
  }
  for (const [name, child] of Object.entries(exposes.children)) {
    need(`children/${name}`, child, "face", true);
  }
  return problems;
}

/** Every model field that a group and everything inside it declare. */
export function fieldsDeclaredIn(group: Group, world: World): Fields {
  return joinFields(fieldsInside(group, "", world), world).fields;
}

type Declarations = readonly (readonly [at: string, fields: Fields])[];

/** Every declaration of fields inside a group, and where the document holds it. */
function fieldsInside(group: Group, at: string, world: World): Declarations {
  return [
    [at, group.fields] as const,
    ...Object.entries(group.children).flatMap(([name, child]) =>
      fieldsOfChild(child, join(at, `children/${name}`), world),
    ),
  ];
}

function fieldsOfChild(child: Child, at: string, world: World): Declarations {
  if ("group" in child) return fieldsInside(child.group, `${at}/group`, world);
  const library = linkedLibrary(child, world);
  if (!library) return [];
  const inside = insideLink(at);
  return "descriptor" in library
    ? [[inside, library.descriptor.fields]]
    : fieldsInside(library.group, inside, world);
}

/** There is one model, so a name that is declared twice is one field. */
function joinFields(
  declarations: Declarations,
  { engineFields }: World,
  game?: Game,
): { fields: Fields; problems: Problem[] } {
  const fields: Fields = {};
  const problems: Problem[] = [];
  for (const [at, declared] of declarations) {
    for (const [name, field] of Object.entries(declared)) {
      const where = join(at, `fields/${name}`);
      const first = own(fields, name) ?? field;
      problems.push(...fieldProblems(name, field, where));
      if (game) {
        const start = `${where}/start`;
        problems.push(...missingProblems(game, field.type, field.start, start));
      }
      if (own(engineFields, name)) {
        const message = `The engine already declares "${name}".`;
        problems.push({ rule: 11, at: where, message });
      } else if (
        first.type !== field.type ||
        !sameJson(first.start, field.start)
      ) {
        const message = `"${name}" is declared differently elsewhere.`;
        problems.push({ rule: 11, at: where, message });
      }
      fields[name] = first;
    }
  }
  return { fields, problems };
}

function followProblems(
  { of }: Extract<Setting, { type: "field" }>,
  field: string,
  at: string,
  { engineFields, fields }: Pick<Scope, "engineFields" | "fields">,
): Problem[] {
  const followed = own(engineFields, field) ?? own(fields, field);
  if (!followed) {
    return [{ rule: 9, at, message: `Nothing declares the field "${field}".` }];
  }
  return of === followed.type || of === "data"
    ? []
    : [{ rule: 2, at, message: `"${field}" is not of the type ${of}.` }];
}
