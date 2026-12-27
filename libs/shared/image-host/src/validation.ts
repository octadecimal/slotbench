import sharp from "sharp";
import { z } from "zod";
import {
  IMAGE_HOST_LIMITS,
  ImageHostError,
  type ImageFormat,
  type ImageHostGraph,
  type ImageHostJob,
  type ImageHostJobInput,
  type ImageHostRequirements,
  type ImageSize,
  type ValidatedRequirements,
  type ValidatedUpload,
} from "./types.js";

const VALIDATION_UUID = "00000000-0000-4000-8000-000000000000";
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

const SafePrefix = z
  .string()
  .min(1)
  .max(IMAGE_HOST_LIMITS.maxPrefixLength)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
  .refine((value) => !WINDOWS_RESERVED.test(value));

const SafeNodeId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !FORBIDDEN_KEYS.has(value));

const SafeNodeClass = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.-]+$/)
  .refine((value) => !value.includes("..") && !FORBIDDEN_KEYS.has(value));

const SafeInputKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.-]+$/)
  .refine((value) => !FORBIDDEN_KEYS.has(value));

const SafeFolder = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !FORBIDDEN_KEYS.has(value));

const SafeModelFile = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.endsWith("/") &&
      !value.includes("\\") &&
      !value.includes("\0") &&
      value
        .split("/")
        .every(
          (segment) => segment !== "" && segment !== "." && segment !== "..",
        ),
  );

const SafeUploadSuffix = z
  .string()
  .min(2)
  .max(24)
  .regex(/^[_-][A-Za-z0-9_-]+$/);

const ImageFormatSchema = z.enum(["png", "webp"]);

const ImageSizeSchema = z
  .strictObject({
    width: z.int().min(1).max(IMAGE_HOST_LIMITS.maxDimension),
    height: z.int().min(1).max(IMAGE_HOST_LIMITS.maxDimension),
  })
  .refine(
    ({ width, height }) =>
      width * height <= IMAGE_HOST_LIMITS.maxPixelsPerPicture,
  );

const MenuCheckSchema = z.strictObject({
  node: SafeNodeClass,
  input: SafeInputKey,
  value: z.string().min(1).max(256),
  kind: z.enum(["file", "option"]).optional(),
});

const ModelFileSchema = z.strictObject({
  folder: SafeFolder,
  file: SafeModelFile,
  node: SafeNodeClass.optional(),
});

const RequirementsSchema = z.strictObject({
  nodes: z.array(SafeNodeClass).min(1).max(IMAGE_HOST_LIMITS.maxGraphNodes),
  menuChecks: z.array(MenuCheckSchema).max(64).optional(),
  modelFiles: z.array(ModelFileSchema).max(64).optional(),
});

const PictureCountSchema = z.union([
  z.int().min(1).max(IMAGE_HOST_LIMITS.maxPictures),
  z
    .strictObject({
      min: z.int().min(1).max(IMAGE_HOST_LIMITS.maxPictures),
      max: z.int().min(1).max(IMAGE_HOST_LIMITS.maxPictures),
    })
    .refine(({ min, max }) => min <= max),
]);

const OutputSpecSchema = z
  .strictObject({
    node: SafeNodeId,
    pictures: PictureCountSchema,
    format: ImageFormatSchema,
    size: ImageSizeSchema,
    maxFileBytes: z.int().min(1).max(IMAGE_HOST_LIMITS.maxFileBytes),
    maxTotalBytes: z
      .int()
      .min(1)
      .max(IMAGE_HOST_LIMITS.maxTotalFileBytes)
      .optional(),
    dataNode: SafeNodeId.optional(),
  })
  .refine(({ node, dataNode }) => dataNode === undefined || dataNode !== node);

const UploadSchema = z.strictObject({
  suffix: SafeUploadSuffix.optional(),
  bytes: z
    .instanceof(Uint8Array)
    .refine(
      (bytes) =>
        bytes.byteLength > 0 &&
        bytes.byteLength <= IMAGE_HOST_LIMITS.maxUploadBytes,
    ),
  format: ImageFormatSchema.optional(),
});

