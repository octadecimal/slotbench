import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { buildRig } from "@slotbench/motion/build";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildChangedPicturesJobs,
  buildCuttingPicturesJobs,
  buildPartsExtractionJobs,
  buildStageAJobs,
  buildStageBJobs,
  TWELVE_CHARACTERS,
} from "./fixed-set.js";
import {
  buildSlice10JointsPrompt,
  buildSlice10JointsSchema,
  placeJointsByModel,
  SLICE10_JOINTS_SETTINGS,
} from "./joints.js";
import { checkHandMarks, sealHandMarks } from "./marks.js";
import { evaluateWholePicture, rasterizePolygon } from "./measurements.js";
import { evaluateRefitPair } from "./refit.js";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";
import {
  buildBiRefNetOutlineGraph,
  buildKontextEditGraph,
  buildSamDetectGraph,
  buildStageAComfyGraph,
  copyFirstThreeFinishedPictures,
  loadAcceptedFinished,
  loadManifest,
  runComfyJobs,
  saveManifest,
} from "./runner.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TRIAL_GRAPHS_DIR = join(HERE, "fixtures", "trial-graphs");

const GraphFixtureSchema = z.object({
  graph: z.record(
    z.string(),
    z.object({
      class_type: z.string(),
      inputs: z.record(z.string(), z.unknown()),
    }),
  ),
});

function assertGraphMatchesFixture(
  generated: Record<
    string,
    { class_type: string; inputs: Record<string, unknown> }
  >,
  fixtureName: string,
  ignoreInputKeys: ReadonlySet<string> = new Set([
    "text",
    "seed",
    "width",
    "height",
    "filename_prefix",
    "image",
  ]),
) {
  const raw: unknown = JSON.parse(
    readFileSync(join(TRIAL_GRAPHS_DIR, fixtureName), "utf8"),
  );
  const fixtureGraph = GraphFixtureSchema.parse(raw).graph;

  expect(Object.keys(generated).sort()).toEqual(
    Object.keys(fixtureGraph).sort(),
  );
  for (const [nodeId, expectedNode] of Object.entries(fixtureGraph)) {
    const actualNode = generated[nodeId];
    expect(actualNode?.class_type).toBe(expectedNode.class_type);
    expect(Object.keys(actualNode?.inputs ?? {}).sort()).toEqual(
      Object.keys(expectedNode.inputs).sort(),
    );
    for (const [k, v] of Object.entries(expectedNode.inputs)) {
      if (ignoreInputKeys.has(k)) continue;
      expect(actualNode?.inputs[k]).toEqual(v);
    }
  }
}

