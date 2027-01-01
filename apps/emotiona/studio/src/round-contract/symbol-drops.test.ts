import { verifyArchive } from "@emotiona/consumer";
import { expect, it } from "vitest";
import draft from "../../../../../libs/emotiona/contract/tests/fixtures/symbol-drops-v8.json";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-drops.tar?base64";
import { requiredEventCapabilitiesForDefinition } from "../export/client";
import {
  encodeEditor,
  readEditor,
  revisionDefinition,
} from "../games/revision-client";
import { sweepParameters } from "../analysis/sweep";
import { exportDefinition, previewDefinition } from "../library/imports";
import { symbolRemovalBlocker } from "../model/lines-draft/references";
import { resizeDraftDimensions } from "../model/lines-draft/resize";
import { resolveLines } from "./resolution";
import { readSeededRound } from "./seeded";

interface WireEvent {
  sequence: number;
  delta: string;
  runningTotal: string;
  payload: Record<string, unknown>;
}
interface Wire {
  total: string;
  events: WireEvent[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const isWireEvent = (value: unknown): value is WireEvent =>
  isRecord(value) &&
  typeof value["sequence"] === "number" &&
  typeof value["delta"] === "string" &&
  typeof value["runningTotal"] === "string" &&
  isRecord(value["payload"]);
const isWire = (value: unknown): value is Wire =>
  isRecord(value) &&
  typeof value["total"] === "string" &&
  Array.isArray(value["events"]) &&
  value["events"].every(isWireEvent);

/** A private copy of the 14× round that a test may alter. */
function alterable(): Wire {
  const round: unknown = structuredClone(
    golden().rounds.find((round) => round["total"] === "14000000"),
  );
  if (!isWire(round)) throw new Error("expected the 14× round");
  return round;
}

/** Renumbers an altered ledger so only the alteration itself is wrong. */
function resequence(round: Wire) {
  let running = 0n;
  round.events.forEach((event, sequence) => {
    running += BigInt(event.delta);
    event.sequence = sequence;
    event.runningTotal = String(running);
  });
  round.total = String(running);
}

function first(round: Wire, operation: string) {
  const event = round.events.find(
    ({ payload }) => payload["operation"] === operation,
  );
  if (!event) throw new Error(`expected ${operation}`);
  return event.payload;
}

function golden() {
  const bytes = Uint8Array.from(atob(goldenBase64), (char) =>
    char.charCodeAt(0),
  );
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error(verified.error.message);
  const { archive } = verified;
  if (archive.kind !== "run-package") throw new Error("expected run package");
  return archive;
}

const micro = 1_000_000n;

interface Draft {
  modes: {
    strips: string[][];
    awards: { count: number; amount: string[] }[];
    winRules: { rules: { minimum: number }[] };
    gridEffects: {
      symbolDrops: { values: string[][] };
    };
  }[];
}
const drops = (math: Draft) => math.modes[0]!.gridEffects.symbolDrops;

it("keeps Studio canonical math and drop evidence in sync with Rust", async () => {
  const archive = golden();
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
    "symbol-drops",
  ]);
  for (const round of archive.rounds) readSeededRound(round);
  const round = archive.rounds.find((round) => round["total"] === "14000000")!;
  expect(
    readSeededRound(round)
      .events.filter(({ payload }) => payload.kind === "award-applied")
      .map(({ delta }) => delta / micro),
  ).toEqual([2n, 3n, 3n, 4n, 2n]);
});

