import type { CheckPlan } from "./messages.ts";

/** Builds the deterministic `?check` plan from the recorded round names a game carries. */
export function buildCheckPlan(roundNames: Iterable<string>): CheckPlan {
  const names = new Set(roundNames);
  const firstSpin = names.has("loss") ? "loss" : [...names][0];
  const moments: { readonly name: string; readonly round: string }[] = [];
  const omitted: { readonly name: string; readonly reason: string }[] = [];

  if (firstSpin !== undefined) {
    moments.push({ name: "spin", round: firstSpin });
  }
  omitted.push({
    name: "tension",
    reason: "game has no reel tension yet",
  });

  if (names.has("big-win")) {
    moments.push({ name: "big-win", round: "big-win" });
  } else if (names.has("largest-win")) {
    omitted.push({
      name: "big-win",
      reason: "the largest win of this game is medium",
    });
    moments.push({ name: "largest-win", round: "largest-win" });
  } else {
    const fallbackWin = ["win", "line-win"].find((name) => names.has(name));
    omitted.push({
      name: "big-win",
      reason: "game has no big-win recorded round",
    });
    if (fallbackWin !== undefined) {
      moments.push({ name: fallbackWin, round: fallbackWin });
    }
  }

  if (names.has("feature")) {
    moments.push({ name: "special-win", round: "feature" });
  } else {
    omitted.push({
      name: "special-win",
      reason: "game has no special win",
    });
  }

  if (firstSpin !== undefined) {
    moments.push({ name: "next-spin", round: firstSpin });
  }

  return { moments, omitted };
}
