import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildStageAJobs } from "./fixed-set.js";
import {
  copyFirstThreeFinishedPictures,
  DEFAULT_EVIDENCE_ROOT,
  runComfyJobs,
} from "./runner.js";

describe("parts trial runner", () => {
  it("copies and verifies the first three finished pictures of the fixed set", () => {
    expect(existsSync(DEFAULT_EVIDENCE_ROOT)).toBe(true);
    const outDir = mkdtempSync(join(tmpdir(), "parts-first3-"));
    try {
      const copied = copyFirstThreeFinishedPictures(outDir);
      expect(copied).toHaveLength(3);
      expect(copied.map((c) => c.characterId)).toEqual([
        "01-fox-wizard",
        "02-brass-robot",
        "03-pirate-parrot",
      ]);
      for (const rec of copied) {
        expect(existsSync(rec.destPath)).toBe(true);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("runs Stage A against a ComfyUI stand-in, respects card-stop.txt, busy queue, and resumes", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-runner-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    let queueBusy = false;
    let submittedCount = 0;

    const fakePng = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
      "hex",
    );

    const server = createServer((req, res) => {
      const url = req.url ?? "/";
      if (url === "/queue") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            queue_running: queueBusy ? ["busy"] : [],
            queue_pending: [],
          }),
        );
        return;
      }
      if (url === "/prompt" && req.method === "POST") {
        submittedCount++;
        const id = `job-${submittedCount}`;
        if (submittedCount === 2) {
          // Simulate card-stop.txt appearing during the 2nd job
          writeFileSync(cardStopPath, "stop");
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: id }));
        return;
      }
      if (url.startsWith("/history/")) {
        const id = decodeURIComponent(url.slice("/history/".length));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            [id]: {
              outputs: {
                "7": {
                  images: [
                    { filename: `${id}.png`, subfolder: "", type: "output" },
                  ],
                },
              },
            },
          }),
        );
        return;
      }
      if (url.startsWith("/view")) {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(fakePng);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Unexpected server address");
    }
    const comfyUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const jobs = buildStageAJobs().slice(0, 4);

      // 1. Busy queue blocks immediately
      queueBusy = true;
      const busyRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
        pollIntervalMs: 5,
      });
      expect(busyRes.stoppedByBusyQueue).toBe(true);
      expect(busyRes.completed).toEqual([]);

      // 2. Free queue runs 2 jobs, then stops on card-stop.txt before job 3
      queueBusy = false;
      const firstRun = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
        pollIntervalMs: 5,
      });
      expect(firstRun.stoppedByCardStop).toBe(true);
      expect(firstRun.completed).toHaveLength(2);
      expect(submittedCount).toBe(2);

      // 3. Remove card-stop.txt and resume: skips first 2, runs remaining 2
      rmSync(cardStopPath);
      const resumeRun = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
        pollIntervalMs: 5,
      });
      expect(resumeRun.stoppedByCardStop).toBe(false);
      expect(resumeRun.skippedExisting).toHaveLength(2);
      expect(resumeRun.completed).toHaveLength(2);
      expect(submittedCount).toBe(4);
    } finally {
      server.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
