import { verifyArchive } from "@emotiona/consumer";
import { expect, it } from "vitest";
import draft from "../../../../../libs/emotiona/contract/tests/fixtures/symbol-conversion-v8.json";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-conversion.tar?base64";
import { sweepParameters } from "../analysis/sweep";
import { requiredEventCapabilitiesForDefinition } from "../export/client";
import {
  encodeEditor,
  readEditor,
  revisionDefinition,
} from "../games/revision-client";
import { exportDefinition, previewDefinition } from "../library/imports";
import type { LinesDraft } from "../model/lines-draft";
import { symbolRemovalBlocker } from "../model/lines-draft/references";
import { orchardLines } from "../model/lines-starter";
import { resolveLines } from "./resolution";
import { readSeededRound } from "./seeded";
import { classicWinRules } from "./win-rules";

// The golden run plays the fixture on strips where markers arrive in bursts.
const busy = {
  ...draft,
  modes: [
    draft.modes[0],
    {
      ...draft.modes[1],
      strips: [
        ["M", "M", "A", "B", "X", "X", "S", "C"],
        ["M", "X", "B", "D", "X", "M", "A", "S"],
        ["M", "C", "X", "S", "X", "A", "B", "X"],
        ["D", "M", "X", "A", "C", "X", "S", "M"],
        ["X", "B", "M", "D", "X", "S", "X", "A"],
      ],
    },
  ],
};

function converting(): LinesDraft {
  const symbols = orchardLines.symbols.filter(({ enabled }) => enabled);
  const [marker, destination, ...sources] = symbols.map(({ id }) => id);
  return {
    ...orchardLines,
    winRules: classicWinRules,
    autoFreeSpinsWinRules: true,
    freeSpins: {
      modeId: "free-spins",
      symbolId: marker!,
      entryThreshold: 3,
      retriggerThreshold: 3,
      initialSpins: 8,
      retriggerSpins: 2,
      initialMultiplier: 1,
      multiplierIncrement: 0,
      conversion: { sources: sources.slice(0, 4), destination: destination! },
    },
  };
}

function goldenRun() {
  const bytes = Uint8Array.from(atob(goldenBase64), (char) =>
    char.charCodeAt(0),
  );
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error(verified.error.message);
  const { archive } = verified;
  if (archive.kind !== "run-package") throw new Error("expected run package");
  return archive;
}

it("keeps Studio canonical math and converted-round evidence in sync with Rust", async () => {
  const archive = goldenRun();
  const resolved = await resolveLines(JSON.stringify(busy));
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
    "feature-transitions",
    "scoped-variables",
    "grid-transformations",
    "symbol-conversion",
  ]);
  const round = archive.rounds[0]!;
  expect(() => readSeededRound(round)).not.toThrow();

  const rejects = (
    change: (payload: Record<string, unknown>) => boolean,
    message: RegExp,
  ) => {
    const altered = structuredClone(round);
    const events = altered["events"] as {
      payload: Record<string, unknown>;
    }[];
    expect(events.some(({ payload }) => change(payload))).toBe(true);
    expect(() => readSeededRound(altered)).toThrow(message);
  };
  rejects((payload) => {
    if (payload["operation"] !== "symbol-convert") return false;
    payload["before"] = payload["after"];
    return true;
  }, /grid/u);
  rejects((payload) => {
    if (payload["id"] !== "conversion-progress" || payload["previous"] === null)
      return false;
    payload["value"] = { type: "counter", value: 13 };
    return true;
  }, /progress|previous value/u);
});

it("rejects a conversion feature the evaluator cannot run", async () => {
  const feature = draft.features[0]!;
  const variant = (change: object) =>
    JSON.stringify({ ...draft, features: [{ ...feature, ...change }] });
  const behavior = (change: object) =>
    variant({ behavior: { ...feature.behavior, ...change } });
  const trigger = (change: object) =>
    variant({ trigger: { ...feature.trigger, ...change } });
  for (const json of [
    behavior({ sources: ["A", "B", "C"] }),
    behavior({ sources: ["A", "B", "C", "C"] }),
    behavior({ sources: ["A", "B", "C", "S"] }),
    behavior({ sources: ["A", "B", "C", "M"] }),
    behavior({ destination: "Z" }),
    behavior({ initialSpins: 8 }),
    trigger({ entryThreshold: 2 }),
    trigger({ timing: "settled" }),
    JSON.stringify({
      ...draft,
      gridEffects: {
        repeat: "until-no-win",
        limit: 1,
        actions: [],
      },
    }),
  ]) {
    await expect(resolveLines(json)).rejects.toThrow();
  }
});

it("imports and saves the conversion with its rule sweeps disabled", async () => {
  const authored = converting();
  const imported = previewDefinition(exportDefinition(authored));
  const reopened = previewDefinition(exportDefinition(imported));
  expect(reopened.freeSpins?.conversion).toEqual(
    authored.freeSpins!.conversion,
  );
  const { sources, destination } = authored.freeSpins!.conversion!;
  for (const symbol of [...sources, destination])
    expect(symbolRemovalBlocker(reopened, symbol)?.section).toBe("Features");
  const parameters = sweepParameters(reopened);
  expect(parameters.filter(({ kind }) => kind.startsWith("feature-"))).toEqual(
    [],
  );
  expect(parameters.map(({ kind }) => kind)).toContain("paytable-award");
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