async function createMockComfyServer(options?: {
  missingCheckpoint?: boolean;
  dropAckOnSubmission?: number;
  failOnSubmissions?: ReadonlySet<number>;
  onQueue?: () => void;
}) {
  const validPng = await sharp({
    create: {
      width: 1024,
      height: 1024,
      channels: 4,
      background: { r: 20, g: 30, b: 40, alpha: 255 },
    },
  })
    .png()
    .toBuffer();

  let submitted = 0;
  let queueBusy = false;
  let dependencyProbes = 0;
  const historyRecords: Record<string, unknown> = {};

  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/queue") {
      options?.onQueue?.();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          queue_running: queueBusy ? ["busy"] : [],
          queue_pending: [],
        }),
      );
      return;
    }
    if (url.startsWith("/object_info/")) {
      dependencyProbes++;
      const nodeName = decodeURIComponent(url.slice("/object_info/".length));
      const requiredByNode: Record<string, Record<string, unknown>> = {
        CheckpointLoaderSimple: {
          ckpt_name: [
            ["flux1-dev-fp8.safetensors", "sam3.1_multiplex_fp16.safetensors"],
          ],
        },
        UNETLoader: {
          unet_name: [["flux1-dev-kontext_fp8_scaled.safetensors"]],
        },
        BiRefNetRMBG: { model: [["BiRefNet-general"]] },
        LoadImage: { image: [["input.png"]] },
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          [nodeName]: {
            input: {
              required: requiredByNode[nodeName] ?? {},
            },
          },
        }),
      );
      return;
    }
    if (url.startsWith("/models/checkpoints")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          options?.missingCheckpoint
            ? []
            : [
                "flux1-dev-fp8.safetensors",
                "sam3.1_multiplex_fp16.safetensors",
              ],
        ),
      );
      return;
    }
    if (url.startsWith("/models/rmbg")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          "BiRefNet/BiRefNet-general.safetensors",
          "BiRefNet/birefnet.py",
          "BiRefNet/BiRefNet_config.py",
          "BiRefNet/config.json",
        ]),
      );
      return;
    }
    if (url.startsWith("/models/diffusion_models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(["flux1-dev-kontext_fp8_scaled.safetensors"]));
      return;
    }
    if (url === "/upload/image" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const m = /filename="([^"]+)"/.exec(raw);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            name: m?.[1] ?? "input.png",
            subfolder: "",
            type: "input",
          }),
        );
      });
      return;
    }
    if (url === "/prompt" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => {
        body += String(c);
      });
      req.on("end", () => {
        submitted++;
        const parsed = z
          .object({
            client_id: z.string().optional(),
            prompt: z.record(
              z.string(),
              z.object({
                inputs: z
                  .object({ filename_prefix: z.string().optional() })
                  .optional(),
              }),
            ),
          })
          .parse(JSON.parse(body));
        const rawPrompt = z
          .object({ prompt: z.unknown() })
          .parse(JSON.parse(body)).prompt;
        const prefix = String(
          parsed.prompt["8"]?.inputs?.filename_prefix ?? "out",
        );
        const clientId = parsed.client_id ?? "c";
        const id = `00000000-0000-4000-8000-${String(submitted).padStart(12, "0")}`;
        const shouldFail = options?.failOnSubmissions?.has(submitted) ?? false;

        historyRecords[id] = {
          prompt: [0, id, rawPrompt, { client_id: clientId }, ["8"]],
          status: {
            completed: true,
            status_str: shouldFail ? "error" : "success",
          },
          outputs: shouldFail
            ? {}
            : {
                "8": {
                  images: [
                    {
                      filename: `${prefix}_00001_.png`,
                      subfolder: "",
                      type: "output",
                    },
                  ],
                },
              },
        };

        if (options?.dropAckOnSubmission === submitted) {
          // Host accepted the job into history, then dropped acknowledgement (502)
          res.writeHead(502);
          res.end("Bad Gateway");
          return;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: id }));
      });
      return;
    }
    if (url === "/history") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(historyRecords));
      return;
    }
    if (url.startsWith("/history/")) {
      const id = decodeURIComponent(url.slice("/history/".length));
      const rec = historyRecords[id];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(rec ? { [id]: rec } : {}));
      return;
    }
    if (url.startsWith("/view")) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(validPng);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Bad address");
  return {
    comfyUrl: `http://127.0.0.1:${addr.port}`,
    validPng,
    getSubmitted: () => submitted,
    getDependencyProbes: () => dependencyProbes,
    setQueueBusy: (busy: boolean) => {
      queueBusy = busy;
    },
    close: () => server.close(),
  };
}

