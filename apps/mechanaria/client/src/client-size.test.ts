import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * First-load JavaScript of Pocket Lines (gzip, level 9) on `origin/main` after #952
 * (259,539 B base + 2,884 B added by Slice 8 `mechanaria-play-a-game/8` for reel
 * motion, tension, and pre-baked symbol blur). Games without `page.json` may add at
 * most 300 bytes gzip for the lazy hook into optional page parts.
 */
const PRE_SLICE_FIRST_JS_GZIP = 262_423;
const MAX_HOOK_GROWTH_GZIP = 300;

interface SizeFileEntry {
  readonly file: string;
  readonly raw: number;
  readonly gzip: number;
}

interface ClientSizeReport {
  readonly firstJs: {
    readonly raw: number;
    readonly gzip: number;
    readonly files: readonly SizeFileEntry[];
  };
}

describe("client-size.json base budget", () => {
  it("keeps Pocket Lines first-load JavaScript within 300 B gzip of pre-slice baseline", () => {
    const report = JSON.parse(
      readFileSync(new URL("../client-size.json", import.meta.url), "utf8"),
    ) as ClientSizeReport;

    expect(report.firstJs.files.length).toBeGreaterThanOrEqual(3);
    const totalGzip = report.firstJs.gzip;
    expect(
      totalGzip,
      `Pocket Lines first-load JS (${totalGzip} B gzip) must stay <= ${PRE_SLICE_FIRST_JS_GZIP + MAX_HOOK_GROWTH_GZIP} B gzip (pre-slice ${PRE_SLICE_FIRST_JS_GZIP} B + ${MAX_HOOK_GROWTH_GZIP} B hook)`,
    ).toBeLessThanOrEqual(PRE_SLICE_FIRST_JS_GZIP + MAX_HOOK_GROWTH_GZIP);
  });
});
