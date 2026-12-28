import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { readMotion } from "@slotbench/motion";
import { buildRig } from "@slotbench/motion/build";
import {
  createImageHost,
  ImageHostError,
  type ImageHost,
  type ImageHostGraph,
  type ImageHostPicture,
} from "@slotbench/image-host";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import * as PicturesApi from "./index.js";
import {
  assemblePartMasks,
  buildFindPartsJob,
  buildHalfPackedPartsPixels,
  buildHalfSheetPixels,
  buildMakeFramesBurstJob,
  buildMakeFramesTurnJob,
  buildPaintInJob,
  buildRedrawNeutralJob,
  buildRedrawNeutralPrompt,
  composePaintIn,
  cutPartsWithEffects,
  defaultBurstFps,
  encodeDeliveryVariants,
  encodeModelPngOnBackdrop,
  encodePackedPartsDeliveryVariants,
  encodeSheetDeliveryVariants,
  extractBrightnessAlpha,
  FIND_PARTS_JOB,
  findParts,
  MAKE_FRAMES_JOB,
  makeFramesBurst,
  makeFramesTurn,
  MAX_BURST_FRAMES,
  packCutParts,
  packCoinFramesIntoSheet,
  packFrameSheet,
  PAINT_IN_JOB,
  paintIn,
  parseFindPartsResult,
  parseMakeFramesBurstResult,
  parsePaintInResult,
  parseRedrawNeutralResult,
  pickBurstFrameIndices,
  REDRAW_NEUTRAL_JOB,
  redrawNeutral,
  runPicturesCli,
  TRIAL_BACKDROP_RGB,
  type PixelPicture,
} from "./index.js";

const PROMPT_ID = "d83b2e11-396c-45c0-b919-a448e999aab9";

async function makePng(
  width: number,
  height: number,
  fill: readonly [number, number, number, number],
): Promise<{ png: Uint8Array; rgba: Uint8Array }> {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = fill[0];
    rgba[i * 4 + 1] = fill[1];
    rgba[i * 4 + 2] = fill[2];
    rgba[i * 4 + 3] = fill[3];
  }
  const png = new Uint8Array(
    await sharp(rgba, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer(),
  );
  return { png, rgba };
}

function createGetterBurstPictures(
  width: number,
  height: number,
  cancelOnRead: number,
  controller: AbortController,
  reason: Error,
): {
  readonly pictures: readonly ImageHostPicture[];
  readonly getReads: () => number;
} {
  const buf = new Uint8Array(width * height * 4);
  const startX = Math.floor(width / 4);
  const endX = Math.floor((width * 3) / 4);
  const startY = Math.floor(height / 4);
  const endY = Math.floor((height * 3) / 4);
  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      const off = (y * width + x) * 4;
      buf[off] = 200;
      buf[off + 1] = 120;
      buf[off + 2] = 40;
      buf[off + 3] = 255;
    }
  }
  let reads = 0;
  const pictures: readonly ImageHostPicture[] = Array.from(
    { length: 25 },
    (_, i) => ({
      bytes: new Uint8Array(),
      get rgba(): Uint8Array {
        reads++;
        if (reads === cancelOnRead) {
          setTimeout(() => controller.abort(reason), 0);
        }
        return buf;
      },
      format: "png" as const,
      size: { width, height },
      filename: `r${String(i)}.png`,
    }),
  );
  return { pictures, getReads: () => reads };
}

interface DoubleOptions {
  missingFiles?: ReadonlySet<string>;
  failStatus?: boolean;
  outputSize?: { width: number; height: number };
  hangMemoryOnCall?: number;
  historyDelayMs?: number;
  interruptDelayMs?: number;
  onHistory?: () => void;
  burstFrames?: readonly Uint8Array[];
  partsByPrompt?: ReadonlyMap<string, Uint8Array>;
  partsByPositiveCoords?: ReadonlyMap<string, Uint8Array>;
}

