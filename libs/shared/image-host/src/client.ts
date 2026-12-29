import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { observeSampler, type SamplerObserver } from "./progress.js";
import {
  IMAGE_HOST_LIMITS,
  ImageHostError,
  type ImageHost,
  type ImageHostDependencies,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostOptions,
  type ImageHostPicture,
  type ImageHostRequirements,
  type ImageHostResult,
  type ImageHostStatus,
  type ReportImageHostProgress,
} from "./types.js";
import {
  decodePicture,
  validateOrigin,
  validateRequirements,
  validateTimeoutMs,
} from "./validation.js";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SubmissionSchema = z.object({ prompt_id: z.uuid() });
const HistorySchema = z.object({
  prompt: z.tuple([
    z.number(),
    z.uuid(),
    z.unknown(),
    z.object({ client_id: z.string() }),
    z.array(z.string()),
  ]),
  status: z.object({ completed: z.boolean(), status_str: z.string() }),
  outputs: z.record(z.string(), z.unknown()),
});
const SavedImagesSchema = z.object({
  images: z
    .array(
      z.object({
        type: z.literal("output"),
        subfolder: z.literal(""),
        filename: z.string(),
      }),
    )
    .min(1)
    .max(IMAGE_HOST_LIMITS.maxPictures),
});
const NodeInfoSchema = z.object({
  input: z.object({ required: z.record(z.string(), z.unknown()) }),
});
const LegacyMenuChoicesSchema = z
  .tuple([z.array(z.string())])
  .rest(z.unknown());
const ComboMenuChoicesSchema = z
  .tuple([z.literal("COMBO"), z.object({ options: z.array(z.string()) })])
  .rest(z.unknown());

function extractMenuChoices(spec: unknown): readonly string[] | undefined {
  const legacy = LegacyMenuChoicesSchema.safeParse(spec);
  if (legacy.success) return legacy.data[0];
  const combo = ComboMenuChoicesSchema.safeParse(spec);
  if (combo.success) return combo.data[1].options;
  return undefined;
}
const DataOutputSchema = z
  .record(z.string(), z.unknown())
  .refine((record) =>
    Object.keys(record).every((key) => !FORBIDDEN_KEYS.has(key)),
  );

async function bounded(
  response: Response,
  format: "picture" | "json",
  limit: number,
): Promise<Buffer> {
  const tooLarge = () =>
    new ImageHostError(
      format === "picture" ? "failed" : "interrupted",
      "Image host response too large",
    );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (format === "picture") {
      // A transient download failure must not spend another generation.
      const transient =
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500;
      if (transient) {
        throw new ImageHostError("interrupted", "Output download interrupted");
      }
      throw new ImageHostError("failed", "ComfyUI refused the output");
    }
    throw new Error("Invalid image host response");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > limit) {
    await response.body.cancel();
    throw tooLarge();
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
        throw new Error("Unexpected image host stream chunk");
      }
      size += chunk.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function readJson(
  url: URL,
  signal: AbortSignal,
  body?: unknown,
  maxJson = IMAGE_HOST_LIMITS.maxJsonBytes,
): Promise<unknown> {
  const response = await fetch(url, {
    signal,
    redirect: "error",
    ...(body !== undefined
      ? {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        }
      : {}),
  });
  if (
    response.status === 404 &&
    (url.pathname.startsWith("/object_info/") ||
      url.pathname.startsWith("/models/"))
  ) {
    await response.body?.cancel();
    throw new ImageHostError(
      "missing_dependency",
      "Workflow discovery endpoint missing",
    );
  }
  if (body !== undefined && response.status === 400) {
    await response.body?.cancel();
    throw new ImageHostError("failed", "ComfyUI rejected the workflow");
  }
  return JSON.parse(
    (await bounded(response, "json", maxJson)).toString("utf8"),
  );
}

function sameNodeSet(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  if (actual.length !== expected.length) return false;
  const actualSet = new Set(actual);
  if (actualSet.size !== expected.length) return false;
  return expected.every((node) => actualSet.has(node));
}

