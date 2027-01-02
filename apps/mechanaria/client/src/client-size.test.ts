import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * First-load JavaScript of Pocket Lines (gzip, level 9): 259,539 B pre-#952 baseline plus
 * 392 B from Slice mechanaria-play-a-game/6 (259,931 B on main at 62a11364d, actual
 * 260,172 B) plus 3,446 B from Slice mechanaria-play-a-game/8 (263,377 B on main at
 * c15ce1f50, actual 263,618 B) plus 2,367 B from Slice mechanaria-play-a-game/9
 * (evaluator 8 / `grid-transformed` wire schema and non-cascade Rule 24 checks with full
 * cascade checks split lazily out of first download, shared `roundPresentation` for
 * `settled.aboveBet` + deferred cascade `settled.celebrates` + monotonic last-win hold,
 * ordered unpaid-before-cap check, permanent refusal of unplayable matching spin answers
 * and restored/delayed `lastRound` answers with requestId/bet compared first, handled
 * startup failures with retry button, `reel-set` / `win-presentation` fall handling,
 * `game-check` portrait/look grid checks, minus 129 B from moving workbench-only
 * `loadRecordedRounds` out of `game-files.ts`) plus 2,437 B from Slice
 * mechanaria-play-a-game/11 (stage.moveTo with kept origin and target across rotations, a
 * replacement that keeps its speed, afterEachFrame order and load-time validation;
 * 268,422 B measured in a fresh build of both) plus 102 B from Slice mechanaria-play-a-game/12
 * (the `expand` operation on `grid-transformed`; 268,524 B against 268,422 B on main, both
 * measured in a fresh build) plus 2,862 B from Slice mechanaria-play-a-game/12a (one tall
 * picture over an open reel, its rise, its wave and how the stage draws it; 271,386 B
 * against 268,524 B on main, both measured in a fresh build) plus 36 B from Slice
 * mechanaria-play-a-game/12c (`wins.quiet`; 271,422 B against 271,386 B on main, both measured
 * in a fresh build) plus 2,116 B from Slice mechanaria-play-a-game/12b (a made movement of an open
 * reel: its clip, its loop, the way out with the reel and the drawing under water; 273,538 B
 * against 271,422 B on main, both measured in a fresh build). Main had grown to 282,885 B at
 * 08513b15c through the slices merged since, which this limit then starts from, plus 1,005 B
 * from Slice mechanaria-play-a-game/13a (a sound from several files, the limiter and the
 * counter's win sounds; 283,890 B against 282,885 B, both measured in a fresh build) plus 966 B
 * from Slice mechanaria-play-a-game/12j (winners that grow and breathe, losing symbols darkened
 * themselves and the quiet amount by default; 284,856 B against 283,890 B on main, measured in a
 * fresh build) plus 332 B from Slice mechanaria-play-a-game/13 (what the engine gives the shared
 * interface over a game: a bet chosen on the page, the amount a counter shows and a volume for
 * each kind of sound; 285,188 B against 284,856 B on main, measured in a fresh build) plus
 * 1,724 B from Slice mechanaria-play-a-game/12i (new symbols that fall into the cells that a win
 * left, and a stage that moves one cell on its own; 286,912 B against 285,188 B on main,
 * measured in a fresh build) plus 541 B from Slice mechanaria-play-a-game/13b (what lets Spin
 * stop the reels: how long they still roll, the trigger that brings them in and the rule that
 * allows it; 287,453 B against 286,912 B on main, measured in a fresh build).
 * Games without `page.json` may add at most 300 bytes gzip for the lazy hook into optional page parts.
 */
const PRE_SLICE_FIRST_JS_GZIP = 287_453;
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

  it("omits the dev-only motionState test hook from built bundles", () => {
    const assetsDir = new URL("../dist/assets/", import.meta.url);
    if (!existsSync(assetsDir)) return;
    for (const file of readdirSync(assetsDir)) {
      if (!file.endsWith(".js")) continue;
      const code = readFileSync(new URL(file, assetsDir), "utf8");
      for (const forbidden of ["motionState", "rigTopY", "playMeta"]) {
        expect(
          code,
          `built bundle ${file} must not ship dev-only identifier ${forbidden}`,
        ).not.toContain(forbidden);
      }
    }
  });
});