async function startComfyDouble(options: DoubleOptions = {}) {
  const files = new Map<string, string[]>([
    [
      "checkpoints",
      ["flux1-dev-fp8.safetensors", "sam3.1_multiplex_fp16.safetensors"],
    ],
    [
      "diffusion_models",
      [
        "flux1-dev-kontext_fp8_scaled.safetensors",
        "wan2.1_t2v_1.3B_fp16.safetensors",
      ],
    ],
    ["text_encoders", ["umt5_xxl_fp8_e4m3fn_scaled.safetensors"]],
    ["vae", ["wan_2.1_vae.safetensors"]],
    [
      "rmbg",
      [
        "BiRefNet/BiRefNet-general.safetensors",
        "BiRefNet/birefnet.py",
        "BiRefNet/BiRefNet_config.py",
        "BiRefNet/config.json",
      ],
    ],
  ]);
  if (options.missingFiles) {
    for (const [folder, list] of files) {
      files.set(
        folder,
        list.filter((f) => !options.missingFiles!.has(f)),
      );
    }
  }

  let submittedGraph: ImageHostGraph | null = null;
  let submittedClientId = "";
  let uploadCount = 0;
  let promptCount = 0;
  let outputFiles: { filename: string; bytes: Uint8Array }[] = [];
  let memoryCallCount = 0;
  const openMemorySockets = new Set<ServerResponse>();

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/system_stats") {
        memoryCallCount++;
        if (options.hangMemoryOnCall === memoryCallCount) {
          openMemorySockets.add(res);
          res.on("close", () => openMemorySockets.delete(res));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            devices: [
              {
                name: "RTX 4070",
                vram_total: 12_884_901_888,
                vram_free: 10_000_000_000,
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname.startsWith("/object_info/")) {
        const node = url.pathname.slice("/object_info/".length);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            [node]: {
              input: {
                required: {
                  ckpt_name: [
                    [
                      "flux1-dev-fp8.safetensors",
                      "sam3.1_multiplex_fp16.safetensors",
                    ],
                  ],
                  unet_name: [
                    [
                      "flux1-dev-kontext_fp8_scaled.safetensors",
                      "wan2.1_t2v_1.3B_fp16.safetensors",
                    ],
                  ],
                  clip_name: [["umt5_xxl_fp8_e4m3fn_scaled.safetensors"]],
                  vae_name: [["wan_2.1_vae.safetensors"]],
                  model: [["BiRefNet-general"]],
                  image: [["example.png"]],
                },
              },
            },
          }),
        );
        return;
      }
      if (url.pathname.startsWith("/models/")) {
        const folder = url.pathname.slice("/models/".length);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(files.get(folder) ?? []));
        return;
      }
      if (url.pathname === "/upload/image" && req.method === "POST") {
        uploadCount++;
        const chunks: Uint8Array[] = [];
        for await (const chunk of req) {
          if (chunk instanceof Uint8Array) chunks.push(chunk);
        }
        const bodyText = Buffer.concat(chunks).toString("latin1");
        const match = /filename="([^"]+)"/.exec(bodyText);
        const uploadedName = match?.[1] ?? "uploaded.png";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            name: uploadedName,
            subfolder: "",
            type: "input",
          }),
        );
        return;
      }
      if (url.pathname === "/prompt" && req.method === "POST") {
        promptCount++;
        const body = z
          .object({
            client_id: z.string(),
            prompt: z.record(
              z.string(),
              z.object({
                class_type: z.string(),
                inputs: z.record(z.string(), z.unknown()),
              }),
            ),
          })
          .parse(await json(req));
        submittedGraph = body.prompt;
        submittedClientId = body.client_id;
        const saveEntry = Object.entries(body.prompt).find(
          ([, node]) => node.class_type === "SaveImage",
        );
        const rawPrefix = saveEntry?.[1].inputs.filename_prefix;
        const prefix = typeof rawPrefix === "string" ? rawPrefix : "out";
        let count = 1;
        if (
          Object.values(body.prompt).some((n) => n.class_type === "ImageBatch")
        ) {
          const batchNodes = Object.values(body.prompt).filter(
            (n) => n.class_type === "ImageBatch",
          ).length;
          count = batchNodes + 1;
        }
        const latentVideo = Object.values(body.prompt).find(
          (n) => n.class_type === "EmptyHunyuanLatentVideo",
        );
        if (latentVideo && typeof latentVideo.inputs.length === "number") {
          count = latentVideo.inputs.length;
        }

        const outW = options.outputSize?.width ?? 16;
        const outH = options.outputSize?.height ?? 16;
        outputFiles = [];
        const samNodes = Object.values(body.prompt).filter(
          (n) => n.class_type === "SAM3_Detect",
        );
        if (
          (options.partsByPrompt || options.partsByPositiveCoords) &&
          samNodes.length > 0
        ) {
          for (let i = 0; i < samNodes.length; i++) {
            const node = samNodes[i]!;
            const cond = node.inputs.conditioning;
            const promptText =
              Array.isArray(cond) && typeof cond[0] === "string"
                ? body.prompt[cond[0]]?.inputs.text
                : undefined;
            const posCoords =
              typeof node.inputs.positive_coords === "string"
                ? node.inputs.positive_coords
                : undefined;
            const matched =
              (posCoords !== undefined
                ? options.partsByPositiveCoords?.get(posCoords)
                : undefined) ??
              (typeof promptText === "string"
                ? options.partsByPrompt?.get(promptText)
                : undefined);
            if (matched) {
              outputFiles.push({
                filename: `${prefix}_0000${String(i + 1)}_.png`,
                bytes: matched,
              });
            } else {
              const { png } = await makePng(outW, outH, [0, 0, 0, 255]);
              outputFiles.push({
                filename: `${prefix}_0000${String(i + 1)}_.png`,
                bytes: png,
              });
            }
          }
        } else if (
          options.burstFrames &&
          options.burstFrames.length === count
        ) {
          for (let i = 0; i < count; i++) {
            outputFiles.push({
              filename: `${prefix}_0000${String(i + 1)}_.png`,
              bytes: options.burstFrames[i]!,
            });
          }
        } else {
          for (let i = 0; i < count; i++) {
            const { png } = await makePng(outW, outH, [200, 120, 40, 255]);
            outputFiles.push({
              filename: `${prefix}_0000${String(i + 1)}_.png`,
              bytes: png,
            });
          }
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: PROMPT_ID, number: 1 }));
        return;
      }
      if (url.pathname === `/history/${PROMPT_ID}`) {
        if (options.historyDelayMs) {
          await new Promise((r) => setTimeout(r, options.historyDelayMs));
        }
        options.onHistory?.();
        const saveEntry = submittedGraph
          ? Object.entries(submittedGraph).find(
              ([, n]) => n.class_type === "SaveImage",
            )
          : undefined;
        const outNodeId = saveEntry?.[0] ?? "8";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            [PROMPT_ID]: {
              prompt: [
                1,
                PROMPT_ID,
                submittedGraph,
                { client_id: submittedClientId },
                [outNodeId],
              ],
              status: {
                completed: true,
                status_str: options.failStatus ? "error" : "success",
              },
              outputs: {
                [outNodeId]: {
                  images: outputFiles.map((f) => ({
                    type: "output",
                    subfolder: "",
                    filename: f.filename,
                  })),
                },
              },
            },
          }),
        );
        return;
      }
      if (url.pathname === "/interrupt" && req.method === "POST") {
        if (options.interruptDelayMs) {
          await new Promise((r) => setTimeout(r, options.interruptDelayMs));
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (url.pathname === "/view") {
        const filename = url.searchParams.get("filename");
        const found = outputFiles.find((f) => f.filename === filename);
        if (!found) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(found.bytes);
        return;
      }
      res.writeHead(404);
      res.end();
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    getSubmittedGraph: () => submittedGraph,
    getUploadCount: () => uploadCount,
    getPromptCount: () => promptCount,
    close: () => {
      for (const s of openMemorySockets) {
        s.destroy();
      }
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe("pure job builders and parsers", () => {
  it("buildRedrawNeutralJob lays transparent pixels on TRIAL_BACKDROP_RGB", async () => {
    const { rgba } = await makePng(16, 16, [10, 20, 30, 0]);
    const picture: PixelPicture = { width: 16, height: 16, data: rgba };
    const job = await buildRedrawNeutralJob({
      picture,
      moveParts: ["left arm", "right arm", "tail"],
      seeds: [101, 202],
    });
    const uploaded = await sharp(job.uploads[0]!.bytes)
      .ensureAlpha()
      .raw()
      .toBuffer();
    expect([uploaded[0], uploaded[1], uploaded[2], uploaded[3]]).toEqual([
      TRIAL_BACKDROP_RGB.r,
      TRIAL_BACKDROP_RGB.g,
      TRIAL_BACKDROP_RGB.b,
      255,
    ]);
    const directBackdrop = await sharp(await encodeModelPngOnBackdrop(picture))
      .ensureAlpha()
      .raw()
      .toBuffer();
    expect(directBackdrop).toEqual(uploaded);
  });

  it("buildRedrawNeutralJob configures two distinct seeds", async () => {
    const { rgba } = await makePng(16, 16, [10, 20, 30, 255]);
    const job = await buildRedrawNeutralJob({
      picture: { width: 16, height: 16, data: rgba },
      moveParts: ["left arm"],
      seeds: [101, 202],
    });
    expect(job.prefix).toBe("animatica_redraw");
    expect(job.output.minPictures).toBe(2);
    expect(job.output.maxPictures).toBe(2);
    const graph = job.buildGraph("test_run");
    expect(graph["6"]?.inputs.seed).toBe(101);
    expect(graph["16"]?.inputs.seed).toBe(202);
  });

  it("parseRedrawNeutralResult pairs both candidates with their seeds", async () => {
    const { png } = await makePng(16, 16, [10, 20, 30, 255]);
    const parsed = parseRedrawNeutralResult(
      {
        promptId: PROMPT_ID,
        clientId: "c1",
        pictures: [
          {
            bytes: png,
            rgba: new Uint8Array(16 * 16 * 4),
            format: "png",
            size: { width: 16, height: 16 },
            filename: "a.png",
          },
          {
            bytes: png,
            rgba: new Uint8Array(16 * 16 * 4),
            format: "png",
            size: { width: 16, height: 16 },
            filename: "b.png",
          },
        ],
      },
      { seeds: [101, 202] },
    );
    expect(parsed.job).toEqual(REDRAW_NEUTRAL_JOB);
    expect(parsed.candidates.map((c) => c.seed)).toEqual([101, 202]);
  });

  it("buildFindPartsJob serializes SAM3_Detect point coordinates", async () => {
    const { rgba } = await makePng(32, 32, [0, 0, 0, 255]);
    const job = await buildFindPartsJob({
      picture: { width: 32, height: 32, data: rgba },
      parts: [
        {
          name: "left-arm",
          positivePoints: [{ x: 6, y: 14 }],
          negativePoints: [{ x: 24, y: 14 }],
        },
        { name: "right-arm", positivePoints: [{ x: 24, y: 14 }] },
      ],
    });
    const graph = job.buildGraph("parts_run");
    expect(graph["11"]?.class_type).toBe("SAM3_Detect");
    expect(graph["11"]?.inputs.positive_coords).toBe('[{"x":6,"y":14}]');
    expect(graph["11"]?.inputs.negative_coords).toBe('[{"x":24,"y":14}]');
    expect(graph["21"]?.inputs.positive_coords).toBe('[{"x":24,"y":14}]');
  });

  it("assemblePartMasks measures 181,743 foreground and 85,118 unclaimed pixels on recorded fox masks", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const loadMask = async (name: string) => {
      const { data, info } = await sharp(join(fixturesDir, name))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const out = new Uint8Array(info.width * info.height);
      for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels]!;
      return { width: info.width, height: info.height, data: out };
    };
    const toRgba = (mask: Uint8Array) => {
      const rgba = new Uint8Array(mask.length * 4);
      for (let i = 0; i < mask.length; i++) {
        rgba[i * 4] = mask[i]!;
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    };
    const foxFg = await loadMask("fox-fg-alpha.webp");
    const foxNames = [
      "head",
      "torso",
      "left-arm",
      "right-arm",
      "left-leg",
      "right-leg",
      "tail",
      "object",
    ];
    const foxMasks = await Promise.all(
      foxNames.map(async (name) => ({
        name,
        rgba: toRgba((await loadMask(`fox-sam-${name}.webp`)).data),
      })),
    );
    const foxResult = assemblePartMasks(
      foxMasks,
      { width: foxFg.width, height: foxFg.height },
      foxFg.data,
    );
    expect(foxResult.foregroundArea).toBe(181_743);
    expect(foxResult.unclaimed.area).toBe(85_118);
  });

  it("assemblePartMasks detects recorded fox boot duplicates as unclear", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const loadMask = async (name: string) => {
      const { data, info } = await sharp(join(fixturesDir, name))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const out = new Uint8Array(info.width * info.height);
      for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels]!;
      return { width: info.width, height: info.height, data: out };
    };
    const toRgba = (mask: Uint8Array) => {
      const rgba = new Uint8Array(mask.length * 4);
      for (let i = 0; i < mask.length; i++) {
        rgba[i * 4] = mask[i]!;
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    };
    const foxFg = await loadMask("fox-fg-alpha.webp");
    const foxNames = [
      "head",
      "torso",
      "left-arm",
      "right-arm",
      "left-leg",
      "right-leg",
      "tail",
      "object",
    ];
    const foxMasks = await Promise.all(
      foxNames.map(async (name) => ({
        name,
        rgba: toRgba((await loadMask(`fox-sam-${name}.webp`)).data),
      })),
    );
    const foxResult = assemblePartMasks(
      foxMasks,
      { width: foxFg.width, height: foxFg.height },
      foxFg.data,
    );
    const leftLeg = foxResult.parts.find((p) => p.name === "left-leg")!;
    const rightLeg = foxResult.parts.find((p) => p.name === "right-leg")!;
    expect(leftLeg.claimedArea).toBe(4059);
    expect(rightLeg.claimedArea).toBe(4060);
    expect(leftLeg.state).toBe("unclear");
    expect(rightLeg.state).toBe("unclear");

    const bootPair = foxResult.overlaps.find(
      (o) => o.parts[0] === "left-leg" && o.parts[1] === "right-leg",
    )!;
    expect(bootPair.sharedArea).toBe(4057);
    expect(bootPair.duplicate).toBe(true);
  });

  it("assemblePartMasks marks recorded robot limbs unclear", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const loadMask = async (name: string) => {
      const { data, info } = await sharp(join(fixturesDir, name))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const out = new Uint8Array(info.width * info.height);
      for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels]!;
      return { width: info.width, height: info.height, data: out };
    };
    const toRgba = (mask: Uint8Array) => {
      const rgba = new Uint8Array(mask.length * 4);
      for (let i = 0; i < mask.length; i++) {
        rgba[i * 4] = mask[i]!;
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    };
    const robotFg = await loadMask("robot-fg-alpha.webp");
    const robotNames = [
      "head",
      "torso",
      "left-arm",
      "right-arm",
      "left-leg",
      "right-leg",
    ];
    const robotMasks = await Promise.all(
      robotNames.map(async (name) => ({
        name,
        rgba: toRgba((await loadMask(`robot-sam-${name}.webp`)).data),
      })),
    );
    const robotResult = assemblePartMasks(
      robotMasks,
      { width: robotFg.width, height: robotFg.height },
      robotFg.data,
    );
    for (const limb of ["left-arm", "right-arm", "left-leg", "right-leg"]) {
      expect(robotResult.parts.find((p) => p.name === limb)?.state).toBe(
        "unclear",
      );
    }
  });

  it("assemblePartMasks marks disjoint equal-size masks as found", () => {
    const size = { width: 4, height: 2 };
    const fg = new Uint8Array(8).fill(255);
    const makeSmall = (idx: readonly number[]) => {
      const rgba = new Uint8Array(8 * 4);
      for (const i of idx) {
        rgba[i * 4] = 255;
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    };
    const disjoint = assemblePartMasks(
      [
        { name: "left-arm", rgba: makeSmall([0, 1]) },
        { name: "right-arm", rgba: makeSmall([6, 7]) },
      ],
      size,
      fg,
    );
    expect(disjoint.duplicatePairs).toEqual([]);
    expect(disjoint.parts.map((p) => p.state)).toEqual(["found", "found"]);
  });

  it("parseFindPartsResult returns find-parts job metadata", () => {
    const size = { width: 4, height: 2 };
    const fg = new Uint8Array(8).fill(255);
    const makeSmall = (idx: readonly number[]) => {
      const rgba = new Uint8Array(8 * 4);
      for (const i of idx) {
        rgba[i * 4] = 255;
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    };
    const parsed = parseFindPartsResult(
      {
        promptId: PROMPT_ID,
        clientId: "c1",
        pictures: [
          {
            bytes: new Uint8Array(),
            rgba: makeSmall([0, 1]),
            format: "png",
            size,
            filename: "1.png",
          },
          {
            bytes: new Uint8Array(),
            rgba: makeSmall([6, 7]),
            format: "png",
            size,
            filename: "2.png",
          },
        ],
      },
      {
        parts: [{ name: "left-arm" }, { name: "right-arm" }],
        picture: {
          width: size.width,
          height: size.height,
          data: new Uint8Array(8 * 4),
        },
        foregroundMask: { width: size.width, height: size.height, data: fg },
      },
    );
    expect(parsed.job).toEqual(FIND_PARTS_JOB);
  });

  it("paint-in refuses picture sides that are not multiples of 16", async () => {
    const rgba18 = new Uint8Array(18 * 18 * 4).fill(255);
    await expect(
      buildPaintInJob({
        picture: { width: 18, height: 18, data: rgba18 },
        mask: {
          width: 18,
          height: 18,
          data: new Uint8Array(18 * 18).fill(255),
        },
        prompt: "fill",
      }),
    ).rejects.toThrow();
  });

  it("paint-in refuses an empty mask", async () => {
    const rgba16 = new Uint8Array(16 * 16 * 4).fill(255);
    await expect(
      buildPaintInJob({
        picture: { width: 16, height: 16, data: rgba16 },
        mask: { width: 16, height: 16, data: new Uint8Array(16 * 16) },
        prompt: "fill",
      }),
    ).rejects.toThrow();
  });

  it("paint-in accepts guidance 0 and 100", async () => {
    const rgba16 = new Uint8Array(16 * 16 * 4).fill(255);
    const mask16 = {
      width: 16,
      height: 16,
      data: new Uint8Array(16 * 16).fill(255),
    };
    for (const validGuidance of [0, 100]) {
      const job = await buildPaintInJob({
        picture: { width: 16, height: 16, data: rgba16 },
        mask: mask16,
        prompt: "fill",
        guidance: validGuidance,
      });
      const graph = job.buildGraph("paint_g");
      expect(graph["3"]?.inputs.guidance).toBe(validGuidance);
    }
  });

  it("paint-in refuses guidance outside 0..100", async () => {
    const rgba16 = new Uint8Array(16 * 16 * 4).fill(255);
    const mask16 = {
      width: 16,
      height: 16,
      data: new Uint8Array(16 * 16).fill(255),
    };
    for (const badGuidance of [-1, 101]) {
      await expect(
        buildPaintInJob({
          picture: { width: 16, height: 16, data: rgba16 },
          mask: mask16,
          prompt: "fill",
          guidance: badGuidance,
        }),
      ).rejects.toThrow();
    }
  });

  it("redraw-neutral refuses equal seeds", async () => {
    const rgba16 = new Uint8Array(16 * 16 * 4).fill(255);
    await expect(
      buildRedrawNeutralJob({
        picture: { width: 16, height: 16, data: rgba16 },
        moveParts: ["arm"],
        seeds: [441101, 441101],
      }),
    ).rejects.toThrow();
  });

  it("parseFindPartsResult rejects an opaque picture without a foreground mask", () => {
    const opaquePic: PixelPicture = {
      width: 4,
      height: 2,
      data: new Uint8Array(8 * 4).fill(255),
    };
    const partRgba = new Uint8Array(8 * 4).fill(255);
    expect(() =>
      parseFindPartsResult(
        {
          promptId: PROMPT_ID,
          clientId: "c1",
          pictures: [
            {
              bytes: new Uint8Array(),
              rgba: partRgba,
              format: "png",
              size: { width: 4, height: 2 },
              filename: "1.png",
            },
          ],
        },
        { parts: [{ name: "head" }], picture: opaquePic },
      ),
    ).toThrow();
  });

  it("parseFindPartsResult derives foreground area from alpha on transparent input", () => {
    const partRgba = new Uint8Array(8 * 4).fill(255);
    const transData = new Uint8Array(8 * 4).fill(255);
    transData[7 * 4 + 3] = 0;
    const transRes = parseFindPartsResult(
      {
        promptId: PROMPT_ID,
        clientId: "c1",
        pictures: [
          {
            bytes: new Uint8Array(),
            rgba: partRgba,
            format: "png",
            size: { width: 4, height: 2 },
            filename: "1.png",
          },
        ],
      },
      {
        parts: [{ name: "head" }],
        picture: { width: 4, height: 2, data: transData },
      },
    );
    expect(transRes.foregroundArea).toBe(7);
  });

  it("composePaintIn preserves every byte outside the mask, including soft edges and transparent pixels", () => {
    const size = { width: 4, height: 2 };
    // Pixel 0: transparent with non-zero RGB (outside mask)
    // Pixel 1: soft alpha edge (outside mask)
    // Pixel 2: opaque (outside mask)
    // Pixel 3: opaque (inside mask 255)
    // Pixel 4: soft alpha edge (inside mask 128)
    // Pixels 5-7: transparent/opaque outside mask
    const sourceRgba = new Uint8Array([
      11, 22, 33, 0, 44, 55, 66, 120, 77, 88, 99, 255, 10, 20, 30, 255, 100,
      100, 100, 180, 1, 2, 3, 0, 4, 5, 6, 64, 7, 8, 9, 255,
    ]);
    const mask = new Uint8Array([0, 0, 0, 255, 128, 0, 0, 0]);
    const modelOutputRgba = new Uint8Array(8 * 4).fill(250);

    const { rgba, maskedPixels } = composePaintIn(
      sourceRgba,
      mask,
      modelOutputRgba,
      size,
    );
    expect(maskedPixels).toBe(2);

    for (let i = 0; i < 8; i++) {
      const off = i * 4;
      if (mask[i] === 0) {
        expect(rgba[off]).toBe(sourceRgba[off]);
        expect(rgba[off + 1]).toBe(sourceRgba[off + 1]);
        expect(rgba[off + 2]).toBe(sourceRgba[off + 2]);
        expect(rgba[off + 3]).toBe(sourceRgba[off + 3]);
      } else {
        const m = mask[i]! / 255;
        expect(rgba[off + 3]).toBe(
          Math.round(sourceRgba[off + 3]! * (1 - m) + 255 * m),
        );
      }
    }
    expect(rgba[3 * 4]).toBe(250);
  });

  it("buildPaintInJob uploads source and mask PNGs", async () => {
    const job = await buildPaintInJob({
      picture: {
        width: 16,
        height: 16,
        data: new Uint8Array(16 * 16 * 4).fill(255),
      },
      mask: { width: 16, height: 16, data: new Uint8Array(16 * 16).fill(255) },
      prompt: "fill seam",
    });
    expect(job.uploads.length).toBe(2);
  });

  it("parsePaintInResult returns paint-in job metadata", async () => {
    const size = { width: 4, height: 2 };
    const { png } = await makePng(16, 16, [0, 0, 0, 255]);
    const picture: PixelPicture = {
      width: 4,
      height: 2,
      data: new Uint8Array(8 * 4).fill(100),
    };
    const maskPic = { width: 4, height: 2, data: new Uint8Array(8).fill(255) };
    const parsed = parsePaintInResult(
      {
        promptId: PROMPT_ID,
        clientId: "c1",
        pictures: [
          {
            bytes: png,
            rgba: new Uint8Array(8 * 4).fill(250),
            format: "png",
            size,
            filename: "p.png",
          },
        ],
      },
      { picture, mask: maskPic },
    );
    expect(parsed.job).toEqual(PAINT_IN_JOB);
  });

  it("composePaintIn makes a transparent hole opaque inside the mask", () => {
    const holeSource = new Uint8Array([0, 0, 0, 0]);
    const holeMask = new Uint8Array([255]);
    const holeModel = new Uint8Array([200, 100, 50, 255]);
    const holeComposed = composePaintIn(holeSource, holeMask, holeModel, {
      width: 1,
      height: 1,
    });
    expect(Array.from(holeComposed.rgba)).toEqual([200, 100, 50, 255]);
  });

  it("composePaintIn mixes half-covered mask edges without dark halo", () => {
    const holeSource = new Uint8Array([0, 0, 0, 0]);
    const edgeMask = new Uint8Array([128]);
    const holeModel = new Uint8Array([200, 100, 50, 255]);
    const edgeComposed = composePaintIn(holeSource, edgeMask, holeModel, {
      width: 1,
      height: 1,
    });
    expect(edgeComposed.rgba[0]).toBe(200);
    expect(edgeComposed.rgba[1]).toBe(100);
    expect(edgeComposed.rgba[2]).toBe(50);
    expect(edgeComposed.rgba[3]).toBe(128);
  });

  it("composePaintIn preserves every byte outside the mask on the recorded fox fill", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const srcRaw = await sharp(join(fixturesDir, "fox-seam-source.webp"))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const maskRaw = await sharp(join(fixturesDir, "fox-seam-mask.webp"))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const fillRaw = await sharp(join(fixturesDir, "fox-seam-fill.webp"))
      .ensureAlpha()
      .raw()
      .toBuffer();

    const mask1ch = new Uint8Array(srcRaw.info.width * srcRaw.info.height);
    for (let i = 0; i < mask1ch.length; i++) {
      mask1ch[i] = maskRaw.data[i * maskRaw.info.channels]!;
    }
    const foxComposed = composePaintIn(
      new Uint8Array(srcRaw.data),
      mask1ch,
      new Uint8Array(fillRaw),
      { width: srcRaw.info.width, height: srcRaw.info.height },
    );
    for (let i = 0; i < mask1ch.length; i++) {
      if (mask1ch[i] === 0) {
        const off = i * 4;
        expect(foxComposed.rgba[off]).toBe(srcRaw.data[off]);
        expect(foxComposed.rgba[off + 1]).toBe(srcRaw.data[off + 1]);
        expect(foxComposed.rgba[off + 2]).toBe(srcRaw.data[off + 2]);
        expect(foxComposed.rgba[off + 3]).toBe(srcRaw.data[off + 3]);
      }
    }
  });

  it("packCoinFramesIntoSheet refuses an empty cutout", async () => {
    await expect(
      packCoinFramesIntoSheet(
        { width: 32, height: 32, data: new Uint8Array(32 * 32 * 4) },
        PROMPT_ID,
        "c1",
        { count: 12, side: 64 },
      ),
    ).rejects.toThrow();
  });

  it("packCoinFramesIntoSheet refuses a cutout smaller than 16x16", async () => {
    const tiny = new Uint8Array(32 * 32 * 4);
    for (let y = 10; y < 20; y++) {
      for (let x = 10; x < 20; x++) {
        tiny[(y * 32 + x) * 4 + 3] = 255;
      }
    }
    await expect(
      packCoinFramesIntoSheet(
        { width: 32, height: 32, data: tiny },
        PROMPT_ID,
        "c1",
        { count: 12, side: 64 },
      ),
    ).rejects.toThrow();
  });

  const loadCoinFixture = async (): Promise<PixelPicture> => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const coinRaw = await sharp(join(fixturesDir, "coin-96.webp"))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return {
      width: coinRaw.info.width,
      height: coinRaw.info.height,
      data: new Uint8Array(coinRaw.data),
    };
  };

  const extractSheetCell = (
    sheet: {
      width: number;
      rgba: Uint8Array;
      columns: number;
      cellSize: { width: number; height: number };
    },
    idx: number,
  ) => {
    const cw = sheet.cellSize.width;
    const ch = sheet.cellSize.height;
    const ox = (idx % sheet.columns) * cw;
    const oy = Math.floor(idx / sheet.columns) * ch;
    const cell = new Uint8Array(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      const srcOff = ((oy + y) * sheet.width + ox) * 4;
      cell.set(sheet.rgba.subarray(srcOff, srcOff + cw * 4), y * cw * 4);
    }
    return { cw, ch, cell };
  };

  const frameDiff = (a: Uint8Array, b: Uint8Array): number => {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
    return sum;
  };

  it("packCoinFramesIntoSheet caps default fps at 120 when count exceeds 60", async () => {
    const coinPic = await loadCoinFixture();
    expect(() =>
      buildMakeFramesTurnJob({
        prompt: "coin",
        size: { width: 32, height: 32 },
        count: 64,
      }),
    ).not.toThrow();
    const sheet = await packCoinFramesIntoSheet(coinPic, PROMPT_ID, "c1", {
      count: 64,
      side: 32,
    });
    expect(sheet.fps).toBe(120);
  });

  it("packCoinFramesIntoSheet keeps unbroken horizontal runs on coin-96.webp", async () => {
    const coinPic = await loadCoinFixture();
    for (const count of [12, 16, 24]) {
      const sheet = await packCoinFramesIntoSheet(coinPic, PROMPT_ID, "c1", {
        count,
        side: 64,
      });
      const cells = Array.from({ length: count }, (_, i) =>
        extractSheetCell(sheet, i),
      );
      for (const { cw, ch, cell } of cells) {
        for (let y = 0; y < ch; y++) {
          let runs = 0;
          let inRun = false;
          for (let x = 0; x < cw; x++) {
            const on = cell[(y * cw + x) * 4 + 3]! >= 128;
            if (on && !inRun) {
              runs++;
              inRun = true;
            } else if (!on) {
              inRun = false;
            }
          }
          expect(runs).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("packCoinFramesIntoSheet keeps at least 85% fill width on frame 0 of coin-96.webp", async () => {
    const coinPic = await loadCoinFixture();
    const sheet = await packCoinFramesIntoSheet(coinPic, PROMPT_ID, "c1", {
      count: 12,
      side: 64,
    });
    const cw = sheet.cellSize.width;
    const ch = sheet.cellSize.height;
    let minX = cw;
    let maxX = -1;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        if (sheet.rgba[(y * sheet.width + x) * 4 + 3]! >= 128) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    expect(maxX - minX + 1).toBeGreaterThanOrEqual(Math.floor(64 * 0.85));
  });

  it("packCoinFramesIntoSheet mirrors the back face of an asymmetric red/blue disc", async () => {
    const disc = new Uint8Array(64 * 64 * 4);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const dx = x - 31.5;
        const dy = y - 31.5;
        if (dx * dx + dy * dy <= 28 * 28) {
          const off = (y * 64 + x) * 4;
          disc[off] = x < 32 ? 255 : 0;
          disc[off + 2] = x < 32 ? 0 : 255;
          disc[off + 3] = 255;
        }
      }
    }
    const discSheet = await packCoinFramesIntoSheet(
      { width: 64, height: 64, data: disc },
      PROMPT_ID,
      "c1",
      { count: 12, side: 32 },
    );
    const f0 = extractSheetCell(discSheet, 0);
    const fMid = extractSheetCell(discSheet, 6);
    const midY = Math.floor(f0.ch / 2);
    const leftX = Math.floor(f0.cw * 0.3);
    const rightX = Math.floor(f0.cw * 0.7);
    expect(f0.cell[(midY * f0.cw + leftX) * 4]!).toBeGreaterThan(
      f0.cell[(midY * f0.cw + leftX) * 4 + 2]!,
    );
    expect(fMid.cell[(midY * fMid.cw + rightX) * 4]!).toBeGreaterThan(
      fMid.cell[(midY * fMid.cw + rightX) * 4 + 2]!,
    );
  });

  it("buildMakeFramesBurstJob refuses a frameSize whose aspect ratio differs from size", () => {
    expect(() =>
      buildMakeFramesBurstJob({
        prompt: "fire",
        size: { width: 32, height: 32 },
        frameSize: { width: 32, height: 16 },
        count: 4,
      }),
    ).toThrow();
  });

  it("buildMakeFramesBurstJob refuses brightnessFloor outside 0..254", () => {
    for (const bad of [-1, 255, 1.5]) {
      expect(() =>
        buildMakeFramesBurstJob({
          prompt: "fire",
          size: { width: 32, height: 32 },
          count: 4,
          brightnessFloor: bad,
        }),
      ).toThrow();
    }
  });

  it("burstRequestedFrameCount and pickBurstFrameIndices handle all counts 1..58", () => {
    for (let count = 1; count <= MAX_BURST_FRAMES; count++) {
      const job = buildMakeFramesBurstJob({
        prompt: "fire",
        size: { width: 32, height: 32 },
        count,
      });
      const req = job.output.minPictures;
      expect((req - 1) % 4).toBe(0);
      expect(req).toBeGreaterThanOrEqual(25);
      expect(req).toBeGreaterThanOrEqual(count + 3);
      const indices = pickBurstFrameIndices(req, count);
      expect(indices.length).toBe(count);
      expect(indices[0]).toBe(3);
      if (count > 1) expect(indices[count - 1]).toBe(req - 1);
      expect(new Set(indices).size).toBe(count);
    }
  });

  it("pickBurstFrameIndices maps 25 frames to 16 indices 3..24 at 11.636 fps", () => {
    expect(pickBurstFrameIndices(25, 16)).toEqual([
      3, 4, 6, 7, 9, 10, 11, 13, 14, 16, 17, 18, 20, 21, 23, 24,
    ]);
    expect(defaultBurstFps(16, 22)).toBeCloseTo(11.636, 3);
  });

  it("extractBrightnessAlpha computes peak-based alpha and unpremultiplied color", () => {
    const extracted = extractBrightnessAlpha(
      new Uint8Array([0, 0, 0, 255, 128, 64, 0, 255, 255, 128, 0, 255]),
      { width: 3, height: 1 },
    );
    expect(Array.from(extracted)).toEqual([
      0, 0, 0, 0, 255, 128, 0, 116, 255, 128, 0, 243,
    ]);
  });

  it("extractBrightnessAlpha extracts corner brightness from recorded explosion-96.webp", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const expRaw = await sharp(join(fixturesDir, "explosion-96.webp"))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const expAlpha = extractBrightnessAlpha(new Uint8Array(expRaw.data), {
      width: expRaw.info.width,
      height: expRaw.info.height,
    });
    const cornerPeak = Math.max(
      expRaw.data[0]!,
      expRaw.data[1]!,
      expRaw.data[2]!,
    );
    expect(expAlpha[3]).toBe(Math.max(0, cornerPeak - 12));
  });

  it("coin renders 12, 16, and 24 distinct closed-loop frames from coin-96.webp", async () => {
    const coinPic = await loadCoinFixture();
    for (const count of [12, 16, 24] as const) {
      const coinSheet = await packCoinFramesIntoSheet(
        coinPic,
        PROMPT_ID,
        "c1",
        {
          count,
          side: 64,
        },
      );
      expect(coinSheet.count).toBe(count);
      const cells = Array.from({ length: count }, (_, i) =>
        extractSheetCell(coinSheet, i),
      );
      const hashes = new Set(
        cells.map((c) => Buffer.from(c.cell).toString("base64")),
      );
      expect(hashes.size).toBe(count);

      let maxStep = 0;
      for (let i = 0; i < count - 1; i++) {
        maxStep = Math.max(
          maxStep,
          frameDiff(cells[i]!.cell, cells[i + 1]!.cell),
        );
      }
      expect(
        frameDiff(cells[count - 1]!.cell, cells[0]!.cell),
      ).toBeLessThanOrEqual(maxStep);
    }
  });

  it("buildMakeFramesBurstJob requests 4n+1 frames >= 25", () => {
    const burstJob = buildMakeFramesBurstJob({
      prompt: "fire burst",
      size: { width: 32, height: 32 },
      count: 16,
    });
    expect(burstJob.output.minPictures).toBe(25);
    expect(burstJob.output.maxPictures).toBe(25);
    const burstGraph = burstJob.buildGraph("burst_run");
    expect(burstGraph["6"]?.inputs.length).toBe(25);

    const smallBurstJob = buildMakeFramesBurstJob({
      prompt: "fire burst",
      size: { width: 16, height: 16 },
      count: 3,
      fps: 24,
    });
    expect(smallBurstJob.output.minPictures).toBe(25);
    expect(smallBurstJob.output.maxPictures).toBe(25);
    const smallGraph = smallBurstJob.buildGraph("small_burst");
    expect(smallGraph["6"]?.inputs.length).toBe(25);
  });

  it("buildMakeFramesBurstJob refuses non-16 picture sides", () => {
    expect(() =>
      buildMakeFramesBurstJob({
        prompt: "bad size",
        size: { width: 18, height: 18 },
        count: 4,
      }),
    ).toThrow();
  });

  it("buildMakeFramesTurnJob refuses oversized prefix with suffix", () => {
    expect(() =>
      buildMakeFramesTurnJob({
        prompt: "bad prefix",
        size: { width: 32, height: 32 },
        count: 4,
        prefix: "a".repeat(30),
      }),
    ).toThrow();
  });

  it("packFrameSheet trims across all frames with even >=2px padding", () => {
    const f1Data = new Uint8Array(12 * 12 * 4);
    const f2Data = new Uint8Array(12 * 12 * 4);
    // Frame 1 has pixel at (3, 3); frame 2 has pixel at (7, 8)
    f1Data[(3 * 12 + 3) * 4] = 200;
    f1Data[(3 * 12 + 3) * 4 + 3] = 255;
    f2Data[(8 * 12 + 7) * 4 + 1] = 220;
    f2Data[(8 * 12 + 7) * 4 + 3] = 255;

    const sheet = packFrameSheet(
      [
        { width: 12, height: 12, data: f1Data },
        { width: 12, height: 12, data: f2Data },
        { width: 12, height: 12, data: f1Data },
      ],
      { columns: 2, fps: 24, repeat: false },
    );

    expect(sheet.trimBounds).toEqual({ x: 3, y: 3, width: 5, height: 6 });
    expect(sheet.cellSize.width % 2).toBe(0);
    expect(sheet.cellSize.height % 2).toBe(0);
    expect(sheet.cellSize.width).toBeGreaterThanOrEqual(
      sheet.trimBounds.width + 4,
    );
    expect(sheet.cellSize.height).toBeGreaterThanOrEqual(
      sheet.trimBounds.height + 4,
    );
    expect((sheet.width / 2) % sheet.columns).toBe(0);
    expect((sheet.height / 2) % sheet.rows).toBe(0);

    for (let row = 0; row < sheet.rows; row++) {
      for (let col = 0; col < sheet.columns; col++) {
        const ox = col * sheet.cellSize.width;
        const oy = row * sheet.cellSize.height;
        for (let y = 0; y < sheet.cellSize.height; y++) {
          for (let x = 0; x < sheet.cellSize.width; x++) {
            if (
              x < 2 ||
              x >= sheet.cellSize.width - 2 ||
              y < 2 ||
              y >= sheet.cellSize.height - 2
            ) {
              const alpha =
                sheet.rgba[((oy + y) * sheet.width + (ox + x)) * 4 + 3];
              expect(alpha).toBe(0);
            }
          }
        }
      }
    }
  });

  it("buildMakeFramesTurnJob requests 1 output picture", () => {
    const turnJob = buildMakeFramesTurnJob({
      prompt: "gold coin",
      size: { width: 16, height: 16 },
      count: 4,
      fps: 12,
    });
    expect(turnJob.output.minPictures).toBe(1);
    expect(turnJob.output.maxPictures).toBe(1);
  });

  it("parseMakeFramesBurstResult reports make-frames job, brightness transparency, and add blend", async () => {
    const { png, rgba } = await makePng(16, 16, [255, 140, 20, 255]);
    const parsedBurst = await parseMakeFramesBurstResult(
      {
        promptId: PROMPT_ID,
        clientId: "c1",
        pictures: Array.from({ length: 25 }, (_, i) => ({
          bytes: png,
          rgba,
          format: "png" as const,
          size: { width: 16, height: 16 },
          filename: `${String(i + 1)}.png`,
        })),
      },
      { count: 2, fps: 24 },
    );
    expect(parsedBurst.job).toEqual(MAKE_FRAMES_JOB);
    expect(parsedBurst.transparency).toBe("brightness");
    expect(parsedBurst.blend).toBe("add");
  });

  it("parseMakeFramesBurstResult resizes burst frames to frameSize with accurate trim box and pixels", async () => {
    const srcW = 128;
    const srcH = 128;
    const buf = new Uint8Array(srcW * srcH * 4);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const off = (y * srcW + x) * 4;
        if (x >= 32 && x < 96 && y >= 32 && y < 96) {
          buf[off] = 200;
          buf[off + 1] = 100;
          buf[off + 2] = 40;
        }
        buf[off + 3] = 255;
      }
    }
    const pictures = Array.from({ length: 25 }, (_, i) => ({
      bytes: new Uint8Array(),
      rgba: buf,
      format: "png" as const,
      size: { width: srcW, height: srcH },
      filename: `f${String(i)}.png`,
    }));

    const sheet = await parseMakeFramesBurstResult(
      { promptId: PROMPT_ID, clientId: "c1", pictures },
      { count: 4, frameSize: { width: 64, height: 64 } },
    );
    // 64x64 shape in 128x128 resized to 64x64 -> 32x32 shape at (16, 16)
    expect(sheet.trimBounds.x).toBeGreaterThanOrEqual(15);
    expect(sheet.trimBounds.x).toBeLessThanOrEqual(17);
    expect(sheet.trimBounds.y).toBeGreaterThanOrEqual(15);
    expect(sheet.trimBounds.y).toBeLessThanOrEqual(17);
    expect(sheet.trimBounds.width).toBeGreaterThanOrEqual(32);
    expect(sheet.trimBounds.width).toBeLessThanOrEqual(34);
    expect(sheet.trimBounds.height).toBeGreaterThanOrEqual(32);
    expect(sheet.trimBounds.height).toBeLessThanOrEqual(34);
    expect(sheet.cellSize.width).toBeLessThanOrEqual(40);
    expect(sheet.cellSize.height).toBeLessThanOrEqual(40);

    // Center of cell 0 holds the resized shape color (brightness-extracted [255, 128, 51, 188])
    const cx = Math.floor(sheet.cellSize.width / 2);
    const cy = Math.floor(sheet.cellSize.height / 2);
    const insideOff = (cy * sheet.width + cx) * 4;
    expect(sheet.rgba[insideOff]!).toBeGreaterThanOrEqual(245);
    expect(sheet.rgba[insideOff + 1]!).toBeGreaterThanOrEqual(118);
    expect(sheet.rgba[insideOff + 1]!).toBeLessThanOrEqual(138);
    expect(sheet.rgba[insideOff + 2]!).toBeGreaterThanOrEqual(41);
    expect(sheet.rgba[insideOff + 2]!).toBeLessThanOrEqual(61);
    expect(sheet.rgba[insideOff + 3]!).toBeGreaterThanOrEqual(178);
    expect(sheet.rgba[insideOff + 3]!).toBeLessThanOrEqual(198);

    // Corner of cell 0 (padding outside shape) is transparent
    expect(sheet.rgba[3]).toBe(0);
  });

  const runBurstResizeCancelCase = async (cancelOnRead: number) => {
    const controller = new AbortController();
    const reason = new Error(
      `caller-resize-cancel-read-${String(cancelOnRead)}`,
    );
    const { pictures, getReads } = createGetterBurstPictures(
      128,
      128,
      cancelOnRead,
      controller,
      reason,
    );

    const caught = await parseMakeFramesBurstResult(
      { promptId: PROMPT_ID, clientId: "c1", pictures },
      { count: 16, frameSize: { width: 64, height: 64 } },
      controller.signal,
    ).catch((err: unknown) => err);
    return { caught, reason, reads: getReads() };
  };

  it("parseMakeFramesBurstResult rejects with caller reason when cancelled during 2nd resized picture (pass 1)", async () => {
    const { caught, reason, reads } = await runBurstResizeCancelCase(2);
    expect(caught instanceof Error ? caught : "resolved").toBe(reason);
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(reads).toBeLessThan(32);
  });

  it("parseMakeFramesBurstResult rejects with caller reason when cancelled during 18th resized picture (pass 2)", async () => {
    const { caught, reason, reads } = await runBurstResizeCancelCase(18);
    expect(caught instanceof Error ? caught : "resolved").toBe(reason);
    expect(reads).toBeGreaterThanOrEqual(18);
    expect(reads).toBeLessThan(32);
  });

  it("cutPartsWithEffects cuts picture, shadow, and glow with the same outline", () => {
    const picData = new Uint8Array(6 * 6 * 4).fill(200);
    const shadowData = new Uint8Array(6 * 6 * 4).fill(80);
    const glowData = new Uint8Array(6 * 6 * 4).fill(255);
    const maskA = new Uint8Array(36);
    maskA[1 * 6 + 1] = 255;
    maskA[1 * 6 + 2] = 255;

    const cut = cutPartsWithEffects(
      {
        picture: { width: 6, height: 6, data: picData },
        effects: {
          shadow: { width: 6, height: 6, data: shadowData },
          glow: { width: 6, height: 6, data: glowData },
        },
      },
      [{ id: "a", mask: maskA }],
    );
    expect(cut[0]?.region).toEqual({ x: 1, y: 1, width: 2, height: 1 });
    expect(cut[0]?.picture.data).toEqual(new Uint8Array(8).fill(200));
    expect(cut[0]?.effects?.shadow.data).toEqual(new Uint8Array(8).fill(80));
    expect(cut[0]?.effects?.glow.data).toEqual(new Uint8Array(8).fill(255));
  });

  it("packCutParts packs parts deterministically without overlap", () => {
    const picData = new Uint8Array(6 * 6 * 4).fill(200);
    const shadowData = new Uint8Array(6 * 6 * 4).fill(80);
    const glowData = new Uint8Array(6 * 6 * 4).fill(255);
    const maskA = new Uint8Array(36);
    const maskB = new Uint8Array(36);
    maskA[1 * 6 + 1] = 255;
    maskA[1 * 6 + 2] = 255;
    maskB[4 * 6 + 4] = 255;
    maskB[4 * 6 + 5] = 255;

    const cut = cutPartsWithEffects(
      {
        picture: { width: 6, height: 6, data: picData },
        effects: {
          shadow: { width: 6, height: 6, data: shadowData },
          glow: { width: 6, height: 6, data: glowData },
        },
      },
      [
        { id: "a", mask: maskA },
        { id: "b", mask: maskB },
      ],
    );
    const packed1 = packCutParts(cut);
    const packed2 = packCutParts(cut);
    expect(packed1.parts).toEqual(packed2.parts);
    expect(packed1.picture.data).toEqual(packed2.picture.data);
    expect(packed1.effects?.shadow.data).toEqual(packed2.effects?.shadow.data);
    expect(packed1.effects?.glow.data).toEqual(packed2.effects?.glow.data);

    const [r0, r1] = packed1.parts.map((p) => p.packedRegion);
    assert.ok(r0 && r1);
    const disjoint =
      r0.x + r0.width + 1 <= r1.x ||
      r1.x + r1.width + 1 <= r0.x ||
      r0.y + r0.height + 1 <= r1.y ||
      r1.y + r1.height + 1 <= r0.y;
    expect(disjoint).toBe(true);
  });

  it("packCutParts keeps each part's source region", () => {
    const packed = packCutParts([
      {
        id: "ring",
        region: { x: 1, y: 1, width: 6, height: 6 },
        picture: { width: 6, height: 6, data: new Uint8Array(6 * 6 * 4) },
      },
    ]);
    expect(packed.parts[0]?.sourceRegion).toEqual({
      x: 1,
      y: 1,
      width: 6,
      height: 6,
    });
    expect(packed.parts[0]?.packedRegion).toEqual({
      x: 2,
      y: 2,
      width: 6,
      height: 6,
    });
  });

  it("cuts shadow and glow with an outline that has a hole", () => {
    const picData = new Uint8Array(8 * 8 * 4).fill(200);
    const shadowData = new Uint8Array(8 * 8 * 4).fill(80);
    const glowData = new Uint8Array(8 * 8 * 4).fill(240);
    const holeMask = new Uint8Array(64);
    for (let y = 1; y <= 6; y++) {
      for (let x = 1; x <= 6; x++) {
        if (x >= 3 && x <= 4 && y >= 3 && y <= 4) continue;
        holeMask[y * 8 + x] = 255;
      }
    }
    const cut = cutPartsWithEffects(
      {
        picture: { width: 8, height: 8, data: picData },
        effects: {
          shadow: { width: 8, height: 8, data: shadowData },
          glow: { width: 8, height: 8, data: glowData },
        },
      },
      [{ id: "ring", mask: holeMask }],
    );
    const ring = cut[0]!;
    expect(ring.region).toEqual({ x: 1, y: 1, width: 6, height: 6 });
    const holeLocalOff = (2 * 6 + 2) * 4 + 3;
    expect(ring.picture.data[holeLocalOff]).toBe(0);
    expect(ring.effects?.shadow.data[holeLocalOff]).toBe(0);
    expect(ring.effects?.glow.data[holeLocalOff]).toBe(0);
  });

  it("encodeDeliveryVariants outputs verified WebP and AVIF formats at full and half size", async () => {
    const { rgba } = await makePng(16, 16, [180, 90, 40, 255]);
    const pic: PixelPicture = { width: 16, height: 16, data: rgba };
    const variants = await encodeDeliveryVariants(pic);

    expect(variants.full.size).toEqual({ width: 16, height: 16 });
    expect(variants.half.size).toEqual({ width: 8, height: 8 });
    const [fullWebpMeta, fullAvifMeta, halfWebpMeta, halfAvifMeta] =
      await Promise.all([
        sharp(variants.full.webp).metadata(),
        sharp(variants.full.avif).metadata(),
        sharp(variants.half.webp).metadata(),
        sharp(variants.half.avif).metadata(),
      ]);
    expect(fullWebpMeta.format).toBe("webp");
    expect(halfWebpMeta.format).toBe("webp");
    expect(fullAvifMeta.format).toBe("heif");
    expect(fullAvifMeta.compression).toBe("av1");
    expect(halfAvifMeta.format).toBe("heif");
    expect(halfAvifMeta.compression).toBe("av1");
    expect({ width: fullWebpMeta.width, height: fullWebpMeta.height }).toEqual({
      width: 16,
      height: 16,
    });
    expect({ width: fullAvifMeta.width, height: fullAvifMeta.height }).toEqual({
      width: 16,
      height: 16,
    });
    expect({ width: halfWebpMeta.width, height: halfWebpMeta.height }).toEqual({
      width: 8,
      height: 8,
    });
    expect({ width: halfAvifMeta.width, height: halfAvifMeta.height }).toEqual({
      width: 8,
      height: 8,
    });
  });

  it("encodeDeliveryVariants does not mutate the input pixel buffer", async () => {
    const { rgba } = await makePng(16, 16, [180, 90, 40, 255]);
    const snapshot = Uint8Array.from(rgba);
    await encodeDeliveryVariants({ width: 16, height: 16, data: rgba });
    expect(rgba).toEqual(snapshot);
  });

  it("buildHalfSheetPixels shrinks a 6x6 cell with a 2x2 center square to 3x3 with empty outer pixels", async () => {
    const cell6 = new Uint8Array(6 * 6 * 4);
    for (let y = 2; y <= 3; y++) {
      for (let x = 2; x <= 3; x++) {
        const off = (y * 6 + x) * 4;
        cell6[off] = 255;
        cell6[off + 3] = 255;
      }
    }
    const half = await buildHalfSheetPixels({
      width: 6,
      height: 6,
      data: cell6,
      columns: 1,
      rows: 1,
      cellSize: { width: 6, height: 6 },
    });
    expect(half.width).toBe(3);
    expect(half.height).toBe(3);
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 3; x++) {
        if (x === 1 && y === 1) continue;
        expect(half.data[(y * 3 + x) * 4 + 3]).toBe(0);
      }
    }
  });

  it("buildHalfSheetPixels refuses cells smaller than 6 or odd cell dimensions", async () => {
    await expect(
      buildHalfSheetPixels({
        width: 4,
        height: 4,
        data: new Uint8Array(4 * 4 * 4),
        columns: 1,
        rows: 1,
        cellSize: { width: 4, height: 4 },
      }),
    ).rejects.toThrow();
    await expect(
      buildHalfSheetPixels({
        width: 7,
        height: 6,
        data: new Uint8Array(7 * 6 * 4),
        columns: 1,
        rows: 1,
        cellSize: { width: 7, height: 6 },
      }),
    ).rejects.toThrow();
  });

  it("buildHalfSheetPixels refuses mismatched sheet dimensions", async () => {
    await expect(
      buildHalfSheetPixels({
        width: 8,
        height: 6,
        data: new Uint8Array(8 * 6 * 4),
        columns: 1,
        rows: 1,
        cellSize: { width: 6, height: 6 },
      }),
    ).rejects.toThrow();
  });

  it("packCutParts places parts on even coordinates with even atlas size and >=2px borders", () => {
    const p1 = new Uint8Array(20 * 5 * 4).fill(255);
    const p2 = new Uint8Array(7 * 7 * 4).fill(255);
    const packed = packCutParts([
      {
        id: "bar",
        region: { x: 0, y: 0, width: 20, height: 5 },
        picture: { width: 20, height: 5, data: p1 },
      },
      {
        id: "sq",
        region: { x: 0, y: 0, width: 7, height: 7 },
        picture: { width: 7, height: 7, data: p2 },
      },
    ]);
    expect(packed.size.width % 2).toBe(0);
    expect(packed.size.height % 2).toBe(0);
    for (const part of packed.parts) {
      expect(part.packedRegion.x % 2).toBe(0);
      expect(part.packedRegion.y % 2).toBe(0);
      expect(part.packedRegion.x).toBeGreaterThanOrEqual(2);
      expect(part.packedRegion.y).toBeGreaterThanOrEqual(2);
    }
  });

  it("buildHalfPackedPartsPixels preserves upright edge alpha on odd 20x5 part", async () => {
    const p1 = new Uint8Array(20 * 5 * 4);
    for (let y = 0; y < 5; y++) {
      for (const x of [0, 19]) {
        const off = (y * 20 + x) * 4;
        p1[off] = 200;
        p1[off + 3] = 255;
      }
    }
    const p2 = new Uint8Array(7 * 7 * 4).fill(255);
    const packed = packCutParts([
      {
        id: "bar",
        region: { x: 0, y: 0, width: 20, height: 5 },
        picture: { width: 20, height: 5, data: p1 },
      },
      {
        id: "sq",
        region: { x: 0, y: 0, width: 7, height: 7 },
        picture: { width: 7, height: 7, data: p2 },
      },
    ]);

    const halfPacked = await buildHalfPackedPartsPixels(packed);
    const r0 = packed.parts[0]!.packedRegion;
    const hx0 = r0.x / 2;
    const hy0 = r0.y / 2;
    for (let y = 0; y < 2; y++) {
      expect(
        halfPacked.data[((hy0 + y) * halfPacked.width + hx0) * 4 + 3],
      ).toBeGreaterThanOrEqual(120);
      expect(
        halfPacked.data[((hy0 + y) * halfPacked.width + (hx0 + 9)) * 4 + 3],
      ).toBeGreaterThanOrEqual(120);
    }
    expect(
      halfPacked.data[((hy0 + 2) * halfPacked.width + hx0) * 4 + 3],
    ).toBeGreaterThanOrEqual(50);
    expect(
      halfPacked.data[((hy0 + 2) * halfPacked.width + (hx0 + 9)) * 4 + 3],
    ).toBeGreaterThanOrEqual(50);
    expect(halfPacked.data[(hy0 * halfPacked.width + (hx0 + 5)) * 4 + 3]).toBe(
      0,
    );
  });

  it("buildHalfPackedPartsPixels places second part at half-size coordinates", async () => {
    const p1 = new Uint8Array(20 * 5 * 4);
    for (let y = 0; y < 5; y++) {
      for (const x of [0, 19]) {
        const off = (y * 20 + x) * 4;
        p1[off] = 200;
        p1[off + 3] = 255;
      }
    }
    const p2 = new Uint8Array(7 * 7 * 4).fill(255);
    const packed = packCutParts([
      {
        id: "bar",
        region: { x: 0, y: 0, width: 20, height: 5 },
        picture: { width: 20, height: 5, data: p1 },
      },
      {
        id: "sq",
        region: { x: 0, y: 0, width: 7, height: 7 },
        picture: { width: 7, height: 7, data: p2 },
      },
    ]);
    const halfPacked = await buildHalfPackedPartsPixels(packed);
    const r1 = packed.parts[1]!.packedRegion;
    const hx1 = r1.x / 2;
    const hy1 = r1.y / 2;
    expect(
      halfPacked.data[(hy1 * halfPacked.width + hx1) * 4 + 3],
    ).toBeGreaterThanOrEqual(200);
    expect(
      halfPacked.data[((hy1 + 1) * halfPacked.width + (hx1 + 1)) * 4 + 3],
    ).toBeGreaterThanOrEqual(200);
  });

  it("buildHalfPackedPartsPixels leaves at least 2 empty pixels between packed parts", async () => {
    const p1 = new Uint8Array(20 * 5 * 4);
    for (let y = 0; y < 5; y++) {
      for (const x of [0, 19]) {
        const off = (y * 20 + x) * 4;
        p1[off] = 200;
        p1[off + 3] = 255;
      }
    }
    const p2 = new Uint8Array(7 * 7 * 4).fill(255);
    const packed = packCutParts([
      {
        id: "bar",
        region: { x: 0, y: 0, width: 20, height: 5 },
        picture: { width: 20, height: 5, data: p1 },
      },
      {
        id: "sq",
        region: { x: 0, y: 0, width: 7, height: 7 },
        picture: { width: 7, height: 7, data: p2 },
      },
    ]);
    const halfPacked = await buildHalfPackedPartsPixels(packed);
    const r0 = packed.parts[0]!.packedRegion;
    const r1 = packed.parts[1]!.packedRegion;
    const hx0 = r0.x / 2;
    const hy0 = r0.y / 2;
    const hx1 = r1.x / 2;
    const hy1 = r1.y / 2;
    const h0Right = hx0 + 10;
    const h0Bottom = hy0 + 3;
    if (hx1 >= h0Right) {
      expect(hx1 - h0Right).toBeGreaterThanOrEqual(2);
      for (let y = hy0; y < h0Bottom; y++) {
        for (let x = h0Right; x < hx1; x++) {
          expect(halfPacked.data[(y * halfPacked.width + x) * 4 + 3]).toBe(0);
        }
      }
    } else {
      expect(hy1 - h0Bottom).toBeGreaterThanOrEqual(2);
      for (let y = h0Bottom; y < hy1; y++) {
        for (let x = hx0; x < h0Right; x++) {
          expect(halfPacked.data[(y * halfPacked.width + x) * 4 + 3]).toBe(0);
        }
      }
    }
  });

  it("encodePackedPartsDeliveryVariants outputs verified WebP and AVIF formats at full and half size", async () => {
    const p1 = new Uint8Array(8 * 8 * 4).fill(220);
    const packed = packCutParts([
      {
        id: "p1",
        region: { x: 0, y: 0, width: 8, height: 8 },
        picture: { width: 8, height: 8, data: p1 },
      },
    ]);
    const delivery = await encodePackedPartsDeliveryVariants(packed);
    const [fullWebp, fullAvif, halfWebp, halfAvif] = await Promise.all([
      sharp(delivery.full.webp).metadata(),
      sharp(delivery.full.avif).metadata(),
      sharp(delivery.half.webp).metadata(),
      sharp(delivery.half.avif).metadata(),
    ]);
    expect(fullWebp.format).toBe("webp");
    expect(halfWebp.format).toBe("webp");
    expect(fullAvif.format).toBe("heif");
    expect(fullAvif.compression).toBe("av1");
    expect(halfAvif.format).toBe("heif");
    expect(halfAvif.compression).toBe("av1");
    expect(fullWebp.width).toBe(packed.size.width);
    expect(halfAvif.width).toBe(packed.size.width / 2);
  });

  it("encodeSheetDeliveryVariants outputs verified WebP and AVIF formats without neighbor bleed", async () => {
    const f0 = new Uint8Array(16 * 16 * 4);
    for (let y = 2; y < 14; y++) {
      for (let x = 2; x < 14; x++) {
        const off = (y * 16 + x) * 4;
        f0[off] = 255;
        f0[off + 1] = 200;
        f0[off + 2] = 100;
        f0[off + 3] = 255;
      }
    }
    const f1 = new Uint8Array(16 * 16 * 4);
    const sheet = packFrameSheet(
      [
        { width: 16, height: 16, data: f0 },
        { width: 16, height: 16, data: f1 },
      ],
      { columns: 2, fps: 24, repeat: false },
    );

    const delivery = await encodeSheetDeliveryVariants({
      width: sheet.width,
      height: sheet.height,
      data: sheet.rgba,
      columns: sheet.columns,
      rows: sheet.rows,
      cellSize: sheet.cellSize,
    });
    const [fullWebpMeta, fullAvifMeta, halfWebpMeta, halfAvifMeta] =
      await Promise.all([
        sharp(delivery.full.webp).metadata(),
        sharp(delivery.full.avif).metadata(),
        sharp(delivery.half.webp).metadata(),
        sharp(delivery.half.avif).metadata(),
      ]);
    expect(fullWebpMeta.format).toBe("webp");
    expect(halfWebpMeta.format).toBe("webp");
    expect(fullAvifMeta.format).toBe("heif");
    expect(fullAvifMeta.compression).toBe("av1");
    expect(halfAvifMeta.format).toBe("heif");
    expect(halfAvifMeta.compression).toBe("av1");

    const halfRaw = await sharp(delivery.half.webp)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const halfAvifRaw = await sharp(delivery.half.avif)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(halfAvifRaw.info.width).toBe(halfRaw.info.width);
    expect(halfAvifRaw.info.height).toBe(halfRaw.info.height);
    const hw = halfRaw.info.width;
    const hh = halfRaw.info.height;
    const halfCellW = hw / 2;

    for (let y = 0; y < hh; y++) {
      for (let x = halfCellW; x < hw; x++) {
        expect(halfRaw.data[(y * hw + x) * 4 + 3]).toBe(0);
        expect(halfAvifRaw.data[(y * hw + x) * 4 + 3]).toBeLessThanOrEqual(2);
      }
    }
    for (let x = 0; x < halfCellW; x++) {
      expect(halfRaw.data[x * 4 + 3]).toBe(0);
      expect(halfRaw.data[((hh - 1) * hw + x) * 4 + 3]).toBe(0);
    }
  });
});

