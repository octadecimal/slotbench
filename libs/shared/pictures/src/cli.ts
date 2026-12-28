import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  createImageHost,
  IMAGE_HOST_LIMITS,
  ImageHostError,
} from "@slotbench/image-host";
import sharp from "sharp";
import { z } from "zod";
import { encodeSheetDeliveryVariants } from "./delivery.js";
import {
  findParts,
  PART_SIDE_CONVENTION,
  type PartQuery,
  type PartUnclearReason,
} from "./find-parts.js";
import { makeFramesBurst, makeFramesTurn } from "./make-frames.js";
import { paintIn } from "./paint-in.js";
import { redrawNeutral } from "./redraw-neutral.js";
import type { MaskPicture, PixelPicture } from "./types.js";

const SystemStatsSchema = z.object({
  devices: z
    .array(
      z.object({
        name: z.string().optional(),
        vram_total: z.number().optional(),
        vram_free: z.number().optional(),
      }),
    )
    .optional(),
});

export interface CliMemorySample {
  readonly vramTotalBytes: number | null;
  readonly vramFreeBeforeBytes: number | null;
  readonly vramFreeAfterBytes: number | null;
  readonly vramUsedDeltaBytes: number | null;
  readonly highestSeenInSamplesBytes: number | null;
  readonly sampleCount: number;
  readonly failedSamples: number;
  readonly note?: string;
}

export interface CliPartSummary {
  readonly name: string;
  readonly state: "found" | "unclear" | "missing";
  readonly reasons: readonly PartUnclearReason[];
  readonly rawArea: number;
  readonly claimedArea: number;
  readonly exclusiveArea: number;
}

export interface CliOverlapSummary {
  readonly parts: readonly [string, string];
  readonly sharedArea: number;
  readonly unionArea: number;
  readonly ratio: number;
  readonly duplicate: boolean;
}

export interface CliRunReport {
  readonly command: string;
  readonly jobId: string;
  readonly jobVersion: number;
  readonly promptId: string;
  readonly durationMs: number;
  readonly memory: CliMemorySample;
  readonly files: readonly string[];
  readonly foregroundArea?: number;
  readonly unclaimedArea?: number;
  readonly parts?: readonly CliPartSummary[];
  readonly overlaps?: readonly CliOverlapSummary[];
  readonly duplicatePairs?: readonly CliOverlapSummary[];
}

const TRIAL_FOX_PART_PROMPTS: Readonly<Record<string, string>> = {
  head: "fox head",
  torso: "torso",
  "left-arm": "arm on the left of the image",
  "right-arm": "arm on the right of the image",
  "left-leg": "leg on the left of the image",
  "right-leg": "leg on the right of the image",
  tail: "fox tail",
  object: "yellow orb",
};

const DEFAULT_FOX_PART_NAMES = Object.keys(TRIAL_FOX_PART_PROMPTS);

const DEFAULT_BURST_PROMPT =
  "A small ground mine detonates into ONE sudden, fast, radial explosion of realistic turbulent yellow-orange fire and dark smoke, viewed as an isolated square game VFX sprite. The center is empty black at first, then a brief white flash expands immediately into a wide irregular starburst with flying sparks, rolling orange fire and a diffuse circular smoke cloud. Fire collapses and nearly disappears at the end. Entire burst fits within the frame. Fixed camera. Perfect uniform deep black backdrop, no surface or horizon. Photographic luminous combustion with soft thin smoke, no outline, no cartoon fire icon.";

const CliPointSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
});

const CliPartPointsSchema = z.strictObject({
  positive: z.array(CliPointSchema).max(32).optional(),
  negative: z.array(CliPointSchema).max(32).optional(),
});

const CliPointsFileSchema = z.record(z.string().min(1), CliPartPointsSchema);

