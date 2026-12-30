import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  BACKGROUND_REMOVAL_FILES,
  BACKGROUND_REMOVAL_MODEL,
} from "@slotbench/image-host";
import {
  MAKE_FRAMES_BURST_MODELS,
  MAKE_FRAMES_TURN_MODEL,
} from "@slotbench/pictures";
import sharp from "sharp";
import { z } from "zod";

export type FakePictureMakerFailMode =
  | "none"
  | "away-start"
  | "away-mid"
  | "lost-answer"
  | "wrong-picture"
  | "too-large"
  | "blank-version-3"
  | "edge-version-3"
  | "still-version-3";

export interface RecordedPromptSubmission {
  readonly promptId: string;
  readonly clientId: string;
  readonly jobKind: "turn" | "burst" | "birefnet";
  readonly promptText?: string;
  readonly negativeText?: string;
  readonly seed?: number;
}

export interface FakePictureMakerOptions {
  readonly delayMs?: number;
  readonly queueDepth?: number;
  /** Number of GET /queue reads before an externally queued item drains by 1 (0 = manual only). */
  readonly queueDrainAfterPolls?: number;
  readonly failMode?: FakePictureMakerFailMode;
  readonly burstVariants?: readonly (
    "ok" | "blank" | "still" | "edge" | "no-spread"
  )[];
}

export interface FakePictureMakerHandle {
  readonly origin: string;
  readonly port: number;
  setDelayMs(ms: number): void;
  setQueueDepth(depth: number): void;
  setFailMode(mode: FakePictureMakerFailMode): void;
  /** Holds incoming GET /queue responses until `releaseQueue()` is called. */
  holdQueue(): void;
  /** Resolves once at least `minCount` GET /queue requests are waiting at the gate, or rejects after `timeoutMs`. */
  waitForHeldQueue(minCount?: number, timeoutMs?: number): Promise<void>;
  /** Releases all held GET /queue responses and clears the gate. */
  releaseQueue(): void;
  /** Destroys the TCP socket on the next `count` GET /queue requests (simulating a dropped keep-alive connection). */
  dropNextQueueSockets(count: number): void;
  /** Overrides the raw JSON body returned by GET /queue (pass null to restore normal response). */
  setRawQueueBody(raw: string | null): void;
  /** Optional callback invoked synchronously when a generation job is submitted to POST /prompt. */
  onGenerationSubmit(cb: ((count: number) => void) | null): void;
  getStats(): {
    readonly totalPromptPosts: number;
    readonly generationSubmissions: readonly RecordedPromptSubmission[];
    readonly backgroundRemovalSubmissions: readonly RecordedPromptSubmission[];
    readonly queueReads: number;
    readonly queueMutateRequests: number;
    readonly interruptRequests: number;
    readonly uploadRequests: number;
  };
  resetStats(): void;
  close(): Promise<void>;
}

const promptBodySchema = z.object({
  client_id: z.string(),
  prompt: z.record(
    z.string(),
    z.object({
      class_type: z.string(),
      inputs: z.record(z.string(), z.unknown()),
    }),
  ),
});

interface StoredJobResult {
  readonly promptId: string;
  readonly clientId: string;
  readonly graph: Record<
    string,
    { readonly class_type: string; readonly inputs: Record<string, unknown> }
  >;
  readonly outputNode: string;
  readonly readyAt: number;
  readonly files: readonly {
    readonly filename: string;
    readonly png: Buffer;
    readonly oversizedHeader?: number;
  }[];
  readonly failOnHistory?: "lost-answer";
}