const JobInputSchema = z.strictObject({
  prefix: SafePrefix,
  requirements: RequirementsSchema,
  output: OutputSpecSchema,
  timeoutMs: z.int().positive().max(IMAGE_HOST_LIMITS.maxTimeoutMs).optional(),
  samplerNode: SafeNodeId.optional(),
  uploads: z.array(UploadSchema).max(IMAGE_HOST_LIMITS.maxUploads).optional(),
  graph: z.custom<(runPrefix: string) => ImageHostGraph>(
    (value) => typeof value === "function",
  ),
});

const GraphNodeSchema = z.strictObject({
  class_type: SafeNodeClass,
  inputs: z
    .record(z.string(), z.unknown())
    .refine((inputs) =>
      Object.keys(inputs).every((key) => !FORBIDDEN_KEYS.has(key)),
    ),
});

export function validateOrigin(endpoint: string): URL {
  if (
    typeof endpoint !== "string" ||
    endpoint.includes("\\") ||
    !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(endpoint)
  ) {
    throw new ImageHostError("failed", "Expected a trusted image host origin");
  }
  let origin: URL;
  try {
    origin = new URL(endpoint);
  } catch {
    throw new ImageHostError("failed", "Expected a trusted image host origin");
  }
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new ImageHostError("failed", "Expected a trusted image host origin");
  }
  return new URL(origin.origin);
}

export function validateTimeoutMs(
  timeoutMs: number | undefined,
): number | undefined {
  if (timeoutMs === undefined) return undefined;
  const parsed = z
    .int()
    .positive()
    .max(IMAGE_HOST_LIMITS.maxTimeoutMs)
    .safeParse(timeoutMs);
  if (!parsed.success) {
    throw new ImageHostError("failed", "Invalid timeout configuration");
  }
  return parsed.data;
}

export function validateRequirements(
  raw: ImageHostRequirements,
): ValidatedRequirements {
  const parsed = RequirementsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ImageHostError("failed", "Invalid workflow requirements");
  }
  const nodes = [...new Set(parsed.data.nodes)];
  const nodeSet = new Set(nodes);
  const menuChecks = (parsed.data.menuChecks ?? []).map((check) => {
    if (!nodeSet.has(check.node)) {
      throw new ImageHostError("failed", "Invalid workflow requirements");
    }
    return {
      node: check.node,
      input: check.input,
      value: check.value,
      kind: check.kind ?? ("file" as const),
    };
  });
  const modelFiles = (parsed.data.modelFiles ?? []).map((entry) => {
    if (entry.node !== undefined && !nodeSet.has(entry.node)) {
      throw new ImageHostError("failed", "Invalid workflow requirements");
    }
    return {
      folder: entry.folder,
      file: entry.file,
      ...(entry.node !== undefined ? { node: entry.node } : {}),
    };
  });
  return Object.freeze({
    nodes: Object.freeze(nodes),
    menuChecks: Object.freeze(menuChecks),
    modelFiles: Object.freeze(modelFiles),
  });
}

function isPngMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    PNG_SIGNATURE.every((expected, index) => bytes[index] === expected)
  );
}

function isWebpMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

