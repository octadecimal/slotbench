/** What the sounds of a made game need: a file for every reel that names itself. */
import type { Problem } from "mechanaria-engine-core/contract";
import { resolveGraph, type ResolvedGroup } from "mechanaria-engine-core/graph";
import { soundFiles } from "mechanaria-engine-core/systems/frontend/assets";
import type { GameFiles, scenesOf } from "./game-parts.ts";

export function soundErrors(
  {
    game,
    manifest,
  }: Pick<GameFiles, "game"> & Partial<Pick<GameFiles, "manifest">>,
  world: Parameters<typeof resolveGraph>[2],
  scenes: ReturnType<typeof scenesOf>,
): Problem[] {
  const errors: Problem[] = [];
  const problem = (at: string, message: string) =>
    errors.push({ rule: "schema", at, message });

  const walk = (group: ResolvedGroup, path: string) => {
    for (const [name, child] of Object.entries(group.children)) {
      const called = path ? `${path}.${name}` : name;
      if ("group" in child) {
        walk(child, called);
        continue;
      }
      const { library, references, place } = child;
      if (library.descriptor.name !== "mechanaria-reels-frontend") continue;
      const stop = references["stopSound"];
      const area = references["cells"];
      if (!stop || !("sound" in stop) || !area || "sound" in area) continue;
      const sound =
        manifest && Object.hasOwn(manifest.sounds, stop.sound)
          ? manifest.sounds[stop.sound]
          : undefined;
      const reels = scenes[area.scene]?.document.grid.columns;
      if (!sound || reels === undefined) continue;
      for (const places of soundFiles(sound)) {
        if (places.length === 1 || places.length >= reels) continue;
        problem(
          place.at,
          `The sound "${stop.sound}" has ${places.length} files for the ${reels} reels of "${called}". Give it one file, or one for each reel.`,
        );
        break;
      }
    }
  };
  walk(resolveGraph(game, "frontend", world, scenes).top, "");
  return errors;
}
