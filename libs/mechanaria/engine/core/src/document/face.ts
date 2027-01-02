import {
  published,
  type Child,
  type Fields,
  type Group,
  type Library,
  type Link,
  type Offer,
  type Reference,
  type Registry,
  type Setting,
  type SystemDescriptor,
} from "../contract/index.ts";

/** What one side of a game can use: its libraries, its systems and the engine's fields. */
export interface World {
  readonly libraries: Registry;
  readonly systems: readonly SystemDescriptor[];
  /** The model fields that the engine declares and sets. */
  readonly engineFields: Fields;
}

/** What a child shows its group. A module and a group have the same kind of face. */
export interface Face extends Offer {
  readonly settings: Readonly<Record<string, Setting>>;
  /** For a group, the references of its children, as in `counter.root`. */
  readonly references: Readonly<Record<string, Reference>>;
  /** The children that a group exposes whole. */
  readonly children: Readonly<Record<string, Face>>;
}

/** A record's own entry, so that a name such as `constructor` finds nothing. */
export function own<Value>(
  record: Readonly<Record<string, Value>> | undefined,
  name: string,
): Value | undefined {
  return record && Object.hasOwn(record, name) ? record[name] : undefined;
}

/** The library a link names, when the registry holds that version. */
export function linkedLibrary(
  link: Link,
  { libraries }: World,
): Library | undefined {
  return libraries.find((library) => {
    const { name, version } = published(library);
    return name === link.library && version === link.version;
  });
}

/** The group behind a child, with the link's own orchestrations in place. */
export function groupOf(child: Child, world: World): Group | undefined {
  if ("group" in child) return child.group;
  const library = linkedLibrary(child, world);
  if (!library || !("group" in library)) return undefined;
  return {
    ...library.group,
    orchestrations: {
      ...library.group.orchestrations,
      ...child.orchestrations,
    },
  };
}

/** The face of a child, or undefined when its library is not registered. */
export function faceOf(child: Child, world: World): Face | undefined {
  const group = groupOf(child, world);
  if (group) return faceOfGroup(group, world);
  const library = "library" in child ? linkedLibrary(child, world) : undefined;
  return library && "descriptor" in library
    ? { ...library.descriptor, children: {} }
    : undefined;
}

/** The face of every child whose library is registered. */
export function facesInside(
  { children }: Group,
  world: World,
): Record<string, Face> {
  const faces: Record<string, Face> = {};
  for (const [name, child] of Object.entries(children)) {
    const face = faceOf(child, world);
    if (face) faces[name] = face;
  }
  return faces;
}

/** What a group shows outside: its own triggers, and what it exposes. */
export function faceOfGroup(group: Group, world: World): Face {
  const inside = facesInside(group, world);
  const { exposes } = group;
  const triggers: Record<string, Offer["triggers"][string]> = {};
  const events: Record<string, Offer["events"][string]> = {};
  const reads: Record<string, Offer["reads"][string]> = {};
  const settings: Record<string, Setting> = {};
  const references: Record<string, Reference> = {};
  const children: Record<string, Face> = {};

  for (const [name, trigger] of Object.entries(group.triggers)) {
    triggers[name] = trigger;
    events[trigger.finishes] = { with: {} };
  }
  for (const [name, { child, event }] of Object.entries(exposes.events)) {
    const exposed = own(own(inside, child)?.events, event);
    if (exposed) events[name] = exposed;
  }
  for (const [name, exposure] of Object.entries(exposes.triggers)) {
    const face = own(inside, exposure.child);
    const trigger = own(face?.triggers, exposure.trigger);
    if (!trigger) continue;
    const finishes = nameOutside(group, exposure.child, trigger.finishes);
    triggers[name] = { ...trigger, finishes };
    events[finishes] = own(face?.events, trigger.finishes) ?? { with: {} };
  }
  for (const [name, { child, read }] of Object.entries(exposes.reads)) {
    const exposed = own(own(inside, child)?.reads, read);
    if (exposed) reads[name] = exposed;
  }
  for (const [name, { child, setting }] of Object.entries(exposes.settings)) {
    const exposed = own(own(inside, child)?.settings, setting);
    if (exposed) settings[name] = exposed;
  }
  for (const [name, child] of Object.entries(exposes.children)) {
    const face = own(inside, child);
    if (!face) continue;
    children[name] = face;
    for (const [setting, exposed] of Object.entries(face.settings)) {
      settings[`${name}.${setting}`] = exposed;
    }
  }
  for (const [child, face] of Object.entries(inside)) {
    for (const [name, reference] of Object.entries(face.references)) {
      references[`${child}.${name}`] = reference;
    }
  }
  return { triggers, events, reads, settings, references, children };
}

/**
 * Exposing a trigger exposes the event that finishes it. The event has the name the
 * group gives it, or its own name when the group gives it none.
 */
export function nameOutside(
  { exposes }: Group,
  child: string,
  event: string,
): string {
  const named = Object.entries(exposes.events).find(
    ([, exposure]) => exposure.child === child && exposure.event === event,
  );
  return named?.[0] ?? event;
}

/**
 * The setting that a name stands for, by the real names of the children that hold it. A
 * group can show one setting under two names.
 */
export function settingBehind(
  group: Group | undefined,
  name: string,
  world: World,
): string {
  if (!group) return name;
  const [first = "", ...rest] = name.split(".");
  const { child, setting } = own(group.exposes.settings, name) ?? {
    child: own(group.exposes.children, first) ?? first,
    setting: rest.join("."),
  };
  const inside = own(group.children, child);
  return `${child}.${settingBehind(inside && groupOf(inside, world), setting, world)}`;
}

/** What a target such as `reelSet`, `winPresentation.counter` or `audio` offers. */
export function offerOf(
  target: string,
  children: Readonly<Record<string, Face>>,
  systems: readonly SystemDescriptor[],
): Offer | undefined {
  const [first = "", ...rest] = target.split(".");
  let face = own(children, first);
  if (!face && rest.length === 0) {
    return systems.find(({ name }) => name === first);
  }
  for (const name of rest) face = own(face?.children, name);
  return face;
}