async function waitForOutput(
  origin: URL,
  promptId: string,
  clientId: string,
  graph: ImageHostGraph,
  job: ImageHostJob,
  signal: AbortSignal,
) {
  const url = new URL("/history/" + promptId, origin);
  const {
    node: outputNode,
    dataNode,
    minPictures,
    maxPictures,
    format,
  } = job.output;
  const expectedOutputs =
    dataNode !== undefined ? [outputNode, dataNode] : [outputNode];
  const filenamePattern = new RegExp(
    `^${job.prefix}${clientId}_[0-9]{5,}_\\.${format}$`,
  );

  for (;;) {
    const data = z
      .record(z.string(), z.unknown())
      .parse(await readJson(url, signal));
    if (Object.keys(data).length === 0) {
      await delay(500, undefined, { signal });
      continue;
    }
    if (Object.keys(data).length !== 1 || !Object.hasOwn(data, promptId)) {
      throw new ImageHostError("interrupted", "Uncorrelated workflow reply");
    }
    const { prompt, status, outputs } = HistorySchema.parse(data[promptId]);
    if (
      prompt[1] !== promptId ||
      prompt[3].client_id !== clientId ||
      !isDeepStrictEqual(prompt[2], graph) ||
      !sameNodeSet(prompt[4], expectedOutputs)
    ) {
      throw new ImageHostError("interrupted", "Uncorrelated workflow reply");
    }
    if (status.status_str === "error") {
      throw new ImageHostError("failed", "Workflow execution failed");
    }
    if (!status.completed || status.status_str !== "success") {
      throw new ImageHostError(
        "interrupted",
        "Unconfirmed workflow completion",
      );
    }
    const outputKeys = Object.keys(outputs);
    if (
      !sameNodeSet(outputKeys, expectedOutputs) ||
      !Object.hasOwn(outputs, outputNode)
    ) {
      throw new ImageHostError("failed", "Unexpected workflow output");
    }
    const parsedImages = SavedImagesSchema.safeParse(outputs[outputNode]);
    if (
      !parsedImages.success ||
      parsedImages.data.images.length < minPictures ||
      parsedImages.data.images.length > maxPictures ||
      parsedImages.data.images.some(
        (image) => !filenamePattern.test(image.filename),
      ) ||
      new Set(parsedImages.data.images.map((image) => image.filename)).size !==
        parsedImages.data.images.length
    ) {
      throw new ImageHostError("failed", "Unexpected workflow output");
    }
    let extraData: Record<string, unknown> | undefined;
    if (dataNode !== undefined) {
      if (!Object.hasOwn(outputs, dataNode)) {
        throw new ImageHostError("failed", "Unexpected workflow output");
      }
      const parsedData = DataOutputSchema.safeParse(outputs[dataNode]);
      if (!parsedData.success) {
        throw new ImageHostError("failed", "Unexpected workflow output");
      }
      extraData = parsedData.data;
    }
    return { files: parsedImages.data.images, data: extraData };
  }
}

/**
 * Create a client bound to one trusted image host origin from worker configuration.
 * Never accept a service address from a job or user input.
 */