describe("trial graph fixtures, Slice 10 settings, fixed set, and Part 1 runner", () => {
  it("matches the 5 committed trial ComfyUI graphs node-for-node", () => {
    assertGraphMatchesFixture(
      buildKontextEditGraph({
        prompt: "p",
        seed: 1,
        runPrefix: "pref",
        inputFilename: "pref-in.png",
      }),
      "pose-1.json",
    );
    assertGraphMatchesFixture(
      buildKontextEditGraph({
        prompt: "p",
        seed: 1,
        runPrefix: "pref",
        inputFilename: "pref-in.png",
      }),
      "nohead-1.json",
    );
    assertGraphMatchesFixture(
      buildKontextEditGraph({
        prompt: "p",
        seed: 1,
        runPrefix: "pref",
        inputFilename: "pref-in.png",
      }),
      "headonly-1.json",
    );
    assertGraphMatchesFixture(
      buildSamDetectGraph({
        prompt: "head",
        runPrefix: "pref",
        inputFilename: "pref-in.png",
      }),
      "find-head.json",
    );
    assertGraphMatchesFixture(
      buildBiRefNetOutlineGraph({
        runPrefix: "pref",
        inputFilename: "pref-in.png",
      }),
      "outline.json",
    );

    const fluxGraph = buildStageAComfyGraph(
      { prompt: "test", seed: 42, width: 1024, height: 1024 },
      "pref",
    );
    expect(fluxGraph["3"]?.class_type).toBe("FluxGuidance");
    expect(fluxGraph["3"]?.inputs["guidance"]).toBe(3.5);
    expect(fluxGraph["6"]?.inputs["steps"]).toBe(20);
  });

  it("matches Slice 10 joints prompt, schema, and settings", () => {
    expect(SLICE10_JOINTS_SETTINGS).toEqual({
      imageSize: 768,
      temperature: 0.2,
      maxTokens: 3072,
      ctxSize: 8192,
      thinking: false,
      parallel: 1,
      imageMinTokens: 1024,
      nCpuMoe: 24,
    });
    const prompt = buildSlice10JointsPrompt({
      name: "Fox wizard",
      kind: "upright",
      markedJoints: [{ name: "Head", description: "neck", parentId: "Body" }],
    });
    expect(prompt).toContain(
      "Locate the joint pivots (and optional far tips) in the attached 768x768 image.",
    );
    const schema = buildSlice10JointsSchema(["Head"]);
    expect(schema.required).toEqual(["joints"]);
    expect(schema.properties.joints.minItems).toBe(1);
  });

  it("rejects wrong try numbers and wrong character names, and reads accepted.json for Stage B", () => {
    expect(() => buildStageAJobs({ retryIndex: -1 })).toThrow(
      /Invalid retryIndex/,
    );
    expect(() => buildStageAJobs({ retryIndex: 2 })).toThrow(
      /Invalid retryIndex/,
    );
    expect(() => buildStageAJobs({ retryIndex: 1.5 })).toThrow(
      /Invalid retryIndex/,
    );
    expect(() => buildStageAJobs({ characterId: "99-unknown" })).toThrow(
      /Unknown characterId/,
    );
    expect(() => buildStageAJobs({ characterId: "01-fox-wizard" })).toThrow(
      /cannot be generated in Stage A/,
    );
    expect(() =>
      buildStageAJobs({ characterId: "04-rabbit-cook", retryIndex: 1 }),
    ).toThrow(/at least 3 words/);

    const retryJob = buildStageAJobs({
      characterId: "04-rabbit-cook",
      retryIndex: 1,
      retryReason: "left ear clipped at top",
    });
    expect(retryJob).toHaveLength(1);
    expect(retryJob[0]?.requiredInputs).toEqual([
      "stage-a/04-rabbit-cook/finished.png",
    ]);
    expect(retryJob[0]?.outputRelPath).toBe(
      "stage-a/04-rabbit-cook/finished-retry-1.png",
    );

    const outDir = mkdtempSync(join(tmpdir(), "parts-accepted-"));
    try {
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify({
          "04-rabbit-cook": "stage-a/04-rabbit-cook/finished-retry-1.png",
        }),
      );
      const accepted = loadAcceptedFinished(outDir);
      const stageB = buildStageBJobs(accepted);
      const rabbitCut1 = stageB.find(
        (j) => j.jobId === "stage-b-04-rabbit-cook-cut-1-pose",
      );
      expect(rabbitCut1?.inputRelPath).toBe(
        "stage-a/04-rabbit-cook/finished-retry-1.png",
      );
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("copies and verifies the first three finished pictures and rejects mismatch", () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-first3-"));
    try {
      const evidenceDir = join(dir, "evidence");
      const outDir = join(dir, "out");
      for (const ch of TWELVE_CHARACTERS) {
        if (!ch.existingFinished) continue;
        const src = join(evidenceDir, ch.existingFinished.evidenceRelPath);
        mkdirSync(dirname(src), { recursive: true });
        writeFileSync(src, Buffer.from(`fake-${ch.id}`));
      }
      expect(() => copyFirstThreeFinishedPictures(outDir, evidenceDir)).toThrow(
        /Checksum mismatch/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reconciles an answer lost after host acceptance across all 9 Stage A jobs (still 9 submissions)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-reconcile-"));
    const mock = await createMockComfyServer({ dropAckOnSubmission: 2 });
    try {
      const jobs = buildStageAJobs();
      expect(jobs).toHaveLength(9);

      const first = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(first.completed).toHaveLength(1);
      expect(first.stoppedByUnclearPending).toBe(jobs[1]!.jobId);
      expect(mock.getSubmitted()).toBe(2);
      expect(mock.getDependencyProbes()).toBeGreaterThanOrEqual(2);

      const resumed = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(resumed.skippedExisting).toHaveLength(1);
      expect(resumed.reconciled).toEqual([jobs[1]!.jobId]);
      expect(resumed.completed).toHaveLength(7);
      // Still 9 submissions in total across both runs
      expect(mock.getSubmitted()).toBe(9);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("recovers a stop between writing the picture and writing the record without re-submitting", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-crash-"));
    const mock = await createMockComfyServer();
    try {
      const jobs = buildStageAJobs().slice(0, 2);
      const job0 = jobs[0]!;
      const dest0 = join(outDir, job0.outputRelPath);
      mkdirSync(dirname(dest0), { recursive: true });
      writeFileSync(dest0, mock.validPng);
      saveManifest(join(outDir, "manifest.json"), {
        entries: {
          [job0.jobId]: {
            jobId: job0.jobId,
            status: "pending",
            outputPath: job0.outputRelPath,
            pendingPrefix: "ap-crashed-",
            seed: job0.seed,
            durationSeconds: 0,
            completedAt: new Date().toISOString(),
          },
        },
      });

      const res = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(res.reconciled).toEqual([job0.jobId]);
      expect(res.completed).toEqual([jobs[1]!.jobId]);
      expect(mock.getSubmitted()).toBe(1);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("stops and reports a changed finished file without regenerating it", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-tamper-"));
    const mock = await createMockComfyServer();
    try {
      const jobs = buildStageAJobs().slice(0, 2);
      await runComfyJobs(jobs.slice(0, 1), {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(mock.getSubmitted()).toBe(1);

      const expectedHash = createHash("sha256")
        .update(readFileSync(join(outDir, jobs[0]!.outputRelPath)))
        .digest("hex");
      writeFileSync(
        join(outDir, jobs[0]!.outputRelPath),
        Buffer.from("tampered"),
      );

      const res = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(res.stoppedByChecksumMismatch?.jobId).toBe(jobs[0]!.jobId);
      expect(res.stoppedByChecksumMismatch?.expected).toBe(expectedHash);
      expect(mock.getSubmitted()).toBe(1);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("stops when card-stop.txt appears or time expires while /queue is being asked", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-queue-stop-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    let mode: "stop-file" | "time-expired" = "stop-file";
    let fakeNowMs = 0;

    const mock = await createMockComfyServer({
      onQueue: () => {
        if (mode === "stop-file") {
          writeFileSync(cardStopPath, "stop");
        } else {
          fakeNowMs += 15 * 60 * 1000;
        }
      },
    });

    try {
      const jobs = buildStageAJobs().slice(0, 2);

      const stopRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
      });
      expect(stopRes.stoppedByCardStop).toBe(true);
      expect(mock.getSubmitted()).toBe(0);

      rmSync(cardStopPath);
      mode = "time-expired";
      const timeRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        nowMs: () => fakeNowMs,
      });
      expect(timeRes.stoppedByTimeBudget).toBe(true);
      expect(mock.getSubmitted()).toBe(0);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("stops on a missing model file (named) with nothing submitted", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-missing-dep-"));
    const mock = await createMockComfyServer({ missingCheckpoint: true });
    try {
      const jobs = buildStageAJobs().slice(0, 2);
      const res = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(res.stoppedByMissingDependency?.status).toBe("missing_dependency");
      expect(res.stoppedByMissingDependency?.missingFiles).toContain(
        "flux1-dev-fp8.safetensors",
      );
      expect(mock.getSubmitted()).toBe(0);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("records one failed job in the middle and continues without re-submitting it", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-fail-middle-"));
    const mock = await createMockComfyServer({
      failOnSubmissions: new Set([2]),
    });
    try {
      const jobs = buildStageAJobs().slice(0, 3);
      const res = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(res.completed).toEqual([jobs[0]!.jobId, jobs[2]!.jobId]);
      expect(res.failed).toHaveLength(1);
      expect(res.failed[0]?.jobId).toBe(jobs[1]!.jobId);

      const manifest = loadManifest(join(outDir, "manifest.json"));
      expect(manifest.entries[jobs[1]!.jobId]?.status).toBe("failed");

      // Resuming skips the failed job and never re-submits it
      const resumed = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(resumed.skippedExisting).toHaveLength(2);
      expect(resumed.skippedFailed).toEqual([jobs[1]!.jobId]);
      expect(mock.getSubmitted()).toBe(3);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("throws away a half PNG on disk during pending reconciliation and recovers from host", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-half-png-"));
    const mock = await createMockComfyServer({ dropAckOnSubmission: 1 });
    try {
      const jobs = buildStageAJobs().slice(0, 1);
      const job0 = jobs[0]!;
      const first = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(first.stoppedByUnclearPending).toBe(job0.jobId);

      // Simulate a half/corrupt PNG left on disk
      const dest0 = join(outDir, job0.outputRelPath);
      mkdirSync(dirname(dest0), { recursive: true });
      writeFileSync(dest0, Buffer.from("half-written-png"));

      const resumed = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(resumed.reconciled).toEqual([job0.jobId]);
      const meta = await sharp(dest0).metadata();
      expect(meta.width).toBe(1024);
      expect(meta.height).toBe(1024);
      expect(mock.getSubmitted()).toBe(1);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("enforces output folder lock for live PID and takes over stale dead-PID lock", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-lock-"));
    const mock = await createMockComfyServer();
    try {
      const jobs = buildStageAJobs().slice(0, 1);
      const lockPath = join(outDir, "runner.lock");

      // Live process (parent PID or another live PID; use process.ppid if > 1, else spawn-free check)
      const livePid = process.ppid > 1 ? process.ppid : process.pid + 1;
      if (livePid !== process.pid) {
        writeFileSync(
          lockPath,
          JSON.stringify({ pid: livePid, startedAt: new Date().toISOString() }),
        );
        const lockedRes = await runComfyJobs(jobs, {
          outputDir: outDir,
          comfyUrl: mock.comfyUrl,
          cardStopPath: join(outDir, "card-stop.txt"),
        });
        expect(lockedRes.stoppedByActiveLock?.pid).toBe(livePid);
        expect(mock.getSubmitted()).toBe(0);
      }

      // Stale lock (dead PID) is taken over and cleaned up
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: 999999, startedAt: new Date().toISOString() }),
      );
      const okRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(okRes.completed).toHaveLength(1);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("rechecks stop file after writing pending and removes pending if stopped before submission", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-post-pending-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    const mock = await createMockComfyServer();
    let tick = 0;
    try {
      const jobs = buildStageAJobs().slice(0, 1);
      const res = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        nowMs: () => {
          tick++;
          // Trigger stop file right as pending entry timestamp is generated
          if (tick === 4) {
            writeFileSync(cardStopPath, "stop");
          }
          return tick * 10;
        },
      });
      expect(res.stoppedByCardStop).toBe(true);
      expect(mock.getSubmitted()).toBe(0);
      const manifest = loadManifest(join(outDir, "manifest.json"));
      expect(manifest.entries[jobs[0]!.jobId]).toBeUndefined();
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("requires completed first try with matching checksum for retry and keeps retryReason on failure", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-retry-guard-"));
    const mock = await createMockComfyServer({
      failOnSubmissions: new Set([2]),
    });
    try {
      const firstJobs = buildStageAJobs({ characterId: "04-rabbit-cook" });
      const retryJobs = buildStageAJobs({
        characterId: "04-rabbit-cook",
        retryIndex: 1,
        retryReason: "left ear clipped at top",
      });

      // Without completed first try in manifest -> not-possible
      const noFirst = await runComfyJobs(retryJobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(noFirst.notPossible).toHaveLength(1);
      expect(mock.getSubmitted()).toBe(0);

      // Run first try to completion, then clear retry's not-possible entry and run retry (fails)
      await runComfyJobs(firstJobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      const m = loadManifest(join(outDir, "manifest.json"));
      delete m.entries[retryJobs[0]!.jobId];
      saveManifest(join(outDir, "manifest.json"), m);

      const retryRes = await runComfyJobs(retryJobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(retryRes.failed).toHaveLength(1);
      const after = loadManifest(join(outDir, "manifest.json"));
      expect(after.entries[retryJobs[0]!.jobId]?.status).toBe("failed");
      expect(after.entries[retryJobs[0]!.jobId]?.retryReason).toBe(
        "left ear clipped at top",
      );
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("persists consecutiveFailures across stops and ends the piece at 3 in a row", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-3fails-"));
    const mock = await createMockComfyServer({
      failOnSubmissions: new Set([1, 2, 3]),
    });
    try {
      const jobs = buildStageAJobs().slice(0, 4);

      // Run 1: first 2 jobs fail, then stops
      const run1 = await runComfyJobs(jobs.slice(0, 2), {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(run1.failed).toHaveLength(2);
      expect(run1.stoppedByConsecutiveFailures).toBe(false);

      // Run 2: 3rd job fails -> consecutiveFailures reaches 3 -> stops before 4th job
      const run2 = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(run2.stoppedByConsecutiveFailures).toBe(true);
      expect(run2.remainingJobIds).toEqual([jobs[3]!.jobId]);
      expect(mock.getSubmitted()).toBe(3);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("enforces gpuTurnDir lock (and resetConsecutiveFailures) without removing another owner's lock", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-gputurn-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const mock = await createMockComfyServer({
      failOnSubmissions: new Set([1, 2, 3]),
    });
    try {
      // Pre-existing gpu-turn folder blocks start and is NOT removed
      mkdirSync(gpuTurnDir);
      writeFileSync(join(gpuTurnDir, "owner.txt"), "other-product pid=42");
      const jobs = buildStageAJobs().slice(0, 4);
      const blocked = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(blocked.stoppedByGpuTurnBusy?.owner).toBe("other-product pid=42");
      expect(existsSync(gpuTurnDir)).toBe(true);
      expect(mock.getSubmitted()).toBe(0);

      // Remove foreign gpu-turn, run 3 failures -> stops, then resetConsecutiveFailures allows continuing
      rmSync(gpuTurnDir, { recursive: true, force: true });
      const failRun = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(failRun.stoppedByConsecutiveFailures).toBe(true);
      expect(existsSync(gpuTurnDir)).toBe(false);

      // Next start without reset is blocked immediately
      const stillBlocked = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(stillBlocked.stoppedByConsecutiveFailures).toBe(true);

      // With resetConsecutiveFailures: true, it resets count and records lastFailureResetAt
      const resetRun = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
        resetConsecutiveFailures: true,
      });
      const m = loadManifest(join(outDir, "manifest.json"));
      expect(m.lastFailureResetAt).toBeDefined();
      expect(resetRun.skippedFailed).toHaveLength(3);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("verifies 0b.3 changed-picture prompts, separated Stage B steps, 768px outlines, and Slice 10 joint request", async () => {
    const changed = buildChangedPicturesJobs().filter(
      (j) => j.kind === "changed-color" || j.kind === "changed-pose",
    );
    expect(changed).toHaveLength(24);
    for (const j of changed) {
      expect(j.prompt).toContain(
        "Everything else stays exactly as it is, the same character, size, style, light and plain background.",
      );
    }

    const cutting = buildCuttingPicturesJobs();
    expect(cutting.some((j) => j.kind === "find-head")).toBe(false);
    expect(cutting.some((j) => j.kind === "cutting-pose")).toBe(true);

    const partsJobs = buildPartsExtractionJobs();
    expect(partsJobs.some((j) => j.kind === "find-parts-names")).toBe(true);
    expect(partsJobs.some((j) => j.kind === "find-parts-points")).toBe(true);

    // Slice 10 joint request: image_url FIRST, text SECOND, seed present, rejects duplicate names
    const dir = mkdtempSync(join(tmpdir(), "parts-s10-"));
    try {
      const imgPath = join(dir, "pose.png");
      await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 4,
          background: { r: 80, g: 80, b: 80, alpha: 255 },
        },
      })
        .png()
        .toFile(imgPath);

      let capturedBody: unknown;
      const res = await placeJointsByModel({
        imagePath: imgPath,
        characterName: "Synthetic",
        characterKind: "upright",
        bones: [
          { name: "Head", description: "neck", parentId: "Body" },
          { name: "Body", description: "feet" },
        ],
        outputWidth: 1024,
        outputHeight: 1024,
        seed: 3001,
        fetchImpl: (_url, init) => {
          capturedBody = JSON.parse(
            typeof init?.body === "string" ? init.body : "{}",
          );
          return Promise.resolve(
            new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        joints: [
                          { name: "Head", x: 500, y: 250 },
                          { name: "Body", x: 500, y: 900 },
                        ],
                      }),
                    },
                  },
                ],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        },
      });
      expect(res.ok).toBe(true);
      const parsedBody = z
        .object({
          seed: z.number(),
          messages: z.array(
            z.object({
              content: z.array(z.object({ type: z.string() })),
            }),
          ),
        })
        .parse(capturedBody);
      expect(parsedBody.seed).toBe(3001);
      expect(parsedBody.messages[0]?.content.map((c) => c.type)).toEqual([
        "image_url",
        "text",
      ]);

      // Rejects duplicate joint names
      await expect(
        placeJointsByModel({
          imagePath: imgPath,
          characterName: "Synthetic",
          characterKind: "upright",
          bones: [{ name: "Head", description: "neck" }],
          outputWidth: 1024,
          outputHeight: 1024,
          fetchImpl: () =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({
                          joints: [
                            { name: "Head", x: 500, y: 250 },
                            { name: "Head", x: 500, y: 250 },
                          ],
                        }),
                      },
                    },
                  ],
                }),
                {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                },
              ),
            ),
        }),
      ).rejects.toThrow(/Duplicate joint name/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs one made-up character end-to-end through Stage B (pictures, marks, joints, parts, evaluate, refit)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-e2e-b-"));
    const mock = await createMockComfyServer();
    try {
      const ch = TWELVE_CHARACTERS.find((c) => c.id === "05-short-viking")!;
      const N = 128;

      // 1. Seed finished.png on disk
      const finishedRel = `stage-a/${ch.id}/finished.png`;
      const finishedAbs = join(outDir, finishedRel);
      mkdirSync(dirname(finishedAbs), { recursive: true });
      const inHead = (x: number, y: number) => Math.hypot(x - 64, y - 28) <= 16;
      const inBody = (x: number, y: number) =>
        x >= 44 && x <= 84 && y >= 44 && y <= 112;
      const inLeft = (x: number, y: number) =>
        x >= 12 && x < 44 && y >= 48 && y <= 62;
      const inRight = (x: number, y: number) =>
        x > 84 && x <= 116 && y >= 48 && y <= 62;
      const inFig = (x: number, y: number) =>
        inHead(x, y) || inBody(x, y) || inLeft(x, y) || inRight(x, y);

      const makeMaskPng = async (
        rel: string,
        pred: (x: number, y: number) => boolean,
        rgb = false,
      ) => {
        const chCount = rgb ? 4 : 1;
        const buf = Buffer.alloc(N * N * chCount);
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            if (pred(x, y)) {
              const i = (y * N + x) * chCount;
              buf[i] = 220;
              if (rgb) {
                buf[i + 1] = 160;
                buf[i + 2] = 110;
                buf[i + 3] = 255;
              }
            }
          }
        }
        const abs = join(outDir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        await sharp(buf, { raw: { width: N, height: N, channels: chCount } })
          .png()
          .toFile(abs);
        return new Uint8Array(buf);
      };

      // 2. Run finished-outline via stand-in host (using 1024x1024 to match mock /view)
      writeFileSync(finishedAbs, mock.validPng);
      const cutJobs = buildCuttingPicturesJobs().filter(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      );
      const outlineRes = await runComfyJobs(cutJobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
      });
      expect(outlineRes.completed).toHaveLength(1);
      // Restore 128x128 finished.png for fast in-memory refit check below
      const finishedRgba = await makeMaskPng(finishedRel, inFig, true);

      // 3. Create synthetic cutting pose inputs, seal marks, and check them
      const cutDir = `stage-b/${ch.id}/cut-1`;
      await Promise.all([
        makeMaskPng(`${cutDir}/pose-1.png`, inFig, true),
        makeMaskPng(
          `${cutDir}/nohead-1.png`,
          (x, y) => inBody(x, y) || inLeft(x, y) || inRight(x, y),
          true,
        ),
        makeMaskPng(`${cutDir}/outline.png`, inFig),
        makeMaskPng(`${cutDir}/find-head.png`, inHead),
        makeMaskPng(
          `${cutDir}/nohead-1-outline.png`,
          (x, y) => inBody(x, y) || inLeft(x, y) || inRight(x, y),
        ),
      ]);

      const poseHash = createHash("sha256")
        .update(readFileSync(join(outDir, `${cutDir}/pose-1.png`)))
        .digest("hex");

      const poly = (x0: number, y0: number, x1: number, y1: number) => {
        const pts: Array<[number, number]> = [];
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          pts.push([
            Math.round((x0 + x1) / 2 + Math.cos(a) * ((x1 - x0) / 2)),
            Math.round((y0 + y1) / 2 + Math.sin(a) * ((y1 - y0) / 2)),
          ]);
        }
        return pts;
      };

      const marks = sealHandMarks({
        characterId: ch.id,
        mode: "full",
        imageRelPath: `${cutDir}/pose-1.png`,
        imageSha256: poseHash,
        width: N,
        height: N,
        orderIndex: 0,
        markedAt: "2026-12-28T23:00:00Z",
        correctedOnce: true,
        parts: {
          head: poly(48, 12, 80, 44),
          body: poly(44, 44, 84, 112),
          "left-arm": poly(12, 48, 43, 62),
          "right-arm": poly(85, 48, 116, 62),
        },
        joints: {
          neck: [64, 42],
          "left-shoulder": [44, 55],
          "right-shoulder": [84, 55],
        },
      });
      expect((await checkHandMarks(marks, { baseDir: outDir })).valid).toBe(
        true,
      );

      // 4. Build parts with rigbuild + evaluateWholePicture + evaluateRefitPair
      const built = await tryBuildRigFromDir(join(outDir, cutDir), {
        ...FIXED_RIGBUILD_OPTIONS,
        size: N,
      });
      expect(built.ok).toBe(true);
      if (built.ok) {
        const markedMasks: Record<string, Uint8Array> = {};
        for (const [id, pts] of Object.entries(marks.parts ?? {})) {
          markedMasks[id] = rasterizePolygon(pts, N);
        }
        const evalRes = evaluateWholePicture({
          rigBuild: built,
          kind: ch.kind,
          markedMasks,
          markedJoints: marks.joints,
          actualJoints: marks.joints,
          correctionCount: 0,
          size: N,
          imageSha256: poseHash,
          visualVerdict: {
            imageSha256: poseHash,
            reviewer: "coordinator",
            sentence: "Synthetic character parts pass visual check.",
            passed: true,
          },
          seamBandPx: 4,
        });
        expect(evalRes.rows.find((r) => r.id === "parts-look")?.passed).toBe(
          true,
        );

        const prevRig = buildRig({
          target: { kind: "element", id: ch.id },
          variant: {
            id: "v1",
            assetId: "a1",
            sourceId: "s1",
            crop: {
              source: { width: N, height: N },
              region: { x: 0, y: 0, width: N, height: N },
              output: { width: N, height: N },
            },
            pivot: { x: N / 2, y: N / 2 },
          },
          picture: { width: N, height: N, data: finishedRgba },
          bones: [
            {
              id: "body",
              name: "Body",
              joint: { x: 64, y: 110 },
              tip: { x: 64, y: 44 },
            },
            {
              id: "head",
              name: "Head",
              joint: { x: 64, y: 42 },
              tip: { x: 64, y: 14 },
              parentId: "body",
            },
          ],
        }).rig;

        const refitRes = evaluateRefitPair({
          pairId: `${ch.id}-redraw-1`,
          previousRig: prevRig,
          oldOutline: { width: N, height: N, data: finishedRgba },
          newOutline: { width: N, height: N, data: finishedRgba },
          newPicture: { width: N, height: N, data: finishedRgba },
          newVariant: {
            id: "v2",
            assetId: "a1",
            sourceId: "s2",
            crop: {
              source: { width: N, height: N },
              region: { x: 0, y: 0, width: N, height: N },
              output: { width: N, height: N },
            },
            pivot: { x: N / 2, y: N / 2 },
          },
          placedJoints: { neck: [64, 42] },
          markedChangedJoints: { neck: [64, 42] },
          changedCharacterHeight: 100,
          bandScale: N / 1024,
          stepDeg: 20,
        });
        expect(refitRes.refitNumber).toBe(0);
        expect(refitRes.bad).toBe(false);
      }
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);
});
