import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { entry } from "./archive.test-support.ts";

const math = join(import.meta.dirname, "../math");

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(math, path), "utf8"));
}

const EXPECTED_SHA256 =
  "1d39fb5cf669156d186dba5bdc81fac41938ca398bd6bde43eb46ce7d497352d";

const archive = readFileSync(join(math, "falling-six.tar"));
const rounds: unknown[] = entry(archive, "events.ndjson")
  .trimEnd()
  .split("\n")
  .map((line): unknown => JSON.parse(line));

describe("the committed falling-six math package", () => {
  it("has the pinned SHA-256 and identities written beside it", () => {
    const manifest: unknown = JSON.parse(entry(archive, "manifest.json"));
    const sha256 = createHash("sha256").update(archive).digest("hex");

    expect(sha256).toBe(EXPECTED_SHA256);
    expect(readJson("identity.json")).toEqual({
      archive: "falling-six.tar",
      sha256,
      mathHash: expect.any(String) as unknown,
    });
    expect(manifest).toHaveProperty(
      "mathHash",
      (readJson("identity.json") as { mathHash: unknown }).mathHash,
    );
  });

  it.each([
    "loss",
    "feature",
    "big-win",
    "one-win",
    "two-wins",
    "just-the-bet",
  ])("records the %s sample round from the package", (name) => {
    const sample = readJson(`rounds/${name}.json`);
    expect(rounds).toContainEqual(sample);
  });

  it("keeps two-wins distinct from just-the-bet with its second win passing the bet", () => {
    const twoWins = readJson("rounds/two-wins.json") as {
      wager: string;
      total: string;
      events: {
        payload: {
          kind: string;
          candidates?: { disposition: string; amount: string }[];
        };
      }[];
    };
    const justTheBet = readJson("rounds/just-the-bet.json");
    expect(twoWins).not.toEqual(justTheBet);
    expect(BigInt(twoWins.total)).toBeGreaterThan(BigInt(twoWins.wager));
    const firstEval = twoWins.events.find(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    const firstSum = (firstEval?.payload.candidates ?? [])
      .filter((c) => c.disposition === "accepted")
      .reduce((acc, c) => acc + BigInt(c.amount), 0n);
    expect(firstSum).toBeLessThanOrEqual(BigInt(twoWins.wager));
  });
});
