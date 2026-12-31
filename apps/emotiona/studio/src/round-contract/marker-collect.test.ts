import { verifyArchive } from "@emotiona/consumer";
import { describe, expect, it } from "vitest";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-marker-collect.tar?base64";
import { checkGridCoinOverflow, readGridEffectsV8 } from "./grid-effects";
import { resolveLines } from "./resolution";
import { readSeededRound } from "./seeded";

const coin = (symbol: string, amount: string) => ({
  id: `coin-${symbol.toLowerCase()}`,
  kind: "collect",
  select: { kind: "symbol", id: symbol },
  values: [[amount, 1]],
  marker: "M",
});

const actions = [
  coin("P", "2000000"),
  coin("Q", "3000000"),
  coin("R", "5000000"),
];

function draft(
  gridEffects: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return {
    version: 1,
    evaluatorVersion: 8,
    streamVersion: 1,
    id: "sdk-v8-marker-collect",
    modeId: "base",
    dimensions: { reels: 5, rows: 1 },
    modes: [
      {
        id: "base",
        symbols: ["M", "P", "Q", "R", "X"],
        strips: [["P"], ["Q"], ["R"], ["M", "X"], ["M", "X"]],
        lines: [],
        awards: [],
        winRules: {
          between: "sum",
          stack: "highest",
          wilds: [],
          multipliers: [],
          rules: [
            {
              id: "pay-x",
              kind: "scatter",
              direction: "left-to-right",
              minimum: 3,
              priority: 10,
              exclusive: false,
              overlap: true,
              within: "highest",
              symbols: ["X"],
              awards: [{ count: 3, amount: "1000000" }],
            },
          ],
        },
        gridEffects: { repeat: "none", limit: 0, actions, ...gridEffects },
      },
    ],
    ...extra,
  };
}

const resolve = (input: unknown) => resolveLines(JSON.stringify(input));

type Json = Record<string, unknown>;

/** A retained round of the Rust-exported package paying twenty times. */
function goldenRound() {
  const bytes = Uint8Array.from(atob(goldenBase64), (c) => c.charCodeAt(0));
  const result = verifyArchive(bytes);
  if (!result.ok || result.archive.kind !== "run-package")
    throw new Error("expected a verified package");
  const round = result.archive.rounds.find(
    (entry) => entry["total"] === "20000000",
  );
  return structuredClone(round) as Json;
}

describe("marker collect", () => {
  it("writes the same canonical math as Rust", async () => {
    expect((await resolve(draft())).mathHash).toBe(
      "1c32619f3ecccf8d9a66b84268956b7828d0c24ff5a77f2a6267adace9320f2c",
    );
    const unguarded = actions.map((action) => ({
      ...action,
      marker: undefined,
    }));
    expect((await resolve(draft({ actions: unguarded }))).mathHash).not.toBe(
      (await resolve(draft())).mathHash,
    );
  });

  it.each([
    ["a disabled marker", { actions: [{ ...actions[0], marker: "Z" }] }, {}],
    ["a null marker", { actions: [{ ...actions[0], marker: null }] }, {}],
    ["a threshold", { actions: [{ ...actions[0], threshold: 2 }] }, {}],
    [
      "another action",
      {
        actions: [
          { id: "gone", kind: "remove", select: { kind: "all" }, marker: "M" },
        ],
      },
      {},
    ],
    ["a repeat", { repeat: "respin", limit: 1, refill: [["X", 1]] }, {}],
    [
      "an alternate wager",
      {},
      { wagerMode: { kind: "ante-bet", id: "base", cost: "1250000" } },
    ],
  ])("rejects %s", async (_name, gridEffects, extra) => {
    await expect(resolve(draft(gridEffects, extra))).rejects.toThrow();
  });

  it("bounds a marker coin by both cell counts", () => {
    const config = readGridEffectsV8(
      {
        repeat: "none",
        limit: 0,
        actions: [{ ...actions[0], values: [["1000000000000", 1]] }],
      },
      ["M", "P"],
      { reels: 1, rows: 1 },
      undefined,
    );
    expect(() => {
      checkGridCoinOverflow(config, 4_294, 1);
    }).not.toThrow();
    expect(() => {
      checkGridCoinOverflow(config, 4_296, 1);
    }).toThrow(/exact payout limit/u);
  });

  it("replays the Rust round and checks each product", () => {
    const round = readSeededRound(goldenRound());
    expect(
      round.events.flatMap(({ payload }) =>
        payload.kind === "grid-transformed"
          ? [[payload.subtotal, payload.markerCount, payload.collected]]
          : [],
      ),
    ).toEqual([
      [2_000_000n, 2, 4_000_000n],
      [3_000_000n, 2, 6_000_000n],
      [5_000_000n, 2, 10_000_000n],
    ]);
  });

  it.each([
    ["a changed count", (change: Json) => (change["markerCount"] = 1)],
    ["a changed subtotal", (change: Json) => (change["subtotal"] = "1")],
    ["a missing count", (change: Json) => delete change["markerCount"]],
    ["a missing subtotal", (change: Json) => delete change["subtotal"]],
  ])("rejects %s", (_name, tamper) => {
    const round = goldenRound();
    const events = round["events"] as { payload: Json }[];
    tamper(
      events.find(({ payload }) => payload["kind"] === "grid-transformed")!
        .payload,
    );
    expect(() => readSeededRound(round)).toThrow();
  });
});
