import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entry } from "./archive.test-support.ts";

const math = join(import.meta.dirname, "../math");

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(math, path), "utf8"));
}

interface Candidate {
  readonly id: string;
  readonly ruleId: string;
  readonly symbolId: string;
  readonly positions: readonly (readonly [number, number])[];
}

interface RoundEvent {
  readonly payload: {
    readonly kind: string;
    readonly id?: string;
    readonly candidates?: readonly Candidate[];
  };
}

function appliedCandidates(round: unknown): Candidate[] {
  const { events } = round as { events: readonly RoundEvent[] };
  const candidates = events.flatMap(({ payload }) => payload.candidates ?? []);
  return events
    .filter(({ payload }) => payload.kind === "award-applied")
    .map(({ payload }) => {
      const match = candidates.find(({ id }) => id === payload.id);
      if (!match) {
        throw new Error(`Missing candidate for award ${payload.id}`);
      }
      return match;
    });
}

const EXPECTED_SHA256 =
  "7595942cc3cabb65e2e48115eb44d1ce2414f8778847850e3f230015f6387a97";

const archive = readFileSync(join(math, "sample-six.tar"));
const rounds: unknown[] = entry(archive, "events.ndjson")
  .trimEnd()
  .split("\n")
  .map((line): unknown => JSON.parse(line));

describe("the committed math package", () => {
  it("has the pinned SHA-256 and identities written beside it", () => {
    const manifest: unknown = JSON.parse(entry(archive, "manifest.json"));
    const sha256 = createHash("sha256").update(archive).digest("hex");

    expect(sha256).toBe(EXPECTED_SHA256);
    expect(readJson("identity.json")).toEqual({
      archive: "sample-six.tar",
      sha256,
      mathHash: expect.any(String) as unknown,
    });
    expect(manifest).toHaveProperty(
      "mathHash",
      (readJson("identity.json") as { mathHash: unknown }).mathHash,
    );
  });

  it("records the losing sample round with no awards", () => {
    const loss = readJson("rounds/loss.json");

    expect(rounds).toContainEqual(loss);
    expect(loss).toHaveProperty("total", "0");
    expect(appliedCandidates(loss)).toEqual([]);
  });

  it("records the line-win sample round without feature", () => {
    const lineWin = readJson("rounds/line-win.json");

    expect(rounds).toContainEqual(lineWin);
    const wins = appliedCandidates(lineWin);
    expect(wins.some((win) => win.ruleId === "line")).toBe(true);
    expect(wins.some((win) => win.ruleId === "feature")).toBe(false);
  });

  it("records the small-win sample round above the bet without feature", () => {
    const smallWin = readJson("rounds/small-win.json") as {
      total: string;
      wager: string;
    };

    expect(rounds).toContainEqual(smallWin);
    expect(BigInt(smallWin.total)).toBeGreaterThan(BigInt(smallWin.wager));
    expect(BigInt(smallWin.total)).toBeLessThan(3n * BigInt(smallWin.wager));
    const wins = appliedCandidates(smallWin);
    expect(wins.some((win) => win.ruleId === "line")).toBe(true);
    expect(wins.some((win) => win.ruleId === "feature")).toBe(false);
  });

  it("records the feature sample round with its cells", () => {
    const feature = readJson("rounds/feature.json");

    expect(rounds).toContainEqual(feature);
    const featureWins = appliedCandidates(feature).filter(
      (win) => win.ruleId === "feature",
    );
    expect(featureWins.length).toBeGreaterThanOrEqual(1);
    for (const win of featureWins) {
      expect(win.symbolId).toBe("top");
      expect(win.positions.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("records a tension-miss round with two top symbols on the first reels and no third", () => {
    const tensionMiss = readJson("rounds/tension-miss.json") as {
      total: string;
      events: {
        payload: {
          kind: string;
          columns?: string[][];
        };
      }[];
    };
    expect(rounds).toContainEqual(tensionMiss);
    expect(tensionMiss.total).toBe("0");
    const grid = tensionMiss.events.find(
      (e) => e.payload.kind === "grid-revealed",
    )?.payload.columns;
    expect(grid).toBeDefined();
    const perReelTops = grid!.map(
      (col) => col.filter((s) => s === "top").length,
    );
    expect(perReelTops.slice(0, 2).reduce((a, b) => a + b, 0)).toBe(2);
    expect(perReelTops.reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("triggers tension in about 13 of 100 rounds by weight across the package", () => {
    const pool = entry(archive, "pool.ndjson")
      .trimEnd()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            weight: { numerator: string; denominator: string };
          },
      );
    let totalWeight = 0;
    let tensionWeight = 0;
    for (let i = 0; i < rounds.length; i += 1) {
      const w =
        Number(pool[i]!.weight.numerator) / Number(pool[i]!.weight.denominator);
      totalWeight += w;
      const grid = (
        rounds[i] as {
          events: { payload: { kind: string; columns?: string[][] } }[];
        }
      ).events.find((e) => e.payload.kind === "grid-revealed")!.payload
        .columns!;
      let tops = 0;
      for (let col = 0; col < grid.length - 1; col += 1) {
        for (const sym of grid[col]!) {
          if (sym === "top") tops += 1;
        }
        if (tops >= 2) {
          tensionWeight += w;
          break;
        }
      }
    }
    const pct = (tensionWeight / totalWeight) * 100;
    expect(pct).toBeGreaterThan(10);
    expect(pct).toBeLessThan(16);
  });
});
