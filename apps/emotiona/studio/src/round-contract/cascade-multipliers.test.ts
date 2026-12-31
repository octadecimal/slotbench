import { describe, expect, it } from "vitest";
import { resolveLines } from "./resolution";

const winRules = {
  between: "sum",
  stack: "highest",
  wilds: [],
  multipliers: [],
  rules: [
    {
      id: "pay-a",
      kind: "ways",
      direction: "left-to-right",
      minimum: 3,
      priority: 10,
      exclusive: false,
      overlap: true,
      within: "sum",
      symbols: ["A"],
      awards: [{ count: 3, amount: "10000000" }],
    },
  ],
};

const gridEffects = {
  repeat: "cascade",
  limit: 4,
  cascadeMultipliers: [1, 2, 3, 5],
  refill: [["A", 1]],
  actions: [],
};

const feature = {
  modeId: "free",
  priority: 1,
  trigger: {
    symbolId: "A",
    from: ["base"],
    entryThreshold: 3,
    timing: "initial",
  },
  behavior: {
    kind: "additive",
    initialSpins: 2,
    retriggerThreshold: 3,
    retriggerSpins: 1,
    multiplier: {
      initial: 1,
      increment: 0,
      stepOn: "spin",
      resetPerSpin: false,
      multiplyCoins: false,
    },
  },
};

function draft(
  base: Record<string, unknown> = {},
  child?: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return {
    version: 1,
    evaluatorVersion: 8,
    streamVersion: 1,
    id: "cascade-multiplier-vector",
    modeId: "base",
    dimensions: { reels: 3, rows: 1 },
    modes: [
      {
        id: "base",
        symbols: ["A", "X"],
        strips: [["A", "X"], ["A"], ["A"]],
        lines: [],
        awards: [],
        winRules,
        gridEffects,
        ...base,
      },
      ...(child ? [{ id: "free", parent: "base", ...child }] : []),
    ],
    ...(child && { features: [feature] }),
    ...extra,
  };
}

const resolve = (input: unknown) => resolveLines(JSON.stringify(input));

describe("cascade multipliers", () => {
  // The Rust wire tests pin the same two hashes.
  it("writes the same canonical math as Rust", async () => {
    expect((await resolve(draft())).mathHash).toBe(
      "b949298563533f60b04bb32c9f960bb6fbacd88afdc23659cd5e0865f364261d",
    );
    expect((await resolve(draft({}, {}))).mathHash).toBe(
      "202da2c20815db4548d1e399b407416d911bb2bd09a4fecedc13952f786d1120",
    );
  });

  it("keeps the list out of feature modes", async () => {
    const plain: Record<string, unknown> = { ...gridEffects };
    delete plain.cascadeMultipliers;
    const inherited = await resolve(draft({}, {}));
    const detached = await resolve(draft({}, { gridEffects: plain }));
    expect(detached.mathHash).toBe(inherited.mathHash);
    expect(inherited.composed?.featureModes[0]?.gridEffects).toEqual(
      detached.composed?.featureModes[0]?.gridEffects,
    );
    await expect(
      resolve(
        draft({}, { gridEffects: { ...plain, cascadeMultipliers: [2] } }),
      ),
    ).rejects.toThrow(/base mode/u);
  });

  it.each([
    [[]],
    [[0, 1]],
    [[2, 1]],
    [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]],
    [[1.5]],
    [null],
  ])("rejects the list %j", async (cascadeMultipliers) => {
    await expect(
      resolve(draft({ gridEffects: { ...gridEffects, cascadeMultipliers } })),
    ).rejects.toThrow();
  });

  it("rejects the list outside a plain-wager cascade", async () => {
    await expect(
      resolve(draft({ gridEffects: { ...gridEffects, repeat: "respin" } })),
    ).rejects.toThrow(/cascade/iu);
    await expect(
      resolve(
        draft({}, undefined, {
          wagerMode: { kind: "ante-bet", id: "base", cost: "1250000" },
        }),
      ),
    ).rejects.toThrow(/Ante Bet or Buy Bonus/u);
  });

  it("checks the largest step against the base award bounds", async () => {
    await expect(
      resolve(
        draft({
          gridEffects: {
            ...gridEffects,
            cascadeMultipliers: [1, 4_000_000_000],
          },
          winRules: {
            ...winRules,
            rules: [
              {
                ...winRules.rules[0],
                awards: [{ count: 3, amount: "10000000000" }],
              },
            ],
          },
        }),
      ),
    ).rejects.toThrow();
  });

  // The base turns Grid Effects off, so only a feature takes these settings.
  describe.each(["the draft", "a parent of the base mode"])(
    "settings a feature takes over from %s",
    (from) => {
      function detached(settings: Record<string, unknown>) {
        const input = draft({}, {});
        const [base] = input.modes;
        const child: Record<string, unknown> = {
          ...base,
          id: "free",
          gridEffects: undefined,
        };
        const off = { ...base, gridEffects: null };
        if (from === "the draft")
          return { ...input, gridEffects: settings, modes: [off, child] };
        return {
          ...input,
          modes: [
            { ...off, parent: "root" },
            { ...child, parent: "root" },
            { id: "root", gridEffects: settings },
          ],
        };
      }
      const plain: Record<string, unknown> = { ...gridEffects };
      delete plain.cascadeMultipliers;

      it("drops a valid list and needs none", async () => {
        const omitted = await resolve(detached(plain));
        const listed = await resolve(
          detached({ ...plain, cascadeMultipliers: [1, 2] }),
        );
        expect(listed.mathHash).toBe(omitted.mathHash);
        expect(
          listed.composed?.featureModes[0]?.gridEffects,
        ).not.toHaveProperty("cascadeMultipliers");
        // The Rust wire tests pin the same hash for the draft's settings.
        if (from === "the draft")
          expect(omitted.mathHash).toBe(
            "268ca0bd02954efbd33fbe3ea485286244312481d95aa8afa8d6622c40160746",
          );
      });

      it.each([
        { cascadeMultipliers: [] },
        { cascadeMultipliers: [0, 1] },
        { cascadeMultipliers: [2, 1] },
        { cascadeMultipliers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
        { cascadeMultipliers: [1, 2], repeat: "respin" },
      ])("rejects %j before dropping the list", async (change) => {
        await expect(
          resolve(detached({ ...plain, ...change })),
        ).rejects.toThrow(/cascade/iu);
      });
    },
  );
});