it.each<[string, (events: Wire["events"]) => void, RegExp]>([
  [
    "a top stop",
    (events) => {
      const fall = events.find(
        ({ payload }) => payload["operation"] === "symbol-fall",
      )!;
      const moves = fall.payload["reelMoves"] as number[][];
      moves[0]![2] = moves[0]![2]! + 1;
    },
    /stops/u,
  ],
  [
    "gravity",
    (events) => {
      const fall = events.find(
        ({ payload }) => payload["operation"] === "symbol-fall",
      )!;
      const after = fall.payload["after"] as string[][];
      after[0]![2] = "C";
    },
    /fall|board/u,
  ],
  [
    "a collection product",
    (events) => {
      const leave = events.find(
        ({ payload }) => payload["operation"] === "symbol-leave",
      )!;
      leave.payload["markerCount"] = 2;
    },
    /collection/u,
  ],
])("rejects altered %s from the ledger alone", (_, alter, message) => {
  const altered = alterable();
  alter(altered.events);
  expect(() => readSeededRound(altered)).toThrow(message);
});

it("rejects a second credit for the same trio", () => {
  const altered = alterable();
  const ledger = altered.events;
  // Board three repeats the run that board two already paid in full.
  const collections = ledger.flatMap(({ payload }, i) =>
    String(payload["id"]).endsWith(".collection") ? [i] : [],
  );
  const award = ledger.find(
    ({ payload }) => payload["kind"] === "award-applied",
  )!;
  const third = ledger.findIndex(
    ({ payload }, i) =>
      i > collections[1]! && payload["kind"] === "win-rules-evaluated",
  );
  const candidates = ledger[third]!.payload["candidates"] as { id: string }[];
  ledger.splice(third + 1, 0, {
    ...structuredClone(award),
    payload: { ...award.payload, id: candidates[0]!.id },
  });
  resequence(altered);
  expect(() => readSeededRound(altered)).toThrow(/credit/u);
});

/** The opening board and its line credits, cut before any symbols leave. */
function openingBoard() {
  const round = alterable();
  const fall = round.events.find(
    ({ payload }) => payload["operation"] === "symbol-fall",
  )!;
  const leaving = round.events.findIndex(
    ({ payload }) => payload["operation"] === "symbol-leave",
  );
  const completion = round.events.at(-1)!;
  round.events = [...round.events.slice(0, leaving), completion];
  resequence(round);
  return { round, fall };
}

it("rejects a fall that follows no removal", () => {
  const { round, fall } = openingBoard();
  // The ledger alone cannot see a missing drop, so this round stays readable.
  expect(() => readSeededRound(round)).not.toThrow();
  round.events.splice(-1, 0, fall);
  resequence(round);
  expect(() => readSeededRound(round)).toThrow(/Symbols leaving/u);
});

it.each<[string, string, unknown]>([
  ["symbol-leave", "heldCells", [{ position: [0, 0], scope: "spin" }]],
  ["symbol-leave", "lockedValues", [[[0, 0], "1"]]],
  ["symbol-leave", "reelMoves", [[0, 3, 2]]],
  ["symbol-fall", "heldCells", [{ position: [0, 0], scope: "spin" }]],
  ["symbol-fall", "lockedValues", [[[0, 0], "1"]]],
  ["symbol-fall", "subtotal", "0"],
])("rejects %s with %s", (operation, field, value) => {
  const round = alterable();
  first(round, operation)[field] = value;
  expect(() => readSeededRound(round)).toThrow();
});

it("rejects collector fields on a fall", () => {
  const round = alterable();
  Object.assign(first(round, "symbol-fall"), {
    subtotal: "0",
    markerCount: 0,
  });
  expect(() => readSeededRound(round)).toThrow(/Symbol fall disagrees/u);
});

