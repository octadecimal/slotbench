import { describe, expect, it } from "vitest";
import { requiredEventCapabilitiesForDefinition } from "../export/client";
import { exportDefinition, previewDefinition } from "../library/imports";
import { resolveLines } from "../round-contract/resolution";
import { decodeLinesDraft, linesAuthoringJson } from "./lines-draft";
import { resizeDraftDimensions } from "./lines-draft/resize";
import type { LinesDraft } from "./lines-draft";
import {
  overrideSection,
  resolveModeDraft,
  setModeGridEffects,
} from "./mode-overrides";
import { orchardFreeSpins } from "./orchard-free-spins";

const cascadeMultipliers = [1, 2, 3, 5];
const gridEffects = {
  repeat: "cascade" as const,
  limit: 4,
  cascadeMultipliers,
  refill: orchardFreeSpins.symbols.map(({ id }) => [id, 1] as [string, number]),
  actions: [],
};
const draft: LinesDraft = { ...orchardFreeSpins, gridEffects };
const freeSpinsMode = orchardFreeSpins.freeSpins?.modeId ?? "free-spins";

describe("Cascade multipliers in the Studio draft", () => {
  it("survives decode, a definition round trip and a resize", () => {
    const decoded = decodeLinesDraft(structuredClone(draft));
    expect(decoded.gridEffects?.cascadeMultipliers).toEqual(cascadeMultipliers);
    expect(previewDefinition(exportDefinition(decoded)).gridEffects).toEqual(
      decoded.gridEffects,
    );
    expect(
      resizeDraftDimensions(decoded, { reels: 5, rows: 4 }).gridEffects
        ?.cascadeMultipliers,
    ).toEqual(cascadeMultipliers);
  });

  it("stays on the base spin when a feature inherits or copies settings", () => {
    const inherited = resolveModeDraft(draft, freeSpinsMode);
    expect(inherited.draft.gridEffects).toEqual(
      expect.not.objectContaining({ cascadeMultipliers }),
    );
    expect(inherited.draft.gridEffects?.repeat).toBe("cascade");

    for (const detached of [
      overrideSection(draft, freeSpinsMode, "gridEffects"),
      setModeGridEffects(draft, freeSpinsMode, gridEffects),
    ]) {
      const child = detached.modeOverrides?.[freeSpinsMode]?.gridEffects;
      expect(child?.repeat).toBe("cascade");
      expect(child).not.toHaveProperty("cascadeMultipliers");
      expect(detached.gridEffects?.cascadeMultipliers).toEqual(
        cascadeMultipliers,
      );
    }
  });

  it("rejects a list written into a feature's settings", () => {
    expect(() =>
      decodeLinesDraft({
        ...structuredClone(draft),
        modeOverrides: { [freeSpinsMode]: { gridEffects } },
      }),
    ).toThrow("Cascade multipliers are allowed only in the base mode.");
  });

  it("asks for scoped variables without any feature", async () => {
    const base: LinesDraft = { ...draft };
    delete (base as { freeSpins?: unknown }).freeSpins;
    const source = linesAuthoringJson(base);
    const resolved = await resolveLines(source);
    expect(
      requiredEventCapabilitiesForDefinition(
        8,
        JSON.parse(resolved.canonicalMath) as unknown[],
      ),
    ).toEqual(
      expect.arrayContaining(["scoped-variables", "grid-transformations"]),
    );
  });
});