describe("host integration and Desktop CLI against loopback double", () => {
  it("reports missing models before submitting any prompt", async () => {
    const dbl = await startComfyDouble({
      missingFiles: new Set(["sam3.1_multiplex_fp16.safetensors"]),
    });
    try {
      const host = createImageHost(dbl.origin);
      const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
      const err = await findParts(
        host,
        {
          picture: { width: 16, height: 16, data: rgba },
          parts: [{ name: "head" }],
        },
        AbortSignal.timeout(5000),
      ).catch((error: unknown) => error);
      assert.ok(err instanceof ImageHostError);
      expect(err.kind).toBe("missing_dependency");
      expect(err.message).toContain("sam3.1_multiplex_fp16.safetensors");
      expect(dbl.getSubmittedGraph()).toBeNull();
    } finally {
      await dbl.close();
    }
  });

  it("rejects a failed host job for redraw-neutral, paint-in, burst, and coin", async () => {
    const jobCases: readonly ((
      host: ReturnType<typeof createImageHost>,
      rgba: Uint8Array,
      signal: AbortSignal,
    ) => Promise<unknown>)[] = [
      (host, rgba, signal) =>
        redrawNeutral(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            moveParts: ["left arm"],
          },
          signal,
        ),
      (host, rgba, signal) =>
        paintIn(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            mask: {
              width: 16,
              height: 16,
              data: new Uint8Array(256).fill(255),
            },
            prompt: "fill",
          },
          signal,
        ),
      (host, _rgba, signal) =>
        makeFramesBurst(
          host,
          { prompt: "burst", size: { width: 16, height: 16 }, count: 2 },
          signal,
        ),
      (host, _rgba, signal) =>
        makeFramesTurn(
          host,
          { prompt: "coin", size: { width: 16, height: 16 }, count: 4 },
          signal,
        ),
    ];

    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const failDbl = await startComfyDouble({ failStatus: true });
    try {
      const host = createImageHost(failDbl.origin);
      for (const run of jobCases) {
        await expect(
          run(host, rgba, AbortSignal.timeout(5000)),
        ).rejects.toBeInstanceOf(ImageHostError);
      }
    } finally {
      await failDbl.close();
    }
  });

  it("rejects a wrong-size picture for redraw-neutral, paint-in, burst, and coin", async () => {
    const jobCases: readonly ((
      host: ReturnType<typeof createImageHost>,
      rgba: Uint8Array,
      signal: AbortSignal,
    ) => Promise<unknown>)[] = [
      (host, rgba, signal) =>
        redrawNeutral(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            moveParts: ["left arm"],
          },
          signal,
        ),
      (host, rgba, signal) =>
        paintIn(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            mask: {
              width: 16,
              height: 16,
              data: new Uint8Array(256).fill(255),
            },
            prompt: "fill",
          },
          signal,
        ),
      (host, _rgba, signal) =>
        makeFramesBurst(
          host,
          { prompt: "burst", size: { width: 16, height: 16 }, count: 2 },
          signal,
        ),
      (host, _rgba, signal) =>
        makeFramesTurn(
          host,
          { prompt: "coin", size: { width: 16, height: 16 }, count: 4 },
          signal,
        ),
    ];

    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const sizeDbl = await startComfyDouble({
      outputSize: { width: 32, height: 32 },
    });
    try {
      const host = createImageHost(sizeDbl.origin);
      for (const run of jobCases) {
        await expect(
          run(host, rgba, AbortSignal.timeout(5000)),
        ).rejects.toMatchObject({ kind: "failed" });
      }
    } finally {
      await sizeDbl.close();
    }
  });

  it("rejects a cancelled host run for redraw-neutral, paint-in, burst, and coin", async () => {
    const jobCases: readonly ((
      host: ReturnType<typeof createImageHost>,
      rgba: Uint8Array,
      signal: AbortSignal,
    ) => Promise<unknown>)[] = [
      (host, rgba, signal) =>
        redrawNeutral(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            moveParts: ["left arm"],
          },
          signal,
        ),
      (host, rgba, signal) =>
        paintIn(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            mask: {
              width: 16,
              height: 16,
              data: new Uint8Array(256).fill(255),
            },
            prompt: "fill",
          },
          signal,
        ),
      (host, _rgba, signal) =>
        makeFramesBurst(
          host,
          { prompt: "burst", size: { width: 16, height: 16 }, count: 2 },
          signal,
        ),
      (host, _rgba, signal) =>
        makeFramesTurn(
          host,
          { prompt: "coin", size: { width: 16, height: 16 }, count: 4 },
          signal,
        ),
    ];

    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    for (const run of jobCases) {
      const controller = new AbortController();
      const cancelDbl = await startComfyDouble({
        onHistory: () => controller.abort(),
      });
      try {
        const host = createImageHost(cancelDbl.origin);
        await expect(run(host, rgba, controller.signal)).rejects.toThrow();
      } finally {
        await cancelDbl.close();
      }
    }
  });

  it("find-parts rejects a failed SAM job when foreground mask is given", async () => {
    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const fgMask = {
      width: 16,
      height: 16,
      data: new Uint8Array(256).fill(255),
    };
    const dbl = await startComfyDouble({ failStatus: true });
    try {
      const host = createImageHost(dbl.origin);
      await expect(
        findParts(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            foregroundMask: fgMask,
            parts: [{ name: "head" }],
          },
          AbortSignal.timeout(5000),
        ),
      ).rejects.toBeInstanceOf(ImageHostError);
      const graph = dbl.getSubmittedGraph();
      assert.ok(graph);
      expect(
        Object.values(graph).some((n) => n.class_type === "SAM3_Detect"),
      ).toBe(true);
    } finally {
      await dbl.close();
    }
  });

  it("find-parts rejects a wrong-size SAM mask when foreground mask is given", async () => {
    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const fgMask = {
      width: 16,
      height: 16,
      data: new Uint8Array(256).fill(255),
    };
    const dbl = await startComfyDouble({
      outputSize: { width: 32, height: 32 },
    });
    try {
      const host = createImageHost(dbl.origin);
      await expect(
        findParts(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            foregroundMask: fgMask,
            parts: [{ name: "head" }],
          },
          AbortSignal.timeout(5000),
        ),
      ).rejects.toMatchObject({ kind: "failed" });
      const graph = dbl.getSubmittedGraph();
      assert.ok(graph);
      expect(
        Object.values(graph).some((n) => n.class_type === "SAM3_Detect"),
      ).toBe(true);
    } finally {
      await dbl.close();
    }
  });

  it("find-parts rejects when cancelled during SAM job", async () => {
    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const fgMask = {
      width: 16,
      height: 16,
      data: new Uint8Array(256).fill(255),
    };
    const controller = new AbortController();
    const dbl = await startComfyDouble({
      onHistory: () => controller.abort(),
    });
    try {
      const host = createImageHost(dbl.origin);
      await expect(
        findParts(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            foregroundMask: fgMask,
            parts: [{ name: "head" }],
          },
          controller.signal,
        ),
      ).rejects.toThrow();
      const graph = dbl.getSubmittedGraph();
      assert.ok(graph);
      expect(
        Object.values(graph).some((n) => n.class_type === "SAM3_Detect"),
      ).toBe(true);
    } finally {
      await dbl.close();
    }
  });

  it("find-parts rejects a failed background-removal job when input is opaque", async () => {
    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const dbl = await startComfyDouble({ failStatus: true });
    try {
      const host = createImageHost(dbl.origin);
      await expect(
        findParts(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            parts: [{ name: "head" }],
          },
          AbortSignal.timeout(5000),
        ),
      ).rejects.toBeInstanceOf(ImageHostError);
      const graph = dbl.getSubmittedGraph();
      assert.ok(graph);
      expect(
        Object.values(graph).some((n) => n.class_type === "BiRefNetRMBG"),
      ).toBe(true);
    } finally {
      await dbl.close();
    }
  });

  it("find-parts rejects a wrong-size background-removal picture when input is opaque", async () => {
    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const dbl = await startComfyDouble({
      outputSize: { width: 32, height: 32 },
    });
    try {
      const host = createImageHost(dbl.origin);
      await expect(
        findParts(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            parts: [{ name: "head" }],
          },
          AbortSignal.timeout(5000),
        ),
      ).rejects.toMatchObject({ kind: "failed" });
      const graph = dbl.getSubmittedGraph();
      assert.ok(graph);
      expect(
        Object.values(graph).some((n) => n.class_type === "BiRefNetRMBG"),
      ).toBe(true);
    } finally {
      await dbl.close();
    }
  });

  it("find-parts rejects when cancelled during background-removal job", async () => {
    const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
    const controller = new AbortController();
    const dbl = await startComfyDouble({
      onHistory: () => controller.abort(),
    });
    try {
      const host = createImageHost(dbl.origin);
      await expect(
        findParts(
          host,
          {
            picture: { width: 16, height: 16, data: rgba },
            parts: [{ name: "head" }],
          },
          controller.signal,
        ),
      ).rejects.toThrow();
      const graph = dbl.getSubmittedGraph();
      assert.ok(graph);
      expect(
        Object.values(graph).some((n) => n.class_type === "BiRefNetRMBG"),
      ).toBe(true);
    } finally {
      await dbl.close();
    }
  });

  it("makeFramesBurst places each of the 16 chosen frames into its matching sheet cell", async () => {
    const w = 32;
    const h = 32;
    const burstFrames: Uint8Array[] = [];
    const expectedColors: (readonly [number, number, number, number])[] = [];
    for (let k = 0; k < 25; k++) {
      const r = 200;
      const g = 30 + k * 7;
      const b = 15 + k * 5;
      const buf = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const off = (y * w + x) * 4;
          if (x >= 8 && x < 24 && y >= 8 && y < 24) {
            buf[off] = r;
            buf[off + 1] = g;
            buf[off + 2] = b;
          }
          buf[off + 3] = 255;
        }
      }
      burstFrames.push(
        new Uint8Array(
          await sharp(buf, { raw: { width: w, height: h, channels: 4 } })
            .png()
            .toBuffer(),
        ),
      );
      const ex = extractBrightnessAlpha(new Uint8Array([r, g, b, 255]), {
        width: 1,
        height: 1,
      });
      expectedColors.push([ex[0]!, ex[1]!, ex[2]!, ex[3]!]);
    }

    const dbl = await startComfyDouble({
      outputSize: { width: w, height: h },
      burstFrames,
    });
    try {
      const host = createImageHost(dbl.origin);
      const sheet = await makeFramesBurst(
        host,
        { prompt: "fire", size: { width: w, height: h }, count: 16 },
        AbortSignal.timeout(10_000),
      );
      const chosen = pickBurstFrameIndices(25, 16);
      expect(chosen.length).toBe(16);
      const cw = sheet.cellSize.width;
      const ch = sheet.cellSize.height;
      for (let i = 0; i < 16; i++) {
        const col = i % sheet.columns;
        const row = Math.floor(i / sheet.columns);
        const cx = col * cw + Math.floor(cw / 2);
        const cy = row * ch + Math.floor(ch / 2);
        const off = (cy * sheet.width + cx) * 4;
        const actual = [
          sheet.rgba[off]!,
          sheet.rgba[off + 1]!,
          sheet.rgba[off + 2]!,
          sheet.rgba[off + 3]!,
        ];
        expect(actual).toEqual(expectedColors[chosen[i]!]!);
      }
    } finally {
      await dbl.close();
    }
  });

  it("Desktop CLI commands run against the loopback double and write report.json", async () => {
    const dbl = await startComfyDouble();
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-cli-"));
      cleanupDirs.push(scratch);
      const { png } = await makePng(16, 16, [120, 80, 40, 255]);
      const inputPng = join(scratch, "fox.png");
      const maskPng = join(scratch, "mask.png");
      await sharp(png).toFile(inputPng);
      await sharp(png).toFile(maskPng);

      const commands: readonly (readonly string[])[] = [
        [
          "redraw-neutral",
          "--input",
          inputPng,
          "--out",
          join(scratch, "out-redraw"),
          "--host",
          dbl.origin,
        ],
        [
          "find-parts",
          "--input",
          inputPng,
          "--parts",
          "head,torso",
          "--out",
          join(scratch, "out-parts"),
          "--host",
          dbl.origin,
        ],
        [
          "paint-in",
          "--input",
          inputPng,
          "--mask",
          maskPng,
          "--out",
          join(scratch, "out-paint"),
          "--host",
          dbl.origin,
        ],
        [
          "make-frames",
          "--count",
          "4",
          "--fps",
          "24",
          "--width",
          "16",
          "--height",
          "16",
          "--out",
          join(scratch, "out-frames"),
          "--host",
          dbl.origin,
        ],
        [
          "coin",
          "--count",
          "4",
          "--width",
          "16",
          "--height",
          "16",
          "--frame-size",
          "16",
          "--out",
          join(scratch, "out-coin"),
          "--host",
          dbl.origin,
        ],
      ];

      for (const args of commands) {
        const report = await runPicturesCli(args, AbortSignal.timeout(10_000));
        expect(report.durationMs).toBeGreaterThanOrEqual(0);
        expect(report.memory.vramTotalBytes).toBe(12_884_901_888);
        expect(report.files.length).toBeGreaterThan(0);

        const outIdx = args.indexOf("--out");
        const outDir = args[outIdx + 1]!;
        const written = z
          .object({ jobId: z.string() })
          .parse(JSON.parse(readFileSync(join(outDir, "report.json"), "utf8")));
        expect(written.jobId).toBe(report.jobId);
      }
    } finally {
      await dbl.close();
    }
  }, 15_000);

  it("CLI refuses mismatched mask dimensions", async () => {
    const dbl = await startComfyDouble();
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-cli-masksize-"));
      cleanupDirs.push(scratch);
      const { png } = await makePng(16, 16, [120, 80, 40, 255]);
      const inputPng = join(scratch, "fox.png");
      await sharp(png).toFile(inputPng);
      const smallMask = join(scratch, "small-mask.png");
      await sharp((await makePng(8, 8, [255, 255, 255, 255])).png).toFile(
        smallMask,
      );
      await expect(
        runPicturesCli(
          [
            "paint-in",
            "--input",
            inputPng,
            "--mask",
            smallMask,
            "--out",
            join(scratch, "out-bad"),
            "--host",
            dbl.origin,
          ],
          AbortSignal.timeout(5000),
        ),
      ).rejects.toThrow(
        "Mask dimensions (8x8) do not match picture dimensions (16x16)",
      );
    } finally {
      await dbl.close();
    }
  });

  it("CLI rejects an already aborted signal", async () => {
    const dbl = await startComfyDouble();
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-cli-aborted-"));
      cleanupDirs.push(scratch);
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        runPicturesCli(
          [
            "coin",
            "--count",
            "4",
            "--width",
            "16",
            "--height",
            "16",
            "--out",
            join(scratch, "out-abort"),
            "--host",
            dbl.origin,
          ],
          preAborted.signal,
        ),
      ).rejects.toThrow();
    } finally {
      await dbl.close();
    }
  });

  it("checks every model of every job before uploading or running anything", async () => {
    const cases: readonly {
      model: string;
      run: (
        host: ReturnType<typeof createImageHost>,
        rgba: Uint8Array,
      ) => Promise<unknown>;
    }[] = [
      {
        model: "flux1-dev-fp8.safetensors",
        run: (host, rgba) =>
          redrawNeutral(
            host,
            {
              picture: { width: 16, height: 16, data: rgba },
              moveParts: ["arm"],
            },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "flux1-dev-kontext_fp8_scaled.safetensors",
        run: (host, rgba) =>
          redrawNeutral(
            host,
            {
              picture: { width: 16, height: 16, data: rgba },
              moveParts: ["arm"],
            },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "sam3.1_multiplex_fp16.safetensors",
        run: (host, rgba) =>
          findParts(
            host,
            {
              picture: { width: 16, height: 16, data: rgba },
              parts: [{ name: "head" }],
            },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "BiRefNet/BiRefNet-general.safetensors",
        run: (host, rgba) =>
          findParts(
            host,
            {
              picture: { width: 16, height: 16, data: rgba },
              parts: [{ name: "head" }],
            },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "flux1-dev-fp8.safetensors",
        run: (host, rgba) =>
          paintIn(
            host,
            {
              picture: { width: 16, height: 16, data: rgba },
              mask: {
                width: 16,
                height: 16,
                data: new Uint8Array(256).fill(255),
              },
              prompt: "fill",
            },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "wan2.1_t2v_1.3B_fp16.safetensors",
        run: (host) =>
          makeFramesBurst(
            host,
            { prompt: "burst", size: { width: 16, height: 16 }, count: 2 },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
        run: (host) =>
          makeFramesBurst(
            host,
            { prompt: "burst", size: { width: 16, height: 16 }, count: 2 },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "wan_2.1_vae.safetensors",
        run: (host) =>
          makeFramesBurst(
            host,
            { prompt: "burst", size: { width: 16, height: 16 }, count: 2 },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "flux1-dev-fp8.safetensors",
        run: (host) =>
          makeFramesTurn(
            host,
            { prompt: "coin", size: { width: 16, height: 16 }, count: 4 },
            AbortSignal.timeout(5000),
          ),
      },
      {
        model: "BiRefNet/BiRefNet-general.safetensors",
        run: (host) =>
          makeFramesTurn(
            host,
            { prompt: "coin", size: { width: 16, height: 16 }, count: 4 },
            AbortSignal.timeout(5000),
          ),
      },
    ];
    for (const c of cases) {
      const dbl = await startComfyDouble({ missingFiles: new Set([c.model]) });
      try {
        const host = createImageHost(dbl.origin);
        const { rgba } = await makePng(16, 16, [255, 255, 255, 255]);
        await expect(c.run(host, rgba)).rejects.toMatchObject({
          kind: "missing_dependency",
        });
        expect(dbl.getUploadCount()).toBe(0);
        expect(dbl.getPromptCount()).toBe(0);
        expect(dbl.getSubmittedGraph()).toBeNull();
      } finally {
        await dbl.close();
      }
    }
  });

  it("finishes with a report when a memory question is unanswered at job end", async () => {
    const dbl = await startComfyDouble({
      hangMemoryOnCall: 2,
      historyDelayMs: 1300,
    });
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-mem-hang-"));
      cleanupDirs.push(scratch);
      const { png } = await makePng(16, 16, [120, 80, 40, 255]);
      const inputPng = join(scratch, "fox.png");
      await sharp(png).toFile(inputPng);

      const report = await runPicturesCli(
        [
          "redraw-neutral",
          "--input",
          inputPng,
          "--out",
          join(scratch, "out"),
          "--host",
          dbl.origin,
        ],
        AbortSignal.timeout(10_000),
      );
      expect(report.command).toBe("redraw-neutral");
      expect(report.files.length).toBeGreaterThan(0);
    } finally {
      await dbl.close();
    }
  }, 15_000);

  it("makeFramesBurst passes signal into burst parsing and rejects with caller reason", async () => {
    const controller = new AbortController();
    const reason = new Error("caller-burst-noresize-host-cancel");
    const { pictures, getReads } = createGetterBurstPictures(
      32,
      32,
      2,
      controller,
      reason,
    );
    const host: ImageHost = {
      checkDependencies: () =>
        Promise.resolve({ status: "ready", missingFiles: [] }),
      probe: () => Promise.resolve("ready"),
      run: () =>
        Promise.resolve({ promptId: PROMPT_ID, clientId: "c1", pictures }),
    };

    const caught = await makeFramesBurst(
      host,
      {
        prompt: "fire",
        size: { width: 32, height: 32 },
        count: 16,
      },
      controller.signal,
    ).catch((err: unknown) => err);
    expect(caught instanceof Error ? caught : "resolved").toBe(reason);
    expect(getReads()).toBeGreaterThanOrEqual(2);
    expect(getReads()).toBeLessThan(32);
  });

  it("refuses a non-empty output folder before running any job", async () => {
    const dbl = await startComfyDouble();
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-nonempty-"));
      cleanupDirs.push(scratch);
      const { png } = await makePng(16, 16, [120, 80, 40, 255]);
      const inputPng = join(scratch, "fox.png");
      await sharp(png).toFile(inputPng);
      await sharp(png).toFile(join(scratch, "existing.png"));
      await expect(
        runPicturesCli(
          [
            "redraw-neutral",
            "--input",
            inputPng,
            "--out",
            scratch,
            "--host",
            dbl.origin,
          ],
          AbortSignal.timeout(5000),
        ),
      ).rejects.toThrow();
      expect(dbl.getSubmittedGraph()).toBeNull();
    } finally {
      await dbl.close();
    }
  });

  it("CLI reads a transparent mask from its alpha channel", async () => {
    const dbl = await startComfyDouble();
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-alpha-mask-"));
      cleanupDirs.push(scratch);
      const { png: inputBuf } = await makePng(16, 16, [10, 20, 30, 255]);
      const inputPng = join(scratch, "input.png");
      await sharp(inputBuf).toFile(inputPng);

      const maskRgba = new Uint8Array(16 * 16 * 4);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const off = (y * 16 + x) * 4;
          maskRgba[off] = 255;
          maskRgba[off + 1] = 255;
          maskRgba[off + 2] = 255;
          maskRgba[off + 3] = x < 4 && y < 4 ? 255 : 0;
        }
      }
      const maskPng = join(scratch, "alpha-mask.png");
      await sharp(maskRgba, {
        raw: { width: 16, height: 16, channels: 4 },
      })
        .png()
        .toFile(maskPng);

      const outDir = join(scratch, "out-paint");
      await runPicturesCli(
        [
          "paint-in",
          "--input",
          inputPng,
          "--mask",
          maskPng,
          "--out",
          outDir,
          "--host",
          dbl.origin,
        ],
        AbortSignal.timeout(5000),
      );
      const outRaw = await sharp(join(outDir, "paint-in.png"))
        .ensureAlpha()
        .raw()
        .toBuffer();
      const untouchedOff = (12 * 16 + 12) * 4;
      expect(outRaw[untouchedOff]).toBe(10);
      expect(outRaw[untouchedOff + 1]).toBe(20);
      expect(outRaw[untouchedOff + 2]).toBe(30);
    } finally {
      await dbl.close();
    }
  });

  it("CLI reads an opaque mask from its first channel", async () => {
    const dbl = await startComfyDouble();
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-opaque-mask-"));
      cleanupDirs.push(scratch);
      const { png: inputBuf } = await makePng(16, 16, [10, 20, 30, 255]);
      const inputPng = join(scratch, "input.png");
      await sharp(inputBuf).toFile(inputPng);

      // Fully opaque RGBA mask where R=255 on top-left 4x4 and R=0 elsewhere (A=255 everywhere)
      const maskRgba = new Uint8Array(16 * 16 * 4);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const off = (y * 16 + x) * 4;
          const on = x < 4 && y < 4 ? 255 : 0;
          maskRgba[off] = on;
          maskRgba[off + 1] = on;
          maskRgba[off + 2] = on;
          maskRgba[off + 3] = 255;
        }
      }
      const maskPng = join(scratch, "opaque-mask.png");
      await sharp(maskRgba, {
        raw: { width: 16, height: 16, channels: 4 },
      })
        .png()
        .toFile(maskPng);

      const outDir = join(scratch, "out-paint");
      await runPicturesCli(
        [
          "paint-in",
          "--input",
          inputPng,
          "--mask",
          maskPng,
          "--out",
          outDir,
          "--host",
          dbl.origin,
        ],
        AbortSignal.timeout(5000),
      );
      const outRaw = await sharp(join(outDir, "paint-in.png"))
        .ensureAlpha()
        .raw()
        .toBuffer();
      const untouchedOff = (12 * 16 + 12) * 4;
      expect(outRaw[untouchedOff]).toBe(10);
      const paintedOff = (1 * 16 + 1) * 4;
      expect(outRaw[paintedOff]).toBe(200);
    } finally {
      await dbl.close();
    }
  });

  it("find-parts CLI asks for all 8 trial fox parts, reports 181,743 foreground and 85,118 unclaimed, and writes unclaimed.png", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const fgPath = join(fixturesDir, "fox-fg-alpha.webp");
    const fgMeta = await sharp(fgPath).metadata();
    const w = fgMeta.width;
    const h = fgMeta.height;

    const trialPrompts: readonly [string, string][] = [
      ["head", "fox head"],
      ["torso", "torso"],
      ["left-arm", "arm on the left of the image"],
      ["right-arm", "arm on the right of the image"],
      ["left-leg", "leg on the left of the image"],
      ["right-leg", "leg on the right of the image"],
      ["tail", "fox tail"],
      ["object", "yellow orb"],
    ];
    const partsByPrompt = new Map<string, Uint8Array>();
    for (const [name, prompt] of trialPrompts) {
      const pngBytes = await sharp(join(fixturesDir, `fox-sam-${name}.webp`))
        .png()
        .toBuffer();
      partsByPrompt.set(prompt, new Uint8Array(pngBytes));
    }

    const dbl = await startComfyDouble({ partsByPrompt });
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-find-parts-cli-"));
      cleanupDirs.push(scratch);
      const { png: inputPngBytes } = await makePng(w, h, [120, 80, 40, 255]);
      const inputPng = join(scratch, "fox.png");
      await sharp(inputPngBytes).toFile(inputPng);

      // Also write a transparent RGBA foreground PNG (with R=255 everywhere so channel 0 would fail)
      const { data: fgRaw, info: fgInfo } = await sharp(fgPath)
        .raw()
        .toBuffer({ resolveWithObject: true });
      const fgWithWhiteRgb = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        fgWithWhiteRgb[i * 4] = 255;
        fgWithWhiteRgb[i * 4 + 1] = 255;
        fgWithWhiteRgb[i * 4 + 2] = 255;
        fgWithWhiteRgb[i * 4 + 3] =
          fgInfo.channels === 4
            ? fgRaw[i * 4 + 3]!
            : fgRaw[i * fgInfo.channels]!;
      }
      const fgPng = join(scratch, "fox-fg.png");
      await sharp(fgWithWhiteRgb, {
        raw: { width: w, height: h, channels: 4 },
      })
        .png()
        .toFile(fgPng);

      const outDir = join(scratch, "out-parts");
      const report = await runPicturesCli(
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--out",
          outDir,
          "--host",
          dbl.origin,
        ],
        AbortSignal.timeout(10_000),
      );
      expect(report.files).toContain("unclaimed.png");
      const written = z
        .object({
          foregroundArea: z.number(),
          unclaimedArea: z.number(),
          parts: z.array(
            z.object({
              name: z.string(),
              state: z.string(),
              reasons: z.array(z.string()),
              rawArea: z.number(),
              claimedArea: z.number(),
              exclusiveArea: z.number(),
            }),
          ),
          overlaps: z.array(z.unknown()),
        })
        .parse(JSON.parse(readFileSync(join(outDir, "report.json"), "utf8")));
      expect(written.foregroundArea).toBe(181_743);
      expect(written.unclaimedArea).toBe(85_118);
      expect(written.parts?.length).toBe(8);
      expect(written.parts?.some((p) => p.name === "object")).toBe(true);
      expect(Array.isArray(written.overlaps)).toBe(true);
    } finally {
      await dbl.close();
    }
  });

  it("cutPartsWithEffects refuses three overlapping 2048x2048 boxes with shadow and glow before allocating", () => {
    const w = 2048;
    const h = 2048;
    const pic = { width: w, height: h, data: new Uint8Array(w * h * 4) };
    const shadow = { width: w, height: h, data: new Uint8Array(w * h * 4) };
    const glow = { width: w, height: h, data: new Uint8Array(w * h * 4) };
    const makeCornerMask = () => {
      const m = new Uint8Array(w * h);
      m[0] = 255;
      m[w * h - 1] = 255;
      return m;
    };
    expect(() =>
      cutPartsWithEffects({ picture: pic, effects: { shadow, glow } }, [
        { id: "a", mask: makeCornerMask() },
        { id: "b", mask: makeCornerMask() },
        { id: "c", mask: makeCornerMask() },
      ]),
    ).toThrow(/33,554,432/);
  });

  it("packCutParts returns rig packed refs accepted by readMotion and matching picture, shadow, and glow bytes", () => {
    const w = 16;
    const h = 16;
    const picData = new Uint8Array(w * h * 4);
    const shadowData = new Uint8Array(w * h * 4);
    const glowData = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        picData[off] = (x * 13 + y * 5 + 10) & 255;
        picData[off + 1] = (x * 7 + y * 11 + 20) & 255;
        picData[off + 2] = (x * 3 + y * 17 + 30) & 255;
        picData[off + 3] = 255;

        shadowData[off] = (x * 5 + y * 3 + 40) & 255;
        shadowData[off + 1] = 20;
        shadowData[off + 2] = 60;
        shadowData[off + 3] = 200;

        glowData[off] = 250;
        glowData[off + 1] = (x * 11 + y * 13 + 50) & 255;
        glowData[off + 2] = 180;
        glowData[off + 3] = 230;
      }
    }
    // Odd-sized ring 5x7 at (1, 1) with a hole at (3, 3..4)
    const ringMask = new Uint8Array(w * h);
    for (let y = 1; y < 8; y++) {
      for (let x = 1; x < 6; x++) {
        if (x === 3 && (y === 3 || y === 4)) continue;
        ringMask[y * w + x] = 255;
      }
    }
    // Odd-sized limb 3x5 at (9, 2)
    const limbMask = new Uint8Array(w * h);
    for (let y = 2; y < 7; y++) {
      for (let x = 9; x < 12; x++) {
        limbMask[y * w + x] = 255;
      }
    }

    const cut = cutPartsWithEffects(
      {
        picture: { width: w, height: h, data: picData },
        effects: {
          shadow: { width: w, height: h, data: shadowData },
          glow: { width: w, height: h, data: glowData },
        },
      },
      [
        { id: "ring", mask: ringMask },
        { id: "limb", mask: limbMask },
      ],
    );
    const packed = packCutParts(cut);
    assert.ok(packed.effects);

    const rigBuild = buildRig({
      target: { kind: "element", id: "char_el" },
      variant: {
        id: "v1",
        assetId: "p1",
        sourceId: "s0",
        crop: {
          source: { width: w, height: h },
          region: { x: 0, y: 0, width: w, height: h },
          output: { width: w, height: h },
        },
        pivot: { x: 8, y: 8 },
        effects: { shadow: "s1", glow: "g1" },
      },
      picture: { width: w, height: h, data: picData },
      effects: {
        shadow: { width: w, height: h, data: shadowData },
        glow: { width: w, height: h, data: glowData },
      },
      cuts: {
        pictureId: "packed_p",
        effects: { shadow: "packed_s", glow: "packed_g" },
        parts: cut.map((part) => ({
          id: part.id,
          region: part.region,
          picture: part.picture,
          ...(part.effects ? { effects: part.effects } : {}),
        })),
      },
    });

    const rigWithOurPacked = {
      ...rigBuild.rig,
      parts: rigBuild.rig.parts.map((part) => ({
        ...part,
        packed: packed.packedById[part.id],
      })),
    };
    const motionDoc = readMotion({
      schemaVersion: 1,
      rigs: [rigWithOurPacked],
      clips: [],
    });
    const acceptedRig = motionDoc.rigs[0]!;

    const extractRect = (
      buf: Uint8Array,
      strideW: number,
      r: { x: number; y: number; width: number; height: number },
    ) => {
      const out = new Uint8Array(r.width * r.height * 4);
      for (let ty = 0; ty < r.height; ty++) {
        const src = ((r.y + ty) * strideW + r.x) * 4;
        out.set(buf.subarray(src, src + r.width * 4), ty * r.width * 4);
      }
      return out;
    };

    for (const orig of cut) {
      const rigPart = acceptedRig.parts.find((p) => p.id === orig.id);
      assert.ok(rigPart?.packed);
      expect(rigPart.packed.size).toEqual(packed.size);
      const r = rigPart.packed.region;
      expect(extractRect(packed.picture.data, packed.size.width, r)).toEqual(
        orig.picture.data,
      );
      expect(
        extractRect(packed.effects.shadow.data, packed.size.width, r),
      ).toEqual(orig.effects!.shadow.data);
      expect(
        extractRect(packed.effects.glow.data, packed.size.width, r),
      ).toEqual(orig.effects!.glow.data);
    }
  });

  it("encodePackedPartsDeliveryVariants rejects with caller reason when cancelled", async () => {
    const p1 = new Uint8Array(8 * 8 * 4).fill(255);
    const packed = packCutParts([
      {
        id: "p1",
        region: { x: 0, y: 0, width: 8, height: 8 },
        picture: { width: 8, height: 8, data: p1 },
      },
      {
        id: "p2",
        region: { x: 0, y: 0, width: 8, height: 8 },
        picture: { width: 8, height: 8, data: p1 },
      },
    ]);
    const controller = new AbortController();
    const reason = new Error("caller-packed-cancel");
    controller.abort(reason);
    const caught = await encodePackedPartsDeliveryVariants(
      packed,
      controller.signal,
    ).catch((err: unknown) => err);
    expect(caught).toBe(reason);
  });

  it("packCoinFramesIntoSheet rejects with caller reason when cancelled from a timer", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const coinRaw = await sharp(join(fixturesDir, "coin-96.webp"))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const coinPic: PixelPicture = {
      width: coinRaw.info.width,
      height: coinRaw.info.height,
      data: new Uint8Array(coinRaw.data),
    };
    const controller = new AbortController();
    const reason = new Error("caller-coin-timer-cancel");
    // Fire after prepareCoinSource (~5ms) while inside the coin frame loop
    setTimeout(() => controller.abort(reason), 25);
    const caught = await packCoinFramesIntoSheet(
      coinPic,
      PROMPT_ID,
      "c1",
      { count: 60, side: 192 },
      controller.signal,
    ).catch((err: unknown) => err);
    expect(caught instanceof Error ? caught : "resolved").toBe(reason);
  });

  it("parseMakeFramesBurstResult rejects with caller reason when cancelled from a timer without resizing", async () => {
    const pictures = Array.from({ length: 25 }, (_, idx) => {
      const rgba = new Uint8Array(16 * 16 * 4);
      rgba[0] = (idx * 9 + 40) & 255;
      rgba[1] = 100;
      rgba[2] = 50;
      rgba[3] = 255;
      return {
        bytes: new Uint8Array(),
        rgba,
        format: "png" as const,
        size: { width: 16, height: 16 },
        filename: `f${String(idx)}.png`,
      };
    });
    const controller = new AbortController();
    const reason = new Error("caller-burst-noresize-cancel");
    setTimeout(() => controller.abort(reason), 0);
    const caught = await parseMakeFramesBurstResult(
      { promptId: PROMPT_ID, clientId: "c1", pictures },
      { count: 16 },
      controller.signal,
    ).catch((err: unknown) => err);
    expect(caught).toBe(reason);
  });

  it("runPicturesCli rejects with caller reason and emits no unhandledRejection when cancelled during a hung memory sample", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const dbl = await startComfyDouble({
      hangMemoryOnCall: 2,
      historyDelayMs: 3000,
      interruptDelayMs: 80,
    });
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-mem-cancel-"));
      cleanupDirs.push(scratch);
      const { png } = await makePng(16, 16, [120, 80, 40, 255]);
      const inputPng = join(scratch, "fox.png");
      await sharp(png).toFile(inputPng);

      const controller = new AbortController();
      const reason = new Error("caller-cli-cancel");
      setTimeout(() => controller.abort(reason), 1200);

      const caught = await runPicturesCli(
        [
          "redraw-neutral",
          "--input",
          inputPng,
          "--out",
          join(scratch, "out"),
          "--host",
          dbl.origin,
        ],
        controller.signal,
      ).catch((err: unknown) => err);
      await new Promise((r) => setTimeout(r, 50));
      expect(caught).toBe(reason);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await dbl.close();
    }
  }, 15_000);

  it("buildHalfSheetPixels refuses non-integer or zero columns and rows", async () => {
    for (const bad of [
      { columns: 0, rows: 1, width: 0, height: 6 },
      { columns: 0.5, rows: 1, width: 6, height: 6, cellW: 12 },
      { columns: 1, rows: 0, width: 6, height: 0 },
      { columns: 1, rows: 1.5, width: 6, height: 9 },
    ]) {
      const cellW = bad.cellW ?? 6;
      await expect(
        buildHalfSheetPixels({
          width: bad.width,
          height: bad.height,
          data: new Uint8Array(Math.max(0, bad.width * bad.height * 4)),
          columns: bad.columns,
          rows: bad.rows,
          cellSize: { width: cellW, height: 6 },
        }),
      ).rejects.toThrow();
    }
  });

  it("buildHalfPackedPartsPixels refuses mismatched atlas size", async () => {
    const pic8 = { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4) };
    await expect(
      buildHalfPackedPartsPixels({
        size: { width: 10, height: 8 },
        parts: [
          {
            id: "a",
            sourceRegion: { x: 0, y: 0, width: 4, height: 4 },
            packedRegion: { x: 2, y: 2, width: 4, height: 4 },
          },
        ],
        packedById: {
          a: {
            size: { width: 10, height: 8 },
            region: { x: 2, y: 2, width: 4, height: 4 },
          },
        },
        picture: pic8,
      }),
    ).rejects.toThrow();
  });

  it("buildHalfPackedPartsPixels refuses out-of-bounds part regions", async () => {
    const pic8 = { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4) };
    await expect(
      buildHalfPackedPartsPixels({
        size: { width: 8, height: 8 },
        parts: [
          {
            id: "oob",
            sourceRegion: { x: 0, y: 0, width: 8, height: 4 },
            packedRegion: { x: 2, y: 2, width: 8, height: 4 },
          },
        ],
        packedById: {
          oob: {
            size: { width: 8, height: 8 },
            region: { x: 2, y: 2, width: 8, height: 4 },
          },
        },
        picture: pic8,
      }),
    ).rejects.toThrow();
  });

  it("buildMakeFramesTurnJob refuses coin side outside 16..512 or non-integer", () => {
    for (const badSide of [15, 513, 32.5, 0, -16]) {
      expect(() =>
        buildMakeFramesTurnJob({
          prompt: "coin",
          size: { width: 32, height: 32 },
          count: 4,
          side: badSide,
        }),
      ).toThrow();
    }
  });

  it("library index does not export renderCoinFrame", () => {
    expect("renderCoinFrame" in PicturesApi).toBe(false);
  });

  it("buildRedrawNeutralPrompt matches the full trial text with pose sentences for the default fox list", () => {
    const prompt = buildRedrawNeutralPrompt([
      "head",
      "left arm",
      "right arm",
      "left leg",
      "right leg",
      "tail",
    ]);
    expect(prompt).toBe(
      "Redraw this very same character in a full-body straight front view suitable as a rig reference. " +
        "Both arms are in a relaxed A pose, angled down and out from the shoulders with open space between each elbow and the torso, hands empty and fully visible. " +
        "Both legs are separated with space between their feet. " +
        "Place any tail out to one side clear of clothing. " +
        "Keep these moving parts clearly separated with open space between them and the torso: head, left arm, right arm, left leg, right leg, tail. " +
        "Preserve the original expression, face markings, headwear, body proportions, clothing colors, belt, fabric trim, boots, and painterly lighting. " +
        "Same character scale with a full silhouette and margins, uniform neutral gray backdrop.",
    );
  });

  it("buildRedrawNeutralPrompt omits arm, leg, and tail pose sentences when none appear", () => {
    const prompt = buildRedrawNeutralPrompt(["head", "torso", "cape"]);
    expect(prompt).toBe(
      "Redraw this very same character in a full-body straight front view suitable as a rig reference. " +
        "Keep these moving parts clearly separated with open space between them and the torso: head, torso, cape. " +
        "Preserve the original expression, face markings, headwear, body proportions, clothing colors, belt, fabric trim, boots, and painterly lighting. " +
        "Same character scale with a full silhouette and margins, uniform neutral gray backdrop.",
    );
  });

  it("buildRedrawNeutralPrompt matches hyphenated left-arm and plurals while ignoring armor and legend", () => {
    const leftArmPrompt = buildRedrawNeutralPrompt(["left-arm"]);
    expect(leftArmPrompt).toBe(
      "Redraw this very same character in a full-body straight front view suitable as a rig reference. " +
        "Both arms are in a relaxed A pose, angled down and out from the shoulders with open space between each elbow and the torso, hands empty and fully visible. " +
        "Keep these moving parts clearly separated with open space between them and the torso: left-arm. " +
        "Preserve the original expression, face markings, headwear, body proportions, clothing colors, belt, fabric trim, boots, and painterly lighting. " +
        "Same character scale with a full silhouette and margins, uniform neutral gray backdrop.",
    );

    const armorLegendPrompt = buildRedrawNeutralPrompt(["armor", "legend"]);
    expect(armorLegendPrompt).toBe(
      "Redraw this very same character in a full-body straight front view suitable as a rig reference. " +
        "Keep these moving parts clearly separated with open space between them and the torso: armor, legend. " +
        "Preserve the original expression, face markings, headwear, body proportions, clothing colors, belt, fabric trim, boots, and painterly lighting. " +
        "Same character scale with a full silhouette and margins, uniform neutral gray backdrop.",
    );

    const pluralsPrompt = buildRedrawNeutralPrompt([
      "Left-Wings",
      "BOOTS",
      "Tails",
    ]);
    expect(pluralsPrompt).toContain("Both arms are in a relaxed A pose");
    expect(pluralsPrompt).toContain(
      "Both legs are separated with space between their feet.",
    );
    expect(pluralsPrompt).toContain(
      "Place any tail out to one side clear of clothing.",
    );
  });

  it("buildMakeFramesBurstJob uses the trial explosion-2 default negative prompt and seed 452103", () => {
    const job = buildMakeFramesBurstJob({
      prompt: "test burst",
      size: { width: 320, height: 320 },
      count: 16,
    });
    const graph = job.buildGraph("burst_run");
    expect(graph["5"]?.inputs.text).toBe(
      "persistent candle flame, fire droplet, emoji, fire logo, flat decal, cartoon shape, outline, solid colored background, camera movement, repeated burst, text",
    );
    expect(graph["8"]?.inputs.seed).toBe(452103);
  });

  it("make-frames CLI uses the trial explosion-2 default prompt, negative prompt, and seed", async () => {
    const burstFrame = (await makePng(320, 320, [240, 140, 40, 255])).png;
    const dbl = await startComfyDouble({
      outputSize: { width: 320, height: 320 },
      burstFrames: Array.from({ length: 25 }, () => burstFrame),
    });
    try {
      const scratch = mkdtempSync(join(tmpdir(), "pictures-burst-defaults-"));
      cleanupDirs.push(scratch);
      await runPicturesCli(
        [
          "make-frames",
          "--count",
          "16",
          "--width",
          "320",
          "--height",
          "320",
          "--out",
          join(scratch, "out"),
          "--host",
          dbl.origin,
        ],
        AbortSignal.timeout(15_000),
      );
      const graph = dbl.getSubmittedGraph();
      expect(graph?.["4"]?.inputs.text).toBe(
        "A small ground mine detonates into ONE sudden, fast, radial explosion of realistic turbulent yellow-orange fire and dark smoke, viewed as an isolated square game VFX sprite. The center is empty black at first, then a brief white flash expands immediately into a wide irregular starburst with flying sparks, rolling orange fire and a diffuse circular smoke cloud. Fire collapses and nearly disappears at the end. Entire burst fits within the frame. Fixed camera. Perfect uniform deep black backdrop, no surface or horizon. Photographic luminous combustion with soft thin smoke, no outline, no cartoon fire icon.",
      );
      expect(graph?.["5"]?.inputs.text).toBe(
        "persistent candle flame, fire droplet, emoji, fire logo, flat decal, cartoon shape, outline, solid colored background, camera movement, repeated burst, text",
      );
      expect(graph?.["8"]?.inputs.seed).toBe(452103);
    } finally {
      await dbl.close();
    }
  });

  it("buildFindPartsJob omits CLIPTextEncode and conditioning for a pointed part while keeping both for a text-only part beside it", async () => {
    const { rgba } = await makePng(32, 32, [0, 0, 0, 255]);
    const job = await buildFindPartsJob({
      picture: { width: 32, height: 32, data: rgba },
      parts: [
        {
          name: "left-arm",
          prompt: "arm on the left of the image",
          positivePoints: [{ x: 6, y: 14 }],
          negativePoints: [{ x: 24, y: 14 }],
        },
        {
          name: "right-arm",
          prompt: "arm on the right of the image",
        },
        {
          name: "tail",
          prompt: "fox tail",
          positivePoints: [],
          negativePoints: [],
        },
      ],
    });
    const graph = job.buildGraph("parts_mixed");
    // Part 0 (left-arm, pointed): no CLIPTextEncode and no conditioning
    expect(graph["10"]).toBeUndefined();
    expect(graph["11"]?.class_type).toBe("SAM3_Detect");
    expect("conditioning" in (graph["11"]?.inputs ?? {})).toBe(false);
    expect(graph["11"]?.inputs.positive_coords).toBe('[{"x":6,"y":14}]');
    expect(graph["11"]?.inputs.negative_coords).toBe('[{"x":24,"y":14}]');

    // Part 1 (right-arm, no points): keeps CLIPTextEncode and conditioning
    expect(graph["20"]?.class_type).toBe("CLIPTextEncode");
    expect(graph["20"]?.inputs.text).toBe("arm on the right of the image");
    expect(graph["21"]?.class_type).toBe("SAM3_Detect");
    expect(graph["21"]?.inputs.conditioning).toEqual(["20", 0]);
    expect("positive_coords" in (graph["21"]?.inputs ?? {})).toBe(false);

    // Part 2 (tail, empty lists count as none): keeps CLIPTextEncode and conditioning
    expect(graph["30"]?.class_type).toBe("CLIPTextEncode");
    expect(graph["30"]?.inputs.text).toBe("fox tail");
    expect(graph["31"]?.inputs.conditioning).toEqual(["30", 0]);
    expect("positive_coords" in (graph["31"]?.inputs ?? {})).toBe(false);
    expect("negative_coords" in (graph["31"]?.inputs ?? {})).toBe(false);
  });

  it("buildFindPartsJob rejects negative points without a positive point", async () => {
    const { rgba } = await makePng(32, 32, [0, 0, 0, 255]);
    for (const part of [
      { name: "left-arm", negativePoints: [{ x: 10, y: 10 }] },
      {
        name: "left-arm",
        positivePoints: [],
        negativePoints: [{ x: 10, y: 10 }],
      },
    ]) {
      await expect(
        buildFindPartsJob({
          picture: { width: 32, height: 32, data: rgba },
          parts: [part],
        }),
      ).rejects.toMatchObject({ kind: "failed" });
    }
  });

  it("assemblePartMasks checks sides: right way round, wrong way round, missing counterpart, unasked counterpart, duplicate, points confirm, points missed, and negative point hit", () => {
    const size = { width: 10, height: 4 };
    const fg = new Uint8Array(size.width * size.height).fill(255);
    const makeRect = (x0: number, x1: number, y0 = 0, y1 = 4) => {
      const rgba = new Uint8Array(size.width * size.height * 4);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * size.width + x) * 4;
          rgba[off] = 255;
          rgba[off + 3] = 255;
        }
      }
      return rgba;
    };
    const leftRegion = makeRect(0, 3);
    const rightRegion = makeRect(7, 10);
    const emptyRegion = new Uint8Array(size.width * size.height * 4);

    // 1. Right way round (including mixed-case "Right wing" / "Left wing")
    const rightWay = assemblePartMasks(
      [
        { name: "Left wing", rgba: leftRegion },
        { name: "Right wing", rgba: rightRegion },
      ],
      size,
      fg,
    );
    expect(
      rightWay.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "Left wing", state: "found", reasons: [] },
      { name: "Right wing", state: "found", reasons: [] },
    ]);

    // 2. Wrong way round: both unclear with side-contradicted, masks NOT swapped
    const wrongWay = assemblePartMasks(
      [
        { name: "left-arm", rgba: rightRegion },
        { name: "right-arm", rgba: leftRegion },
      ],
      size,
      fg,
    );
    expect(
      wrongWay.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "unclear", reasons: ["side-contradicted"] },
      { name: "right-arm", state: "unclear", reasons: ["side-contradicted"] },
    ]);
    // Verify masks were not swapped: left-arm still claims x=7..9, right-arm still claims x=0..2
    expect(wrongWay.parts[0]!.claimedMask[7]).toBe(255);
    expect(wrongWay.parts[0]!.claimedMask[0]).toBe(0);
    expect(wrongWay.parts[1]!.claimedMask[0]).toBe(255);
    expect(wrongWay.parts[1]!.claimedMask[7]).toBe(0);

    // 3. Counterpart missing
    const missingCounterpart = assemblePartMasks(
      [
        { name: "left-arm", rgba: leftRegion },
        { name: "right-arm", rgba: emptyRegion },
      ],
      size,
      fg,
    );
    expect(
      missingCounterpart.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "unclear", reasons: ["side-unconfirmed"] },
      { name: "right-arm", state: "missing", reasons: [] },
    ]);

    // 4. Counterpart not asked for
    const unaskedCounterpart = assemblePartMasks(
      [{ name: "left-arm", rgba: leftRegion }],
      size,
      fg,
    );
    expect(
      unaskedCounterpart.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "unclear", reasons: ["side-unconfirmed"] },
    ]);

    // 5. Duplicate left/right counterparts
    const duplicateSides = assemblePartMasks(
      [
        { name: "left-leg", rgba: rightRegion },
        { name: "right-leg", rgba: rightRegion },
      ],
      size,
      fg,
    );
    expect(
      duplicateSides.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      {
        name: "left-leg",
        state: "unclear",
        reasons: ["duplicate", "mostly-shared", "side-unconfirmed"],
      },
      {
        name: "right-leg",
        state: "unclear",
        reasons: ["duplicate", "mostly-shared", "side-unconfirmed"],
      },
    ]);

    // 6. Points confirm one of two contradicted parts
    const oneConfirmed = assemblePartMasks(
      [
        {
          name: "left-arm",
          rgba: rightRegion,
          positivePoints: [{ x: 8, y: 1 }],
        },
        { name: "right-arm", rgba: leftRegion },
      ],
      size,
      fg,
    );
    expect(
      oneConfirmed.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "found", reasons: [] },
      { name: "right-arm", state: "unclear", reasons: ["side-contradicted"] },
    ]);

    // 7. Points missed (both sided and unsided)
    const pointsMissed = assemblePartMasks(
      [
        {
          name: "left-arm",
          rgba: leftRegion,
          positivePoints: [{ x: 8, y: 1 }],
        },
        {
          name: "head",
          rgba: rightRegion,
          positivePoints: [{ x: 1, y: 1 }],
        },
      ],
      size,
      fg,
    );
    expect(
      pointsMissed.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "unclear", reasons: ["points-missed"] },
      { name: "head", state: "unclear", reasons: ["points-missed"] },
    ]);

    // 8. Negative point hit (both sided and unsided, plus clamping/rounding check)
    const negativeHit = assemblePartMasks(
      [
        {
          name: "left-arm",
          rgba: leftRegion,
          positivePoints: [{ x: 0.2, y: 1.2 }],
          negativePoints: [{ x: 1.9, y: 1.1 }],
        },
        {
          name: "torso",
          rgba: rightRegion,
          positivePoints: [{ x: 8, y: 1 }],
          negativePoints: [{ x: 9.4, y: 2 }],
        },
      ],
      size,
      fg,
    );
    expect(
      negativeHit.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "unclear", reasons: ["points-missed"] },
      { name: "torso", state: "unclear", reasons: ["points-missed"] },
    ]);
  });

  it("assemblePartMasks marks recorded fox swapped arms as unclear with side-contradicted", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const loadMask = async (name: string) => {
      const { data, info } = await sharp(join(fixturesDir, name))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const out = new Uint8Array(info.width * info.height);
      for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels]!;
      return { width: info.width, height: info.height, data: out };
    };
    const toRgba = (mask: Uint8Array) => {
      const rgba = new Uint8Array(mask.length * 4);
      for (let i = 0; i < mask.length; i++) {
        rgba[i * 4] = mask[i]!;
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    };
    const foxFg = await loadMask("fox-fg-alpha.webp");
    const foxNames = [
      "head",
      "torso",
      "left-arm",
      "right-arm",
      "left-leg",
      "right-leg",
      "tail",
      "object",
    ];
    const foxMasks = await Promise.all(
      foxNames.map(async (name) => ({
        name,
        rgba: toRgba((await loadMask(`fox-sam-${name}.webp`)).data),
      })),
    );
    const foxResult = assemblePartMasks(
      foxMasks,
      { width: foxFg.width, height: foxFg.height },
      foxFg.data,
    );
    const byName = new Map(foxResult.parts.map((p) => [p.name, p]));
    expect(byName.get("left-arm")?.state).toBe("unclear");
    expect(byName.get("left-arm")?.reasons).toEqual(["side-contradicted"]);
    expect(byName.get("right-arm")?.state).toBe("unclear");
    expect(byName.get("right-arm")?.reasons).toEqual(["side-contradicted"]);
    expect(byName.get("left-leg")?.reasons).toEqual([
      "duplicate",
      "mostly-shared",
      "side-unconfirmed",
    ]);
    expect(byName.get("right-leg")?.reasons).toEqual([
      "duplicate",
      "mostly-shared",
      "side-unconfirmed",
    ]);
    expect(byName.get("head")?.state).toBe("found");
    expect(byName.get("head")?.reasons).toEqual([]);
  });

  it("find-parts CLI accepts --points, omits text node for pointed part, writes reasons, and rejects unknown names or out-of-bounds points", async () => {
    const w = 16;
    const h = 16;
    const makeSideMaskPng = async (x0: number, x1: number) => {
      const rgba = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * w + x) * 4;
          rgba[off] = 255;
          rgba[off + 1] = 255;
          rgba[off + 2] = 255;
          rgba[off + 3] = 255;
        }
      }
      return new Uint8Array(
        await sharp(rgba, { raw: { width: w, height: h, channels: 4 } })
          .png()
          .toBuffer(),
      );
    };
    const leftMask = await makeSideMaskPng(0, 6);
    const rightMask = await makeSideMaskPng(10, 16);

    const scratch = mkdtempSync(join(tmpdir(), "pictures-cli-points-"));
    cleanupDirs.push(scratch);
    const inputPng = join(scratch, "in.png");
    const fgPng = join(scratch, "fg.png");
    await sharp((await makePng(w, h, [120, 80, 40, 255])).png).toFile(inputPng);
    await sharp((await makePng(w, h, [255, 255, 255, 255])).png).toFile(fgPng);

    // Valid points file: left-arm has points, right-arm uses text
    const validPointsFile = join(scratch, "points-valid.json");
    writeFileSync(
      validPointsFile,
      JSON.stringify({
        "left-arm": {
          positive: [{ x: 2, y: 8 }],
          negative: [{ x: 12, y: 8 }],
        },
      }),
    );

    const dbl = await startComfyDouble({
      outputSize: { width: w, height: h },
      partsByPrompt: new Map([["arm on the right of the image", rightMask]]),
      partsByPositiveCoords: new Map([['[{"x":2,"y":8}]', leftMask]]),
    });
    try {
      const outDir = join(scratch, "out-valid");
      const report = await runPicturesCli(
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--parts",
          "left-arm,right-arm",
          "--points",
          validPointsFile,
          "--out",
          outDir,
          "--host",
          dbl.origin,
        ],
        AbortSignal.timeout(10_000),
      );
      const graph = dbl.getSubmittedGraph();
      expect(graph?.["10"]).toBeUndefined();
      expect("conditioning" in (graph?.["11"]?.inputs ?? {})).toBe(false);
      expect(graph?.["11"]?.inputs.positive_coords).toBe('[{"x":2,"y":8}]');
      expect(graph?.["11"]?.inputs.negative_coords).toBe('[{"x":12,"y":8}]');
      expect(graph?.["20"]?.class_type).toBe("CLIPTextEncode");
      expect(graph?.["21"]?.inputs.conditioning).toEqual(["20", 0]);

      const written = z
        .object({
          parts: z.array(
            z.object({
              name: z.string(),
              state: z.string(),
              reasons: z.array(z.string()),
            }),
          ),
        })
        .parse(JSON.parse(readFileSync(join(outDir, "report.json"), "utf8")));
      expect(
        written.parts.map((p) => ({
          name: p.name,
          state: p.state,
          reasons: p.reasons,
        })),
      ).toEqual([
        { name: "left-arm", state: "found", reasons: [] },
        { name: "right-arm", state: "found", reasons: [] },
      ]);
      expect(
        report.parts?.map((p) => ({
          name: p.name,
          state: p.state,
          reasons: p.reasons,
        })),
      ).toEqual([
        { name: "left-arm", state: "found", reasons: [] },
        { name: "right-arm", state: "found", reasons: [] },
      ]);

      // Unknown part name
      const unknownPointsFile = join(scratch, "points-unknown.json");
      writeFileSync(
        unknownPointsFile,
        JSON.stringify({ "mystery-fin": { positive: [{ x: 2, y: 2 }] } }),
      );
      await expect(
        runPicturesCli(
          [
            "find-parts",
            "--input",
            inputPng,
            "--foreground",
            fgPng,
            "--parts",
            "left-arm,right-arm",
            "--points",
            unknownPointsFile,
            "--out",
            join(scratch, "out-unknown"),
            "--host",
            dbl.origin,
          ],
          AbortSignal.timeout(10_000),
        ),
      ).rejects.toThrow(/mystery-fin|unknown/i);

      // Point outside the picture
      const outsidePointsFile = join(scratch, "points-outside.json");
      writeFileSync(
        outsidePointsFile,
        JSON.stringify({ "left-arm": { positive: [{ x: 16, y: 2 }] } }),
      );
      await expect(
        runPicturesCli(
          [
            "find-parts",
            "--input",
            inputPng,
            "--foreground",
            fgPng,
            "--parts",
            "left-arm,right-arm",
            "--points",
            outsidePointsFile,
            "--out",
            join(scratch, "out-outside"),
            "--host",
            dbl.origin,
          ],
          AbortSignal.timeout(10_000),
        ),
      ).rejects.toThrow(/outside|bounds/i);

      // Malformed JSON file
      const malformedPointsFile = join(scratch, "points-bad.json");
      writeFileSync(malformedPointsFile, "{ not json");
      await expect(
        runPicturesCli(
          [
            "find-parts",
            "--input",
            inputPng,
            "--foreground",
            fgPng,
            "--parts",
            "left-arm,right-arm",
            "--points",
            malformedPointsFile,
            "--out",
            join(scratch, "out-bad"),
            "--host",
            dbl.origin,
          ],
          AbortSignal.timeout(10_000),
        ),
      ).rejects.toThrow(/points/i);
    } finally {
      await dbl.close();
    }
  });

  it("assemblePartMasks: tail mask as left-arm with missed point does not confirm right-arm", async () => {
    const fixturesDir = join(import.meta.dirname, "fixtures");
    const loadMask = async (name: string) => {
      const { data, info } = await sharp(join(fixturesDir, name))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const out = new Uint8Array(info.width * info.height);
      for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels]!;
      return { width: info.width, height: info.height, data: out };
    };
    const toRgba = (mask: Uint8Array) => {
      const rgba = new Uint8Array(mask.length * 4);
      for (let i = 0; i < mask.length; i++) {
        rgba[i * 4] = mask[i]!;
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    };
    const foxFg = await loadMask("fox-fg-alpha.webp");
    const tailMask = await loadMask("fox-sam-tail.webp");
    // Place a right-arm mask strictly to the right of tail so center order alone would look valid
    const rightMask = new Uint8Array(foxFg.width * foxFg.height);
    for (let y = 250; y < 380; y++) {
      for (let x = 500; x < 620; x++) {
        if (foxFg.data[y * foxFg.width + x]! > 15) {
          rightMask[y * foxFg.width + x] = 255;
        }
      }
    }
    // Positive point at (0, 0) misses the tail mask
    const assembled = assemblePartMasks(
      [
        {
          name: "left-arm",
          rgba: toRgba(tailMask.data),
          positivePoints: [{ x: 0, y: 0 }],
        },
        { name: "right-arm", rgba: toRgba(rightMask) },
      ],
      { width: foxFg.width, height: foxFg.height },
      foxFg.data,
    );
    expect(
      assembled.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "unclear", reasons: ["points-missed"] },
      { name: "right-arm", state: "unclear", reasons: ["side-unconfirmed"] },
    ]);
  });

  it("assemblePartMasks: counterpart duplicating a third part confirms nothing", () => {
    const size = { width: 10, height: 4 };
    const fg = new Uint8Array(size.width * size.height).fill(255);
    const makeRect = (x0: number, x1: number) => {
      const rgba = new Uint8Array(size.width * size.height * 4);
      for (let y = 0; y < size.height; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * size.width + x) * 4;
          rgba[off] = 255;
          rgba[off + 3] = 255;
        }
      }
      return rgba;
    };
    const leftRegion = makeRect(0, 3);
    const rightRegion = makeRect(7, 10);
    const assembled = assemblePartMasks(
      [
        { name: "left-arm", rgba: leftRegion },
        { name: "right-arm", rgba: rightRegion },
        { name: "sleeve", rgba: rightRegion },
      ],
      size,
      fg,
    );
    const byName = new Map(assembled.parts.map((p) => [p.name, p]));
    expect(byName.get("left-arm")?.state).toBe("unclear");
    expect(byName.get("left-arm")?.reasons).toEqual(["side-unconfirmed"]);
    expect(byName.get("right-arm")?.state).toBe("unclear");
    expect(byName.get("right-arm")?.reasons).toContain("duplicate");
  });

  it("buildFindPartsJob and assemblePartMasks reject case-insensitive duplicate names like Right-arm beside right-arm", async () => {
    const { rgba } = await makePng(16, 16, [0, 0, 0, 255]);
    await expect(
      buildFindPartsJob({
        picture: { width: 16, height: 16, data: rgba },
        parts: [{ name: "Right-arm" }, { name: "right-arm" }],
      }),
    ).rejects.toMatchObject({ kind: "failed" });

    expect(() =>
      assemblePartMasks(
        [
          { name: "Right-arm", rgba },
          { name: "right-arm", rgba },
        ],
        { width: 16, height: 16 },
      ),
    ).toThrow(/unique/i);
  });

  it("assemblePartMasks marks a name with more than one side word (left-arm-left) side-unconfirmed without points", () => {
    const size = { width: 10, height: 4 };
    const fg = new Uint8Array(size.width * size.height).fill(255);
    const makeRect = (x0: number, x1: number) => {
      const rgba = new Uint8Array(size.width * size.height * 4);
      for (let y = 0; y < size.height; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * size.width + x) * 4;
          rgba[off] = 255;
          rgba[off + 3] = 255;
        }
      }
      return rgba;
    };
    const assembled = assemblePartMasks(
      [
        { name: "left-arm-left", rgba: makeRect(0, 3) },
        { name: "right-arm-right", rgba: makeRect(7, 10) },
      ],
      size,
      fg,
    );
    expect(
      assembled.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      {
        name: "left-arm-left",
        state: "unclear",
        reasons: ["side-unconfirmed"],
      },
      {
        name: "right-arm-right",
        state: "unclear",
        reasons: ["side-unconfirmed"],
      },
    ]);
  });

  it("assemblePartMasks: a one-pixel scrap confirms neither side (side-unconfirmed)", () => {
    const size = { width: 10, height: 4 };
    const fg = new Uint8Array(size.width * size.height).fill(255);
    const scrap = new Uint8Array(size.width * size.height * 4);
    scrap[0] = 255;
    scrap[3] = 255; // 1 pixel at (0, 0)
    const bigRight = new Uint8Array(size.width * size.height * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 5; x < 10; x++) {
        const off = (y * size.width + x) * 4;
        bigRight[off] = 255;
        bigRight[off + 3] = 255; // 20 pixels (ratio 1/20 = 0.05 < 0.1)
      }
    }
    const assembled = assemblePartMasks(
      [
        { name: "left-arm", rgba: scrap },
        { name: "right-arm", rgba: bigRight },
      ],
      size,
      fg,
    );
    expect(
      assembled.parts.map((p) => ({
        name: p.name,
        state: p.state,
        reasons: p.reasons,
      })),
    ).toEqual([
      { name: "left-arm", state: "unclear", reasons: ["side-unconfirmed"] },
      { name: "right-arm", state: "unclear", reasons: ["side-unconfirmed"] },
    ]);
  });

  it("CLI rejects --points as the last argument, empty flag values, or another flag as value before submitting anything", async () => {
    const w = 16;
    const h = 16;
    const scratch = mkdtempSync(join(tmpdir(), "pictures-cli-flags-"));
    cleanupDirs.push(scratch);
    const inputPng = join(scratch, "in.png");
    const fgPng = join(scratch, "fg.png");
    await sharp((await makePng(w, h, [120, 80, 40, 255])).png).toFile(inputPng);
    await sharp((await makePng(w, h, [255, 255, 255, 255])).png).toFile(fgPng);

    const dbl = await startComfyDouble({ outputSize: { width: w, height: h } });
    try {
      const badArgvs: readonly (readonly string[])[] = [
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--out",
          join(scratch, "out-last"),
          "--host",
          dbl.origin,
          "--points",
        ],
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--points",
          "",
          "--out",
          join(scratch, "out-empty"),
          "--host",
          dbl.origin,
        ],
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--points",
          "--out",
          join(scratch, "out-flagval"),
          "--host",
          dbl.origin,
        ],
        ["coin", "--out", "--host", dbl.origin],
      ];
      for (const argv of badArgvs) {
        await expect(
          runPicturesCli(argv, AbortSignal.timeout(10_000)),
        ).rejects.toThrow(/flag|value/i);
      }
      expect(dbl.getUploadCount()).toBe(0);
      expect(dbl.getPromptCount()).toBe(0);
    } finally {
      await dbl.close();
    }
  });

  it("find-parts CLI carries a fractional missed point (rounding vs flooring) all the way into returned result and report.json", async () => {
    const w = 16;
    const h = 16;
    const makeSideMaskPng = async (x0: number, x1: number) => {
      const rgba = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * w + x) * 4;
          rgba[off] = 255;
          rgba[off + 1] = 255;
          rgba[off + 2] = 255;
          rgba[off + 3] = 255;
        }
      }
      return new Uint8Array(
        await sharp(rgba, { raw: { width: w, height: h, channels: 4 } })
          .png()
          .toBuffer(),
      );
    };
    // leftMask covers x = 0..3 only; x = 3.6 rounds to 4 (MISS) whereas flooring to 3 would HIT
    const leftMask = await makeSideMaskPng(0, 4);
    const rightMask = await makeSideMaskPng(10, 16);

    const scratch = mkdtempSync(join(tmpdir(), "pictures-cli-frac-"));
    cleanupDirs.push(scratch);
    const inputPng = join(scratch, "in.png");
    const fgPng = join(scratch, "fg.png");
    await sharp((await makePng(w, h, [120, 80, 40, 255])).png).toFile(inputPng);
    await sharp((await makePng(w, h, [255, 255, 255, 255])).png).toFile(fgPng);

    const pointsFile = join(scratch, "points-frac.json");
    writeFileSync(
      pointsFile,
      JSON.stringify({
        "left-arm": { positive: [{ x: 3.6, y: 8 }] },
      }),
    );

    const dbl = await startComfyDouble({
      outputSize: { width: w, height: h },
      partsByPrompt: new Map([["arm on the right of the image", rightMask]]),
      partsByPositiveCoords: new Map([
        ['[{"x":4,"y":8}]', leftMask],
        ['[{"x":3,"y":8}]', leftMask],
      ]),
    });
    try {
      const outDir = join(scratch, "out-frac");
      const report = await runPicturesCli(
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--parts",
          "left-arm,right-arm",
          "--points",
          pointsFile,
          "--out",
          outDir,
          "--host",
          dbl.origin,
        ],
        AbortSignal.timeout(10_000),
      );
      const expectedParts = [
        { name: "left-arm", state: "unclear", reasons: ["points-missed"] },
        { name: "right-arm", state: "unclear", reasons: ["side-unconfirmed"] },
      ];
      expect(
        report.parts?.map((p) => ({
          name: p.name,
          state: p.state,
          reasons: p.reasons,
        })),
      ).toEqual(expectedParts);

      const written = z
        .object({
          parts: z.array(
            z.object({
              name: z.string(),
              state: z.string(),
              reasons: z.array(z.string()),
            }),
          ),
        })
        .parse(JSON.parse(readFileSync(join(outDir, "report.json"), "utf8")));
      expect(written.parts).toEqual(expectedParts);
    } finally {
      await dbl.close();
    }
  });

  it("CLI rejects repeated flags such as --points valid.json --points and --points valid.json --points '' before submitting anything", async () => {
    const w = 16;
    const h = 16;
    const scratch = mkdtempSync(join(tmpdir(), "pictures-cli-dup-flags-"));
    cleanupDirs.push(scratch);
    const inputPng = join(scratch, "in.png");
    const fgPng = join(scratch, "fg.png");
    const validPointsFile = join(scratch, "valid.json");
    await sharp((await makePng(w, h, [120, 80, 40, 255])).png).toFile(inputPng);
    await sharp((await makePng(w, h, [255, 255, 255, 255])).png).toFile(fgPng);
    writeFileSync(
      validPointsFile,
      JSON.stringify({ "left-arm": { positive: [{ x: 2, y: 8 }] } }),
    );

    const dbl = await startComfyDouble({ outputSize: { width: w, height: h } });
    try {
      const repeatedArgvs: readonly (readonly string[])[] = [
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--parts",
          "left-arm,right-arm",
          "--points",
          validPointsFile,
          "--points",
          "--out",
          join(scratch, "out-dup-bare"),
          "--host",
          dbl.origin,
        ],
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--parts",
          "left-arm,right-arm",
          "--out",
          join(scratch, "out-dup-end"),
          "--host",
          dbl.origin,
          "--points",
          validPointsFile,
          "--points",
        ],
        [
          "find-parts",
          "--input",
          inputPng,
          "--foreground",
          fgPng,
          "--parts",
          "left-arm,right-arm",
          "--out",
          join(scratch, "out-dup-empty"),
          "--host",
          dbl.origin,
          "--points",
          validPointsFile,
          "--points",
          "",
        ],
      ];
      for (const argv of repeatedArgvs) {
        await expect(
          runPicturesCli(argv, AbortSignal.timeout(10_000)),
        ).rejects.toThrow(/repeated|more than once|duplicate/i);
      }
      expect(dbl.getUploadCount()).toBe(0);
      expect(dbl.getPromptCount()).toBe(0);
    } finally {
      await dbl.close();
    }
  });
});
