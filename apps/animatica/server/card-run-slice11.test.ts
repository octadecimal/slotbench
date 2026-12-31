import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { startFakePictureMaker } from "./fake-picture-maker.ts";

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

function runCli(
  args: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
  bootstrap?: string,
): Promise<{
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolveDone) => {
    execFile(
      process.execPath,
      [
        "--experimental-strip-types",
        ...(bootstrap === undefined
          ? [scriptPath]
          : ["--input-type=module", "--eval", bootstrap, "--"]),
        ...args,
      ],
      {
        timeout: 60_000,
        env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      },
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
  it.each([
    {
      scenario: "too little time after the queue clears",
      posts: 2,
      kept: true,
      reason: "deadline",
      warning: false,
      headroom: "1400",
    },
    {
      scenario: "deadline during the queue wait",
      posts: 2,
      kept: true,
      reason: "deadline",
      warning: false,
      headroom: "50",
    },
    {
      scenario: "deadline during the second call",
      posts: 3,
      kept: true,
      reason: "deadline",
      warning: true,
      headroom: "50",
    },
    {
      scenario: "lost connection during the first call",
      posts: 2,
      kept: false,
      reason: "connection-lost",
      warning: true,
      headroom: "50",
    },
  ])(
    "records $scenario",
    async ({ scenario, posts, kept, reason, warning, headroom }) => {
      const outDir = await mkdtemp(join(tmpdir(), "animatica-card-stop-"));
      const fake = await startFakePictureMaker({
        delayMs: 5,
        failMode: reason === "connection-lost" ? "lost-answer" : "none",
      });
      let release: ReturnType<typeof setTimeout> | undefined;
      try {
        let turnSubmittedAt = 0;
        fake.onGenerationSubmit((count) => {
          if (count === 1) turnSubmittedAt = Date.now();
          if (
            count === 2 &&
            scenario === "too little time after the queue clears"
          ) {
            fake.holdQueue();
            release = setTimeout(
              () => {
                fake.releaseQueue();
              },
              Math.max(0, turnSubmittedAt + 3300 - Date.now()),
            );
          }
          if (count === 2 && scenario === "deadline during the queue wait")
            fake.holdQueue();
          if (count === 3 && warning) fake.setDelayMs(8000);
        });
        const result = await runCli(
          [],
          undefined,
          `
          import { runCardScript } from ${JSON.stringify(pathToFileURL(scriptPath).href)};
          try {
            await runCardScript(${JSON.stringify({
              fake: true,
              origin: fake.origin,
              outDir,
              bursts: 2,
              budgetMs: 4200,
              minTurnHeadroomMs: 50,
              minBurstHeadroomMs: Number(headroom),
            })});
          } catch (error) {
            console.error(error.message);
            process.exitCode = 1;
          }
        `,
        );
        expect(result.stderr).toContain(
          `Stopped making burst versions: ${reason}.`,
        );
        expect(result.stderr).toContain(
          warning
            ? "A burst job may have been sent and may still be running on the host."
            : "No job of ours is open on the host.",
        );
        expect(result.code, result.stderr).toBe(kept ? 0 : 1);
        expect(fake.getStats().generationSubmissions).toHaveLength(posts);
        const summary = z
          .object({
            stopReason: z.string(),
            hostJobMayBeRunning: z.boolean(),
            selectedBurstIndex: z.number().optional(),
          })
          .parse(
            JSON.parse(await readFile(join(outDir, "results.json"), "utf8")),
          );
        expect(summary).toEqual({
          stopReason: reason,
          hostJobMayBeRunning: warning,
          ...(kept ? { selectedBurstIndex: 0 } : {}),
        });
        expect(existsSync(join(outDir, "burst-compare.html"))).toBe(kept);
      } finally {
        clearTimeout(release);
        fake.releaseQueue();
        await fake.close();
        await rm(outDir, { recursive: true, force: true });
      }
    },
    8_000,
  );

  it.each([1, 2])(
    "keeps the coin and records the failed first burst when asked for %i version(s)",
    async (count) => {
      const outDir = await mkdtemp(join(tmpdir(), "animatica-card-burst-"));
      const fake = await startFakePictureMaker({
        delayMs: 5,
        burstVariants: ["still"],
      });
      try {
        let coinReadyAtBurstStart = false;
        fake.onGenerationSubmit((submissions) => {
          if (submissions === 2) {
            coinReadyAtBurstStart =
              existsSync(join(outDir, "coin-turn.png")) &&
              existsSync(join(outDir, "coin-turn.webp"));
          }
        });
        const res = await runCli(
          ["--out", outDir, "--bursts", count.toString()],
          { ANIMATICA_PICTURE_MAKER: fake.origin },
        );
        expect(res.stderr).toContain("Burst version 1: It hardly moved.");
        expect(res.code).toBe(count === 1 ? 1 : 0);
        expect(coinReadyAtBurstStart).toBe(true);
        const raw = join(outDir, "raw");
        expect(
          (await readFile(join(raw, "turn.png"))).byteLength,
        ).toBeGreaterThan(0);
        expect(
          (await readFile(join(raw, "turn-mask.png"))).byteLength,
        ).toBeGreaterThan(0);
        for (let i = 1; i <= count; i += 1) {
          expect(
            await readdir(join(raw, `burst-${i.toString()}`)),
          ).toHaveLength(25);
        }
        const recorded = z
          .object({
            coin: z.object({ pngBytes: z.number().positive() }),
            burstVersions: z.array(
              z.object({
                index: z.number(),
                status: z.string(),
                error: z.string().optional(),
              }),
            ),
            selectedBurstIndex: z.number().optional(),
            error: z.string().optional(),
          })
          .parse(
            JSON.parse(await readFile(join(outDir, "results.json"), "utf8")),
          );
        expect(recorded.burstVersions).toEqual([
          { index: 0, status: "failed", error: "It hardly moved." },
          ...(count === 2 ? [{ index: 1, status: "ready" }] : []),
        ]);
        expect(recorded.selectedBurstIndex).toBe(count === 2 ? 1 : undefined);
        expect(existsSync(join(outDir, "burst-compare.html"))).toBe(
          count === 2,
        );
        if (count === 1) expect(recorded.error).toContain("It hardly moved.");
      } finally {
        await fake.close();
        await rm(outDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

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

  it("Fault 6: carries deadline into queue probe, model check, and submission; submits nothing past deadline and warns about running job only when submitted", async () => {
    const startDelayedProxy = async (options: {
      readonly targetOrigin: string;
      readonly delayFirstPathPrefix?: string;
      readonly delayMs?: number;
    }) => {
      let delayedOnce = false;
      let firstMatchedAt: number | undefined;
      let promptPosts = 0;
      const server = createServer((req, res) => {
        void (async () => {
          const urlPath = req.url ?? "/";
          if (req.method === "POST" && urlPath === "/prompt") {
            promptPosts += 1;
          }
          if (
            !delayedOnce &&
            options.delayFirstPathPrefix !== undefined &&
            urlPath.startsWith(options.delayFirstPathPrefix) &&
            (options.delayMs ?? 0) > 0
          ) {
            delayedOnce = true;
            firstMatchedAt = Date.now();
            await new Promise<void>((r) => {
              const t = setTimeout(r, options.delayMs);
              req.on("close", () => {
                clearTimeout(t);
                r();
              });
            });
            if (req.destroyed || res.destroyed) return;
          }
          const chunks: Uint8Array[] = [];
          for await (const chunk of req) {
            if (chunk instanceof Uint8Array) {
              chunks.push(chunk);
            } else if (typeof chunk === "string") {
              chunks.push(Buffer.from(chunk));
            }
          }
          const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string" && k.toLowerCase() !== "host") {
              headers[k] = v;
            }
          }
          try {
            const upstream = await fetch(`${options.targetOrigin}${urlPath}`, {
              method: req.method ?? "GET",
              headers,
              ...(body !== undefined &&
              req.method !== "GET" &&
              req.method !== "HEAD"
                ? { body }
                : {}),
            });
            const buf = Buffer.from(await upstream.arrayBuffer());
            if (!res.destroyed) {
              res.writeHead(upstream.status, {
                "content-type":
                  upstream.headers.get("content-type") ??
                  "application/octet-stream",
              });
              res.end(buf);
            }
          } catch {
            if (!res.destroyed) res.destroy();
          }
        })();
      });
      await new Promise<void>((resolveListen) => {
        server.listen(0, "127.0.0.1", resolveListen);
      });
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Expected TCP address");
      }
      return {
        origin: `http://127.0.0.1:${addr.port.toString()}`,
        getPromptPosts: () => promptPosts,
        getFirstMatchedAt: () => firstMatchedAt,
        close: async () => {
          server.closeAllConnections();
          await new Promise<void>((r) => {
            server.close(() => {
              r();
            });
          });
        },
      };
    };

    const outDir = await mkdtemp(join(tmpdir(), "animatica-card-f6-"));
    const fake = await startFakePictureMaker({ delayMs: 2500 });
    try {
      // 6a: First GET /queue delayed by 900 ms against 500 ms budget -> aborts at deadline (~500 ms), 0 submissions, no false "may still be running" note!
      const proxyQueue = await startDelayedProxy({
        targetOrigin: fake.origin,
        delayFirstPathPrefix: "/queue",
        delayMs: 900,
      });
      try {
        const res = await runCli(
          ["--out", outDir, "--budget-ms", "500", "--min-turn-ms", "10"],
          { ANIMATICA_PICTURE_MAKER: proxyQueue.origin },
        );
        const fromFirstQueueMs =
          proxyQueue.getFirstMatchedAt() !== undefined
            ? Date.now() - (proxyQueue.getFirstMatchedAt() ?? Date.now())
            : 0;
        expect(res.code).not.toBe(0);
        expect(proxyQueue.getPromptPosts()).toBe(0);
        expect(fake.getStats().totalPromptPosts).toBe(0);
        expect(fromFirstQueueMs).toBeLessThan(800);
        expect(res.stderr).not.toContain("may still be running");
        expect(res.stderr).toContain("No job was sent to the host");
      } finally {
        await proxyQueue.close();
      }

      // 6b: First GET /object_info/ (model check) delayed by 900 ms against 500 ms budget -> aborts at deadline, 0 submissions, no false warning!
      const proxyModels = await startDelayedProxy({
        targetOrigin: fake.origin,
        delayFirstPathPrefix: "/object_info/",
        delayMs: 900,
      });
      try {
        const res = await runCli(
          ["--out", outDir, "--budget-ms", "500", "--min-turn-ms", "10"],
          { ANIMATICA_PICTURE_MAKER: proxyModels.origin },
        );
        const fromFirstModelMs =
          proxyModels.getFirstMatchedAt() !== undefined
            ? Date.now() - (proxyModels.getFirstMatchedAt() ?? Date.now())
            : 0;
        expect(res.code).not.toBe(0);
        expect(proxyModels.getPromptPosts()).toBe(0);
        expect(fake.getStats().totalPromptPosts).toBe(0);
        expect(fromFirstModelMs).toBeLessThan(800);
        expect(res.stderr).not.toContain("may still be running");
        expect(res.stderr).toContain("No job of ours is open on the host.");
      } finally {
        await proxyModels.close();
      }

      // 6c: Queue & models fast, job IS submitted and takes 2500 ms against 600 ms budget -> warns plainly and never interrupts host!
      const proxySlowJob = await startDelayedProxy({
        targetOrigin: fake.origin,
      });
      try {
        const res = await runCli(
          ["--out", outDir, "--budget-ms", "600", "--min-turn-ms", "10"],
          { ANIMATICA_PICTURE_MAKER: proxySlowJob.origin },
        );
        expect(res.code).not.toBe(0);
        expect(proxySlowJob.getPromptPosts()).toBeGreaterThanOrEqual(1);
        expect(fake.getStats().interruptRequests).toBe(0);
        expect(res.stderr).toContain("may still be running on the host");
      } finally {
        await proxySlowJob.close();
      }
    } finally {
      await fake.close();
      await rm(outDir, { recursive: true, force: true });
    }
  }, 30_000);
});
