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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli, runnerResultExitCode } from "./cli.js";
import { uploadToComfy } from "./comfy-requests.js";
import {
  buildChangedPicturesJobs,
  buildCuttingPicturesJobs,
  buildJointsJobs,
  buildPartsExtractionJobs,
  buildStageAJobs,
  buildStageBJobs,
  TWELVE_CHARACTERS,
  type CharacterDef,
} from "./fixed-set.js";
import {
  buildSlice10JointsPrompt,
  buildSlice10JointsSchema,
  parseAndScaleModelJoints,
  SLICE10_JOINTS_SEED_BASE,
  SLICE10_JOINTS_SETTINGS,
} from "./joints.js";
import {
  buildFindPartsQueriesForKind,
  CHARACTER_KINDS,
  getSlice10BonesForKind,
  isIntendedOverlapForKind,
  normalizeJointId,
  normalizePartId,
} from "./kinds.js";
import { sealHandMarks, type HandMarksFile } from "./marks.js";
import {
  acquireGpuTurn,
  buildBiRefNetOutlineGraph,
  buildKontextEditGraph,
  buildSamDetectGraph,
  buildStageAComfyGraph,
  copyFirstThreeFinishedPictures,
  InputChecksumMismatchError,
  loadManifest,
  resolveAcceptedFinished,
  runCardJobs,
  saveManifest,
  sha256Buffer,
  sha256File,
} from "./runner.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TRIAL_GRAPHS_DIR = join(HERE, "fixtures", "trial-graphs");
const SLICE10_SRC_DIR = join(HERE, "..", "..", "motion", "src");

function readInputString(
  inputs: Record<string, unknown>,
  key: string,
  fallback = "",
): string {
  const v = inputs[key];
  return typeof v === "string" ? v : fallback;
}

const RunnerOutcomeSchema = z
  .object({
    completed: z.array(z.string()),
    reconciled: z.array(z.string()),
    remade: z.array(
      z.object({
        jobId: z.string(),
        reason: z.string(),
        archivedPath: z.string().optional(),
      }),
    ),
    skippedExisting: z.array(z.string()),
    failed: z.array(z.object({ jobId: z.string(), reason: z.string() })),
    stoppedByGpuTurnBusy: z
      .object({ path: z.string(), owner: z.string() })
      .optional(),
    stoppedByUnclearPending: z.string().optional(),
    stoppedByInvalidMarks: z
      .object({
        jobId: z.string(),
        path: z.string(),
        errors: z.array(z.string()),
      })
      .optional(),
  })
  .passthrough();

function parseRunnerOutcome(value: unknown) {
  return RunnerOutcomeSchema.parse(value);
}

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

async function makeSolidPng(
  width: number,
  height: number,
  color: { r: number; g: number; b: number; alpha: number } = {
    r: 30,
    g: 40,
    b: 50,
    alpha: 255,
  },
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: color },
  })
    .png()
    .toBuffer();
}

async function makeRegionMaskPng(
  width: number,
  height: number,
  rect: { x0: number; y0: number; x1: number; y1: number },
): Promise<Buffer> {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= rect.x0 && x < rect.x1 && y >= rect.y0 && y < rect.y1;
      const idx = (y * width + x) * 4;
      const v = inside ? 255 : 0;
      buf[idx] = v;
      buf[idx + 1] = v;
      buf[idx + 2] = v;
      buf[idx + 3] = 255;
    }
  }
  return sharp(buf, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

function makeCirclePoly(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    pts.push([
      Math.round(cx + Math.cos(a) * rx),
      Math.round(cy + Math.sin(a) * ry),
    ]);
  }
  return pts;
}

function createSealedMarksForCharacter(params: {
  outDir: string;
  ch: CharacterDef;
  imageRelPath: string;
  mode: "full" | "joints-only";
  size: number;
  markedAt?: string;
  orderIndex?: number;
}): HandMarksFile {
  const { outDir, ch, imageRelPath, mode, size } = params;
  const imgSha = sha256File(join(outDir, imageRelPath));
  const s = size / 128;
  const [leftId, rightId] = CHARACTER_KINDS[ch.kind].limbPair;

  const joints: Record<string, [number, number]> = {
    neck: [Math.round(64 * s), Math.round(32 * s)],
    "left-shoulder": [Math.round(36 * s), Math.round(64 * s)],
    "right-shoulder": [Math.round(92 * s), Math.round(64 * s)],
    ...(ch.hasTail
      ? { "tail-root": [Math.round(64 * s), Math.round(108 * s)] }
      : {}),
  };

  const parts: Record<string, Array<[number, number]>> | undefined =
    mode === "full"
      ? {
          head: makeCirclePoly(64 * s, 20 * s, 12 * s, 10 * s),
          body: makeCirclePoly(64 * s, 68 * s, 16 * s, 24 * s),
          [leftId]: makeCirclePoly(24 * s, 64 * s, 12 * s, 8 * s),
          [rightId]: makeCirclePoly(104 * s, 64 * s, 12 * s, 8 * s),
          ...(ch.hasTail
            ? { tail: makeCirclePoly(64 * s, 112 * s, 10 * s, 8 * s) }
            : {}),
          ...(ch.hasProp
            ? { prop: makeCirclePoly(14 * s, 44 * s, 6 * s, 6 * s) }
            : {}),
        }
      : undefined;

  return sealHandMarks({
    characterId: ch.id,
    mode,
    imageRelPath,
    imageSha256: imgSha,
    width: size,
    height: size,
    orderIndex: params.orderIndex ?? 0,
    markedAt: params.markedAt ?? new Date().toISOString(),
    correctedOnce: true,
    ...(mode === "full" && ch.hasProp ? { carryingArm: leftId } : {}),
    ...(parts ? { parts } : {}),
    joints,
  });
}

function seedAcceptedFinished(
  outDir: string,
  characters: readonly CharacterDef[],
  png: Buffer,
  attempt: 1 | 2 = 1,
): Record<string, string> {
  const manifestPath = join(outDir, "manifest.json");
  const manifest = loadManifest(manifestPath);
  const accepted: Record<string, { try: 1 | 2; sha256: string }> = {};
  const map: Record<string, string> = {};
  for (const ch of characters) {
    const rel =
      attempt === 2
        ? `stage-a/${ch.id}/finished-retry-1.png`
        : `stage-a/${ch.id}/finished.png`;
    const jobId =
      attempt === 2 ? `stage-a-${ch.id}-retry-1` : `stage-a-${ch.id}`;
    const abs = join(outDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, png);
    const sha = sha256File(abs);
    manifest.entries[jobId] = {
      jobId,
      backend: "comfy",
      status: "completed",
      outputPath: rel,
      sha256: sha,
      seed: ch.baseSeed,
      durationSeconds: 1,
      completedAt: "2026-12-28T22:00:00Z",
    };
    accepted[ch.id] = { try: attempt, sha256: sha };
    map[ch.id] = rel;
  }
  saveManifest(manifestPath, manifest);
  writeFileSync(
    join(outDir, "accepted.json"),
    JSON.stringify(accepted, null, 2),
  );
  return map;
}

function defaultFinishedMap(): Record<string, string> {
  return Object.fromEntries(
    TWELVE_CHARACTERS.map((c) => [c.id, `stage-a/${c.id}/finished.png`]),
  );
}

async function createMockComfyServer(options?: {
  missingCheckpoint?: boolean;
  dropAckOnSubmission?: number;
  failOnSubmissions?: ReadonlySet<number>;
  failQueueCount?: number;
  failHistoryCount?: number;
  onQueue?: () => void;
  onUpload?: (filename: string) => void;
}) {
  const pngCache = new Map<string, Buffer>();
  const uploadedSizes = new Map<string, { width: number; height: number }>();
  const uploadedPayloads = new Map<string, Buffer>();
  const filePayloads = new Map<string, Buffer>();
  const submittedGraphs: Array<
    Record<string, { class_type: string; inputs: Record<string, unknown> }>
  > = [];

  let submitted = 0;
  let uploads = 0;
  let queueCalls = 0;
  let historyCalls = 0;
  let queueBusy = false;
  let dependencyProbes = 0;
  const historyRecords: Record<string, unknown> = {};

  const getSolidPng = async (width: number, height: number) => {
    const key = `solid-${width}x${height}`;
    let buf = pngCache.get(key);
    if (!buf) {
      buf = await makeSolidPng(width, height);
      pngCache.set(key, buf);
    }
    return buf;
  };

  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/queue") {
      queueCalls++;
      options?.onQueue?.();
      if (
        options?.failQueueCount !== undefined &&
        queueCalls <= options.failQueueCount
      ) {
        res.writeHead(502);
        res.end("Bad Gateway");
        return;
      }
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
          [nodeName]: { input: { required: requiredByNode[nodeName] ?? {} } },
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
        const raw = Buffer.concat(chunks);
        const text = raw.toString("latin1");
        const m = /filename="([^"]+)"/.exec(text);
        const filename = m?.[1] ?? "input.png";
        // Extract PNG bytes and IHDR width/height directly from the multipart body
        uploads++;
        const pngSig = Buffer.from("89504e470d0a1a0a", "hex");
        const pngEnd = Buffer.from("49454e44ae426082", "hex");
        const sigPos = raw.indexOf(pngSig);
        if (sigPos >= 0 && sigPos + 24 <= raw.length) {
          const width = raw.readUInt32BE(sigPos + 16);
          const height = raw.readUInt32BE(sigPos + 20);
          uploadedSizes.set(filename, { width, height });
          const endPos = raw.indexOf(pngEnd, sigPos);
          if (endPos >= 0) {
            uploadedPayloads.set(
              filename,
              Buffer.from(raw.subarray(sigPos, endPos + pngEnd.length)),
            );
          }
        }
        options?.onUpload?.(filename);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ name: filename, subfolder: "", type: "input" }),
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
        void (async () => {
          submitted++;
          const parsedBody = z
            .object({
              client_id: z.string().optional(),
              prompt: z.record(
                z.string(),
                z.object({
                  class_type: z.string(),
                  inputs: z.record(z.string(), z.unknown()),
                }),
              ),
            })
            .parse(JSON.parse(body));
          const graph = parsedBody.prompt;
          submittedGraphs.push(graph);

          let saveNodeId = "8";
          let prefix = "out";
          let width = 1024;
          let height = 1024;
          let samDetectCount = 0;
          const hasEmptyLatent = Object.values(graph).some(
            (n) => n.class_type === "EmptySD3LatentImage",
          );

          for (const [nodeId, node] of Object.entries(graph)) {
            if (node.class_type === "SaveImage") {
              saveNodeId = nodeId;
              prefix = readInputString(node.inputs, "filename_prefix", "out");
            }
            if (node.class_type === "EmptySD3LatentImage") {
              width = Number(node.inputs["width"] ?? 1024);
              height = Number(node.inputs["height"] ?? 1024);
            }
            if (node.class_type === "LoadImage") {
              const imgName = readInputString(node.inputs, "image");
              const dims = uploadedSizes.get(imgName);
              if (dims && !hasEmptyLatent) {
                width = dims.width;
                height = dims.height;
              }
            }
            if (node.class_type === "SAM3_Detect") {
              samDetectCount++;
            }
          }

          const pictureCount =
            saveNodeId === "99" ? Math.max(1, samDetectCount) : 1;
          const clientId = parsedBody.client_id ?? "c";
          const id = `00000000-0000-4000-8000-${String(submitted).padStart(12, "0")}`;
          const shouldFail =
            options?.failOnSubmissions?.has(submitted) ?? false;

          const images: Array<{
            filename: string;
            subfolder: string;
            type: string;
          }> = [];
          if (!shouldFail) {
            const bandW = Math.max(1, Math.floor(width / pictureCount));
            for (let i = 0; i < pictureCount; i++) {
              const filename = `${prefix}_${String(i + 1).padStart(5, "0")}_.png`;
              const buf =
                pictureCount > 1
                  ? await makeRegionMaskPng(width, height, {
                      x0: i * bandW,
                      y0: 0,
                      x1: Math.min(width, (i + 1) * bandW),
                      y1: height,
                    })
                  : await getSolidPng(width, height);
              filePayloads.set(filename, buf);
              images.push({ filename, subfolder: "", type: "output" });
            }
          }

          historyRecords[id] = {
            prompt: [0, id, graph, { client_id: clientId }, [saveNodeId]],
            status: {
              completed: true,
              status_str: shouldFail ? "error" : "success",
            },
            outputs: shouldFail ? {} : { [saveNodeId]: { images } },
          };

          if (options?.dropAckOnSubmission === submitted) {
            res.writeHead(502);
            res.end("Bad Gateway");
            return;
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: id }));
        })();
      });
      return;
    }
    if (url === "/history") {
      historyCalls++;
      if (
        options?.failHistoryCount !== undefined &&
        historyCalls <= options.failHistoryCount
      ) {
        res.writeHead(502);
        res.end("Bad Gateway");
        return;
      }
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
      const qs = new URL(url, "http://127.0.0.1").searchParams;
      const filename = qs.get("filename") ?? "";
      const payload = filePayloads.get(filename);
      if (!payload) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Bad address");
  const validPng1024 = await getSolidPng(1024, 1024);
  return {
    comfyUrl: `http://127.0.0.1:${addr.port}`,
    validPng: validPng1024,
    getSubmitted: () => submitted,
    getQueueCalls: () => queueCalls,
    getHistoryCalls: () => historyCalls,
    getUploadCount: () => uploads,
    getUploadedPayloads: () => new Map(uploadedPayloads),
    getSubmittedGraphs: () => submittedGraphs,
    getDependencyProbes: () => dependencyProbes,
    setQueueBusy: (busy: boolean) => {
      queueBusy = busy;
    },
    close: () => server.close(),
  };
}

