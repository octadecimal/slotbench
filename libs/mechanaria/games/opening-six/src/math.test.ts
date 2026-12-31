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
  "84bcf37c79a58cacfa4e5d005c351d390c3d490e48ba64d1cb22840cef491014";

const archive = readFileSync(join(math, "opening-six.tar"));
const rounds: unknown[] = entry(archive, "events.ndjson")
  .trimEnd()
  .split("\n")
  .map((line): unknown => JSON.parse(line));

describe("the committed opening-six math package", () => {
  it("has the pinned SHA-256 and identities written beside it", () => {
    const manifest: unknown = JSON.parse(entry(archive, "manifest.json"));
    const sha256 = createHash("sha256").update(archive).digest("hex");

    expect(sha256).toBe(EXPECTED_SHA256);
    expect(readJson("identity.json")).toEqual({
      archive: "opening-six.tar",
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
    "loss-open",
    "one-open",
    "two-open",
    "big-win",
    "just-the-bet",
  ])("records the %s sample round from the package", (name) => {
    const sample = readJson(`rounds/${name}.json`);
    expect(rounds).toContainEqual(sample);
  });
});
