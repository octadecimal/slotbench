import type { Problem } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { createDocument } from "../create-document/index.ts";
import { createSelection } from "../create-selection/index.ts";
import type { Storage } from "../storage/index.ts";
import type { OpenStudio } from "../studio/index.ts";

export const openStudio: OpenStudio = async (parts) => {
  const { storage, scenes, rounds, sounds, preview, math, world } = parts;
  let file: Awaited<ReturnType<Storage["open"]>>;
  try {
    file = await storage.open();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const problem: Problem = { rule: "schema", at: "", message };
    return { ok: false, problems: [problem] };
  }
  const checked = checkGame(file.document);
  if (!checked.ok) return checked;
  const document = createDocument({
    storage,
    scenes,
    math,
    world,
    rounds,
    file,
    game: checked.value,
  });
  return {
    ok: true,
    value: {
      document,
      selection: createSelection(document, (target) => parts.canOpen(target)),
      scenes,
      rounds,
      sounds,
      preview,
    },
  };
};
