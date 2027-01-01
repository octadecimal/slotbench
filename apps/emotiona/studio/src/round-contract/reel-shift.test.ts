import { verifyArchive } from "@emotiona/consumer";
import { expect, it } from "vitest";
import draft from "../../../../../libs/emotiona/contract/tests/fixtures/reel-shift-v8.json";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-reel-shift.tar?base64";
import { requiredEventCapabilitiesForDefinition } from "../export/client";
import {
  encodeEditor,
  readEditor,
  revisionDefinition,
} from "../games/revision-client";
import { sweepParameters } from "../analysis/sweep";
import { exportDefinition, previewDefinition } from "../library/imports";
import { symbolRemovalBlocker } from "../model/lines-draft/references";
import { resolveLines } from "./resolution";
import { readSeededRound } from "./seeded";

it("keeps Studio canonical math and shifted-round evidence in sync with Rust", async () => {
  const bytes = Uint8Array.from(atob(goldenBase64), (char) =>
    char.charCodeAt(0),
  );
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error(verified.error.message);
  const { archive } = verified;
  if (archive.kind !== "run-package") throw new Error("expected run package");
  const resolved = await resolveLines(JSON.stringify(draft));
  expect(resolved.canonicalMath).toBe(
    new TextDecoder()
      .decode(
        archive.files.find(({ path }) => path === "definition.json")!.rawBytes,
      )
      .trimEnd(),
  );
  const canonical: unknown = JSON.parse(resolved.canonicalMath);
  if (!Array.isArray(canonical))
    throw new Error("expected composed math tuple");
  expect(requiredEventCapabilitiesForDefinition(8, canonical)).toEqual([
    "grid-transformations",
    "reel-shift",
  ]);
  const round = archive.rounds.find((round) => round["total"] === "8000000")!;
  const ledger = readSeededRound(round);
  expect(
    ledger.events.filter(({ payload }) => payload.kind === "drawn"),
  ).toHaveLength(3);
  expect(
    ledger.events
      .filter(({ payload }) => payload.kind === "award-applied")
      .map(({ delta }) => delta),
  ).toEqual([4_000_000n, 4_000_000n]);
  const altered = structuredClone(round);
  const events = altered["events"] as { payload: Record<string, unknown> }[];
  const shift = events.find(
    ({ payload }) => payload["operation"] === "reel-shift",
  )!;
  shift.payload["reelMoves"] = [[1, 0, 2]];
  expect(() => readSeededRound(altered)).toThrow(/stops disagree/u);
});

it("imports and saves reel shift settings while keeping award sweeps available", async () => {
  const imported = previewDefinition(JSON.stringify(draft));
  const reopened = previewDefinition(exportDefinition(imported));
  expect(reopened.gridEffects?.reelShift).toEqual({ marker: "M", reels: [1] });
  expect(symbolRemovalBlocker(reopened, "M")?.section).toBe("Features");
  const kinds = sweepParameters(reopened).map(({ kind }) => kind);
  expect(kinds).toContain("paytable-award");
  expect(kinds).not.toContain("reel-stop-count");
  expect(await revisionDefinition(reopened)).toBe(
    await revisionDefinition(imported),
  );
  await expect(
    readEditor({
      editor: encodeEditor(imported),
      definition: await revisionDefinition(imported),
    }),
  ).resolves.toEqual(reopened);
});