export function readImageHeaderSize(
  bytes: Uint8Array,
  format: ImageFormat,
): ImageSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "png") {
    if (bytes.byteLength < 33 || !isPngMagic(bytes)) return undefined;
    if (view.getUint32(12, false) !== 0x49484452) return undefined;
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (bytes.byteLength < 30 || !isWebpMagic(bytes)) return undefined;
  const chunk = String.fromCharCode(
    bytes[12]!,
    bytes[13]!,
    bytes[14]!,
    bytes[15]!,
  );
  if (chunk === "VP8X") {
    if (view.getUint32(16, true) !== 10) return undefined;
    // Bit 1 (0x02) of VP8X flags marks animated WebP; refuse animated containers.
    if ((bytes[20]! & 0x02) !== 0) return undefined;
    // Also scan top-level RIFF chunks to reject ANIM/ANMF chunks even if flags omit 0x02.
    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
      const fourcc = String.fromCharCode(
        bytes[offset]!,
        bytes[offset + 1]!,
        bytes[offset + 2]!,
        bytes[offset + 3]!,
      );
      if (fourcc === "ANIM" || fourcc === "ANMF") return undefined;
      const chunkSize = view.getUint32(offset + 4, true);
      const next = offset + 8 + chunkSize + (chunkSize & 1);
      if (next <= offset) return undefined;
      offset = next;
    }
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return undefined;
    const bits = view.getUint32(21, true);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return undefined;
    }
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  return undefined;
}

