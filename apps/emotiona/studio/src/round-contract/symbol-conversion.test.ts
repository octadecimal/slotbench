import { verifyArchive } from "@emotiona/consumer";
import { expect, it } from "vitest";
import draft from "../../../../../libs/emotiona/contract/tests/fixtures/symbol-conversion-v8.json";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-conversion.tar?base64";
import { sweepParameters } from "../analysis/sweep";
import {
  geneticGeneSupport,
  geneticGeneSupportForResolved,
} from "../fit/fit-settings";
import { requiredEventCapabilitiesForDefinition } from "../export/client";
import {
  encodeEditor,
  readEditor,
  revisionDefinition,
} from "../games/revision-client";
import { exportDefinition, previewDefinition } from "../library/imports";
import { linesAuthoringJson, type LinesDraft } from "../model/lines-draft";
import { withFeatureIndependentWeights } from "../model/mode-overrides";
import { symbolRemovalBlocker } from "../model/lines-draft/references";
import { orchardLines } from "../model/lines-starter";
import { resolveLines, resolveLinesMath } from "./resolution";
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

interface Wire {
  sequence: number;
  modePath: string[];
  delta: string;
  runningTotal: string;
  payload: Record<string, unknown>;
}

/** A golden round after an edit of its events, renumbered. */
function tampered(change: (events: Wire[]) => void) {
  const altered = JSON.parse(JSON.stringify(goldenRun().rounds[0]!)) as {
    events: Wire[];
    total: string;
  };
  change(altered.events);
  altered.events.forEach((event, sequence) => (event.sequence = sequence));
  return altered;
}

const writes = (id: string) => (event: Wire) =>
  event.payload["id"] === id && event.payload["previous"] !== null;
const starts = (id: string) => (event: Wire) =>
  event.payload["id"] === id && event.payload["previous"] === null;
const converts = (event: Wire) =>
  event.payload["operation"] === "symbol-convert";
const counter = (value: unknown) => (value as { value: number }).value;
const found = (events: Wire[], match: (event: Wire) => boolean) => {
  const event = events.find(match);
  if (!event) throw new Error("fixture has no such event");
  return event;
};

/** Move every spin count of the feature by the same amount. */
function shiftSpins(events: Wire[], by: number) {
  for (const { payload } of events) {
    if (payload["id"] !== "spins-remaining") continue;
    for (const key of ["previous", "value"]) {
      const count = payload[key] as { value: number } | null;
      if (count) count.value += by;
    }
  }
}

const tampers: (readonly [string, (events: Wire[]) => void])[] = [
  [
    "a conversion on the paid spin",
    (events: Wire[]) => {
      const paid = events.findIndex(
        ({ payload }) => payload["kind"] === "grid-revealed",
      );
      const move = structuredClone(found(events, converts));
      move.modePath = [...events[paid]!.modePath];
      move.runningTotal = events[paid]!.runningTotal;
      events.splice(paid + 1, 0, move);
    },
  ],
  [
    "two progress writes on one reveal",
    (events: Wire[]) => {
      const first = found(
        events,
        (event) =>
          writes("conversion-progress")(event) &&
          counter(event.payload["previous"]) % 3 !== 2 &&
          counter(event.payload["value"]) -
            counter(event.payload["previous"]) >=
            2,
      );
      const second = structuredClone(first);
      const middle = {
        type: "counter",
        value: counter(first.payload["previous"]) + 1,
      };
      first.payload["value"] = middle;
      second.payload["previous"] = middle;
      events.splice(events.indexOf(first) + 1, 0, second);
    },
  ],
  ["other starting spins", (events: Wire[]) => shiftSpins(events, 91)],
  [
    "other starting progress",
    (events: Wire[]) => {
      found(events, starts("conversion-progress")).payload["value"] = {
        type: "counter",
        value: 1,
      };
      found(events, writes("conversion-progress")).payload["previous"] = {
        type: "counter",
        value: 1,
      };
    },
  ],
  [
    "no starting progress",
    (events: Wire[]) => {
      events.splice(
        events.indexOf(found(events, starts("conversion-progress"))),
        1,
      );
      const next = found(events, writes("conversion-progress"));
      next.payload["previous"] = null;
    },
  ],
  ...["heldCells", "lockedValues", "reelMoves", "subtotal", "markerCount"].map(
    (field): (typeof tampers)[number] => [
      `${field} on a conversion`,
      (events: Wire[]) => {
        found(events, converts).payload[field] = {
          heldCells: [{ position: [0, 0], scope: "feature" }],
          lockedValues: [[[0, 0], "1000000"]],
          reelMoves: [[0, 0, 1]],
          subtotal: "1000000",
          markerCount: 1,
        }[field];
      },
    ],
  ),
];

it.each(tampers)("rejects a ledger with %s", (_name, change) => {
  expect(() => readSeededRound(tampered(change))).toThrow();
});

it("rejects a feature that exits with spins left", () => {
  const altered = tampered((events) => {
    const first = events.findIndex(
      (event) =>
        event.modePath.length > 1 &&
        event.payload["kind"] === "win-rules-evaluated",
    );
    let end = first + 1;
    while (events[end]!.payload["kind"] === "award-applied") end += 1;
    const last = events[end - 1]!;
    const closing = (modePath: string[], payload: Record<string, unknown>) => ({
      ...last,
      modePath,
      delta: "0",
      payload,
    });
    events.splice(
      end,
      events.length - end,
      closing(last.modePath, { kind: "feature-exited" }),
      closing([events[0]!.modePath[0]!], {
        kind: "round-completed",
        reason: "finished",
      }),
    );
  });
  altered.total = altered.events.at(-1)!.runningTotal;
  expect(() => readSeededRound(altered)).toThrow(/exit/u);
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

it("fits independent Free Spins weights as the evaluator does", () => {
  const enabled = orchardLines.symbols.filter((symbol) => symbol.enabled);
  const cells = withFeatureIndependentWeights(
    converting(),
    enabled.map(({ id }) => [id, 1] as const),
  );
  const support = geneticGeneSupportForResolved(
    resolveLinesMath(linesAuthoringJson(cells)),
  );
  expect(geneticGeneSupport(cells).featureWeights).toBe(true);
  expect(support.featureWeights).toBe(true);
  expect(support.freeSpinsRules).toBe(false);
  expect(support.modes["free-spins"]?.freeSpinsRules).toBe(false);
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