async function readPointsFile(
  path: string,
  allowedParts: readonly string[],
  size: { readonly width: number; readonly height: number },
): Promise<ReadonlyMap<string, z.infer<typeof CliPartPointsSchema>>> {
  let rawText: string;
  try {
    rawText = await readFile(path, "utf8");
  } catch (error: unknown) {
    throw new Error(
      `Could not read points file "${path}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch (error: unknown) {
    throw new Error(`Malformed JSON in points file "${path}"`, {
      cause: error,
    });
  }
  const parsed = CliPointsFileSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new Error(
      `Invalid points file "${path}": expected an object mapping part names to { positive?: [{x, y}], negative?: [{x, y}] }`,
    );
  }
  const allowed = new Set(allowedParts);
  const map = new Map<string, z.infer<typeof CliPartPointsSchema>>();
  for (const [partName, entry] of Object.entries(parsed.data)) {
    if (!allowed.has(partName)) {
      throw new Error(
        `Unknown part name "${partName}" in points file "${path}"`,
      );
    }
    for (const [kind, list] of [
      ["positive", entry.positive],
      ["negative", entry.negative],
    ] as const) {
      if (!list) continue;
      for (const pt of list) {
        if (pt.x < 0 || pt.x >= size.width || pt.y < 0 || pt.y >= size.height) {
          throw new Error(
            `Point (${String(pt.x)}, ${String(pt.y)}) in ${kind} list for part "${partName}" is outside picture bounds (${String(size.width)}x${String(size.height)})`,
          );
        }
      }
    }
    map.set(partName, entry);
  }
  return map;
}

function validateCheckedOrigin(endpoint: string): URL {
  if (
    typeof endpoint !== "string" ||
    endpoint.includes("\\") ||
    !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(endpoint)
  ) {
    throw new ImageHostError("failed", "Expected a trusted image host origin");
  }
  const parsed = new URL(endpoint);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new ImageHostError("failed", "Expected a trusted image host origin");
  }
  return new URL(parsed.origin);
}

async function readBoundedJson(
  url: URL,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetch(url, {
    signal,
    redirect: "error",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`HTTP ${String(response.status)}`);
  }
  const limit = IMAGE_HOST_LIMITS.maxJsonBytes;
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > limit) {
    await response.body.cancel();
    throw new Error("Memory sample exceeded 512 KiB limit");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const chunk: unknown = next.value;
      if (!(chunk instanceof Uint8Array)) {
        await reader.cancel();
        throw new Error("Unexpected stream chunk");
      }
      size += chunk.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("Memory sample exceeded 512 KiB limit");
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

async function readVramStats(
  origin: URL,
  signal: AbortSignal,
): Promise<{
  ok: boolean;
  total: number | null;
  free: number | null;
  used: number | null;
}> {
  signal.throwIfAborted();
  try {
    const raw = await readBoundedJson(new URL("/system_stats", origin), signal);
    const parsed = SystemStatsSchema.safeParse(raw);
    const dev = parsed.success ? parsed.data.devices?.[0] : undefined;
    if (
      dev?.vram_total === undefined ||
      dev.vram_free === undefined ||
      !Number.isFinite(dev.vram_total) ||
      !Number.isFinite(dev.vram_free)
    ) {
      return { ok: false, total: null, free: null, used: null };
    }
    return {
      ok: true,
      total: dev.vram_total,
      free: dev.vram_free,
      used: dev.vram_total - dev.vram_free,
    };
  } catch {
    if (signal.aborted) {
      throw signal.reason;
    }
    return { ok: false, total: null, free: null, used: null };
  }
}

async function readDecodedPicture(path: string): Promise<PixelPicture> {
  const { data, info } = await sharp(path, {
    limitInputPixels: IMAGE_HOST_LIMITS.maxPixelsPerPicture,
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data),
  };
}

async function readDecodedMask(path: string): Promise<MaskPicture> {
  const { data, info } = await sharp(path, {
    limitInputPixels: IMAGE_HOST_LIMITS.maxPixelsPerPicture,
  })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixelCount = info.width * info.height;
  const out = new Uint8Array(pixelCount);
  let channel = 0;
  if (info.channels === 4) {
    for (let i = 0; i < pixelCount; i++) {
      if (data[i * 4 + 3]! < 255) {
        channel = 3;
        break;
      }
    }
  }
  for (let i = 0; i < pixelCount; i++) {
    out[i] = data[i * info.channels + channel]!;
  }
  return { width: info.width, height: info.height, data: out };
}

function isFlagToken(token: string): boolean {
  return /^--|^-[a-zA-Z]/.test(token);
}

function parseFlag(args: readonly string[], name: string): string | undefined {
  let found: string | undefined;
  let i = 1;
  while (i < args.length) {
    const token = args[i]!;
    const next = args[i + 1];
    if (token === name) {
      if (found !== undefined) {
        throw new Error(`Flag "${name}" must not be repeated`);
      }
      if (next === undefined || next.trim() === "" || isFlagToken(next)) {
        throw new Error(`Flag "${name}" requires a non-empty value`);
      }
      found = next;
      i += 2;
    } else if (isFlagToken(token)) {
      i += next !== undefined && !isFlagToken(next) ? 2 : 1;
    } else {
      i += 1;
    }
  }
  return found;
}

const COMMAND_FLAGS: Readonly<Record<string, readonly string[]>> = {
  "redraw-neutral": ["--input", "--parts"],
  "find-parts": ["--input", "--foreground", "--parts", "--points"],
  "paint-in": ["--input", "--mask", "--prompt"],
  "make-frames": ["--count", "--fps", "--width", "--height", "--prompt"],
  coin: ["--count", "--fps", "--width", "--height", "--frame-size", "--prompt"],
};

export async function runPicturesCli(
  argv: readonly string[],
  signal: AbortSignal = AbortSignal.timeout(900_000),
): Promise<CliRunReport> {
  signal.throwIfAborted();
  const command = argv[0];
  const outDir = parseFlag(argv, "--out");
  const hostOrigin = parseFlag(argv, "--host") ?? "http://127.0.0.1:8188";
  if (!command || !outDir) {
    throw new Error(
      "Usage: <redraw-neutral|find-parts|paint-in|make-frames|coin> --out <dir> [--host <url>] [--input <png>] [--mask <png>] [--foreground <png>] [--points <file.json>]",
    );
  }
  const commandFlags = COMMAND_FLAGS[command];
  if (commandFlags) {
    for (const flag of commandFlags) {
      parseFlag(argv, flag);
    }
  }

  const origin = validateCheckedOrigin(hostOrigin);
  const host = createImageHost(origin.origin, { timeoutMs: 900_000 });

  let existingEntries: string[] = [];
  try {
    existingEntries = await readdir(outDir);
  } catch (error: unknown) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    ) {
      throw error;
    }
  }
  if (existingEntries.length > 0) {
    throw new Error(`Output directory must be new or empty: ${outDir}`);
  }
  await mkdir(outDir, { recursive: true });

  let highestSeenInSamplesBytes: number | null = null;
  let sampleCount = 0;
  let failedSamples = 0;

  const recordSample = (sample: { ok: boolean; used: number | null }): void => {
    sampleCount++;
    if (!sample.ok || sample.used === null) {
      failedSamples++;
      return;
    }
    if (
      highestSeenInSamplesBytes === null ||
      sample.used > highestSeenInSamplesBytes
    ) {
      highestSeenInSamplesBytes = sample.used;
    }
  };

  const beforeMem = await readVramStats(origin, signal);
  recordSample(beforeMem);

  const samplerController = new AbortController();
  const samplerSignal = AbortSignal.any([signal, samplerController.signal]);
  const samplerLoop = (async () => {
    while (!samplerSignal.aborted) {
      try {
        await delay(1000, undefined, { signal: samplerSignal });
      } catch {
        break;
      }
      if (samplerSignal.aborted) break;
      try {
        const sample = await readVramStats(origin, samplerSignal);
        recordSample(sample);
      } catch {
        break;
      }
    }
  })();
  void samplerLoop.catch(() => undefined);

  const startedAt = performance.now();
  const files: string[] = [];
  let jobId: string;
  let jobVersion: number;
  let promptId: string;
  let findPartsReportFields: Partial<
    Pick<
      CliRunReport,
      | "foregroundArea"
      | "unclaimedArea"
      | "parts"
      | "overlaps"
      | "duplicatePairs"
    >
  > = {};

  try {
    if (command === "redraw-neutral") {
      const inputPath = parseFlag(argv, "--input");
      if (!inputPath) throw new Error("redraw-neutral requires --input <png>");
      const picture = await readDecodedPicture(inputPath);
      const partsRaw =
        parseFlag(argv, "--parts") ??
        "head,left arm,right arm,left leg,right leg,tail";
      const result = await redrawNeutral(
        host,
        {
          picture,
          moveParts: partsRaw
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        },
        signal,
      );
      jobId = result.job.id;
      jobVersion = result.job.version;
      promptId = result.promptId;
      for (const candidate of result.candidates) {
        const name = `redraw-seed-${String(candidate.seed)}.png`;
        await writeFile(join(outDir, name), candidate.picture.bytes);
        files.push(name);
      }
    } else if (command === "find-parts") {
      const inputPath = parseFlag(argv, "--input");
      if (!inputPath) throw new Error("find-parts requires --input <png>");
      const picture = await readDecodedPicture(inputPath);
      const fgPath = parseFlag(argv, "--foreground");
      const foregroundMask = fgPath ? await readDecodedMask(fgPath) : undefined;
      if (
        foregroundMask &&
        (foregroundMask.width !== picture.width ||
          foregroundMask.height !== picture.height)
      ) {
        throw new Error(
          `Foreground mask dimensions (${String(foregroundMask.width)}x${String(foregroundMask.height)}) do not match picture dimensions (${String(picture.width)}x${String(picture.height)})`,
        );
      }
      const partsFlag = parseFlag(argv, "--parts");
      const partNames = partsFlag
        ? partsFlag
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : DEFAULT_FOX_PART_NAMES;
      const pointsPath = parseFlag(argv, "--points");
      const pointsByPart = pointsPath
        ? await readPointsFile(pointsPath, partNames, {
            width: picture.width,
            height: picture.height,
          })
        : undefined;
      const queries: PartQuery[] = partNames.map((name) => {
        const prompt = TRIAL_FOX_PART_PROMPTS[name];
        const pts = pointsByPart?.get(name);
        return {
          name,
          ...(prompt ? { prompt } : {}),
          ...(pts?.positive !== undefined
            ? { positivePoints: pts.positive }
            : {}),
          ...(pts?.negative !== undefined
            ? { negativePoints: pts.negative }
            : {}),
        };
      });
      const result = await findParts(
        host,
        {
          picture,
          parts: queries,
          sideConvention: PART_SIDE_CONVENTION,
          ...(foregroundMask ? { foregroundMask } : {}),
        },
        signal,
      );
      jobId = result.job.id;
      jobVersion = result.job.version;
      promptId = result.promptId;
      for (const part of result.parts) {
        const name = `part-${part.name}.png`;
        const buf = await sharp(part.claimedMask, {
          raw: { width: picture.width, height: picture.height, channels: 1 },
        })
          .png()
          .toBuffer();
        await writeFile(join(outDir, name), buf);
        files.push(name);
      }
      const unclaimedBuf = await sharp(result.unclaimed.mask, {
        raw: { width: picture.width, height: picture.height, channels: 1 },
      })
        .png()
        .toBuffer();
      await writeFile(join(outDir, "unclaimed.png"), unclaimedBuf);
      files.push("unclaimed.png");
      findPartsReportFields = {
        foregroundArea: result.foregroundArea,
        unclaimedArea: result.unclaimed.area,
        parts: result.parts.map((p) => ({
          name: p.name,
          state: p.state,
          reasons: p.reasons,
          rawArea: p.rawArea,
          claimedArea: p.claimedArea,
          exclusiveArea: p.exclusiveArea,
        })),
        overlaps: result.overlaps.map((o) => ({
          parts: o.parts,
          sharedArea: o.sharedArea,
          unionArea: o.unionArea,
          ratio: o.ratio,
          duplicate: o.duplicate,
        })),
        duplicatePairs: result.duplicatePairs.map((o) => ({
          parts: o.parts,
          sharedArea: o.sharedArea,
          unionArea: o.unionArea,
          ratio: o.ratio,
          duplicate: o.duplicate,
        })),
      };
    } else if (command === "paint-in") {
      const inputPath = parseFlag(argv, "--input");
      const maskPath = parseFlag(argv, "--mask");
      if (!inputPath || !maskPath) {
        throw new Error("paint-in requires --input <png> and --mask <png>");
      }
      const picture = await readDecodedPicture(inputPath);
      const mask = await readDecodedMask(maskPath);
      if (mask.width !== picture.width || mask.height !== picture.height) {
        throw new Error(
          `Mask dimensions (${String(mask.width)}x${String(mask.height)}) do not match picture dimensions (${String(picture.width)}x${String(picture.height)})`,
        );
      }
      const prompt =
        parseFlag(argv, "--prompt") ??
        "Continue the adjacent clothing fabric and shading behind the removed part.";
      const result = await paintIn(
        host,
        {
          picture,
          mask,
          prompt,
        },
        signal,
      );
      jobId = result.job.id;
      jobVersion = result.job.version;
      promptId = result.promptId;
      const outPng = await sharp(result.rgba, {
        raw: {
          width: result.size.width,
          height: result.size.height,
          channels: 4,
        },
      })
        .png()
        .toBuffer();
      await writeFile(join(outDir, "paint-in.png"), outPng);
      files.push("paint-in.png");
    } else if (command === "make-frames") {
      const count = Number(parseFlag(argv, "--count") ?? "16");
      const fpsArg = parseFlag(argv, "--fps");
      const width = Number(parseFlag(argv, "--width") ?? "320");
      const height = Number(parseFlag(argv, "--height") ?? "320");
      const prompt = parseFlag(argv, "--prompt") ?? DEFAULT_BURST_PROMPT;
      const result = await makeFramesBurst(
        host,
        {
          prompt,
          size: { width, height },
          count,
          ...(fpsArg !== undefined ? { fps: Number(fpsArg) } : {}),
        },
        signal,
      );
      jobId = result.job.id;
      jobVersion = result.job.version;
      promptId = result.promptId;
      const sheetPng = await sharp(result.rgba, {
        raw: { width: result.width, height: result.height, channels: 4 },
      })
        .png()
        .toBuffer();
      await writeFile(join(outDir, "frames-sheet.png"), sheetPng);
      files.push("frames-sheet.png");

      const delivery = await encodeSheetDeliveryVariants(
        {
          width: result.width,
          height: result.height,
          data: result.rgba,
          columns: result.columns,
          rows: result.rows,
          cellSize: result.cellSize,
        },
        signal,
      );
      await writeFile(
        join(outDir, "frames-sheet-full.webp"),
        delivery.full.webp,
      );
      await writeFile(
        join(outDir, "frames-sheet-full.avif"),
        delivery.full.avif,
      );
      await writeFile(
        join(outDir, "frames-sheet-half.webp"),
        delivery.half.webp,
      );
      await writeFile(
        join(outDir, "frames-sheet-half.avif"),
        delivery.half.avif,
      );
      files.push(
        "frames-sheet-full.webp",
        "frames-sheet-full.avif",
        "frames-sheet-half.webp",
        "frames-sheet-half.avif",
      );
    } else if (command === "coin") {
      const count = Number(parseFlag(argv, "--count") ?? "12");
      const fpsArg = parseFlag(argv, "--fps");
      const width = Number(parseFlag(argv, "--width") ?? "768");
      const height = Number(parseFlag(argv, "--height") ?? "768");
      const side = Number(parseFlag(argv, "--frame-size") ?? "64");
      const prompt =
        parseFlag(argv, "--prompt") ??
        "A single round thick gold casino coin seen perfectly face-on, embossed original eight-point sun in relief, bright metallic highlights and ridged rim, isolated on a uniform flat dark slate background.";
      const result = await makeFramesTurn(
        host,
        {
          prompt,
          size: { width, height },
          side,
          count,
          ...(fpsArg !== undefined ? { fps: Number(fpsArg) } : {}),
        },
        signal,
      );
      jobId = result.job.id;
      jobVersion = result.job.version;
      promptId = result.promptId;
      const sheetPng = await sharp(result.rgba, {
        raw: { width: result.width, height: result.height, channels: 4 },
      })
        .png()
        .toBuffer();
      await writeFile(join(outDir, "coin-sheet.png"), sheetPng);
      files.push("coin-sheet.png");

      const delivery = await encodeSheetDeliveryVariants(
        {
          width: result.width,
          height: result.height,
          data: result.rgba,
          columns: result.columns,
          rows: result.rows,
          cellSize: result.cellSize,
        },
        signal,
      );
      await writeFile(join(outDir, "coin-sheet-full.webp"), delivery.full.webp);
      await writeFile(join(outDir, "coin-sheet-full.avif"), delivery.full.avif);
      await writeFile(join(outDir, "coin-sheet-half.webp"), delivery.half.webp);
      await writeFile(join(outDir, "coin-sheet-half.avif"), delivery.half.avif);
      files.push(
        "coin-sheet-full.webp",
        "coin-sheet-full.avif",
        "coin-sheet-half.webp",
        "coin-sheet-half.avif",
      );
    } else {
      throw new Error(`Unknown command: ${command}`);
    }
  } catch (error: unknown) {
    if (signal.aborted) {
      throw signal.reason;
    }
    throw error;
  } finally {
    samplerController.abort();
    await samplerLoop;
  }

  signal.throwIfAborted();
  const durationMs = Math.round(performance.now() - startedAt);
  const afterMem = await readVramStats(origin, signal);
  recordSample(afterMem);
  signal.throwIfAborted();

  const vramUsedDeltaBytes =
    beforeMem.free !== null && afterMem.free !== null
      ? beforeMem.free - afterMem.free
      : null;

  const report: CliRunReport = {
    command,
    jobId,
    jobVersion,
    promptId,
    durationMs,
    memory: {
      vramTotalBytes: afterMem.total ?? beforeMem.total,
      vramFreeBeforeBytes: beforeMem.free,
      vramFreeAfterBytes: afterMem.free,
      vramUsedDeltaBytes,
      highestSeenInSamplesBytes,
      sampleCount,
      failedSamples,
      ...(failedSamples > 0
        ? {
            note: `${String(failedSamples)} of ${String(sampleCount)} memory samples failed`,
          }
        : {}),
    },
    files,
    ...findPartsReportFields,
  };
  signal.throwIfAborted();
  await writeFile(
    join(outDir, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  return report;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runPicturesCli(process.argv.slice(2))
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