it.each([
  [
    "a run that changes rows",
    [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
  ],
  [
    "a run that starts after reel 1",
    [
      [1, 0],
      [2, 0],
      [3, 0],
    ],
  ],
  [
    "an offset diagonal",
    [
      [1, 0],
      [2, 1],
      [3, 2],
    ],
  ],
  [
    "reels out of order",
    [
      [0, 0],
      [2, 0],
      [1, 0],
    ],
  ],
])("rejects %s as a winning line", (_, positions) => {
  const round = alterable();
  const evaluation = round.events.find(
    ({ payload }) => payload["kind"] === "win-rules-evaluated",
  )!;
  const candidates = evaluation.payload["candidates"];
  if (!Array.isArray(candidates)) throw new Error("expected candidates");
  const accepted: unknown = candidates.find(
    (candidate: unknown) =>
      isRecord(candidate) && candidate["disposition"] === "accepted",
  );
  if (!isRecord(accepted)) throw new Error("expected an accepted candidate");
  accepted["positions"] = positions;
  expect(() => readSeededRound(round)).toThrow(/Invalid symbol drop win/u);
});

const imported = () => previewDefinition(JSON.stringify(draft));

it("imports, saves and reopens symbol drop settings", async () => {
  const value = imported();
  const drops = {
    collector: "K",
    values: [
      ["P", "1000000"],
      ["Q", "2000000"],
    ],
  };
  expect(value.gridEffects?.symbolDrops).toEqual(drops);
  const reopened = previewDefinition(exportDefinition(value));
  expect(reopened.gridEffects?.symbolDrops).toEqual(drops);
  expect(await revisionDefinition(reopened)).toBe(
    await revisionDefinition(value),
  );
  await expect(
    readEditor({
      editor: encodeEditor(value),
      definition: await revisionDefinition(value),
    }),
  ).resolves.toEqual(reopened);
});

it("protects every chosen symbol from removal and a resize", () => {
  const value = imported();
  for (const symbol of ["K", "P", "Q"])
    expect(symbolRemovalBlocker(value, symbol)?.section).toBe("Features");
  const resized = resizeDraftDimensions(value, { reels: 4, rows: 3 });
  expect(resized.gridEffects?.symbolDrops).toEqual(
    value.gridEffects?.symbolDrops,
  );
});

it("sweeps line awards between the same symbol's shorter and longer runs", () => {
  const value = imported();
  const parameters = sweepParameters(value);
  expect(parameters.map(({ kind }) => kind)).not.toContain("reel-stop-count");
  const four = parameters.find(({ key }) => key === "paytable:A:4")!;
  expect([four.min, four.max]).toEqual(["2", "12"]);
  expect([four.defaultLower, four.defaultUpper]).not.toContain("13");
});

it.each<[string, (math: Draft) => void, RegExp]>([
  [
    "leave always",
    (math) => Object.assign(drops(math), { leave: "always" }),
    /only when collected/u,
  ],
  ["a zero value", (math) => (drops(math).values[0]![1] = "0"), /coin value/u],
  [
    "a value above MAX_COIN",
    (math) => (drops(math).values[0]![1] = "1000000000001"),
    /coin value/u,
  ],
  [
    "a round counter",
    (math) =>
      Object.assign(math.modes[0]!.gridEffects, {
        roundCounter: {
          markerSymbolId: "B",
          wildSymbolId: "C",
          threshold: 7,
        },
      }),
    /excludes/u,
  ],
  [
    "a minimum below three",
    (math) => (math.modes[0]!.winRules.rules[0]!.minimum = 1),
    /minimum 3/u,
  ],
  [
    "a short award",
    (math) => (math.modes[0]!.awards[0]!.count = 2),
    /one or two matches/u,
  ],
  [
    "a falling award",
    (math) => (math.modes[0]!.awards[2]!.amount = ["4"]),
    /fall as a run grows/u,
  ],
  [
    "too few staying stops",
    (math) => (math.modes[0]!.strips[4] = ["P", "C", "K"]),
    /3 staying stops on reel 5/u,
  ],
  [
    "a 33rd drop",
    (math) =>
      (math.modes[0]!.strips[0] = [
        "A",
        "B",
        "C",
        ...Array.from({ length: 97 }, () => "P"),
      ]),
    /allows 32 drops, but reel 1 from stop/u,
  ],
])("rejects %s", async (_, alter, message) => {
  const math: Draft = structuredClone(draft);
  alter(math);
  await expect(resolveLines(JSON.stringify(math))).rejects.toThrow(message);
});
