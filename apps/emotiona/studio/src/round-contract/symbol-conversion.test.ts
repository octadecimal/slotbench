import { verifyArchive } from "@emotiona/consumer";
import { expect, it } from "vitest";
import draft from "../../../../../libs/emotiona/contract/tests/fixtures/symbol-conversion-v8.json";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-conversion.tar?base64";
import baseCellsBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-conversion-base-cells.tar?base64";
import featureCellsBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-conversion-feature-cells.tar?base64";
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
import { preserveFeatureTrigger } from "../library/feature-trigger";
import { exportDefinition, previewDefinition } from "../library/imports";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  type LinesDraft,
} from "../model/lines-draft";
import {
  editModeSection,
  overrideSection,
  withFeatureIndependentWeights,
} from "../model/mode-overrides";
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

it("names the stage marker when Free Spins reels lose it", () => {
  const before = decodeLinesDraft(
    editModeSection(
      overrideSection(converting(), "free-spins", "reels"),
      "free-spins",
      "reels",
      (mode) => mode,
    ),
  );
  const marker = before.freeSpins!.symbolId;
  const other = before.freeSpins!.conversion!.destination;
  const after = decodeLinesDraft(
    editModeSection(before, "free-spins", "reels", (mode) => ({
      ...mode,
      strips: mode.strips.map((strip) =>
        strip.map((symbol) => (symbol === marker ? other : symbol)),
      ),
    })),
  );
  expect(() => preserveFeatureTrigger(before, after)).toThrow(
    `Free Spins stage marker “${marker}” unreachable`,
  );
});

function goldenRun(golden = goldenBase64) {
  const bytes = Uint8Array.from(atob(golden), (char) => char.charCodeAt(0));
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
  altered.total = altered.events.at(-1)!.runningTotal;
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
  expect(() => readSeededRound(altered)).toThrow(/exit/u);
});

const kind = (name: string) => (event: Wire) => event.payload["kind"] === name;

function move(events: Wire[], event: Wire, after: Wire) {
  events.splice(events.indexOf(event), 1);
  events.splice(events.indexOf(after) + 1, 0, event);
}

/** The paid spin of the golden round, finished without a feature. */
function baseOnly(events: Wire[]) {
  const end = events.findIndex(kind("feature-entered"));
  const completed = events.at(-1)!;
  events.splice(end, events.length - end, {
    ...completed,
    modePath: events[0]!.modePath,
    runningTotal: events[end - 1]!.runningTotal,
    payload: { kind: "round-completed", reason: "finished" },
  });
}

const mode = starts("counter-mode");
const modeWrite = (scope: string): Wire["payload"] => ({
  kind: "variable-set",
  scope,
  id: "counter-mode",
  previous: null,
  value: { type: "text", value: "symbol-conversion" },
});
const consume = writes("spins-remaining");
const freeSpin = (events: Wire[]) =>
  found(
    events,
    (event) => event.modePath.length > 1 && kind("spin-started")(event),
  );

const misplaced: (readonly [string, (events: Wire[]) => void])[] = [
  [
    "a round-scoped counter mode",
    (events) => {
      found(events, mode).payload["scope"] = "round";
    },
  ],
  [
    "the counter mode on the paid spin",
    (events) => {
      const write = found(events, mode);
      write.modePath = events[0]!.modePath;
      write.payload["scope"] = "round";
      move(events, write, events[0]!);
    },
  ],
  [
    "the counter mode inside a Free Spin",
    (events) => {
      const write = found(events, mode);
      write.payload["scope"] = "spin";
      move(events, write, freeSpin(events));
    },
  ],
  [
    "the counter mode between later spins",
    (events) => {
      const evaluated = events.filter(kind("win-rules-evaluated"));
      move(events, found(events, mode), evaluated[2]!);
    },
  ],
  [
    "no counter mode before the progress",
    (events) => {
      move(
        events,
        found(events, mode),
        found(events, starts("conversion-progress")),
      );
    },
  ],
  [
    "progress started after the first spin is used",
    (events) => {
      move(
        events,
        found(events, starts("conversion-progress")),
        found(events, consume),
      );
    },
  ],
  [
    "a counter mode on a round without the feature",
    (events) => {
      baseOnly(events);
      events.splice(1, 0, {
        ...events[0]!,
        payload: modeWrite("round"),
      });
    },
  ],
  [
    "a capped award with no evaluation",
    (events) => {
      const evaluated = events.filter(kind("win-rules-evaluated")).at(-1)!;
      events.splice(events.indexOf(evaluated), 1);
    },
  ],
  [
    "a hard cap between two stages",
    (events) => {
      const crossing = found(
        events,
        (event) =>
          writes("conversion-progress")(event) &&
          counter(event.payload["value"]) >= 3,
      );
      const end = events.indexOf(crossing) + 1;
      events.splice(end, events.length - end, ...events.slice(-2));
    },
  ],
];

