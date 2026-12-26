// Who plays each sound of a game. The core's check does not ask.
import { facesInside, offerOf, own } from "mechanaria-engine-core/document";
import {
  blocksOf,
  orchestrationsIn,
  type FoundBlock,
  type ResolvedGroup,
} from "mechanaria-engine-core/graph";
import type { ModuleNode, Reading } from "../document/index.ts";
import type { Block, Game } from "../core/index.ts";
import type { Target } from "../selection/index.ts";

/** One thing that names a sound, so that it may play it. */
export interface SoundUse {
  readonly by: "module" | "orchestration" | "scene" | "field";
  /** The module's title, the orchestration's, the scene's id or the field's name. */
  readonly title: string;
  /** For a module, what the sound is to it, as in `Stop sound`. */
  readonly part?: string;
  /** Where to see it. */
  readonly target: Target;
}

type Value = Extract<Block, { block: "set" }>["to"];

type Add = (sound: unknown, use: SoundUse) => void;

/**
 * Works something out once for each reading of a game, so that a tab's label and its
 * panels share it.
 */
export function oncePerReading<Value>(
  work: (game: Game, reading: Reading) => Value,
): (game: Game, reading: Reading) => Value {
  const found = new WeakMap<Reading, WeakMap<Game, { value: Value }>>();
  return (game, reading) => {
    const games = found.get(reading) ?? new WeakMap<Game, { value: Value }>();
    found.set(reading, games);
    const known = games.get(game) ?? { value: work(game, reading) };
    games.set(game, known);
    return known.value;
  };
}

/** Every sound of the game's bank, with everything that uses it. */
export const soundUses = oncePerReading(findUses);

function findUses(
  game: Game,
  reading: Reading,
): ReadonlyMap<string, readonly SoundUse[]> {
  const uses = new Map(
    Object.keys(game.sounds).map((id): [string, SoundUse[]] => [id, []]),
  );
  const add: Add = (sound, use) => {
    if (typeof sound === "string") uses.get(sound)?.push(use);
  };
  moduleUses(reading.top, add);
  orchestrationUses(reading, add);
  for (const [scene, { plays }] of Object.entries(game.scenes)) {
    for (const sound of plays) {
      add(sound, {
        by: "scene",
        title: scene,
        target: { kind: "scene", scene },
      });
    }
  }
  // A field that starts as a sound may be played by its name.
  for (const [name, { type, start }] of Object.entries(reading.fields)) {
    if (type === "sound") {
      add(start, { by: "field", title: name, target: { kind: "game" } });
    }
  }
  return uses;
}

/** A group only repeats the references of its modules, so only those count. */
function moduleUses(node: ModuleNode, add: Add): void {
  for (const child of node.children) moduleUses(child, add);
  if (node.kind !== "module") return;
  for (const { target, reference } of node.references) {
    if (target && "sound" in target) {
      add(target.sound, {
        by: "module",
        title: node.title,
        part: reference.title,
        target: { kind: "module", path: node.path },
      });
    }
  }
}

/** The blocks that pass a sound to a trigger, or set a field that holds one. */
function orchestrationUses({ graph, world, fields }: Reading, add: Add): void {
  const written = orchestrationsIn(graph).map((one) => ({
    ...one,
    // What it runs or calls is listed for itself.
    blocks: blocksOf(one).filter(({ at }) => at.startsWith(`${one.at}/do/`)),
  }));
  const all = written.flatMap(({ blocks }) => blocks);
  const faces = new Map<ResolvedGroup, ReturnType<typeof facesInside>>();
  const facesOf = (group: ResolvedGroup) => {
    const known = faces.get(group) ?? facesInside(group.group, world);
    faces.set(group, known);
    return known;
  };

  /**
   * Every text that a value of a block may be. A path gives the list of its `for-each`,
   * or all that its field starts with or is set to. A sound that is wrongly taken for
   * used is better than one that is wrongly said to be unused.
   */
  function textsOf(
    value: Value,
    where: FoundBlock,
    seen: ReadonlySet<string>,
  ): string[] {
    if ("value" in value) return textsIn(value.value);
    const { from } = value;
    const [first] = from.split(".");
    // The innermost loop around it whose item the path starts with.
    for (const loop of all.toReversed()) {
      if (
        loop.block.block === "for-each" &&
        loop.block.item === first &&
        where.at.startsWith(`${loop.at}/do/`)
      ) {
        return textsOf(loop.block.in, loop, seen);
      }
    }
    // What an event carries is not known here.
    const [field] = Object.keys(fields)
      .filter((name) => from === name || from.startsWith(`${name}.`))
      .toSorted((left, right) => right.length - left.length);
    if (field === undefined || seen.has(field)) return [];
    const now = new Set(seen).add(field);
    return [
      ...textsIn(own(fields, field)?.start),
      ...all.flatMap((set) =>
        set.block.block === "set" && set.block.field === field
          ? textsOf(set.block.to, set, now)
          : [],
      ),
    ];
  }

  for (const { orchestration, at, blocks } of written) {
    const named = new Set<string>();
    const take = (value: Value, where: FoundBlock) => {
      for (const text of textsOf(value, where, new Set())) named.add(text);
    };
    for (const found of blocks) {
      const { block, group } = found;
      if (block.block === "set") {
        if (own(fields, block.field)?.type === "sound") take(block.to, found);
      } else if (block.block === "call") {
        const offer = offerOf(block.target, facesOf(group), world.systems);
        const parameters = own(offer?.triggers, block.trigger)?.with;
        for (const [name, value] of Object.entries(block.with)) {
          if (own(parameters, name)?.type === "sound") take(value, found);
        }
      }
    }
    for (const sound of named) {
      add(sound, {
        by: "orchestration",
        title: orchestration.title,
        target: { kind: "orchestration", at },
      });
    }
  }
}

/** The texts of a value, also those inside its lists and objects. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(textsIn)
    : [];
}