export function createImageHost(
  endpoint: string,
  options: ImageHostOptions = {},
): ImageHost {
  const origin = validateOrigin(endpoint);
  const configuredTimeoutMs = validateTimeoutMs(options.timeoutMs);

  async function checkDependencies(
    rawRequirements: ImageHostRequirements,
    cancellation?: AbortSignal,
  ): Promise<ImageHostDependencies> {
    cancellation?.throwIfAborted();
    const requirements = validateRequirements(rawRequirements);
    const deadline = AbortSignal.timeout(
      Math.min(
        configuredTimeoutMs ?? IMAGE_HOST_LIMITS.probeTimeoutMs,
        IMAGE_HOST_LIMITS.probeTimeoutMs,
      ),
    );
    const signal = cancellation
      ? AbortSignal.any([deadline, cancellation])
      : deadline;

    const missingFiles = new Set<string>();
    const presentNodes = new Set<string>();
    let missingNode = false;

    async function catalog(path: string, limit?: number) {
      try {
        return await readJson(new URL(path, origin), signal, undefined, limit);
      } catch (error) {
        if (
          error instanceof ImageHostError &&
          error.kind === "missing_dependency"
        ) {
          return undefined;
        }
        throw error;
      }
    }

    try {
      for (const name of requirements.nodes) {
        // LoadImage includes all filenames. Bound it independently of job replies.
        const limit =
          name === "LoadImage"
            ? IMAGE_HOST_LIMITS.loadImageInfoBytes
            : IMAGE_HOST_LIMITS.maxJsonBytes;
        const data = await catalog("/object_info/" + name, limit);
        if (data === undefined) {
          missingNode = true;
          continue;
        }
        const nodes = z.record(z.string(), z.unknown()).parse(data);
        const info = Object.hasOwn(nodes, name)
          ? NodeInfoSchema.safeParse(nodes[name])
          : { success: false as const };
        if (!info.success) {
          missingNode = true;
          continue;
        }
        presentNodes.add(name);
        const { required } = info.data.input;
        for (const check of requirements.menuChecks) {
          if (check.node !== name) continue;
          const values = Object.hasOwn(required, check.input)
            ? extractMenuChoices(required[check.input])
            : undefined;
          if (!values?.includes(check.value)) {
            if (check.kind === "option") missingNode = true;
            else missingFiles.add(check.value);
          }
        }
      }

      const filesByFolder = new Map<string, string[]>();
      for (const { folder, file, node } of requirements.modelFiles) {
        if (node !== undefined && !presentNodes.has(node)) continue;
        let entries = filesByFolder.get(folder);
        if (!entries) {
          entries = z
            .array(z.string())
            .parse((await catalog("/models/" + folder)) ?? [])
            .map((entry) => entry.replaceAll("\\", "/"));
          filesByFolder.set(folder, entries);
        }
        if (!entries.includes(file)) missingFiles.add(file);
      }

      return {
        status:
          missingNode || missingFiles.size > 0 ? "missing_dependency" : "ready",
        missingFiles: [...missingFiles],
      };
    } catch {
      cancellation?.throwIfAborted();
      return { status: "offline", missingFiles: [] };
    }
  }

  async function probe(
    requirements: ImageHostRequirements,
    cancellation?: AbortSignal,
  ): Promise<ImageHostStatus> {
    return (await checkDependencies(requirements, cancellation)).status;
  }

  // Does not query `job.requirements`; callers must call `checkDependencies` or `probe` first.
  async function run(
    job: ImageHostJob,
    cancellation: AbortSignal,
    report?: ReportImageHostProgress,
  ): Promise<ImageHostResult> {
    cancellation.throwIfAborted();
    const clientId = randomUUID();
    const runPrefix = job.prefix + clientId;
    const graph = job.buildGraph(runPrefix);

    const effectiveTimeout =
      configuredTimeoutMs ??
      job.timeoutMs ??
      IMAGE_HOST_LIMITS.defaultTimeoutMs;
    const signal = AbortSignal.any([
      cancellation,
      AbortSignal.timeout(effectiveTimeout),
    ]);

    let dispatched = false;
    let observer: SamplerObserver | undefined;

    try {
      for (const upload of job.uploads) {
        const filename = `${runPrefix}${upload.suffix}.${upload.format}`;
        const mime = upload.format === "webp" ? "image/webp" : "image/png";
        const body = new FormData();
        body.set(
          "image",
          new Blob([new Uint8Array(upload.bytes)], { type: mime }),
          filename,
        );
        const response = await fetch(new URL("/upload/image", origin), {
          method: "POST",
          body,
          signal,
          redirect: "error",
        });
        if (!response.ok) {
          await response.body?.cancel();
          const transient =
            response.status >= 500 ||
            response.status === 408 ||
            response.status === 429;
          throw new ImageHostError(
            transient ? "unavailable" : "failed",
            "Upload rejected before submission",
          );
        }
        const reply: unknown = JSON.parse(
          (
            await bounded(response, "json", IMAGE_HOST_LIMITS.maxJsonBytes)
          ).toString("utf8"),
        );
        z.object({
          name: z.literal(filename),
          subfolder: z.literal(""),
          type: z.literal("input"),
        }).parse(reply);
      }

      // A dropped acknowledgement may still mean work started. Never POST twice.
      signal.throwIfAborted();
      const sampler =
        report &&
        (job.samplerNode ??
          Object.keys(graph).find(
            (node) => graph[node]?.class_type === "KSampler",
          ));
      if (sampler && report) {
        observer = observeSampler(origin, clientId, sampler, signal, report);
      }
      dispatched = true;
      const reply = await readJson(new URL("/prompt", origin), signal, {
        client_id: clientId,
        prompt: graph,
      });
      const { prompt_id: promptId } = SubmissionSchema.parse(reply);
      observer?.acknowledge(promptId);

      const { files, data } = await waitForOutput(
        origin,
        promptId,
        clientId,
        graph,
        job,
        signal,
      );
      observer?.close();

      const pictures: ImageHostPicture[] = [];
      let totalBytes = 0;
      for (const file of files) {
        const remainingBudget = job.output.maxTotalBytes - totalBytes;
        if (remainingBudget <= 0) {
          throw new ImageHostError("failed", "Image host response too large");
        }
        const fileLimit = Math.min(job.output.maxFileBytes, remainingBudget);
        const view = new URL("/view", origin);
        view.search = new URLSearchParams({
          type: "output",
          subfolder: "",
          filename: file.filename,
        }).toString();
        const response = await fetch(view, { signal, redirect: "manual" });
        const bytes = await bounded(response, "picture", fileLimit);
        totalBytes += bytes.byteLength;
        const rgba = await decodePicture(
          bytes,
          job.output.format,
          job.output.size,
        );
        signal.throwIfAborted();
        pictures.push({
          bytes,
          rgba,
          format: job.output.format,
          size: job.output.size,
          filename: file.filename,
        });
      }

      return {
        promptId,
        clientId,
        pictures,
        ...(data !== undefined ? { data } : {}),
      };
    } catch (error) {
      cancellation.throwIfAborted();
      if (signal.aborted && (dispatched || job.timeoutMs !== undefined)) {
        throw new ImageHostError("interrupted", "Workflow request timed out");
      }
      if (!dispatched) {
        if (error instanceof ImageHostError && error.kind !== "interrupted") {
          throw error;
        }
        const invalid =
          error instanceof SyntaxError ||
          error instanceof z.ZodError ||
          error instanceof ImageHostError;
        throw new ImageHostError(
          invalid ? "failed" : "unavailable",
          "Upload failed before submission",
        );
      }
      if (error instanceof ImageHostError) throw error;
      throw new ImageHostError("interrupted", "Lost or invalid ComfyUI reply");
    } finally {
      observer?.close();
    }
  }

  return { checkDependencies, probe, run };
}