/** Keep the feature only up to one event, then the capping credit. */
function capAfter(events: Wire[], event: Wire) {
  const end = events.indexOf(event) + 1;
  events.splice(end, events.length - end, ...events.slice(-2));
}

const credit = kind("award-applied");
const winning = (events: Wire[]) =>
  events.filter(kind("win-rules-evaluated")).at(-1)!;

misplaced.push(
  [
    "a hard cap before progress starts",
    (events) => capAfter(events, found(events, mode)),
  ],
  [
    "a hard cap before any Free Spin",
    (events) => capAfter(events, found(events, starts("conversion-progress"))),
  ],
  [
    "a credit for a win the grid did not have",
    (events) => {
      found(events, credit).payload["id"] = "stale";
    },
  ],
  [
    "a credit for another amount",
    (events) => {
      found(events, credit).payload["requested"] = "999000000";
    },
  ],
  [
    "a winning spin with no credit",
    (events) => {
      const first = found(
        events,
        (event) =>
          event.modePath.length > 1 && kind("win-rules-evaluated")(event),
      );
      first.payload["candidates"] = structuredClone(
        winning(events).payload["candidates"],
      );
    },
  ],
);

it.each(misplaced)("rejects %s", (_name, change) => {
  expect(() => readSeededRound(tampered(change))).toThrow(
    /symbol conversion/iu,
  );
});

it("rejects a repeated counter mode", () => {
  const repeated = tampered((events) => {
    const write = found(events, mode);
    events.splice(events.indexOf(write), 0, structuredClone(write));
  });
  expect(() => readSeededRound(repeated)).toThrow();
});

/**
 * Two wins on the capping spin: two halves that are both credited, or two full
 * wins where the first reaches the cap.
 */
function twoWins(credited: 1 | 2) {
  return (events: Wire[]) => {
    const candidates = winning(events).payload["candidates"] as Record<
      string,
      string
    >[];
    const award = found(events, credit);
    const first = candidates.find((win) => win["id"] === award.payload["id"])!;
    const each = BigInt(first["amount"]!) / BigInt(credited);
    first["amount"] = each.toString();
    first["base"] = each.toString();
    const second = { ...first, id: `${first["id"]!}-again` };
    candidates.splice(candidates.indexOf(first) + 1, 0, second);
    const before = BigInt(award.runningTotal) - BigInt(award.delta);
    const credits = [first, second].slice(0, credited).map((win, index) => ({
      ...award,
      delta: each.toString(),
      runningTotal: (before + each * BigInt(index + 1)).toString(),
      payload: { ...award.payload, id: win["id"], requested: each.toString() },
    }));
    events.splice(events.indexOf(award), 1, ...credits);
    events.at(-1)!.runningTotal = credits.at(-1)!.runningTotal;
  };
}

it.each([2, 1] as const)(
  "accepts %s credits of two wins before a hard cap",
  (credited) => {
    expect(() => readSeededRound(tampered(twoWins(credited)))).not.toThrow();
  },
);

/**
 * Pay an extra credit after one event. The capping credit pays that much less,
 * so the totals, the cap and the sequence numbers still agree.
 */
function extraCredit(events: Wire[], after: Wire) {
  const capping = found(events, credit);
  const amount = 1_000_000n;
  const plus = (value: string, by: bigint) => (BigInt(value) + by).toString();
  const start = events.indexOf(after) + 1;
  for (const event of events.slice(start, events.indexOf(capping)))
    event.runningTotal = plus(event.runningTotal, amount);
  capping.delta = plus(capping.delta, -amount);
  events.splice(start, 0, {
    ...after,
    delta: amount.toString(),
    runningTotal: plus(after.runningTotal, amount),
    payload: {
      kind: "award-applied",
      id: "extra",
      requested: amount.toString(),
    },
  });
}

it("rejects a credit between the feature entry and its first write", () => {
  const altered = tampered((events) => {
    extraCredit(events, found(events, kind("feature-entered")));
  });
  expect(() => readSeededRound(altered)).toThrow(/symbol conversion/iu);
});

it("accepts a credit on the paid spin before the feature entry", () => {
  const altered = tampered((events) => {
    extraCredit(events, found(events, kind("win-rules-evaluated")));
  });
  expect(() => readSeededRound(altered)).not.toThrow();
});

it("accepts a base round, and capped rounds with independent cells", () => {
  expect(() => readSeededRound(tampered(baseOnly))).not.toThrow();
  for (const golden of [featureCellsBase64, baseCellsBase64])
    for (const round of goldenRun(golden).rounds)
      expect(() => readSeededRound(round)).not.toThrow();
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
  expect(parameters.filter(({ kind }) => kind === "free-spins")).toEqual([]);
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