async function createMockLlamaServer(options?: {
  dropAckOnRequest?: number;
  extraJointOnRequest?: number;
  duplicateJointOnRequest?: number;
  onRequest?: () => void;
}) {
  let requests = 0;
  const capturedBodies: unknown[] = [];

  const server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/v1/chat/completions" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => {
        body += String(c);
      });
      req.on("end", () => {
        requests++;
        const parsed: unknown = JSON.parse(body);
        capturedBodies.push(parsed);
        options?.onRequest?.();

        if (options?.dropAckOnRequest === requests) {
          res.writeHead(502);
          res.end("Bad Gateway");
          return;
        }

        const reqObj = z
          .object({
            response_format: z.object({
              json_schema: z.object({
                schema: z.object({
                  properties: z.object({
                    joints: z.object({
                      items: z.object({
                        properties: z.object({
                          name: z.object({ enum: z.array(z.string()) }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          })
          .parse(parsed);
        const boneNames =
          reqObj.response_format.json_schema.schema.properties.joints.items
            .properties.name.enum;

        const joints = boneNames.map((name, idx) => ({
          name,
          x: 200 + idx * 150,
          y: 250 + idx * 100,
        }));
        if (options?.extraJointOnRequest === requests) {
          joints.push({ name: "Unexpected extra", x: 500, y: 500 });
        }
        if (options?.duplicateJointOnRequest === requests && joints[0]) {
          joints.push({ ...joints[0] });
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ joints }) } }],
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Bad address");
  return {
    llamaUrl: `http://127.0.0.1:${addr.port}`,
    getRequests: () => requests,
    getCapturedBodies: () => capturedBodies,
    close: () => server.close(),
  };
}

describe("Delivery A: single table of kinds, marks gate, and unified card runner", () => {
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

  it("matches Slice 10's source files for seed formula, wording, schema, and settings, and refuses extra joints (Finding 18)", () => {
    const s10Prompts = readFileSync(
      join(SLICE10_SRC_DIR, "prompts.ts"),
      "utf8",
    );
    const s10Runner = readFileSync(join(SLICE10_SRC_DIR, "runner.ts"), "utf8");
    const s10Schemas = readFileSync(
      join(SLICE10_SRC_DIR, "schemas.ts"),
      "utf8",
    );

    // Seed formula in Slice 10 runner.ts is `seed: 3000 + ...`
    expect(s10Runner).toContain("seed: 3000 +");
    expect(SLICE10_JOINTS_SEED_BASE).toBe(3000);

    const jointJobs = buildJointsJobs();
    expect(jointJobs).toHaveLength(48); // 24 cutting + 24 changed
    expect(jointJobs.map((j) => j.seed)).toEqual(
      Array.from({ length: 48 }, (_, i) => 3000 + i),
    );

    // Prompt wording matches Slice 10 prompts.ts verbatim
    const prompt = buildSlice10JointsPrompt({
      name: "Pirate parrot",
      kind: "bird",
      markedJoints: getSlice10BonesForKind("bird", true),
    });
    expect(s10Prompts).toContain(
      "Locate the joint pivots (and optional far tips) in the attached 768x768 image. The pivot is the point where the part joins its parent and turns, and the tip is its far end.",
    );
    expect(prompt).toContain(
      "Locate the joint pivots (and optional far tips) in the attached 768x768 image. The pivot is the point where the part joins its parent and turns, and the tip is its far end.",
    );
    expect(prompt).toContain("Left wing");
    expect(prompt).toContain("Right wing");
    expect(prompt).not.toMatch(/\barm\b/i);

    // Four-legs bones ask for front legs, never arms
    const fourLegsBones = getSlice10BonesForKind("four-legs", true).map(
      (b) => b.name,
    );
    expect(fourLegsBones).toEqual([
      "Body",
      "Head",
      "Left front leg",
      "Right front leg",
      "Tail",
    ]);

    // Schema & settings match Slice 10
    expect(s10Schemas).toContain("export function jointsJsonSchema");
    const schema = buildSlice10JointsSchema(["Body", "Head"]);
    expect(schema.required).toEqual(["joints"]);
    expect(schema.properties.joints.minItems).toBe(2);
    expect(schema.properties.joints.maxItems).toBe(2);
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

    // Refuses unexpected extra joint, missing joint, and duplicate joint
    expect(() =>
      parseAndScaleModelJoints(
        JSON.stringify({
          joints: [
            { name: "Body", x: 500, y: 900 },
            { name: "Head", x: 500, y: 200 },
            { name: "Extra", x: 100, y: 100 },
          ],
        }),
        1024,
        1024,
        ["Body", "Head"],
      ),
    ).toThrow(/Unexpected extra joints/);

    expect(() =>
      parseAndScaleModelJoints(
        JSON.stringify({ joints: [{ name: "Body", x: 500, y: 900 }] }),
        1024,
        1024,
        ["Body", "Head"],
      ),
    ).toThrow(/Missing expected joints/);

    expect(() =>
      parseAndScaleModelJoints(
        JSON.stringify({
          joints: [
            { name: "Body", x: 500, y: 900 },
            { name: "Body", x: 500, y: 900 },
          ],
        }),
        1024,
        1024,
        ["Body"],
      ),
    ).toThrow(/Duplicate joint name/);
  });

  it("normalizes part/joint IDs and exemptions from the single kind table and rejects missing points (0b.1)", () => {
    expect(normalizePartId("left-arm", "bird")).toBe("left-wing");
    expect(normalizePartId("right-arm", "four-legs")).toBe("right-front-leg");
    expect(normalizeJointId("Head")).toBe("neck");
    expect(normalizeJointId("Left wing")).toBe("left-shoulder");
    expect(normalizeJointId("Right front leg")).toBe("right-shoulder");

    const cap = new Uint8Array([0, 1, 0]);
    expect(
      isIntendedOverlapForKind("bird", "body", "left-wing", 1, {
        neckUnderMask: new Uint8Array(3),
        armCapMasks: { "left-arm": cap },
      }),
    ).toBe(true);
    expect(
      isIntendedOverlapForKind("four-legs", "body", "right-front-leg", 1, {
        neckUnderMask: new Uint8Array(3),
        armCapMasks: { "right-arm": cap },
      }),
    ).toBe(true);

    // Points mode: each part gets ONLY its own single point
    const birdPoints = buildFindPartsQueriesForKind({
      kind: "bird",
      hasTail: true,
      mode: "points",
      joints: {
        Head: [100, 50],
        Body: [100, 180],
        "Left wing": [40, 100],
        "Right wing": [160, 100],
        Tail: [100, 210],
      },
    });
    expect(birdPoints.map((q) => q.name)).toEqual([
      "head",
      "body",
      "left-wing",
      "right-wing",
      "tail",
    ]);
    for (const q of birdPoints) {
      expect(q.positivePoints).toHaveLength(1);
      expect(q.prompt).toBeUndefined();
    }

    // Missing point throws an error — NEVER silently turns into a text query (0b.1)
    expect(() =>
      buildFindPartsQueriesForKind({
        kind: "bird",
        hasTail: false,
        mode: "points",
        joints: {
          neck: [100, 50],
          feet: [100, 180],
          "right-shoulder": [160, 100],
        },
      }),
    ).toThrow(
      /Missing required joint point "left-shoulder" for part "left-wing"/,
    );
  });

  it("runs joints through the shared card controls for both cutting and changed poses, with lock, ComfyUI queue check, budget, and pending recovery (Finding 1 & A4)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-joints-ctrl-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const comfy = await createMockComfyServer();
    const llama = await createMockLlamaServer({ dropAckOnRequest: 1 });
    try {
      const ch = TWELVE_CHARACTERS.find((c) => c.id === "03-pirate-parrot")!;
      const img = await makeSolidPng(128, 128);

      // Seed both cutting poses and both changed pictures + valid sealed marks
      for (const cutIdx of [1, 2] as const) {
        const rel = `stage-b/${ch.id}/cut-${cutIdx}/pose-1.png`;
        const abs = join(outDir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, img);
        const marks = createSealedMarksForCharacter({
          outDir,
          ch,
          imageRelPath: rel,
          mode: "full",
          size: 128,
        });
        writeFileSync(
          join(outDir, `stage-b/${ch.id}/cut-${cutIdx}/marks.json`),
          JSON.stringify(marks, null, 2),
        );
      }
      for (const redrawIdx of [1, 2] as const) {
        const rel = `stage-b/${ch.id}/redraw-${redrawIdx}/changed.png`;
        const abs = join(outDir, rel);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, img);
        const marks = createSealedMarksForCharacter({
          outDir,
          ch,
          imageRelPath: rel,
          mode: "joints-only",
          size: 128,
        });
        writeFileSync(
          join(outDir, `stage-b/${ch.id}/redraw-${redrawIdx}/marks.json`),
          JSON.stringify(marks, null, 2),
        );
      }

      // 1. Foreign gpu-turn blocks joints before any request
      mkdirSync(gpuTurnDir);
      writeFileSync(join(gpuTurnDir, "owner.txt"), "other-worker pid=123");
      const blocked = await runCli(["joints", outDir, "--character", ch.id], {
        comfyUrl: comfy.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
        silent: true,
      });
      expect(blocked.exitCode).toBe(1);
      expect(
        parseRunnerOutcome(blocked.output).stoppedByGpuTurnBusy?.owner,
      ).toBe("other-worker pid=123");
      expect(llama.getRequests()).toBe(0);
      rmSync(gpuTurnDir, { recursive: true, force: true });

      // 1b. Busy ComfyUI queue blocks llama-server joints too (shared card, review item 4)
      comfy.setQueueBusy(true);
      const busyQueue = await runCli(["joints", outDir, "--character", ch.id], {
        comfyUrl: comfy.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
        silent: true,
      });
      expect(busyQueue.exitCode).toBe(1);
      expect(
        z.object({ stoppedByBusyQueue: z.boolean() }).parse(busyQueue.output)
          .stoppedByBusyQueue,
      ).toBe(true);
      expect(llama.getRequests()).toBe(0);
      comfy.setQueueBusy(false);

      // 2. First request drops ack -> leaves pending and stops; resume refuses to re-submit
      const dropRun = await runCli(["joints", outDir, "--character", ch.id], {
        comfyUrl: comfy.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
        silent: true,
      });
      expect(dropRun.exitCode).toBe(1);
      expect(parseRunnerOutcome(dropRun.output).stoppedByUnclearPending).toBe(
        `stage-b-${ch.id}-cut-1-joints`,
      );
      expect(llama.getRequests()).toBe(1);

      const resumeBlocked = await runCli(
        ["joints", outDir, "--character", ch.id],
        {
          comfyUrl: comfy.comfyUrl,
          llamaUrl: llama.llamaUrl,
          cardStopPath,
          gpuTurnDir,
          silent: true,
        },
      );
      expect(resumeBlocked.exitCode).toBe(1);
      expect(
        parseRunnerOutcome(resumeBlocked.output).stoppedByUnclearPending,
      ).toBe(`stage-b-${ch.id}-cut-1-joints`);
      expect(llama.getRequests()).toBe(1);

      // 3. Clear the unclear pending entry, then run all 4 jobs (2 cutting + 2 changed)
      const manifest = loadManifest(join(outDir, "manifest.json"));
      delete manifest.entries[`stage-b-${ch.id}-cut-1-joints`];
      saveManifest(join(outDir, "manifest.json"), manifest);

      const fullRun = await runCli(["joints", outDir, "--character", ch.id], {
        comfyUrl: comfy.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
        silent: true,
      });
      expect(fullRun.exitCode).toBe(0);
      const out = parseRunnerOutcome(fullRun.output);
      expect(out.completed).toEqual([
        `stage-b-${ch.id}-cut-1-joints`,
        `stage-b-${ch.id}-cut-2-joints`,
        `stage-b-${ch.id}-redraw-1-joints`,
        `stage-b-${ch.id}-redraw-2-joints`,
      ]);
      // Verify both cutting and changed slice10-joints.json exist with bird bone names & native size 128
      const redraw1Joints = z
        .object({
          width: z.number(),
          height: z.number(),
          rawJoints: z.record(z.string(), z.unknown()),
        })
        .parse(
          JSON.parse(
            readFileSync(
              join(outDir, `stage-b/${ch.id}/redraw-1/slice10-joints.json`),
              "utf8",
            ),
          ),
        );
      expect(redraw1Joints.width).toBe(128);
      expect(redraw1Joints.height).toBe(128);
      expect(Object.keys(redraw1Joints.rawJoints)).toContain("Left wing");
      expect(Object.keys(redraw1Joints.rawJoints)).not.toContain("Left arm");
    } finally {
      comfy.close();
      llama.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("blocks /prompt dispatch when card-stop.txt appears or clock hits 901s DURING upload (Finding 2)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-upload-stop-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    let mode: "stop-file" | "clock-901" = "stop-file";
    let fakeNowMs = 1_000_000;

    const mock = await createMockComfyServer({
      onUpload: () => {
        if (mode === "stop-file") {
          writeFileSync(cardStopPath, "stop during upload");
        } else {
          fakeNowMs += 901_000;
        }
      },
    });

    try {
      const ch = TWELVE_CHARACTERS[0]!;
      const finishedRel = `stage-a/${ch.id}/finished.png`;
      mkdirSync(dirname(join(outDir, finishedRel)), { recursive: true });
      writeFileSync(join(outDir, finishedRel), await makeSolidPng(768, 768));

      const jobs = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).filter(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      );
      const gpuTurnDir = join(outDir, "gpu-turn");

      // Stop file created during upload -> ZERO /prompt submissions
      const res1 = await runCardJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
        nowMs: () => fakeNowMs,
      });
      expect(res1.stoppedByCardStop).toBe(true);
      expect(mock.getSubmitted()).toBe(0);

      // Clock advances to 901 seconds during upload -> ZERO /prompt submissions
      rmSync(cardStopPath);
      mode = "clock-901";
      fakeNowMs = 2_000_000;
      const res2 = await runCardJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
        nowMs: () => fakeNowMs,
      });
      expect(res2.stoppedByTimeBudget).toBe(true);
      expect(mock.getSubmitted()).toBe(0);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("stops parts and joints on invalid marks ('not json') and refuses ready from evaluate on missing dir (Finding 3)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-marks-gate-"));
    const mock = await createMockComfyServer();
    const llama = await createMockLlamaServer();
    try {
      const ch = TWELVE_CHARACTERS[0]!;
      const cutDir = join(outDir, `stage-b/${ch.id}/cut-1`);
      mkdirSync(cutDir, { recursive: true });
      writeFileSync(join(cutDir, "pose-1.png"), await makeSolidPng(128, 128));
      writeFileSync(join(cutDir, "outline.png"), await makeSolidPng(128, 128));
      writeFileSync(join(cutDir, "marks.json"), "not json");

      const gpuTurnDir = join(outDir, "gpu-turn");
      const partsOutcome = await runCli(
        ["parts", outDir, "--character", ch.id],
        {
          comfyUrl: mock.comfyUrl,
          cardStopPath: join(outDir, "card-stop.txt"),
          gpuTurnDir,
          silent: true,
        },
      );
      expect(partsOutcome.exitCode).toBe(1);
      expect(
        parseRunnerOutcome(partsOutcome.output).stoppedByInvalidMarks?.path,
      ).toBe(`stage-b/${ch.id}/cut-1/marks.json`);
      expect(mock.getSubmitted()).toBe(0);

      const jointsOutcome = await runCli(
        ["joints", outDir, "--character", ch.id],
        {
          comfyUrl: mock.comfyUrl,
          llamaUrl: llama.llamaUrl,
          cardStopPath: join(outDir, "card-stop.txt"),
          gpuTurnDir,
          silent: true,
        },
      );
      expect(jointsOutcome.exitCode).toBe(1);
      expect(
        parseRunnerOutcome(jointsOutcome.output).stoppedByInvalidMarks?.path,
      ).toBe(`stage-b/${ch.id}/cut-1/marks.json`);
      expect(llama.getRequests()).toBe(0);

      const checkOutcome = await runCli(
        ["check-marks", outDir, "--character", ch.id, "--scope", "cutting"],
        { silent: true },
      );
      expect(checkOutcome.exitCode).toBe(1);

      // evaluate NEVER prints "ready" on a nonexistent directory
      const missingDir = join(outDir, "does-not-exist");
      const evalOutcome = await runCli(["evaluate", missingDir], {
        silent: true,
      });
      expect(evalOutcome.exitCode).toBe(1);
      expect(
        z.object({ status: z.string() }).parse(evalOutcome.output).status,
      ).toBe("incomplete");
    } finally {
      mock.close();
      llama.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("handles opaque pictures for both Slice 9 comparisons, saves every mask, and recovers cleanly via the same parser/writer (Finding 4 & 0b.1)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-findparts-opaque-"));
    const mock = await createMockComfyServer({ dropAckOnSubmission: 1 });
    try {
      const ch = TWELVE_CHARACTERS.find((c) => c.id === "03-pirate-parrot")!;
      const cutRel = `stage-b/${ch.id}/cut-1`;
      const cutAbs = join(outDir, cutRel);
      mkdirSync(cutAbs, { recursive: true });

      // Opaque pose (alpha=255 everywhere) + BiRefNet grayscale foreground outline
      writeFileSync(
        join(cutAbs, "pose-1.png"),
        await makeSolidPng(128, 128, { r: 140, g: 120, b: 90, alpha: 255 }),
      );
      writeFileSync(
        join(cutAbs, "outline.png"),
        await makeRegionMaskPng(128, 128, { x0: 16, y0: 8, x1: 112, y1: 120 }),
      );
      const marks = createSealedMarksForCharacter({
        outDir,
        ch,
        imageRelPath: `${cutRel}/pose-1.png`,
        mode: "full",
        size: 128,
      });
      writeFileSync(join(cutAbs, "marks.json"), JSON.stringify(marks, null, 2));
      writeFileSync(
        join(cutAbs, "slice10-joints.json"),
        JSON.stringify(
          {
            model: "Qwen4-35B-A3B",
            seed: 3008,
            width: 128,
            height: 128,
            joints: {
              feet: [64, 110],
              neck: [64, 24],
              "left-shoulder": [24, 64],
              "right-shoulder": [104, 64],
              "tail-root": [64, 108],
            },
            rawJoints: {
              Body: [64, 110],
              Head: [64, 24],
              "Left wing": [24, 64],
              "Right wing": [104, 64],
              Tail: [64, 108],
            },
          },
          null,
          2,
        ),
      );

      const fpJobs = buildPartsExtractionJobs().filter(
        (j) =>
          j.jobId === `stage-b-${ch.id}-cut-1-find-parts-names` ||
          j.jobId === `stage-b-${ch.id}-cut-1-find-parts-points`,
      );
      expect(fpJobs).toHaveLength(2);

      // Run 1: submission 1 (find-parts-names) drops ack -> stops unclear pending
      const gpuTurnDir = join(outDir, "gpu-turn");
      const run1 = await runCardJobs(fpJobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(run1.stoppedByUnclearPending).toBe(fpJobs[0]!.jobId);
      expect(mock.getSubmitted()).toBe(1);

      // Run 2: recovers find-parts-names cleanly via same parser/writer AND completes find-parts-points
      const run2 = await runCardJobs(fpJobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(run2.reconciled).toEqual([fpJobs[0]!.jobId]);
      expect(run2.completed).toEqual([fpJobs[1]!.jobId]);
      expect(mock.getSubmitted()).toBe(2);

      // Both JSON files are valid JSON (NOT PNG bytes) and persist every mask PNG on disk
      const savedSchema = z.object({
        foregroundArea: z.number(),
        parts: z.array(
          z.object({
            name: z.string(),
            claimedMaskRelPath: z.string(),
            claimedMaskSha256: z.string(),
            exclusiveMaskRelPath: z.string(),
            exclusiveMaskSha256: z.string(),
          }),
        ),
        unclaimed: z.object({
          maskRelPath: z.string(),
          maskSha256: z.string(),
        }),
      });
      for (const fileName of [
        "find-parts-names.json",
        "find-parts-points.json",
      ]) {
        const saved = savedSchema.parse(
          JSON.parse(readFileSync(join(cutAbs, fileName), "utf8")),
        );
        expect(saved.foregroundArea).toBeGreaterThan(0);
        expect(saved.parts.map((p) => p.name)).toEqual([
          "head",
          "body",
          "left-wing",
          "right-wing",
          "tail",
        ]);
        for (const p of saved.parts) {
          expect(existsSync(join(outDir, p.claimedMaskRelPath))).toBe(true);
          expect(sha256File(join(outDir, p.claimedMaskRelPath))).toBe(
            p.claimedMaskSha256,
          );
          expect(existsSync(join(outDir, p.exclusiveMaskRelPath))).toBe(true);
          expect(sha256File(join(outDir, p.exclusiveMaskRelPath))).toBe(
            p.exclusiveMaskSha256,
          );
        }
        expect(existsSync(join(outDir, saved.unclaimed.maskRelPath))).toBe(
          true,
        );
        expect(sha256File(join(outDir, saved.unclaimed.maskRelPath))).toBe(
          saved.unclaimed.maskSha256,
        );
      }

      // Inspect captured graphs: find-parts-points has ZERO CLIPTextEncode nodes and 1 positive point per part
      const pointsGraph = mock.getSubmittedGraphs()[1]!;
      const clipNodes = Object.values(pointsGraph).filter(
        (n) => n.class_type === "CLIPTextEncode",
      );
      expect(clipNodes).toHaveLength(0);
      const detectNodes = Object.values(pointsGraph).filter(
        (n) => n.class_type === "SAM3_Detect",
      );
      expect(detectNodes).toHaveLength(5);
      for (const dn of detectNodes) {
        const coords = z
          .array(z.unknown())
          .parse(
            JSON.parse(readInputString(dn.inputs, "positive_coords", "[]")),
          );
        expect(coords).toHaveLength(1);
      }

      // Run 3: resume skips both cleanly
      const run3 = await runCardJobs(fpJobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(run3.skippedExisting).toEqual(fpJobs.map((j) => j.jobId));
      expect(mock.getSubmitted()).toBe(2);

      // Missing point in slice10-joints.json fails without ever submitting a text query (0b.1)
      writeFileSync(
        join(cutAbs, "slice10-joints.json"),
        JSON.stringify({ joints: { neck: [64, 24] } }),
      );
      const manifest = loadManifest(join(outDir, "manifest.json"));
      delete manifest.entries[fpJobs[1]!.jobId];
      saveManifest(join(outDir, "manifest.json"), manifest);
      const missingPtRes = await runCardJobs([fpJobs[1]!], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(missingPtRes.failed).toHaveLength(1);
      expect(missingPtRes.failed[0]?.reason).toContain(
        "Missing required joint",
      );
      expect(mock.getSubmitted()).toBe(2);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("resumes and recovers 768x768 work cleanly and remakes with archived backup when inputs change (Finding 5)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-768-resume-"));
    const mock = await createMockComfyServer({ dropAckOnSubmission: 1 });
    try {
      const ch = TWELVE_CHARACTERS[0]!;
      const finishedRel = `stage-a/${ch.id}/finished.png`;
      const finishedAbs = join(outDir, finishedRel);
      mkdirSync(dirname(finishedAbs), { recursive: true });
      writeFileSync(
        finishedAbs,
        await makeSolidPng(768, 768, { r: 50, g: 60, b: 70, alpha: 255 }),
      );

      const jobs = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).filter(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      );
      const gpuTurnDir = join(outDir, "gpu-turn");

      // Run 1: 768x768 outline drops ack
      const run1 = await runCardJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(run1.stoppedByUnclearPending).toBe(jobs[0]!.jobId);
      expect(mock.getSubmitted()).toBe(1);

      // Run 2: recovers 768x768 PNG (does NOT demand 1024x1024!) with unknown durationSeconds: null
      const run2 = await runCardJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(run2.reconciled).toEqual([jobs[0]!.jobId]);
      expect(run2.unknownDurationCount).toBe(1);
      expect(run2.knownDurationSeconds).toBe(0);
      expect(
        loadManifest(join(outDir, "manifest.json")).entries[jobs[0]!.jobId]
          ?.durationSeconds,
      ).toBeNull();
      expect(mock.getSubmitted()).toBe(1);
      const outPath = join(outDir, jobs[0]!.outputRelPath);
      const meta = await sharp(outPath).metadata();
      expect(meta.width).toBe(768);
      expect(meta.height).toBe(768);

      // Run 3: resume skips existing 768x768 job with NO false checksum mismatch
      const run3 = await runCardJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(run3.skippedExisting).toEqual([jobs[0]!.jobId]);
      expect(run3.stoppedByChecksumMismatch).toBeUndefined();
      expect(mock.getSubmitted()).toBe(1);

      // Run 4: change the input file -> archives old output beside it with reason and remakes
      writeFileSync(
        finishedAbs,
        await makeSolidPng(768, 768, { r: 200, g: 100, b: 50, alpha: 255 }),
      );
      const run4 = await runCardJobs(jobs, {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath: join(outDir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(run4.completed).toEqual([jobs[0]!.jobId]);
      expect(run4.remade).toHaveLength(1);
      expect(run4.remade[0]?.reason).toContain("input checksum changed");
      const archived = run4.remade[0]?.archivedPath;
      expect(archived).toBeDefined();
      expect(existsSync(join(outDir, archived!))).toBe(true);
      expect(
        existsSync(join(outDir, `stage-a/${ch.id}/outline.prev-1.reason.json`)),
      ).toBe(true);
      expect(mock.getSubmitted()).toBe(2);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("enforces Stage A safeguards: retry guards, accepted.json, first-three checksums, tampered stop, missing model, 3 failures, locks, and 0b.3 prompts", async () => {
    // Retry validation
    expect(() => buildStageAJobs({ retryIndex: -1 })).toThrow(
      /Invalid retryIndex/,
    );
    expect(() => buildStageAJobs({ retryIndex: 2 })).toThrow(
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

    // 0b.3 changed-picture preservation sentence
    const changed = buildChangedPicturesJobs(defaultFinishedMap()).filter(
      (j) => j.kind === "changed-color" || j.kind === "changed-pose",
    );
    expect(changed).toHaveLength(24);
    for (const j of changed) {
      expect(j.prompt).toContain(
        "Everything else stays exactly as it is, the same character, size, style, light and plain background.",
      );
    }

    const dir = mkdtempSync(join(tmpdir(), "parts-stage-a-guards-"));
    const gpuTurnDir = join(dir, "gpu-turn");
    const mockMissing = await createMockComfyServer({
      missingCheckpoint: true,
    });
    const mockFail3 = await createMockComfyServer({
      failOnSubmissions: new Set([1, 2, 3]),
    });
    const mockOk = await createMockComfyServer();

    try {
      // accepted.json (try 2) resolves authorized retry path strictly from (character, try) + manifest + disk checksums
      const acceptedDir = join(dir, "acc");
      const rabbit = TWELVE_CHARACTERS.find((c) => c.id === "04-rabbit-cook")!;
      seedAcceptedFinished(
        acceptedDir,
        [rabbit],
        await makeSolidPng(64, 64),
        2,
      );
      const stageB = buildStageBJobs(
        resolveAcceptedFinished(acceptedDir, [rabbit.id]),
        rabbit.id,
      );
      expect(
        stageB.find((j) => j.jobId === "stage-b-04-rabbit-cook-cut-1-pose")
          ?.inputRelPath,
      ).toBe("stage-a/04-rabbit-cook/finished-retry-1.png");

      // First three checksum mismatch
      const evDir = join(dir, "evidence");
      for (const ch of TWELVE_CHARACTERS) {
        if (!ch.existingFinished) continue;
        const p = join(evDir, ch.existingFinished.evidenceRelPath);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, Buffer.from(`bad-${ch.id}`));
      }
      expect(() =>
        copyFirstThreeFinishedPictures(join(dir, "first3"), evDir),
      ).toThrow(/Checksum mismatch/);

      // Missing model file stops with 0 submissions
      const jobs = buildStageAJobs().slice(0, 4);
      const depRes = await runCardJobs(jobs, {
        outputDir: join(dir, "dep"),
        comfyUrl: mockMissing.comfyUrl,
        cardStopPath: join(dir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(depRes.stoppedByMissingDependency?.missingFiles).toContain(
        "flux1-dev-fp8.safetensors",
      );
      expect(mockMissing.getSubmitted()).toBe(0);

      // 3 consecutive failures stop + resetConsecutiveFailures allows continuing
      const failDir = join(dir, "fail3");
      const failRes = await runCardJobs(jobs, {
        outputDir: failDir,
        comfyUrl: mockFail3.comfyUrl,
        cardStopPath: join(dir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(failRes.stoppedByConsecutiveFailures).toBe(true);
      expect(failRes.remainingJobIds).toEqual([jobs[3]!.jobId]);
      expect(mockFail3.getSubmitted()).toBe(3);

      const resetRes = await runCardJobs(jobs, {
        outputDir: failDir,
        comfyUrl: mockFail3.comfyUrl,
        cardStopPath: join(dir, "card-stop.txt"),
        gpuTurnDir,
        resetConsecutiveFailures: true,
      });
      expect(resetRes.skippedFailed).toHaveLength(3);
      expect(resetRes.completed).toEqual([jobs[3]!.jobId]);

      // Stage A tampered finished file stops with stoppedByChecksumMismatch without regenerating
      const tamperDir = join(dir, "tamper");
      await runCardJobs(jobs.slice(0, 1), {
        outputDir: tamperDir,
        comfyUrl: mockOk.comfyUrl,
        cardStopPath: join(dir, "card-stop.txt"),
        gpuTurnDir,
      });
      const expectedHash = createHash("sha256")
        .update(readFileSync(join(tamperDir, jobs[0]!.outputRelPath)))
        .digest("hex");
      writeFileSync(
        join(tamperDir, jobs[0]!.outputRelPath),
        Buffer.from("tampered"),
      );
      const tamperRes = await runCardJobs(jobs.slice(0, 2), {
        outputDir: tamperDir,
        comfyUrl: mockOk.comfyUrl,
        cardStopPath: join(dir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(tamperRes.stoppedByChecksumMismatch?.expected).toBe(expectedHash);
      expect(mockOk.getSubmitted()).toBe(1);

      // Stale output lock is taken over; live lock blocks
      const lockDir = join(dir, "lock");
      mkdirSync(lockDir, { recursive: true });
      const livePid = process.ppid > 1 ? process.ppid : process.pid + 1;
      if (livePid !== process.pid) {
        writeFileSync(
          join(lockDir, "runner.lock"),
          JSON.stringify({ pid: livePid, startedAt: new Date().toISOString() }),
        );
        const locked = await runCardJobs(jobs.slice(0, 1), {
          outputDir: lockDir,
          comfyUrl: mockOk.comfyUrl,
          cardStopPath: join(dir, "card-stop.txt"),
          gpuTurnDir,
        });
        expect(locked.stoppedByActiveLock?.pid).toBe(livePid);
      }
      writeFileSync(
        join(lockDir, "runner.lock"),
        JSON.stringify({ pid: 999999, startedAt: new Date().toISOString() }),
      );
      const staleTaken = await runCardJobs(jobs.slice(0, 1), {
        outputDir: lockDir,
        comfyUrl: mockOk.comfyUrl,
        cardStopPath: join(dir, "card-stop.txt"),
        gpuTurnDir,
      });
      expect(staleTaken.completed).toHaveLength(1);
    } finally {
      mockMissing.close();
      mockFail3.close();
      mockOk.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("runs all 12 characters through real CLI card commands (cutting, changed, check-marks, joints, parts) and rejects extra joints / request drift", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-all12-cli-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    const mock = await createMockComfyServer();
    const llama = await createMockLlamaServer();
    const llamaExtra = await createMockLlamaServer({ extraJointOnRequest: 1 });
    try {
      const N = 64;
      const solid = await makeSolidPng(N, N);
      seedAcceptedFinished(outDir, TWELVE_CHARACTERS, solid);

      const cliOpts = {
        comfyUrl: mock.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir: join(outDir, "gpu-turn"),
        editOutputSize: N,
        silent: true,
      };

      // 1. cutting-pictures (12 finished outlines + 24 cutting poses + 24 cutting outlines = 60)
      const cutOut = await runCli(["cutting-pictures", outDir], cliOpts);
      expect(cutOut.exitCode).toBe(0);
      expect(parseRunnerOutcome(cutOut.output).completed).toHaveLength(60);

      // 2. changed-pictures (24 changed + 24 outlines = 48)
      const chgOut = await runCli(["changed-pictures", outDir], cliOpts);
      expect(chgOut.exitCode).toBe(0);
      expect(parseRunnerOutcome(chgOut.output).completed).toHaveLength(48);

      // 3. Seal marks for all 12 finished + 24 cutting + 24 changed = 60 poses (unique orderIndex, non-future timestamp)
      const markIso = new Date().toISOString();
      let markOrder = 0;
      for (const ch of TWELVE_CHARACTERS) {
        writeFileSync(
          join(outDir, `stage-a/${ch.id}/marks.json`),
          JSON.stringify(
            createSealedMarksForCharacter({
              outDir,
              ch,
              imageRelPath: `stage-a/${ch.id}/finished.png`,
              mode: "joints-only",
              size: N,
              markedAt: markIso,
              orderIndex: markOrder++,
            }),
          ),
        );
        for (const cutIdx of [1, 2] as const) {
          writeFileSync(
            join(outDir, `stage-b/${ch.id}/cut-${cutIdx}/marks.json`),
            JSON.stringify(
              createSealedMarksForCharacter({
                outDir,
                ch,
                imageRelPath: `stage-b/${ch.id}/cut-${cutIdx}/pose-1.png`,
                mode: "full",
                size: N,
                markedAt: markIso,
                orderIndex: markOrder++,
              }),
            ),
          );
        }
        for (const redrawIdx of [1, 2] as const) {
          writeFileSync(
            join(outDir, `stage-b/${ch.id}/redraw-${redrawIdx}/marks.json`),
            JSON.stringify(
              createSealedMarksForCharacter({
                outDir,
                ch,
                imageRelPath: `stage-b/${ch.id}/redraw-${redrawIdx}/changed.png`,
                mode: "joints-only",
                size: N,
                markedAt: markIso,
                orderIndex: markOrder++,
              }),
            ),
          );
        }
      }

      // 4. check-marks validates all 60 marks files
      const marksOut = await runCli(["check-marks", outDir], cliOpts);
      expect(marksOut.exitCode).toBe(0);
      expect(z.array(z.unknown()).parse(marksOut.output)).toHaveLength(60);

      // 5. joints runs all 48 Slice 10 requests (24 cutting + 24 changed) via shared card controls
      const jointsOut = await runCli(["joints", outDir], cliOpts);
      expect(jointsOut.exitCode).toBe(0);
      expect(parseRunnerOutcome(jointsOut.output).completed).toHaveLength(48);
      expect(llama.getRequests()).toBe(48);

      // 6. parts runs all extraction + Slice 9 jobs across bird & four-legs characters
      const parts1 = await runCli(
        ["parts", outDir, "--character", "03-pirate-parrot"],
        cliOpts,
      );
      expect(parts1.exitCode).toBe(0);
      expect(parseRunnerOutcome(parts1.output).completed).toHaveLength(14);

      const parts2 = await runCli(
        ["parts", outDir, "--character", "06-tabby-cat"],
        cliOpts,
      );
      expect(parts2.exitCode).toBe(0);
      expect(parseRunnerOutcome(parts2.output).completed).toHaveLength(14);

      // Verify extra joint from llama-server is rejected as failed in card runner
      const extraJob = buildJointsJobs()[0]!;
      const extraDir = join(outDir, "extra-joint-test");
      const ch0 = TWELVE_CHARACTERS[0]!;
      const poseRel = `stage-b/${ch0.id}/cut-1/pose-1.png`;
      mkdirSync(dirname(join(extraDir, poseRel)), { recursive: true });
      writeFileSync(join(extraDir, poseRel), solid);
      writeFileSync(
        join(extraDir, `stage-b/${ch0.id}/cut-1/marks.json`),
        JSON.stringify(
          createSealedMarksForCharacter({
            outDir: extraDir,
            ch: ch0,
            imageRelPath: poseRel,
            mode: "full",
            size: N,
            markedAt: markIso,
          }),
        ),
      );
      const extraRes = await runCardJobs([extraJob], {
        outputDir: extraDir,
        comfyUrl: mock.comfyUrl,
        llamaUrl: llamaExtra.llamaUrl,
        cardStopPath,
        gpuTurnDir: join(outDir, "gpu-turn"),
      });
      expect(extraRes.failed).toHaveLength(1);
      expect(extraRes.failed[0]?.reason).toContain("Unexpected extra joints");
      expect(existsSync(join(extraDir, extraJob.outputRelPath))).toBe(false);
    } finally {
      mock.close();
      llama.close();
      llamaExtra.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("rejects invalid CLI options and non-positive maxMinutes before starting (Delivery A review item 1)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-cli-opts-"));
    try {
      const badInvocations: Array<{ args: string[]; match: RegExp }> = [
        {
          args: ["cutting-pictures", outDir, "--max-minutes", "abc"],
          match: /Invalid --max-minutes/,
        },
        {
          args: ["cutting-pictures", outDir, "--max-minutes", "0"],
          match: /Invalid --max-minutes/,
        },
        {
          args: ["cutting-pictures", outDir, "--max-minutes", "-3"],
          match: /Invalid --max-minutes/,
        },
        {
          args: ["cutting-pictures", outDir, "--max-minutes"],
          match: /requires a value/,
        },
        {
          args: ["cutting-pictures", outDir, "--bogus-flag"],
          match: /Unknown option/,
        },
        {
          args: ["cutting-pictures", outDir, "--no-gpu-turn"],
          match: /Unknown option/,
        },
        {
          args: ["check-marks", outDir, "--scope", "nonsense"],
          match: /Invalid --scope/,
        },
        {
          args: ["cutting-pictures", outDir, "--character", "99-nobody"],
          match: /Unknown --character/,
        },
      ];
      for (const tc of badInvocations) {
        const res = await runCli(tc.args, { silent: true });
        expect(res.exitCode).toBe(1);
        const errText = z.object({ error: z.string() }).parse(res.output).error;
        expect(errText).toMatch(tc.match);
      }

      // runCardJobs itself refuses NaN, 0, and negative maxMinutes
      await expect(
        runCardJobs([], { outputDir: outDir, maxMinutes: Number.NaN }),
      ).rejects.toThrow(/Invalid maxMinutes/);
      await expect(
        runCardJobs([], { outputDir: outDir, maxMinutes: 0 }),
      ).rejects.toThrow(/Invalid maxMinutes/);
      await expect(
        runCardJobs([], { outputDir: outDir, maxMinutes: -1 }),
      ).rejects.toThrow(/Invalid maxMinutes/);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("uses exit codes 0 (all done), 2 (time limit with jobs left), and 1 (failed/not-possible/skipped), and remakes failed & not-possible with --retry-failed (Delivery A review items 2 & 3)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-exit-retry-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    const gpuTurnDir = join(outDir, "gpu-turn");
    const ch = TWELVE_CHARACTERS[0]!;
    const mockFailOnce = await createMockComfyServer({
      failOnSubmissions: new Set([1]),
    });
    const mockOk = await createMockComfyServer();
    try {
      const solid = await makeSolidPng(64, 64);

      // 1. Missing input -> not-possible -> exit code 1 (using direct runCardJobs so accepted.json is separate)
      const cutJobs = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id);
      const npRes = await runCardJobs(cutJobs, {
        outputDir: outDir,
        comfyUrl: mockOk.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(npRes.notPossible.length).toBeGreaterThan(0);

      // Seed valid accepted.json + Stage A finished picture now
      seedAcceptedFinished(outDir, [ch], solid);

      // 2. Without --retry-failed, not-possible stays skipped & named -> exit code 1
      const skipNp = await runCli(
        ["cutting-pictures", outDir, "--character", ch.id],
        { comfyUrl: mockOk.comfyUrl, cardStopPath, gpuTurnDir, silent: true },
      );
      expect(skipNp.exitCode).toBe(1);
      expect(
        z
          .object({ skippedNotPossible: z.array(z.string()) })
          .parse(skipNp.output).skippedNotPossible.length,
      ).toBeGreaterThan(0);

      // 3. With --retry-failed, first job fails on mockFailOnce -> exit code 1, old not-possible kept in superseded
      const failRun = await runCli(
        ["cutting-pictures", outDir, "--character", ch.id, "--retry-failed"],
        {
          comfyUrl: mockFailOnce.comfyUrl,
          cardStopPath,
          gpuTurnDir,
          editOutputSize: 64,
          silent: true,
        },
      );
      expect(failRun.exitCode).toBe(1);
      const failOut = parseRunnerOutcome(failRun.output);
      expect(failOut.failed).toHaveLength(1);
      expect(failOut.remade.length).toBeGreaterThan(0);

      // 4. Without --retry-failed, failed job stays skipped and named -> exit code 1
      const skipFail = await runCli(
        ["cutting-pictures", outDir, "--character", ch.id],
        {
          comfyUrl: mockOk.comfyUrl,
          cardStopPath,
          gpuTurnDir,
          editOutputSize: 64,
          silent: true,
        },
      );
      expect(skipFail.exitCode).toBe(1);
      expect(
        z.object({ skippedFailed: z.array(z.string()) }).parse(skipFail.output)
          .skippedFailed,
      ).toEqual([`stage-b-${ch.id}-finished-outline`]);

      // 5. With --retry-failed against mockOk -> remakes failed job, archives old record in superseded -> exit code 0
      const retryOk = await runCli(
        ["cutting-pictures", outDir, "--character", ch.id, "--retry-failed"],
        {
          comfyUrl: mockOk.comfyUrl,
          cardStopPath,
          gpuTurnDir,
          editOutputSize: 64,
          silent: true,
        },
      );
      expect(retryOk.exitCode).toBe(0);
      const manifest = loadManifest(join(outDir, "manifest.json"));
      expect(
        manifest.superseded?.some(
          (s) =>
            s.jobId === `stage-b-${ch.id}-finished-outline` &&
            s.reason.includes('previous status "failed"'),
        ),
      ).toBe(true);

      // 6. Time-limit stop ONLY with jobs remaining -> exit code 2
      const timeDir = join(outDir, "time-limit");
      const ch2 = TWELVE_CHARACTERS[1]!;
      seedAcceptedFinished(timeDir, [ch2], solid);
      let clockMs = 1_000_000;
      const mockTick = await createMockComfyServer({
        onUpload: () => {
          clockMs += 901_000;
        },
      });
      try {
        const timeStop = await runCli(
          ["cutting-pictures", timeDir, "--character", ch2.id],
          {
            comfyUrl: mockTick.comfyUrl,
            cardStopPath,
            gpuTurnDir,
            nowMs: () => clockMs,
            silent: true,
          },
        );
        expect(timeStop.exitCode).toBe(2);
      } finally {
        mockTick.close();
      }
    } finally {
      mockFailOnce.close();
      mockOk.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("cleans up gpu-turn on failed owner.txt write and removes only our locks on SIGINT/SIGTERM (Delivery A review item 5)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-turn-cleanup-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const foreignTurnDir = join(outDir, "foreign-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    try {
      // 1. Failed owner.txt write removes newly created gpu-turn folder
      let createdSeen = false;
      expect(() =>
        acquireGpuTurn(
          gpuTurnDir,
          15,
          "2026-12-28T23:00:00Z",
          () => {
            throw new Error("disk full writing owner.txt");
          },
          () => {
            createdSeen = true;
          },
        ),
      ).toThrow(/disk full/);
      expect(createdSeen).toBe(true);
      expect(existsSync(gpuTurnDir)).toBe(false);

      // 2. SIGINT and SIGTERM remove our own gpuTurnDir AND runner.lock
      const ch = TWELVE_CHARACTERS[0]!;
      const fin = join(outDir, `stage-a/${ch.id}/finished.png`);
      mkdirSync(dirname(fin), { recursive: true });
      writeFileSync(fin, await makeSolidPng(64, 64));
      const job = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).find(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      )!;

      for (const sig of ["SIGINT", "SIGTERM"] as const) {
        let releaseServer: (() => void) | undefined;
        let onHoldReached: (() => void) | undefined;
        const holdReached = new Promise<void>((r) => {
          onHoldReached = r;
        });
        const pauseServer = createServer((req, res) => {
          if ((req.url ?? "").startsWith("/object_info/")) {
            onHoldReached?.();
            releaseServer = () => {
              res.writeHead(500);
              res.end();
            };
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify([]));
        });
        await new Promise<void>((r) => pauseServer.listen(0, "127.0.0.1", r));
        const pauseAddr = pauseServer.address();
        if (!pauseAddr || typeof pauseAddr === "string") {
          throw new Error("Bad addr");
        }
        const runOutDir = join(outDir, `sig-${sig}`);
        mkdirSync(dirname(join(runOutDir, `stage-a/${ch.id}/finished.png`)), {
          recursive: true,
        });
        writeFileSync(
          join(runOutDir, `stage-a/${ch.id}/finished.png`),
          await makeSolidPng(64, 64),
        );
        const runTurnDir = join(outDir, `turn-${sig}`);
        let recordedExitCode: number | undefined;
        const runPromise = runCardJobs([job], {
          outputDir: runOutDir,
          comfyUrl: `http://127.0.0.1:${pauseAddr.port}`,
          cardStopPath,
          gpuTurnDir: runTurnDir,
          onSignalExit: (code) => {
            recordedExitCode = code;
            releaseServer?.();
          },
        });
        await holdReached;
        expect(existsSync(runTurnDir)).toBe(true);
        expect(existsSync(join(runOutDir, "runner.lock"))).toBe(true);

        process.emit(sig);
        expect(recordedExitCode).toBe(sig === "SIGINT" ? 130 : 143);
        expect(existsSync(runTurnDir)).toBe(false);
        expect(existsSync(join(runOutDir, "runner.lock"))).toBe(false);

        await runPromise.catch(() => undefined);
        pauseServer.close();
      }

      // 3. Foreign gpuTurnDir is NOT deleted when we fail to acquire it
      mkdirSync(foreignTurnDir);
      writeFileSync(join(foreignTurnDir, "owner.txt"), "foreign-owner");
      const foreignRes = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: "http://127.0.0.1:1",
        cardStopPath,
        gpuTurnDir: foreignTurnDir,
      });
      expect(foreignRes.stoppedByGpuTurnBusy?.owner).toBe("foreign-owner");
      expect(existsSync(foreignTurnDir)).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("settles pending work before inputs, preserves changed-input recoveries aside, and never lets --retry-failed touch pending (C1 point 1)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1-pending-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const ch = TWELVE_CHARACTERS[0]!;
    const mock = await createMockComfyServer({ dropAckOnSubmission: 1 });
    const llama = await createMockLlamaServer({ dropAckOnRequest: 1 });
    try {
      const finRel = `stage-a/${ch.id}/finished.png`;
      const finAbs = join(outDir, finRel);
      mkdirSync(dirname(finAbs), { recursive: true });
      writeFileSync(
        finAbs,
        await makeSolidPng(64, 64, { r: 10, g: 20, b: 30, alpha: 255 }),
      );
      const job = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).find(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      )!;

      // 1. Drop ack -> pending recorded
      const run1 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(run1.stoppedByUnclearPending).toBe(job.jobId);
      expect(mock.getSubmitted()).toBe(1);

      // 2. Temporarily REMOVE input & resume -> pending settled FIRST (NOT replaced by not-possible!),
      //    recovered output kept aside in superseded, NOT counted, stops with stoppedByPendingInputChanged.
      rmSync(finAbs);
      const run2 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
        retryFailed: true,
      });
      expect(run2.stoppedByPendingInputChanged?.jobId).toBe(job.jobId);
      expect(run2.notPossible).toHaveLength(0);
      expect(run2.reconciled).toHaveLength(0);
      expect(run2.completed).toHaveLength(0);
      expect(existsSync(join(outDir, job.outputRelPath))).toBe(false);
      expect(mock.getSubmitted()).toBe(1);
      const mAfterMissing = loadManifest(join(outDir, "manifest.json"));
      expect(mAfterMissing.superseded?.some((s) => s.jobId === job.jobId)).toBe(
        true,
      );

      // 3. Change input while pending -> recovered output kept aside, NOT accepted as reconciled
      const outDir2 = join(outDir, "changed-input");
      const mock2 = await createMockComfyServer({ dropAckOnSubmission: 1 });
      try {
        const fin2Abs = join(outDir2, finRel);
        mkdirSync(dirname(fin2Abs), { recursive: true });
        writeFileSync(
          fin2Abs,
          await makeSolidPng(64, 64, { r: 10, g: 20, b: 30, alpha: 255 }),
        );
        const r1 = await runCardJobs([job], {
          outputDir: outDir2,
          comfyUrl: mock2.comfyUrl,
          cardStopPath,
          gpuTurnDir,
        });
        expect(r1.stoppedByUnclearPending).toBe(job.jobId);
        writeFileSync(
          fin2Abs,
          await makeSolidPng(64, 64, { r: 220, g: 180, b: 40, alpha: 255 }),
        );
        const r2 = await runCardJobs([job], {
          outputDir: outDir2,
          comfyUrl: mock2.comfyUrl,
          cardStopPath,
          gpuTurnDir,
        });
        expect(r2.stoppedByPendingInputChanged?.jobId).toBe(job.jobId);
        expect(r2.stoppedByPendingInputChanged?.reason).toContain(
          "input checksum changed",
        );
        expect(r2.reconciled).toHaveLength(0);
        expect(existsSync(join(outDir2, job.outputRelPath))).toBe(false);
        expect(mock2.getSubmitted()).toBe(1);
      } finally {
        mock2.close();
      }

      // 4. --retry-failed NEVER touches a pending llama job (even if input is missing!)
      const llamaDir = join(outDir, "llama-pending");
      const cutPoseRel = `stage-b/${ch.id}/cut-1/pose-1.png`;
      mkdirSync(dirname(join(llamaDir, cutPoseRel)), { recursive: true });
      writeFileSync(join(llamaDir, cutPoseRel), await makeSolidPng(64, 64));
      writeFileSync(
        join(llamaDir, `stage-b/${ch.id}/cut-1/marks.json`),
        JSON.stringify(
          createSealedMarksForCharacter({
            outDir: llamaDir,
            ch,
            imageRelPath: cutPoseRel,
            mode: "full",
            size: 64,
          }),
        ),
      );
      const jJob = buildJointsJobs().find(
        (j) => j.jobId === `stage-b-${ch.id}-cut-1-joints`,
      )!;
      const lr1 = await runCardJobs([jJob], {
        outputDir: llamaDir,
        comfyUrl: mock.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(lr1.stoppedByUnclearPending).toBe(jJob.jobId);
      expect(llama.getRequests()).toBe(1);

      rmSync(join(llamaDir, cutPoseRel));
      const lr2 = await runCardJobs([jJob], {
        outputDir: llamaDir,
        comfyUrl: mock.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
        retryFailed: true,
      });
      expect(lr2.stoppedByUnclearPending).toBe(jJob.jobId);
      expect(lr2.notPossible).toHaveLength(0);
      expect(
        loadManifest(join(llamaDir, "manifest.json")).entries[jJob.jobId]
          ?.status,
      ).toBe("pending");
      expect(llama.getRequests()).toBe(1);
    } finally {
      mock.close();
      llama.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("verifies gpu-turn ownership token before dispatch and leaves a foreign replacement lock untouched (C1 point 2)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1-lock-token-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const ch = TWELVE_CHARACTERS[0]!;
    let hijacked = false;
    const mock = await createMockComfyServer({
      onQueue: () => {
        // Simulate another worker replacing our lock mid-run during /queue check
        if (!hijacked && existsSync(join(gpuTurnDir, "owner.txt"))) {
          hijacked = true;
          writeFileSync(
            join(gpuTurnDir, "owner.txt"),
            "other-worker pid=99999 token=foreign-token\n",
          );
        }
      },
    });
    try {
      seedAcceptedFinished(outDir, [ch], await makeSolidPng(64, 64));
      const res = await runCli(
        ["cutting-pictures", outDir, "--character", ch.id],
        {
          comfyUrl: mock.comfyUrl,
          cardStopPath,
          gpuTurnDir,
          editOutputSize: 64,
          silent: true,
        },
      );
      expect(res.exitCode).toBe(1);
      expect(mock.getSubmitted()).toBe(0);
      expect(
        parseRunnerOutcome(res.output).stoppedByGpuTurnBusy?.owner,
      ).toContain("foreign-token");
      // Foreign lock folder and owner.txt MUST remain completely untouched
      expect(existsSync(join(gpuTurnDir, "owner.txt"))).toBe(true);
      expect(readFileSync(join(gpuTurnDir, "owner.txt"), "utf8")).toContain(
        "foreign-token",
      );
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("requires accepted.json with { try, sha256 } matching disk and manifest with no default or path override (C1 point 3)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1-accepted-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const ch = TWELVE_CHARACTERS.find((c) => c.id === "04-rabbit-cook")!;
    const mock = await createMockComfyServer();
    try {
      const solid = await makeSolidPng(64, 64);

      // 1. Missing accepted.json -> refuses with exit 1, 0 submissions
      const missingRes = await runCli(
        ["cutting-pictures", outDir, "--character", ch.id],
        { comfyUrl: mock.comfyUrl, cardStopPath, gpuTurnDir, silent: true },
      );
      expect(missingRes.exitCode).toBe(1);
      expect(mock.getSubmitted()).toBe(0);

      // 2. Path-string or extra path property in accepted.json -> refused
      seedAcceptedFinished(outDir, [ch], solid);
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify({ [ch.id]: "stage-b/01-fox-wizard/cut-1/pose-1.png" }),
      );
      expect(
        (
          await runCli(["cutting-pictures", outDir, "--character", ch.id], {
            comfyUrl: mock.comfyUrl,
            cardStopPath,
            gpuTurnDir,
            silent: true,
          })
        ).exitCode,
      ).toBe(1);

      // 3. Checksum mismatch against disk -> refused
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify({ [ch.id]: { try: 1, sha256: "a".repeat(64) } }),
      );
      expect(
        (
          await runCli(["cutting-pictures", outDir, "--character", ch.id], {
            comfyUrl: mock.comfyUrl,
            cardStopPath,
            gpuTurnDir,
            silent: true,
          })
        ).exitCode,
      ).toBe(1);

      // 4. Checksum mismatch against manifest -> refused
      const goodSha = sha256File(join(outDir, `stage-a/${ch.id}/finished.png`));
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify({ [ch.id]: { try: 1, sha256: goodSha } }),
      );
      const man = loadManifest(join(outDir, "manifest.json"));
      man.entries[`stage-a-${ch.id}`]!.sha256 = "b".repeat(64);
      saveManifest(join(outDir, "manifest.json"), man);
      expect(
        (
          await runCli(["cutting-pictures", outDir, "--character", ch.id], {
            comfyUrl: mock.comfyUrl,
            cardStopPath,
            gpuTurnDir,
            silent: true,
          })
        ).exitCode,
      ).toBe(1);
      expect(mock.getSubmitted()).toBe(0);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("saves raw llama reply to disk before writing final output so a write error settles with zero second request (C1 point 4)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1-raw-reply-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const ch = TWELVE_CHARACTERS[0]!;
    const comfy = await createMockComfyServer();
    const llama = await createMockLlamaServer();
    try {
      const poseRel = `stage-b/${ch.id}/cut-1/pose-1.png`;
      mkdirSync(dirname(join(outDir, poseRel)), { recursive: true });
      writeFileSync(join(outDir, poseRel), await makeSolidPng(64, 64));
      writeFileSync(
        join(outDir, `stage-b/${ch.id}/cut-1/marks.json`),
        JSON.stringify(
          createSealedMarksForCharacter({
            outDir,
            ch,
            imageRelPath: poseRel,
            mode: "full",
            size: 64,
          }),
        ),
      );
      const job = buildJointsJobs().find(
        (j) => j.jobId === `stage-b-${ch.id}-cut-1-joints`,
      )!;

      // Run 1: llama replies OK, raw reply saved, then final file write throws
      let fakeNow = 10_000;
      const run1 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: comfy.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
        nowMs: () => {
          fakeNow += 500;
          return fakeNow;
        },
        writeLlamaFile: () => {
          throw new Error("simulated disk full on final write");
        },
      });
      expect(run1.stoppedByUnclearPending).toBe(job.jobId);
      expect(run1.failed).toHaveLength(0);
      expect(llama.getRequests()).toBe(1);
      const manAfter1 = loadManifest(join(outDir, "manifest.json"));
      expect(manAfter1.entries[job.jobId]?.status).toBe("pending");
      expect(manAfter1.entries[job.jobId]?.pendingRawPath).toBeDefined();
      expect(
        existsSync(join(outDir, manAfter1.entries[job.jobId]!.pendingRawPath!)),
      ).toBe(true);

      // Run 2: settles directly from saved raw reply file with ZERO second HTTP request
      const run2 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: comfy.comfyUrl,
        llamaUrl: llama.llamaUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(run2.reconciled).toEqual([job.jobId]);
      expect(llama.getRequests()).toBe(1);
      expect(existsSync(join(outDir, job.outputRelPath))).toBe(true);
      expect(
        existsSync(join(outDir, manAfter1.entries[job.jobId]!.pendingRawPath!)),
      ).toBe(false);
      expect(run2.knownDurationSeconds).toBeGreaterThan(0);
      expect(run2.unknownDurationCount).toBe(0);
    } finally {
      comfy.close();
      llama.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("keeps a mismatched recovered job in kept-aside status across input restore, --retry-failed, and normal restart with 1 request total (C1 follow-up 1)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1f-kept-aside-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const ch = TWELVE_CHARACTERS[0]!;
    const mock = await createMockComfyServer({ dropAckOnSubmission: 1 });
    try {
      const finRel = `stage-a/${ch.id}/finished.png`;
      const finAbs = join(outDir, finRel);
      const originalBytes = await makeSolidPng(64, 64, {
        r: 15,
        g: 25,
        b: 35,
        alpha: 255,
      });
      mkdirSync(dirname(finAbs), { recursive: true });
      writeFileSync(finAbs, originalBytes);
      const job = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).find(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      )!;

      // 1. Lost acknowledgement -> pending recorded (1 request)
      const r1 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(r1.stoppedByUnclearPending).toBe(job.jobId);
      expect(mock.getSubmitted()).toBe(1);

      // 2. Move input away -> resume settles from history, archives aside, keeps job record as "kept-aside"
      rmSync(finAbs);
      const r2 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(r2.stoppedByPendingInputChanged?.jobId).toBe(job.jobId);
      expect(runnerResultExitCode(r2)).toBe(1);
      expect(mock.getSubmitted()).toBe(1);
      const keptEntry = loadManifest(join(outDir, "manifest.json")).entries[
        job.jobId
      ];
      expect(keptEntry?.status).toBe("kept-aside");
      expect(keptEntry?.promptId).toBeTruthy();
      expect(keptEntry?.pendingPrefix).toBeTruthy();
      expect(keptEntry?.requestHash).toBeTruthy();
      expect(keptEntry?.inputChecksums?.[finRel]).toBe(
        sha256Buffer(originalBytes),
      );
      expect(keptEntry?.archivedPath).toBeTruthy();

      // 3. Put input back, run with --retry-failed -> still kept-aside, still 1 request total
      writeFileSync(finAbs, originalBytes);
      const r3 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
        retryFailed: true,
      });
      expect(r3.stoppedByKeptAside?.jobId).toBe(job.jobId);
      expect(runnerResultExitCode(r3)).toBe(1);
      expect(mock.getSubmitted()).toBe(1);

      // 4. Start again normally -> still kept-aside, still 1 request total
      const r4 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(r4.stoppedByKeptAside?.jobId).toBe(job.jobId);
      expect(runnerResultExitCode(r4)).toBe(1);
      expect(mock.getSubmitted()).toBe(1);

      // 5. Only a person deleting the record frees the job
      const man = loadManifest(join(outDir, "manifest.json"));
      delete man.entries[job.jobId];
      saveManifest(join(outDir, "manifest.json"), man);
      const r5 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(r5.completed).toEqual([job.jobId]);
      expect(mock.getSubmitted()).toBe(2);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("refuses --gpu-turn-dir on the CLI while allowing tests to pass gpuTurnDir in code (C1 follow-up 2)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1f-no-turn-flag-"));
    try {
      const res = await runCli(
        ["cutting-pictures", outDir, "--gpu-turn-dir", join(outDir, "turn")],
        { silent: true },
      );
      expect(res.exitCode).toBe(1);
      const errText = z.object({ error: z.string() }).parse(res.output).error;
      expect(errText).toMatch(/Unknown option "--gpu-turn-dir"/);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("records pendingRawPath before sending, ignores stray destPath files during pending recovery, and replaces destPath from ComfyUI history (C1 follow-up 3)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1f-dest-shortcut-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const ch = TWELVE_CHARACTERS[0]!;
    const mock = await createMockComfyServer({ dropAckOnSubmission: 1 });
    try {
      const finRel = `stage-a/${ch.id}/finished.png`;
      mkdirSync(dirname(join(outDir, finRel)), { recursive: true });
      writeFileSync(join(outDir, finRel), await makeSolidPng(64, 64));
      const job = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).find(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      )!;
      const destAbs = join(outDir, job.outputRelPath);

      // 1. Run 1 drops ack -> pendingRawPath is ALREADY written in manifest before any reply arrived
      const r1 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(r1.stoppedByUnclearPending).toBe(job.jobId);
      const pendingBeforeRecovery = loadManifest(join(outDir, "manifest.json"))
        .entries[job.jobId];
      expect(pendingBeforeRecovery?.pendingRawPath).toBe(
        `${job.outputRelPath}.pending-raw`,
      );
      expect(pendingBeforeRecovery?.pendingRawSha256).toBeUndefined();

      // 2. Plant a valid-sized stray PNG (bright red) directly at destPath AND a forged unverified pendingRawPath
      const strayPng = await makeSolidPng(64, 64, {
        r: 250,
        g: 10,
        b: 10,
        alpha: 255,
      });
      const straySha = sha256Buffer(strayPng);
      mkdirSync(dirname(destAbs), { recursive: true });
      writeFileSync(destAbs, strayPng);
      const forgedRawDir = join(outDir, pendingBeforeRecovery!.pendingRawPath!);
      mkdirSync(forgedRawDir, { recursive: true });
      writeFileSync(join(forgedRawDir, "pic-0.png"), strayPng);
      writeFileSync(
        join(forgedRawDir, "meta.json"),
        JSON.stringify({
          promptId: "forged-id",
          clientId: "forged",
          files: [
            {
              filename: "forged.png",
              format: "png",
              file: "pic-0.png",
              sha256: straySha,
              width: 64,
              height: 64,
            },
          ],
        }),
      );

      // 3. Resume: must NOT trust stray destPath or unverified raw dir -> settles from ComfyUI history and replaces destPath!
      const r2 = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
      });
      expect(r2.reconciled).toEqual([job.jobId]);
      expect(mock.getSubmitted()).toBe(1);
      expect(sha256File(destAbs)).not.toBe(straySha);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("reads approved input once, stops before upload on checksum mismatch, and uploads the exact approved bytes (C1 follow-up 4)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1f-upload-hash-"));
    const gpuTurnDir = join(outDir, "gpu-turn");
    const cardStopPath = join(outDir, "card-stop.txt");
    const ch = TWELVE_CHARACTERS[0]!;
    const mock = await createMockComfyServer();
    try {
      const approvedPng = await makeSolidPng(64, 64, {
        r: 42,
        g: 84,
        b: 126,
        alpha: 255,
      });
      const approvedSha = sha256Buffer(approvedPng);
      seedAcceptedFinished(outDir, [ch], approvedPng);
      const finRel = `stage-a/${ch.id}/finished.png`;
      const job = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).find(
        (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
      )!;

      // 1. Tamper file on disk while passing approved checksum -> stops with stoppedByChecksumMismatch and 0 uploads
      const tamperedPng = await makeSolidPng(64, 64, {
        r: 200,
        g: 20,
        b: 20,
        alpha: 255,
      });
      writeFileSync(join(outDir, finRel), tamperedPng);
      const mismatchRes = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
        expectedInputChecksums: { [finRel]: approvedSha },
      });
      expect(mismatchRes.stoppedByChecksumMismatch?.path).toBe(finRel);
      expect(mismatchRes.stoppedByChecksumMismatch?.expected).toBe(approvedSha);
      expect(mismatchRes.stoppedByChecksumMismatch?.actual).toBe(
        sha256Buffer(tamperedPng),
      );
      expect(runnerResultExitCode(mismatchRes)).toBe(1);
      expect(mock.getUploadCount()).toBe(0);
      expect(mock.getSubmitted()).toBe(0);

      // 2. uploadToComfy itself refuses mismatched bytes before issuing any HTTP request
      await expect(
        uploadToComfy({
          comfyUrl: mock.comfyUrl,
          upload: {
            filename: "bad.png",
            sourceRelPath: finRel,
            bytes: new Uint8Array(tamperedPng),
            expectedSha256: approvedSha,
            format: "png",
          },
          fetchFn: fetch,
          timeoutMs: 5000,
        }),
      ).rejects.toBeInstanceOf(InputChecksumMismatchError);
      expect(mock.getUploadCount()).toBe(0);

      // 3. Restore approved bytes -> CLI uploads the exact verified bytes
      writeFileSync(join(outDir, finRel), approvedPng);
      const okRes = await runCardJobs([job], {
        outputDir: outDir,
        comfyUrl: mock.comfyUrl,
        cardStopPath,
        gpuTurnDir,
        expectedInputChecksums: { [finRel]: approvedSha },
      });
      expect(okRes.completed).toEqual([job.jobId]);
      expect(mock.getUploadCount()).toBe(1);
      const uploadedBytes = [...mock.getUploadedPayloads().values()][0];
      expect(uploadedBytes).toBeDefined();
      expect(sha256Buffer(uploadedBytes!)).toBe(approvedSha);
    } finally {
      mock.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("acquires the output lock before reading manifest.json in copyFirstThreeFinishedPictures (C1 follow-up 5)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-c1f-copy-lock-"));
    try {
      const livePid = process.ppid > 1 ? process.ppid : process.pid + 1;
      if (livePid !== process.pid) {
        writeFileSync(
          join(outDir, "runner.lock"),
          JSON.stringify({ pid: livePid, startedAt: new Date().toISOString() }),
        );
        // Deliberately write invalid JSON to manifest.json: lock acquisition must fail BEFORE reading it
        writeFileSync(join(outDir, "manifest.json"), "{invalid json");
        expect(() => copyFirstThreeFinishedPictures(outDir)).toThrow(
          /locked by active process/,
        );
        const cliRes = await runCli(["copy-first-three", outDir], {
          silent: true,
        });
        expect(cliRes.exitCode).toBe(1);
        expect(
          z.object({ error: z.string() }).parse(cliRes.output).error,
        ).toMatch(/locked by active process/);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("retries missed read-only ComfyUI answers up to 3 times, stops after 4, honors stop file during waits, and never double-paints on missed /prompt answer", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-read-retry-"));
    const ch = TWELVE_CHARACTERS[0]!;
    const finRel = `stage-a/${ch.id}/finished.png`;
    const job = buildCuttingPicturesJobs(defaultFinishedMap(), ch.id).find(
      (j) => j.jobId === `stage-b-${ch.id}-finished-outline`,
    )!;
    const png = await makeSolidPng(64, 64);

    // 1. One missed /queue answer goes on and finishes the job
    {
      const dir = join(outDir, "one-miss");
      mkdirSync(dirname(join(dir, finRel)), { recursive: true });
      writeFileSync(join(dir, finRel), png);
      const mock = await createMockComfyServer({ failQueueCount: 1 });
      try {
        const res = await runCardJobs([job], {
          outputDir: dir,
          comfyUrl: mock.comfyUrl,
          cardStopPath: join(dir, "card-stop.txt"),
          gpuTurnDir: join(dir, "gpu-turn"),
          readOnlyRetryDelaysMs: [1, 1, 1],
          sleepFn: () => Promise.resolve(),
        });
        expect(res.completed).toEqual([job.jobId]);
        expect(res.stoppedByHostUnavailable).toBe(false);
        expect(mock.getQueueCalls()).toBe(2);
        expect(mock.getSubmitted()).toBe(1);
      } finally {
        mock.close();
      }
    }

    // 2. Four missed /queue answers stop with stoppedByHostUnavailable (0 paints)
    {
      const dir = join(outDir, "four-misses");
      mkdirSync(dirname(join(dir, finRel)), { recursive: true });
      writeFileSync(join(dir, finRel), png);
      const mock = await createMockComfyServer({ failQueueCount: 4 });
      try {
        const res = await runCardJobs([job], {
          outputDir: dir,
          comfyUrl: mock.comfyUrl,
          cardStopPath: join(dir, "card-stop.txt"),
          gpuTurnDir: join(dir, "gpu-turn"),
          readOnlyRetryDelaysMs: [1, 1, 1],
          sleepFn: () => Promise.resolve(),
        });
        expect(res.stoppedByHostUnavailable).toBe(true);
        expect(res.completed).toHaveLength(0);
        expect(mock.getQueueCalls()).toBe(4);
        expect(mock.getSubmitted()).toBe(0);
      } finally {
        mock.close();
      }
    }

    // 3. Missed answer to the paint (/prompt) request itself leads to EXACTLY ONE paint (recovered from /history even after 1 missed /history)
    {
      const dir = join(outDir, "missed-paint");
      mkdirSync(dirname(join(dir, finRel)), { recursive: true });
      writeFileSync(join(dir, finRel), png);
      const mock = await createMockComfyServer({
        dropAckOnSubmission: 1,
        failHistoryCount: 1,
      });
      try {
        const r1 = await runCardJobs([job], {
          outputDir: dir,
          comfyUrl: mock.comfyUrl,
          cardStopPath: join(dir, "card-stop.txt"),
          gpuTurnDir: join(dir, "gpu-turn"),
          readOnlyRetryDelaysMs: [1, 1, 1],
          sleepFn: () => Promise.resolve(),
        });
        expect(r1.stoppedByUnclearPending).toBe(job.jobId);
        expect(mock.getSubmitted()).toBe(1);

        const r2 = await runCardJobs([job], {
          outputDir: dir,
          comfyUrl: mock.comfyUrl,
          cardStopPath: join(dir, "card-stop.txt"),
          gpuTurnDir: join(dir, "gpu-turn"),
          readOnlyRetryDelaysMs: [1, 1, 1],
          sleepFn: () => Promise.resolve(),
        });
        expect(r2.reconciled).toEqual([job.jobId]);
        expect(mock.getHistoryCalls()).toBe(2);
        expect(mock.getSubmitted()).toBe(1);
      } finally {
        mock.close();
      }
    }

    // 4. Stop file created during retry wait stops cleanly right after wait (only 1 /queue attempt, 0 paints)
    {
      const dir = join(outDir, "stop-during-wait");
      const stopPath = join(dir, "card-stop.txt");
      mkdirSync(dirname(join(dir, finRel)), { recursive: true });
      writeFileSync(join(dir, finRel), png);
      const mock = await createMockComfyServer({ failQueueCount: 4 });
      try {
        const res = await runCardJobs([job], {
          outputDir: dir,
          comfyUrl: mock.comfyUrl,
          cardStopPath: stopPath,
          gpuTurnDir: join(dir, "gpu-turn"),
          readOnlyRetryDelaysMs: [1, 1, 1],
          sleepFn: () => {
            writeFileSync(stopPath, "stop");
            return Promise.resolve();
          },
        });
        expect(res.stoppedByCardStop).toBe(true);
        expect(mock.getQueueCalls()).toBe(1);
        expect(mock.getSubmitted()).toBe(0);
      } finally {
        mock.close();
      }
    }

    rmSync(outDir, { recursive: true, force: true });
  }, 30_000);
});