export async function decodePicture(
  bytes: Buffer,
  format: ImageFormat,
  size: ImageSize,
): Promise<Uint8Array> {
  const header = readImageHeaderSize(bytes, format);
  if (!header || header.width !== size.width || header.height !== size.height) {
    throw new ImageHostError(
      "failed",
      "Unexpected workflow format or dimensions",
    );
  }
  let data: Buffer;
  let width: number;
  let height: number;
  let channels: number;
  try {
    const image = sharp(bytes, {
      limitInputPixels: size.width * size.height,
      failOn: "warning",
      ignoreIcc: true,
    });
    const decoded = await image
      .timeout({ seconds: 5 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    data = decoded.data;
    width = decoded.info.width;
    height = decoded.info.height;
    channels = decoded.info.channels;
  } catch {
    throw new ImageHostError("failed", "Invalid workflow image");
  }
  if (width !== size.width || height !== size.height || channels !== 4) {
    throw new ImageHostError("failed", "Unexpected decoded dimensions");
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.length);
}

function asciiEscapedJsonBytes(serialized: string): number {
  let bytes = 0;
  for (let i = 0; i < serialized.length; i++) {
    // ComfyUI's JSON serializer escapes every non-ASCII UTF-16 code unit as \uXXXX (6 bytes).
    bytes += serialized.charCodeAt(i) > 0x7f ? 6 : 1;
  }
  return bytes;
}

export function validateGraph(
  graph: unknown,
  outputNode: string,
  runPrefix: string,
  dataNode?: string,
  samplerNode?: string,
): ImageHostGraph {
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) {
    throw new ImageHostError("failed", "Invalid workflow graph");
  }
  const entries = Object.entries(graph);
  if (
    entries.length === 0 ||
    entries.length > IMAGE_HOST_LIMITS.maxGraphNodes
  ) {
    throw new ImageHostError("failed", "Invalid workflow graph");
  }
  const validated: Record<
    string,
    { class_type: string; inputs: Record<string, unknown> }
  > = {};
  for (const [id, rawNode] of entries) {
    if (!SafeNodeId.safeParse(id).success) {
      throw new ImageHostError("failed", "Invalid workflow graph");
    }
    const parsedNode = GraphNodeSchema.safeParse(rawNode);
    if (!parsedNode.success) {
      throw new ImageHostError("failed", "Invalid workflow graph");
    }
    validated[id] = parsedNode.data;
  }
  if (!Object.hasOwn(validated, outputNode)) {
    throw new ImageHostError("failed", "Output node missing from graph");
  }
  const outputEntry = validated[outputNode]!;
  if (outputEntry.inputs.filename_prefix !== runPrefix) {
    throw new ImageHostError("failed", "Output node prefix mismatch");
  }
  if (dataNode !== undefined && !Object.hasOwn(validated, dataNode)) {
    throw new ImageHostError("failed", "Data output node missing from graph");
  }
  if (samplerNode !== undefined && !Object.hasOwn(validated, samplerNode)) {
    throw new ImageHostError("failed", "Sampler node missing from graph");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(validated);
  } catch {
    throw new ImageHostError("failed", "Invalid workflow graph");
  }
  if (asciiEscapedJsonBytes(serialized) > IMAGE_HOST_LIMITS.maxGraphJsonBytes) {
    throw new ImageHostError("failed", "Workflow graph exceeds size limit");
  }
  return validated;
}

export function defineImageHostJob(input: ImageHostJobInput): ImageHostJob {
  const parsed = JobInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new ImageHostError("failed", "Invalid image host job definition");
  }
  const { prefix, output, timeoutMs, samplerNode, graph } = parsed.data;
  const requirements = validateRequirements(input.requirements);
  const minPictures =
    typeof output.pictures === "number" ? output.pictures : output.pictures.min;
  const maxPictures =
    typeof output.pictures === "number" ? output.pictures : output.pictures.max;
  const totalPixels = maxPictures * output.size.width * output.size.height;
  if (totalPixels > IMAGE_HOST_LIMITS.maxTotalPixels) {
    throw new ImageHostError("failed", "Job output pixel budget exceeded");
  }
  const maxTotalBytes =
    output.maxTotalBytes ??
    Math.min(
      maxPictures * output.maxFileBytes,
      IMAGE_HOST_LIMITS.maxTotalFileBytes,
    );
  if (maxTotalBytes < output.maxFileBytes) {
    throw new ImageHostError(
      "failed",
      "Job total byte limit is below file limit",
    );
  }
  const uploads: ValidatedUpload[] = [];
  const seenSuffixes = new Set<string>();
  let totalUploadBytes = 0;
  for (const upload of parsed.data.uploads ?? []) {
    const suffix = upload.suffix ?? "";
    const format = upload.format ?? "png";
    if (seenSuffixes.has(suffix)) {
      throw new ImageHostError("failed", "Duplicate upload suffix");
    }
    seenSuffixes.add(suffix);
    if (
      (format === "png" && !isPngMagic(upload.bytes)) ||
      (format === "webp" && !isWebpMagic(upload.bytes))
    ) {
      throw new ImageHostError("failed", "Invalid upload image format");
    }
    totalUploadBytes += upload.bytes.byteLength;
    if (totalUploadBytes > IMAGE_HOST_LIMITS.maxTotalUploadBytes) {
      throw new ImageHostError("failed", "Job upload byte budget exceeded");
    }
    uploads.push(
      Object.freeze({
        suffix,
        bytes: upload.bytes,
        format,
      }),
    );
  }

  // Validate graph structure and output bindings at job definition time.
  const validationPrefix = prefix + VALIDATION_UUID;
  let sampleGraph: ImageHostGraph;
  try {
    sampleGraph = graph(validationPrefix);
  } catch {
    throw new ImageHostError("failed", "Invalid workflow graph");
  }
  validateGraph(
    sampleGraph,
    output.node,
    validationPrefix,
    output.dataNode,
    samplerNode,
  );

  const validatedOutput = Object.freeze({
    node: output.node,
    minPictures,
    maxPictures,
    format: output.format,
    size: Object.freeze({
      width: output.size.width,
      height: output.size.height,
    }),
    maxFileBytes: output.maxFileBytes,
    maxTotalBytes,
    ...(output.dataNode !== undefined ? { dataNode: output.dataNode } : {}),
  });

  return Object.freeze({
    prefix,
    requirements,
    output: validatedOutput,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(samplerNode !== undefined ? { samplerNode } : {}),
    uploads: Object.freeze(uploads),
    buildGraph(runPrefix: string): ImageHostGraph {
      let built: ImageHostGraph;
      try {
        built = graph(runPrefix);
      } catch {
        throw new ImageHostError("failed", "Invalid workflow graph");
      }
      return validateGraph(
        built,
        validatedOutput.node,
        runPrefix,
        validatedOutput.dataNode,
        samplerNode,
      );
    },
  });
}
