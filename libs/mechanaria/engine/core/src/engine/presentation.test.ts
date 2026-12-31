import { describe, expect, it } from "vitest";
import { samplesIn } from "../document/samples.test-support.ts";
import { checkRecordedRound, type RecordedRound } from "../wire/index.ts";
import { roundPresentation } from "./index.ts";

/** A sample round whose one win pays twice its bet. */
function doubled(name: "opening" | "cascade"): RecordedRound {
  const sample = samplesIn("valid/wire/recorded-round").find(
    (one) => one.name === name,
  );
  const checked = checkRecordedRound(sample?.json);
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  return { ...checked.value, wager: "500000" };
}

describe("the presentation of a round that changes its grid", () => {
  it("celebrates a round with an opening like a round of one grid, from its start", () => {
    const shown = roundPresentation(doubled("opening"), "500000");

    expect(shown.hasFalls).toBe(false);
    expect(shown.initial["settled.celebrates"]).toBe(true);
    for (const index of shown.events.keys()) {
      expect(shown.beforeEvent(index)["settled.celebrates"]).toBe(true);
    }
    // The amount is the recorded one at every step, the opening's too.
    expect(shown.afterStep(3)["shown.win"]).toBe("0");
  });

  it("keeps a round with falls quiet until its end", () => {
    const shown = roundPresentation(doubled("cascade"), "500000");

    expect(shown.hasFalls).toBe(true);
    expect(shown.initial["settled.celebrates"]).toBe(false);
    expect(shown.afterStep(shown.events.length)["settled.celebrates"]).toBe(
      true,
    );
  });
});
