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
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildStageAJobs,
  buildStageBJobs,
  TWELVE_CHARACTERS,
} from "./fixed-set.js";
import {
  buildSlice10JointsPrompt,
  buildSlice10JointsSchema,
  SLICE10_JOINTS_SETTINGS,
} from "./joints.js";
import {
  buildBiRefNetOutlineGraph,
  buildKontextEditGraph,
  buildSamDetectGraph,
  buildStageAComfyGraph,
  copyFirstThreeFinishedPictures,
  runComfyJobs,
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

describe("trial graph fixtures, Slice 10 settings, fixed set, and runner", () => {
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
    expect(prompt).toContain('Required bone names (return all 1 in "joints"):');
    const schema = buildSlice10JointsSchema(["Head"]);
    expect(schema.required).toEqual(["joints"]);
    expect(schema.properties.joints.minItems).toBe(1);
  });

  it("scopes Stage A retryIndex to one named character and builds Stage B from finished.png", () => {
    expect(() => buildStageAJobs({ retryIndex: 1 })).toThrow();
    const singleRetry = buildStageAJobs({
      characterId: "04-rabbit-cook",
      retryIndex: 1,
    });
    expect(singleRetry).toHaveLength(1);
    expect(singleRetry[0]?.outputRelPath).toBe(
      "stage-a/04-rabbit-cook/finished-retry-1.png",
    );

    const stageB = buildStageBJobs();
    const cuttingPoses = stageB.filter((j) => j.kind === "cutting-pose");
    expect(cuttingPoses).toHaveLength(24);
    for (const job of cuttingPoses) {
      expect(job.inputRelPath).toBe(`stage-a/${job.character.id}/finished.png`);
    }
    const findTails = stageB.filter((j) => j.kind === "find-tail");
    const tailCharCount = TWELVE_CHARACTERS.filter((c) => c.hasTail).length;
    expect(findTails).toHaveLength(tailCharCount * 2);
  });

  it("copies and verifies the first three finished pictures from synthetic evidence", () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-first3-"));
    try {
      const evidenceDir = join(dir, "evidence");
      const outDir = join(dir, "out");
      for (const ch of TWELVE_CHARACTERS) {
        if (!ch.existingFinished) continue;
        const src = join(evidenceDir, ch.existingFinished.evidenceRelPath);
        mkdirSync(dirname(src), { recursive: true });
        // Write deterministic bytes and check mismatch throws when hash differs
        writeFileSync(src, Buffer.from(`fake-${ch.id}`));
      }
      expect(() => copyFirstThreeFinishedPictures(outDir, evidenceDir)).toThrow(
        /Checksum mismatch/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs via @slotbench/image-host, handles missing inputs, card-stop, busy queue, and 15m budget", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-runner-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    let queueBusy = false;
    let submitted = 0;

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

    const promptsById = new Map<
      string,
      { prefix: string; clientId: string; graph: unknown }
    >();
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
      if (url === "/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            CheckpointLoaderSimple: {
              input: {
                required: { ckpt_name: [["flux1-dev-fp8.safetensors"]] },
              },
            },
            CLIPTextEncode: { input: { required: {} } },
            FluxGuidance: { input: { required: {} } },
            EmptySD3LatentImage: { input: { required: {} } },
            KSampler: { input: { required: {} } },
            VAEDecode: { input: { required: {} } },
            SaveImage: { input: { required: {} } },
          }),
        );
        return;
      }
      if (url.startsWith("/models/checkpoints")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(["flux1-dev-fp8.safetensors"]));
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
          const prefix = String(
            parsed.prompt["8"]?.inputs?.filename_prefix ?? "out",
          );
          const clientId = parsed.client_id ?? "c";
          const rawPrompt = z
            .object({ prompt: z.unknown() })
            .parse(JSON.parse(body)).prompt;
          const id = `00000000-0000-4000-8000-00000000000${submitted}`;
          promptsById.set(id, { prefix, clientId, graph: rawPrompt });
          if (submitted === 1) {
            writeFileSync(cardStopPath, "stop");
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: id }));
        });
        return;
      }
      if (url.startsWith("/history/")) {
        const id = decodeURIComponent(url.slice("/history/".length));
        const info = promptsById.get(id) ?? {
          prefix: "out",
          clientId: "c",
          graph: {},
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            [id]: {
              prompt: [0, id, info.graph, { client_id: info.clientId }, ["8"]],
              status: { completed: true, status_str: "success" },
              outputs: {
                "8": {
                  images: [
                    {
                      filename: `${info.prefix}_00001_.png`,
                      subfolder: "",
                      type: "output",
                    },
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
        res.end(validPng);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Bad address");
    const comfyUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const jobs = buildStageAJobs().slice(0, 3);

      // 1. Busy queue stops immediately
      queueBusy = true;
      const busyRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
      });
      expect(busyRes.stoppedByBusyQueue).toBe(true);
      expect(busyRes.remainingJobIds).toHaveLength(3);

      // 2. Runs 1 job, then stops on card-stop.txt
      queueBusy = false;
      const stopRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
      });
      expect(stopRes.stoppedByCardStop).toBe(true);
      expect(stopRes.completed).toHaveLength(1);
      expect(stopRes.remainingJobIds).toHaveLength(2);

      // 3. Remove card-stop.txt, test 15-minute budget stop (maxMinutes=0.5 -> 30s < 40s expected)
      rmSync(cardStopPath);
      const budgetRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
        maxMinutes: 0.5,
      });
      expect(budgetRes.skippedExisting).toHaveLength(1);
      expect(budgetRes.stoppedByTimeBudget).toBe(true);
      expect(budgetRes.remainingJobIds).toHaveLength(2);

      // 4. Resume with full budget completes remaining 2
      const fullRes = await runComfyJobs(jobs, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
      });
      expect(fullRes.skippedExisting).toHaveLength(1);
      expect(fullRes.completed).toHaveLength(2);
      expect(
        createHash("sha256")
          .update(readFileSync(join(outDir, jobs[0]!.outputRelPath)))
          .digest("hex"),
      ).toHaveLength(64);

      // 5. Missing required input records not-possible and continues
      const missingJob = buildStageBJobs().slice(0, 1);
      const missRes = await runComfyJobs(missingJob, {
        outputDir: outDir,
        comfyUrl,
        cardStopPath,
      });
      expect(missRes.notPossible).toHaveLength(1);
      expect(existsSync(join(outDir, "manifest.json"))).toBe(true);
    } finally {
      server.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);
});