function hslToRgb(
  hDeg: number,
  s: number,
  l: number,
): readonly [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const h = ((hDeg % 360) + 360) % 360;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r: number;
  let g: number;
  let b: number;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

async function renderFakeTurnPng(
  width: number,
  height: number,
  seed: number,
  variant: "ok" | "blank" | "edge",
): Promise<Buffer> {
  const data = new Uint8Array(width * height * 4);
  // Uniform cool gray backdrop (#82898c) so BiRefNet mask cleanly separates subject.
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 0x82;
    data[i + 1] = 0x89;
    data[i + 2] = 0x8c;
    data[i + 3] = 255;
  }
  if (variant !== "blank") {
    const cx = width / 2;
    const cy = height / 2;
    const radius =
      variant === "edge"
        ? Math.min(width, height) * 0.54
        : Math.min(width, height) * 0.36;
    const hue = 36 + ((seed * 37) % 50) - 20;
    const [br, bg, bb] = hslToRgb(hue, 0.85, 0.55);
    const [lr, lg, lb] = hslToRgb(hue + 8, 0.9, 0.72);
    const spokes = 6 + (seed % 4);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const d = Math.hypot(dx, dy);
        if (d <= radius) {
          const idx = (y * width + x) * 4;
          const ang = Math.atan2(dy, dx);
          const ridge = 0.5 + 0.5 * Math.cos(ang * spokes);
          const inner = d < radius * 0.76 && d > radius * 0.28 && ridge > 0.55;
          const rim = d > radius * 0.86;
          data[idx] = rim ? Math.round(br * 0.75) : inner ? lr : br;
          data[idx + 1] = rim ? Math.round(bg * 0.75) : inner ? lg : bg;
          data[idx + 2] = rim ? Math.round(bb * 0.75) : inner ? lb : bb;
          data[idx + 3] = 255;
        }
      }
    }
  }
  return sharp(Buffer.from(data), { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

async function renderFakeMaskFromUploaded(
  uploadedPng: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  const decoded = await sharp(uploadedPng)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = decoded.info.width;
  const h = decoded.info.height;
  const mask = new Uint8Array(w * h * 4);
  for (let i = 0; i < decoded.data.length; i += 4) {
    const r = decoded.data[i] ?? 0;
    const g = decoded.data[i + 1] ?? 0;
    const b = decoded.data[i + 2] ?? 0;
    const isBackdrop =
      Math.abs(r - 0x82) <= 4 &&
      Math.abs(g - 0x89) <= 4 &&
      Math.abs(b - 0x8c) <= 4;
    const v = isBackdrop ? 0 : 255;
    mask[i] = v;
    mask[i + 1] = v;
    mask[i + 2] = v;
    mask[i + 3] = 255;
  }
  if (w !== width || h !== height) {
    return sharp(Buffer.from(mask), {
      raw: { width: w, height: h, channels: 4 },
    })
      .resize(width, height, { fit: "fill" })
      .png({ compressionLevel: 1 })
      .toBuffer();
  }
  return sharp(Buffer.from(mask), { raw: { width: w, height: h, channels: 4 } })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

async function renderFakeBurstFrames(
  width: number,
  height: number,
  count: number,
  seed: number,
  variant: NonNullable<FakePictureMakerOptions["burstVariants"]>[number],
): Promise<readonly Buffer[]> {
  const frames: Buffer[] = [];
  const cx = width / 2;
  const cy = height / 2;
  const hue = (24 + ((seed * 53) % 320)) % 360;
  const [cr, cg, cb] = hslToRgb(hue, 0.95, 0.62);
  const rays = 5 + (seed % 5);
  const side = Math.min(width, height);

  for (let f = 0; f < count; f += 1) {
    const data = new Uint8Array(width * height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    if (variant !== "blank") {
      // Wan 2.1 drops first 3 frames, so advance meaningfully from frame 3..count-1.
      const t = f < 3 ? 0.05 : (f - 3) / Math.max(1, count - 4);
      const growth = Math.min(1, t / 0.52);
      const fade = Math.min(1, (1 - t) / 0.48);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          const d = Math.hypot(dx, dy);
          const ang = Math.atan2(dy, dx);
          const idx = (y * width + x) * 4;
          if (variant === "still") {
            const r = side * (0.18 + 0.004 * Math.sin(t * 6));
            if (d <= r) {
              const s = 1 - d / Math.max(1, r);
              data[idx] = Math.round(cr * s);
              data[idx + 1] = Math.round(cg * s);
              data[idx + 2] = Math.round(cb * s);
            }
          } else if (variant === "no-spread") {
            if (d <= side * 0.35) {
              const brightness = Math.round(255 * (1 - t));
              data.fill(brightness, idx, idx + 3);
            }
          } else {
            const lobe = 1 + 0.08 * Math.cos(ang * rays + seed);
            const peak = variant === "edge" ? 0.6 : 0.34;
            const outer = side * (0.1 + (peak - 0.1) * growth) * lobe;
            const inner = side * Math.max(0, 0.32 * t - 0.12);
            if (d <= outer && d >= inner) {
              const band = Math.max(1, (outer - inner) / 2);
              const mid = (outer + inner) / 2;
              const strength =
                fade * Math.max(0.65, 1 - Math.abs(d - mid) / band);
              data[idx] = Math.min(255, Math.round(cr * strength));
              data[idx + 1] = Math.min(255, Math.round(cg * strength));
              data[idx + 2] = Math.min(255, Math.round(cb * strength));
            }
          }
        }
      }
    }
    frames.push(
      await sharp(Buffer.from(data), { raw: { width, height, channels: 4 } })
        .png({ compressionLevel: 1 })
        .toBuffer(),
    );
  }
  return frames;
}

function readStream(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function buildObjectInfo(
  nodeName: string,
): Record<string, unknown> | undefined {
  switch (nodeName) {
    case "CheckpointLoaderSimple":
      return {
        CheckpointLoaderSimple: {
          input: {
            required: { ckpt_name: [[MAKE_FRAMES_TURN_MODEL]] },
          },
        },
      };
    case "UNETLoader":
      return {
        UNETLoader: {
          input: {
            required: { unet_name: [[MAKE_FRAMES_BURST_MODELS.unet]] },
          },
        },
      };
    case "CLIPLoader":
      return {
        CLIPLoader: {
          input: {
            required: { clip_name: [[MAKE_FRAMES_BURST_MODELS.clip]] },
          },
        },
      };
    case "VAELoader":
      return {
        VAELoader: {
          input: {
            required: { vae_name: [[MAKE_FRAMES_BURST_MODELS.vae]] },
          },
        },
      };
    case "BiRefNetRMBG":
      return {
        BiRefNetRMBG: {
          input: {
            required: { model: [[BACKGROUND_REMOVAL_MODEL]] },
          },
        },
      };
    case "CLIPTextEncode":
    case "FluxGuidance":
    case "EmptySD3LatentImage":
    case "EmptyHunyuanLatentVideo":
    case "ModelSamplingSD3":
    case "KSampler":
    case "VAEDecode":
    case "SaveImage":
    case "LoadImage":
    case "MaskToImage":
      return {
        [nodeName]: {
          input: { required: {} },
        },
      };
    default:
      return undefined;
  }
}

function buildModelsList(folder: string): readonly string[] {
  switch (folder) {
    case "checkpoints":
      return [MAKE_FRAMES_TURN_MODEL];
    case "diffusion_models":
      return [MAKE_FRAMES_BURST_MODELS.unet];
    case "text_encoders":
      return [MAKE_FRAMES_BURST_MODELS.clip];
    case "vae":
      return [MAKE_FRAMES_BURST_MODELS.vae];
    case "rmbg":
      return BACKGROUND_REMOVAL_FILES.map((f) => f.file);
    default:
      return [];
  }
}

function parseUploadedImage(
  rawBody: Buffer,
  contentType: string,
): { readonly filename: string; readonly bytes: Buffer } | undefined {
  const match = /boundary=([^\s;]+)/i.exec(contentType);
  if (!match?.[1]) return undefined;
  const boundary = match[1].replace(/^"|"$/g, "");
  const sep = Buffer.from(`--${boundary}`);
  const start = rawBody.indexOf(sep);
  if (start === -1) return undefined;
  const headerEnd = rawBody.indexOf(Buffer.from("\r\n\r\n"), start);
  if (headerEnd === -1) return undefined;
  const headersText = rawBody.subarray(start, headerEnd).toString("utf8");
  const nameMatch = /filename="([^"]+)"/.exec(headersText);
  if (!nameMatch?.[1]) return undefined;
  const dataStart = headerEnd + 4;
  const nextBoundary = rawBody.indexOf(sep, dataStart);
  if (nextBoundary === -1) return undefined;
  // Trim trailing CRLF before next boundary
  const dataEnd =
    nextBoundary >= 2 &&
    rawBody[nextBoundary - 2] === 0x0d &&
    rawBody[nextBoundary - 1] === 0x0a
      ? nextBoundary - 2
      : nextBoundary;
  return {
    filename: nameMatch[1],
    bytes: rawBody.subarray(dataStart, dataEnd),
  };
}

/**
 * Starts a local loopback stand-in for ComfyUI that speaks the exact wire protocol
 * expected by `@slotbench/image-host`, supporting slow, busy, away, lost-answer,
 * wrong-picture, too-large, and quality-failure scenarios without touching any GPU.
 */
export async function startFakePictureMaker(
  options: FakePictureMakerOptions = {},
): Promise<FakePictureMakerHandle> {
  let delayMs = options.delayMs ?? 0;
  let queueDepth = options.queueDepth ?? 0;
  const queueDrainAfterPolls = options.queueDrainAfterPolls ?? 0;
  let pollsSinceDrain = 0;
  let failMode: FakePictureMakerFailMode = options.failMode ?? "none";

  let totalPromptPosts = 0;
  let completedGenerations = 0;
  let queueReads = 0;
  let queueMutateRequests = 0;
  let interruptRequests = 0;
  let uploadRequests = 0;
  const generationSubmissions: RecordedPromptSubmission[] = [];
  const backgroundRemovalSubmissions: RecordedPromptSubmission[] = [];

  const uploadedImages = new Map<string, Buffer>();
  const jobs = new Map<string, StoredJobResult>();
  const viewedGenerationPrompts = new Set<string>();
  const filesByName = new Map<
    string,
    {
      readonly png: Buffer;
      readonly oversizedHeader?: number;
      readonly promptId?: string;
      readonly isLastOfGeneration?: boolean;
    }
  >();

  let queueGateHeld = false;
  let remainingQueueSocketDrops = 0;
  const queueWaiters: (() => void)[] = [];
  let heldQueueNotify: {
    readonly minCount: number;
    readonly resolve: () => void;
    readonly reject: (err: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  let rawQueueBody: string | null = null;
  let onGenSubmitCb: ((count: number) => void) | null = null;

  const isAwayNow = (): boolean => {
    if (failMode === "away-start") return true;
    if (failMode === "away-mid" && completedGenerations >= 1) {
      return true;
    }
    return false;
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = urlObj.pathname;
      const method = req.method ?? "GET";

      if (path === "/interrupt") {
        interruptRequests += 1;
        sendJson(res, 200, { ok: true });
        return;
      }

      if (path === "/queue") {
        if (method !== "GET") {
          queueMutateRequests += 1;
          sendJson(res, 405, { error: "read-only" });
          return;
        }
        queueReads += 1;
        if (remainingQueueSocketDrops > 0) {
          remainingQueueSocketDrops -= 1;
          res.destroy();
          return;
        }
        if (queueGateHeld) {
          await new Promise<void>((resolve) => {
            queueWaiters.push(resolve);
            if (
              heldQueueNotify !== null &&
              queueWaiters.length >= heldQueueNotify.minCount
            ) {
              const notify = heldQueueNotify;
              heldQueueNotify = null;
              clearTimeout(notify.timer);
              notify.resolve();
            }
          });
        }
        if (res.destroyed || req.destroyed) return;
        if (isAwayNow()) {
          res.destroy();
          return;
        }
        if (rawQueueBody !== null) {
          const buf = Buffer.from(rawQueueBody, "utf8");
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": buf.byteLength.toString(),
          });
          res.end(buf);
          return;
        }
        const running =
          queueDepth > 0 ? [[0, "other-job-running", {}, {}, []]] : [];
        const pending =
          queueDepth > 1
            ? Array.from({ length: queueDepth - 1 }, (_, i) => [
                i + 1,
                `other-job-${(i + 1).toString()}`,
                {},
                {},
                [],
              ])
            : [];
        if (queueDepth > 0 && queueDrainAfterPolls > 0) {
          pollsSinceDrain += 1;
          if (pollsSinceDrain >= queueDrainAfterPolls) {
            pollsSinceDrain = 0;
            queueDepth -= 1;
          }
        }
        sendJson(res, 200, { queue_running: running, queue_pending: pending });
        return;
      }

      if (isAwayNow()) {
        res.destroy();
        return;
      }

      if (method === "GET" && path.startsWith("/object_info/")) {
        const nodeName = decodeURIComponent(path.slice("/object_info/".length));
        const info = buildObjectInfo(nodeName);
        if (!info) {
          sendJson(res, 404, {});
          return;
        }
        sendJson(res, 200, info);
        return;
      }

      if (method === "GET" && path.startsWith("/models/")) {
        const folder = decodeURIComponent(path.slice("/models/".length));
        sendJson(res, 200, buildModelsList(folder));
        return;
      }

      if (method === "POST" && path === "/upload/image") {
        uploadRequests += 1;
        const body = await readStream(req);
        const parsed = parseUploadedImage(
          body,
          req.headers["content-type"] ?? "",
        );
        if (!parsed) {
          sendJson(res, 400, { error: "bad upload" });
          return;
        }
        uploadedImages.set(parsed.filename, parsed.bytes);
        sendJson(res, 200, {
          name: parsed.filename,
          subfolder: "",
          type: "input",
        });
        return;
      }

      if (method === "POST" && path === "/prompt") {
        totalPromptPosts += 1;
        const raw = await readStream(req);
        const parsed = promptBodySchema.safeParse(
          JSON.parse(raw.toString("utf8")),
        );
        if (!parsed.success) {
          sendJson(res, 400, { error: "invalid prompt" });
          return;
        }
        const { client_id: clientId, prompt: graph } = parsed.data;
        const promptId = randomUUID();

        // Classify graph: BiRefNet background removal vs burst (UNETLoader) vs turn (CheckpointLoaderSimple).
        const isBirefnet = Object.values(graph).some(
          (n) => n.class_type === "BiRefNetRMBG",
        );
        const isBurst = Object.values(graph).some(
          (n) => n.class_type === "EmptyHunyuanLatentVideo",
        );

        if (isBirefnet) {
          backgroundRemovalSubmissions.push({
            promptId,
            clientId,
            jobKind: "birefnet",
          });
          const loadNode = Object.values(graph).find(
            (n) => n.class_type === "LoadImage",
          );
          const saveEntry = Object.entries(graph).find(
            ([, n]) => n.class_type === "SaveImage",
          );
          const imageName =
            typeof loadNode?.inputs["image"] === "string"
              ? loadNode.inputs["image"]
              : "";
          const prefix =
            typeof saveEntry?.[1].inputs["filename_prefix"] === "string"
              ? saveEntry[1].inputs["filename_prefix"]
              : "bg";
          const uploaded = uploadedImages.get(imageName);
          const meta = uploaded ? await sharp(uploaded).metadata() : undefined;
          const w = meta?.width ?? 128;
          const h = meta?.height ?? 128;
          const maskPng = uploaded
            ? await renderFakeMaskFromUploaded(uploaded, w, h)
            : await renderFakeTurnPng(w, h, 1, "blank");
          const filename = `${prefix}_00001_.png`;
          filesByName.set(filename, { png: maskPng });
          jobs.set(promptId, {
            promptId,
            clientId,
            graph,
            outputNode: saveEntry?.[0] ?? "8",
            readyAt: Date.now() + Math.min(delayMs, 20),
            files: [{ filename, png: maskPng }],
          });
          sendJson(res, 200, { prompt_id: promptId });
          return;
        }

        const genIndex = generationSubmissions.length; // 0-based: version 3 is index 2
        const sampler = Object.values(graph).find(
          (n) => n.class_type === "KSampler",
        );
        const seed =
          typeof sampler?.inputs["seed"] === "number"
            ? sampler.inputs["seed"]
            : 1;
        const textNodes = Object.values(graph).filter(
          (n) => n.class_type === "CLIPTextEncode",
        );
        const promptText =
          typeof textNodes[0]?.inputs["text"] === "string"
            ? textNodes[0].inputs["text"]
            : undefined;
        const negativeText =
          typeof textNodes[1]?.inputs["text"] === "string"
            ? textNodes[1].inputs["text"]
            : undefined;
        const saveEntry = Object.entries(graph).find(
          ([, n]) => n.class_type === "SaveImage",
        );
        const prefix =
          typeof saveEntry?.[1].inputs["filename_prefix"] === "string"
            ? saveEntry[1].inputs["filename_prefix"]
            : "out";

        generationSubmissions.push({
          promptId,
          clientId,
          jobKind: isBurst ? "burst" : "turn",
          ...(promptText !== undefined ? { promptText } : {}),
          ...(negativeText !== undefined ? { negativeText } : {}),
          seed,
        });
        onGenSubmitCb?.(generationSubmissions.length);

        if (failMode === "lost-answer" && genIndex === 1) {
          jobs.set(promptId, {
            promptId,
            clientId,
            graph,
            outputNode: saveEntry?.[0] ?? (isBurst ? "10" : "8"),
            readyAt: Date.now(),
            files: [],
            failOnHistory: "lost-answer",
          });
          sendJson(res, 200, { prompt_id: promptId });
          return;
        }

        if (isBurst) {
          const latent = Object.values(graph).find(
            (n) => n.class_type === "EmptyHunyuanLatentVideo",
          );
          const width =
            typeof latent?.inputs["width"] === "number"
              ? latent.inputs["width"]
              : 320;
          const height =
            typeof latent?.inputs["height"] === "number"
              ? latent.inputs["height"]
              : 320;
          const length =
            typeof latent?.inputs["length"] === "number"
              ? latent.inputs["length"]
              : 25;

          const outW =
            failMode === "wrong-picture" && genIndex === 2
              ? Math.max(16, width - 32)
              : width;
          const outH =
            failMode === "wrong-picture" && genIndex === 2
              ? Math.max(16, height - 32)
              : height;
          const burstIndex =
            generationSubmissions.filter((entry) => entry.jobKind === "burst")
              .length - 1;
          const variant =
            options.burstVariants?.[burstIndex] ??
            (failMode === "blank-version-3" && genIndex === 2
              ? "blank"
              : failMode === "still-version-3" && genIndex === 2
                ? "still"
                : "ok");
          const pngs = await renderFakeBurstFrames(
            outW,
            outH,
            length,
            seed,
            variant,
          );
          const files = pngs.map((png, idx) => {
            const filename = `${prefix}_${(idx + 1).toString().padStart(5, "0")}_.png`;
            const oversizedHeader =
              failMode === "too-large" && genIndex === 2 && idx === 0
                ? 10 * 1024 * 1024
                : undefined;
            const isLast = idx === pngs.length - 1;
            filesByName.set(filename, {
              png,
              promptId,
              isLastOfGeneration: isLast,
              ...(oversizedHeader !== undefined ? { oversizedHeader } : {}),
            });
            return oversizedHeader !== undefined
              ? { filename, png, oversizedHeader }
              : { filename, png };
          });
          jobs.set(promptId, {
            promptId,
            clientId,
            graph,
            outputNode: saveEntry?.[0] ?? "10",
            readyAt: Date.now() + delayMs,
            files,
          });
          sendJson(res, 200, { prompt_id: promptId });
          return;
        }

        // Turn image
        const latent = Object.values(graph).find(
          (n) => n.class_type === "EmptySD3LatentImage",
        );
        const width =
          typeof latent?.inputs["width"] === "number"
            ? latent.inputs["width"]
            : 768;
        const height =
          typeof latent?.inputs["height"] === "number"
            ? latent.inputs["height"]
            : 768;
        const outW =
          failMode === "wrong-picture" && genIndex === 2
            ? Math.max(16, width - 32)
            : width;
        const outH =
          failMode === "wrong-picture" && genIndex === 2
            ? Math.max(16, height - 32)
            : height;
        const variant =
          failMode === "blank-version-3" && genIndex === 2
            ? "blank"
            : failMode === "edge-version-3" && genIndex === 2
              ? "edge"
              : "ok";
        const png = await renderFakeTurnPng(outW, outH, seed, variant);
        const filename = `${prefix}_00001_.png`;
        const oversizedHeader =
          failMode === "too-large" && genIndex === 2
            ? 10 * 1024 * 1024
            : undefined;
        filesByName.set(filename, {
          png,
          promptId,
          isLastOfGeneration: true,
          ...(oversizedHeader !== undefined ? { oversizedHeader } : {}),
        });
        jobs.set(promptId, {
          promptId,
          clientId,
          graph,
          outputNode: saveEntry?.[0] ?? "8",
          readyAt: Date.now() + delayMs,
          files: [
            oversizedHeader !== undefined
              ? { filename, png, oversizedHeader }
              : { filename, png },
          ],
        });
        sendJson(res, 200, { prompt_id: promptId });
        return;
      }

      if (method === "GET" && path.startsWith("/history/")) {
        const promptId = decodeURIComponent(path.slice("/history/".length));
        const job = jobs.get(promptId);
        if (!job) {
          sendJson(res, 200, {});
          return;
        }
        if (job.failOnHistory === "lost-answer") {
          res.destroy();
          return;
        }
        if (Date.now() < job.readyAt) {
          sendJson(res, 200, {});
          return;
        }
        sendJson(res, 200, {
          [promptId]: {
            prompt: [
              1,
              promptId,
              job.graph,
              { client_id: job.clientId },
              [job.outputNode],
            ],
            status: { completed: true, status_str: "success" },
            outputs: {
              [job.outputNode]: {
                images: job.files.map((f) => ({
                  type: "output",
                  subfolder: "",
                  filename: f.filename,
                })),
              },
            },
          },
        });
        return;
      }

      if (method === "GET" && path === "/view") {
        const filename = urlObj.searchParams.get("filename") ?? "";
        const entry = filesByName.get(filename);
        if (!entry) {
          res.writeHead(404).end();
          return;
        }
        if (entry.oversizedHeader !== undefined) {
          res.writeHead(200, {
            "content-type": "image/png",
            "content-length": entry.oversizedHeader.toString(),
          });
          res.end(entry.png);
          return;
        }
        if (
          entry.isLastOfGeneration &&
          entry.promptId &&
          !viewedGenerationPrompts.has(entry.promptId)
        ) {
          viewedGenerationPrompts.add(entry.promptId);
          completedGenerations += 1;
        }
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": entry.png.byteLength.toString(),
        });
        res.end(entry.png);
        return;
      }

      res.writeHead(404).end();
    })();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      resolveListen();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Fake picture maker did not bind to a TCP port.");
  }

  return {
    origin: `http://127.0.0.1:${addr.port.toString()}`,
    port: addr.port,
    setDelayMs(ms) {
      delayMs = ms;
    },
    setQueueDepth(depth) {
      queueDepth = depth;
      pollsSinceDrain = 0;
    },
    setFailMode(mode) {
      failMode = mode;
    },
    holdQueue() {
      queueGateHeld = true;
    },
    waitForHeldQueue(minCount = 1, timeoutMs = 5_000) {
      if (queueWaiters.length >= minCount) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (heldQueueNotify?.resolve === resolve) {
            heldQueueNotify = null;
          }
          reject(
            new Error(
              `Timed out after ${timeoutMs.toString()} ms waiting for ${minCount.toString()} held /queue request(s) (held=${queueWaiters.length.toString()}, gateHeld=${String(queueGateHeld)}, queueReads=${queueReads.toString()}).`,
            ),
          );
        }, timeoutMs);
        heldQueueNotify = { minCount, resolve, reject, timer };
      });
    },
    releaseQueue() {
      queueGateHeld = false;
      const toWake = queueWaiters.splice(0);
      for (const fn of toWake) fn();
    },
    dropNextQueueSockets(count) {
      remainingQueueSocketDrops = Math.max(0, Math.floor(count));
    },
    setRawQueueBody(raw) {
      rawQueueBody = raw;
    },
    onGenerationSubmit(cb) {
      onGenSubmitCb = cb;
    },
    getStats() {
      return {
        totalPromptPosts,
        generationSubmissions: [...generationSubmissions],
        backgroundRemovalSubmissions: [...backgroundRemovalSubmissions],
        queueReads,
        queueMutateRequests,
        interruptRequests,
        uploadRequests,
      };
    },
    resetStats() {
      totalPromptPosts = 0;
      generationSubmissions.length = 0;
      backgroundRemovalSubmissions.length = 0;
      queueReads = 0;
      queueMutateRequests = 0;
      interruptRequests = 0;
      uploadRequests = 0;
    },
    async close() {
      queueGateHeld = false;
      if (heldQueueNotify !== null) {
        const notify = heldQueueNotify;
        heldQueueNotify = null;
        clearTimeout(notify.timer);
        notify.reject(
          new Error(
            "Fake picture maker closed while waiting for a held /queue request.",
          ),
        );
      }
      for (const fn of queueWaiters.splice(0)) fn();
      const closed = new Promise<void>((resolveClose) => {
        server.close(() => {
          resolveClose();
        });
      });
      server.closeAllConnections();
      await closed;
    },
  };
}
