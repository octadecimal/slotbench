import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const scriptPath = resolve(
  import.meta.dirname,
  "../scripts/card-run-slice11.mjs",
);

const cardSummarySchema = z.object({
  mode: z.enum(["fake-dry-run", "real-host"]),
  totalElapsedMs: z.number(),
  budgetMs: z.number(),
  fakeHostStats: z
    .object({
      generationSubmissions: z.array(z.enum(["turn", "burst"])),
      totalPromptPosts: z.number(),
      interruptRequests: z.number(),
      queueMutateRequests: z.number(),
    })
    .optional(),
  burst6: z.object({
    count: z.number(),
    fps: z.number(),
    lengthMs: z.number(),
    webpBytes: z.number(),
  }),
  burst12: z.object({
    count: z.number(),
    fps: z.number(),
    lengthMs: z.number(),
    webpBytes: z.number(),
  }),
});

function runCli(args: readonly string[]): Promise<{
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolveDone) => {
    execFile(
      process.execPath,
      ["--experimental-strip-types", scriptPath, ...args],
      { timeout: 60_000 },
      (err, stdout, stderr) => {
        const code =
          err &&
          typeof err === "object" &&
          "code" in err &&
          typeof err.code === "number"
            ? err.code
            : err
              ? 1
              : 0;
        resolveDone({ code, stdout, stderr });
      },
    );
  });
}

describe("card-run-slice11 script (Finding 7)", () => {
  it("submits exactly 1 turn and 1 burst generation, never interrupts host, and builds equal-duration 12/24 fps comparison with symbols", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "animatica-card-test-"));
    try {
      const res = await runCli([
        "--fake",
        "--out",
        outDir,
        "--fake-delay-ms",
        "5",
      ]);
      expect(res.code, res.stderr).toBe(0);
      const summary = cardSummarySchema.parse(
        JSON.parse(await readFile(join(outDir, "results.json"), "utf8")),
      );

      // Exactly 1 turn + 1 burst generation (never 4+4), zero interrupts or queue mutations!
      expect(summary.fakeHostStats?.generationSubmissions).toEqual([
        "turn",
        "burst",
      ]);
      expect(summary.fakeHostStats?.interruptRequests).toBe(0);
      expect(summary.fakeHostStats?.queueMutateRequests).toBe(0);
      expect(summary.burst6.fps).toBe(12);
      expect(summary.burst6.lengthMs).toBe(500);
      expect(summary.burst12.fps).toBe(24);
      expect(summary.burst12.lengthMs).toBe(500);

      // Compare page shows 6@12/s beside 12@24/s on one shared clock, real aspect placement, symbols with dark outlines, and both WebP sizes!
      const html = await readFile(join(outDir, "burst-compare.html"), "utf8");
      expect(html).toContain("6 pictures at 12 a second");
      expect(html).toContain("12 pictures at 24 a second");
      expect(html).toContain("DURATION_MS = 500");
      expect(html).toContain("fps: 12");
      expect(html).toContain("fps: 24");
      expect(html).toContain("beside Pocket Lines symbols with dark outlines");
      expect(html).toContain('alt="cherry"');
      expect(html).toContain('alt="lemon"');
      expect(html).toContain(`${summary.burst6.webpBytes.toString()} B`);
      expect(html).toContain(`${summary.burst12.webpBytes.toString()} B`);
      expect(html).not.toContain("width: 200px; height: 200px;");
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("refuses to start a job that cannot fit in remaining budget and reports plainly if an accepted job may still be running", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "animatica-card-budget-"));
    try {
      // Case A: insufficient headroom before even starting turn -> starts 0 jobs.
      const resA = await runCli([
        "--fake",
        "--out",
        outDir,
        "--budget-ms",
        "200",
        "--min-turn-ms",
        "500",
      ]);
      expect(resA.code).not.toBe(0);
      expect(resA.stderr).toContain("No new job was sent to the host");

      // Case B: budget expires while turn job is running on host -> stops local wait without interrupting host and says plainly!
      const resB = await runCli([
        "--fake",
        "--out",
        outDir,
        "--budget-ms",
        "600",
        "--min-turn-ms",
        "10",
        "--fake-delay-ms",
        "3000",
      ]);
      expect(resB.code).not.toBe(0);
      expect(resB.stderr).toContain("may still be running on the host");
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 30_000);
});
