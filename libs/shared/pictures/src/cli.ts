import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { createImageHost, IMAGE_HOST_LIMITS } from "@slotbench/image-host";
import sharp from "sharp";
import { z } from "zod";
import { encodeDeliveryVariants } from "./delivery.js";
import { findParts, PART_SIDE_CONVENTION } from "./find-parts.js";
import { makeFramesBurst } from "./make-frames.js";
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
}

export interface CliRunReport {
  readonly command: string;
  readonly jobId: string;
  readonly jobVersion: number;
  readonly promptId: string;
  readonly durationMs: number;
  readonly memory: CliMemorySample;
  readonly files: readonly string[];
}

async function readVramStats(
  hostOrigin: string,
  signal: AbortSignal,
): Promise<{ total: number | null; free: number | null }> {
  try {
    const response = await fetch(new URL("/system_stats", hostOrigin), {
      signal,
      redirect: "error",
    });
    if (!response.ok) return { total: null, free: null };
    const parsed = SystemStatsSchema.safeParse(await response.json());
    const dev = parsed.success ? parsed.data.devices?.[0] : undefined;
    return {
      total: dev?.vram_total ?? null,
      free: dev?.vram_free ?? null,
    };
  } catch {
    return { total: null, free: null };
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
  for (let i = 0; i < pixelCount; i++) {
    out[i] = data[i * info.channels]!;
  }
  return { width: info.width, height: info.height, data: out };
}

function parseFlag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
}

export async function runPicturesCli(
  argv: readonly string[],
  signal: AbortSignal = AbortSignal.timeout(900_000),
): Promise<CliRunReport> {
  const command = argv[0];
  const outDir = parseFlag(argv, "--out");
  const hostOrigin = parseFlag(argv, "--host") ?? "http://127.0.0.1:8188";
  if (!command || !outDir) {
    throw new Error(
      "Usage: <redraw-neutral|find-parts|paint-in|make-frames> --out <dir> [--host <url>] [--input <png>] [--mask <png>]",
    );
  }

  await mkdir(outDir, { recursive: true });
  const host = createImageHost(hostOrigin, { timeoutMs: 900_000 });
  const beforeMem = await readVramStats(hostOrigin, signal);
  const startedAt = performance.now();
  const files: string[] = [];
  let jobId: string;
  let jobVersion: number;
  let promptId: string;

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
    const partsRaw =
      parseFlag(argv, "--parts") ??
      "head,torso,left-arm,right-arm,left-leg,right-leg,tail";
    const queries = partsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name) => ({ name }));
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
    const fps = Number(parseFlag(argv, "--fps") ?? "24");
    const width = Number(parseFlag(argv, "--width") ?? "320");
    const height = Number(parseFlag(argv, "--height") ?? "320");
    const prompt =
      parseFlag(argv, "--prompt") ??
      "A single stylized fantasy arcade fire explosion effect on a perfectly pure black background. Static front view, locked camera, centered and contained in frame.";
    const result = await makeFramesBurst(
      host,
      {
        prompt,
        size: { width, height },
        count,
        fps,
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

    const delivery = await encodeDeliveryVariants({
      width: result.width,
      height: result.height,
      data: result.rgba,
    });
    await writeFile(join(outDir, "frames-sheet-full.webp"), delivery.full.webp);
    await writeFile(join(outDir, "frames-sheet-full.avif"), delivery.full.avif);
    await writeFile(join(outDir, "frames-sheet-half.webp"), delivery.half.webp);
    await writeFile(join(outDir, "frames-sheet-half.avif"), delivery.half.avif);
    files.push(
      "frames-sheet-full.webp",
      "frames-sheet-full.avif",
      "frames-sheet-half.webp",
      "frames-sheet-half.avif",
    );
  } else {
    throw new Error(`Unknown command: ${command}`);
  }

  const durationMs = Math.round(performance.now() - startedAt);
  const afterMem = await readVramStats(hostOrigin, signal);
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
    },
    files,
  };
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
