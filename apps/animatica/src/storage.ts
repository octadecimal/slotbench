import {
  FramesKindSchema,
  FramesSheetRecordSchema,
  type AddedPicture,
  type AddPicturesRequest,
  type AddPicturesResult,
  type BuiltFramesSheetForApply,
  type FramesKind,
  type OpenedScene,
  type PictureFile,
  type ReplacePictureRequest,
  type ReplacePictureResult,
  type SaveAnimationsRequest,
  type SaveAnimationsResult,
  type SceneStore,
  type StoreRefused,
} from "@slotbench/animatica-document";
import { MotionDocument } from "@slotbench/motion";
import type { ReelPosition } from "@slotbench/motion";
import { BuiltScene, VariantRef } from "@slotbench/scene";
import { z } from "zod";

const examplePosSchema = z.strictObject({
  column: z.number().int().nonnegative(),
  row: z.number().int().nonnegative(),
});

function exampleKey(gameKey: string, clipId: string): string {
  return `animatica:example:${gameKey}:${clipId}`;
}

export function defaultExamplePosition(grid: {
  readonly columns: number;
  readonly rows: number;
}): ReelPosition {
  return {
    column: Math.floor(grid.columns / 2),
    row: Math.floor(grid.rows / 2),
  };
}

interface LocalStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getLocalStorage(): LocalStorageLike | undefined {
  const g = globalThis as { readonly localStorage?: LocalStorageLike };
  return g.localStorage;
}

export function readStoredExamplePosition(
  gameKey: string,
  clipId: string,
  grid: { readonly columns: number; readonly rows: number },
): ReelPosition | undefined {
  try {
    const store = getLocalStorage();
    if (!store) return undefined;
    const raw = store.getItem(exampleKey(gameKey, clipId));
    if (!raw) return undefined;
    const parsed = examplePosSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    if (parsed.data.column >= grid.columns || parsed.data.row >= grid.rows) {
      return undefined;
    }
    return parsed.data;
  } catch {
    return undefined;
  }
}

export function loadExamplePosition(
  gameKey: string,
  clipId: string,
  grid: { readonly columns: number; readonly rows: number },
): ReelPosition {
  return (
    readStoredExamplePosition(gameKey, clipId, grid) ??
    defaultExamplePosition(grid)
  );
}

export function saveExamplePosition(
  gameKey: string,
  clipId: string,
  position: ReelPosition,
): void {
  try {
    getLocalStorage()?.setItem(
      exampleKey(gameKey, clipId),
      JSON.stringify({ column: position.column, row: position.row }),
    );
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

export function removeExamplePosition(gameKey: string, clipId: string): void {
  try {
    getLocalStorage()?.removeItem(exampleKey(gameKey, clipId));
  } catch {
    // Ignore storage errors.
  }
}

function sceneArtStyleKey(gameKey: string): string {
  return `animatica:art-style:${gameKey}`;
}

export function readStoredSceneArtStyle(gameKey: string): string | undefined {
  try {
    const raw = getLocalStorage()?.getItem(sceneArtStyleKey(gameKey));
    if (!raw) return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

export function saveStoredSceneArtStyle(gameKey: string, style: string): void {
  try {
    const trimmed = style.trim();
    if (trimmed.length === 0) return;
    getLocalStorage()?.setItem(sceneArtStyleKey(gameKey), trimmed);
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

/** Fixed base address where Animatica's development server answers for the open scene. */
export const sceneStoreAddress = "/scene-store";
/** Fixed base address where Animatica's development server answers for the picture maker. */
export const pictureMakerAddress = "/picture-maker";

const pictureFileSchema = z.strictObject({
  file: z.string(),
  bytes: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

const framesRecordsSchema = z.record(z.string(), FramesSheetRecordSchema);

const refusedSchema = z.strictObject({
  ok: z.literal(false),
  why: z.enum(["changed-on-disk", "picture-changed", "refused"]),
  message: z.string(),
  revision: z.string().optional(),
});

const openedSchema = z.union([
  z.strictObject({
    scene: BuiltScene,
    motion: MotionDocument.optional(),
    motionChecksum: z.string().optional(),
    motionError: z.string().optional(),
    revision: z.string(),
    pictureFiles: z.record(z.string(), pictureFileSchema),
    framesRecords: framesRecordsSchema.optional(),
    clientSize: z
      .strictObject({
        baseBytes: z.number().int().nonnegative(),
        motionPlayerBytes: z.number().int().nonnegative(),
      })
      .optional(),
    title: z.string().optional(),
  }),
  refusedSchema,
]);

const savedAnimationsSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    revision: z.string(),
    scene: BuiltScene,
    motion: MotionDocument.optional(),
    motionChecksum: z.string().optional(),
    pictureFiles: z.record(z.string(), pictureFileSchema),
    framesRecords: framesRecordsSchema.optional(),
  }),
  refusedSchema,
]);

const addedPictureSchema = z.strictObject({
  id: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  deliveryFile: z.string(),
  deliveryBytes: z.number().int().nonnegative(),
});

const addPicturesSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    revision: z.string(),
    added: z.array(addedPictureSchema),
    scene: BuiltScene,
    motion: MotionDocument.optional(),
    motionChecksum: z.string().optional(),
    pictureFiles: z.record(z.string(), pictureFileSchema),
    framesRecords: framesRecordsSchema.optional(),
  }),
  refusedSchema,
]);

const replacePictureSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    revision: z.string(),
    pictureId: z.string(),
    variant: VariantRef,
    scene: BuiltScene,
    pictureFiles: z.record(z.string(), pictureFileSchema),
    framesRecords: framesRecordsSchema.optional(),
  }),
  refusedSchema,
]);

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function normalizePictureFiles(
  raw: Record<string, z.infer<typeof pictureFileSchema>>,
): Record<string, PictureFile> {
  const out: Record<string, PictureFile> = {};
  for (const [id, info] of Object.entries(raw)) {
    out[id] = {
      file: info.file,
      bytes: info.bytes,
      ...(info.width !== undefined ? { width: info.width } : {}),
      ...(info.height !== undefined ? { height: info.height } : {}),
    };
  }
  return out;
}

function toRefused(parsed: z.infer<typeof refusedSchema>): StoreRefused {
  return {
    ok: false,
    why: parsed.why,
    message: parsed.message,
    ...(parsed.revision !== undefined ? { revision: parsed.revision } : {}),
  };
}

async function askJson(path: string, request: RequestInit): Promise<unknown> {
  const response = await fetch(path, request);
  if (response.headers.get("content-type") !== "application/json") {
    throw new Error("The studio's server did not answer.");
  }
  return response.json();
}

/**
 * The scene store over HTTP to Animatica's local development server.
 * Rejects when the server does not answer.
 */
function parseServerAnswer<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("The studio's server sent an unexpected answer.");
  }
  return parsed.data;
}

export const sceneStore: SceneStore = {
  async open(): Promise<OpenedScene> {
    const parsed = parseServerAnswer(
      openedSchema,
      await askJson(sceneStoreAddress, { cache: "no-store" }),
    );
    if ("ok" in parsed) throw new Error(parsed.message);
    return {
      scene: parsed.scene,
      motion: parsed.motion,
      motionChecksum: parsed.motionChecksum,
      ...(parsed.motionError !== undefined
        ? { motionError: parsed.motionError }
        : {}),
      revision: parsed.revision,
      pictureFiles: normalizePictureFiles(parsed.pictureFiles),
      ...(parsed.framesRecords !== undefined
        ? { framesRecords: parsed.framesRecords }
        : {}),
      ...(parsed.clientSize !== undefined
        ? { clientSize: parsed.clientSize }
        : {}),
      ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    };
  },

  async readPicture(pictureId: string): Promise<Uint8Array> {
    if (!idPattern.test(pictureId)) {
      throw new Error("Invalid picture id.");
    }
    const response = await fetch(`${sceneStoreAddress}/pictures/${pictureId}`, {
      cache: "no-store",
    });
    const contentType = response.headers.get("content-type");
    if (contentType === "application/json") {
      const parsed = parseServerAnswer(refusedSchema, await response.json());
      throw new Error(parsed.message);
    }
    if (
      !response.ok ||
      (contentType !== "image/png" && contentType !== "image/webp")
    ) {
      throw new Error("The studio's server did not answer.");
    }
    return new Uint8Array(await response.arrayBuffer());
  },

  async saveAnimations(
    request: SaveAnimationsRequest,
  ): Promise<SaveAnimationsResult> {
    const body = {
      revision: request.revision,
      ...(request.motion !== undefined ? { motion: request.motion } : {}),
      pictures: [...request.pictures],
      fitted: [...request.fitted],
      ...(request.keepPictures !== undefined
        ? { keepPictures: [...request.keepPictures] }
        : {}),
      ...(request.pageId !== undefined ? { pageId: request.pageId } : {}),
    };
    const parsed = parseServerAnswer(
      savedAnimationsSchema,
      await askJson(sceneStoreAddress, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    if (!parsed.ok) return toRefused(parsed);
    return {
      ok: true,
      revision: parsed.revision,
      scene: parsed.scene,
      motion: parsed.motion,
      motionChecksum: parsed.motionChecksum,
      pictureFiles: normalizePictureFiles(parsed.pictureFiles),
      ...(parsed.framesRecords !== undefined
        ? { framesRecords: parsed.framesRecords }
        : {}),
    };
  },

  async addPictures(request: AddPicturesRequest): Promise<AddPicturesResult> {
    const body = {
      revision: request.revision,
      pictures: request.pictures.map((pic) => ({
        subject: pic.subject,
        pngBase64: bytesToBase64(pic.png),
        ...(pic.expectedSize !== undefined
          ? { expectedSize: pic.expectedSize }
          : {}),
        ...(pic.deliveryFormat !== undefined
          ? { deliveryFormat: pic.deliveryFormat }
          : {}),
        ...(pic.framesRecord !== undefined
          ? {
              framesRecord: {
                kind: pic.framesRecord.kind,
                subject: pic.framesRecord.subject,
                art: pic.framesRecord.art,
                seed: pic.framesRecord.seed,
                count: pic.framesRecord.count,
                size: pic.framesRecord.size,
                ...(pic.framesRecord.sourcePng !== undefined
                  ? {
                      sourcePngBase64: bytesToBase64(
                        pic.framesRecord.sourcePng,
                      ),
                    }
                  : {}),
                source: {
                  ...(pic.framesRecord.source.file !== undefined
                    ? { file: pic.framesRecord.source.file }
                    : {}),
                  frames: pic.framesRecord.source.frames,
                  columns: pic.framesRecord.source.columns,
                  frameWidth: pic.framesRecord.source.frameWidth,
                  frameHeight: pic.framesRecord.source.frameHeight,
                  maxVisibleSide: pic.framesRecord.source.maxVisibleSide,
                },
              },
            }
          : {}),
      })),
      ...(request.motion !== undefined ? { motion: request.motion } : {}),
      ...(request.fitted !== undefined ? { fitted: [...request.fitted] } : {}),
      ...(request.keepPictures !== undefined
        ? { keepPictures: [...request.keepPictures] }
        : {}),
      ...(request.pageId !== undefined ? { pageId: request.pageId } : {}),
    };
    const parsed = parseServerAnswer(
      addPicturesSchema,
      await askJson(`${sceneStoreAddress}/pictures`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    if (!parsed.ok) return toRefused(parsed);
    return {
      ok: true,
      revision: parsed.revision,
      added: parsed.added,
      scene: parsed.scene,
      motion: parsed.motion,
      motionChecksum: parsed.motionChecksum,
      pictureFiles: normalizePictureFiles(parsed.pictureFiles),
      ...(parsed.framesRecords !== undefined
        ? { framesRecords: parsed.framesRecords }
        : {}),
    };
  },

  async replacePicture(
    request: ReplacePictureRequest,
  ): Promise<ReplacePictureResult> {
    const body = {
      revision: request.revision,
      target: request.target,
      expectedPictureId: request.expectedPictureId,
      ...(request.png !== undefined
        ? { pngBase64: bytesToBase64(request.png) }
        : {}),
      ...(request.restore !== undefined
        ? {
            restore: {
              variant: request.restore.variant,
              ...(request.restore.png !== undefined
                ? { pngBase64: bytesToBase64(request.restore.png) }
                : {}),
            },
          }
        : {}),
      ...(request.keepPictures !== undefined
        ? { keepPictures: [...request.keepPictures] }
        : {}),
      ...(request.pageId !== undefined ? { pageId: request.pageId } : {}),
    };
    const parsed = parseServerAnswer(
      replacePictureSchema,
      await askJson(`${sceneStoreAddress}/replace-picture`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    if (!parsed.ok) return toRefused(parsed);
    return {
      ok: true,
      revision: parsed.revision,
      pictureId: parsed.pictureId,
      variant: parsed.variant,
      scene: parsed.scene,
      pictureFiles: normalizePictureFiles(parsed.pictureFiles),
      ...(parsed.framesRecords !== undefined
        ? { framesRecords: parsed.framesRecords }
        : {}),
    };
  },
};

const builtFramesSheetSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    sheetId: z.string(),
    pngBase64: z.string().min(1),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    count: z.number().int().positive(),
    columns: z.number().int().positive(),
    effectiveSize: z.number().int().positive(),
    deliveryBytes: z.number().int().nonnegative(),
    framesRecord: z.strictObject({
      kind: FramesKindSchema,
      subject: z.string(),
      art: z.strictObject({ style: z.string() }),
      seed: z.number().int(),
      count: z.number().int().positive(),
      size: z.number().int().positive(),
      source: z.strictObject({
        file: z.string(),
        frames: z.number().int().positive(),
        columns: z.number().int().positive(),
        frameWidth: z.number().int().positive(),
        frameHeight: z.number().int().positive(),
        maxVisibleSide: z.number().int().positive(),
      }),
    }),
  }),
  refusedSchema,
]);

export interface BuildFramesSheetRequest {
  readonly sheetId: string;
  readonly count: number;
  readonly size: number;
}

export async function buildFramesSheet(
  request: BuildFramesSheetRequest,
): Promise<BuiltFramesSheetForApply> {
  const parsed = parseServerAnswer(
    builtFramesSheetSchema,
    await askJson(`${sceneStoreAddress}/frames/rebuild`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sheetId: request.sheetId,
        count: request.count,
        size: request.size,
      }),
    }),
  );
  if (!parsed.ok) {
    return { ok: false, message: parsed.message };
  }
  return {
    ok: true,
    sheetId: parsed.sheetId,
    png: base64ToBytes(parsed.pngBase64),
    count: parsed.count,
    columns: parsed.columns,
    effectiveSize: parsed.effectiveSize,
    framesRecord: parsed.framesRecord,
  };
}

const pmVersionSchema = z.strictObject({
  index: z.number().int().min(0).max(3),
  seed: z.number().int(),
  status: z.enum(["pending", "working", "ready", "failed"]),
  error: z.string().optional(),
  bytes: z.number().int().nonnegative().optional(),
  count: z.number().int().positive().optional(),
  columns: z.number().int().positive().optional(),
  fps: z.number().int().positive().optional(),
  size: z.number().int().positive().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  previewUrl: z.string().optional(),
});

const pmRunSchema = z.strictObject({
  runId: z.string(),
  kind: FramesKindSchema,
  clipName: z.string(),
  subject: z.string(),
  style: z.string(),
  forEffectId: z.string().optional(),
  status: z.enum(["waiting-queue", "running", "ready", "stopped"]),
  stopReason: z
    .enum(["user", "connection-lost", "restart", "deadline"])
    .optional(),
  submittedToHost: z.boolean().optional(),
  versions: z.array(pmVersionSchema),
});

const pmStateSchema = z.strictObject({
  configured: z.boolean(),
  hostState: z.enum(["ready", "away", "busy"]),
  run: pmRunSchema.nullable(),
  restarted: z.boolean().optional(),
});

const pmActionSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    run: pmRunSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    why: z.enum(["invalid", "not-found", "away", "busy", "refused"]),
    message: z.string(),
    deadlineExceeded: z.boolean().optional(),
    run: pmRunSchema.nullable().optional(),
  }),
]);

const pmKeepResponseSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    revision: z.string(),
    added: z.array(addedPictureSchema),
    scene: BuiltScene,
    motion: MotionDocument.optional(),
    motionChecksum: z.string().optional(),
    pictureFiles: z.record(z.string(), pictureFileSchema),
    framesRecords: framesRecordsSchema.optional(),
    clipId: z.string(),
    sheetId: z.string(),
  }),
  z.strictObject({
    ok: z.literal(false),
    why: z.enum(["changed-on-disk", "picture-changed", "refused", "not-found"]),
    message: z.string(),
    revision: z.string().optional(),
  }),
]);

export type PictureMakerVersionView = z.infer<typeof pmVersionSchema>;
export type PictureMakerRunView = z.infer<typeof pmRunSchema>;
export type PictureMakerStateView = z.infer<typeof pmStateSchema>;
export type PictureMakerActionView = z.infer<typeof pmActionSchema>;

export type KeepPictureMakerClientResult =
  | {
      readonly ok: true;
      readonly revision: string;
      readonly added: readonly AddedPicture[];
      readonly scene: BuiltScene;
      readonly motion: MotionDocument | undefined;
      readonly motionChecksum: string | undefined;
      readonly pictureFiles: Readonly<Record<string, PictureFile>>;
      readonly framesRecords?: Readonly<
        Record<string, z.infer<typeof FramesSheetRecordSchema>>
      >;
      readonly clipId: string;
      readonly sheetId: string;
    }
  | {
      readonly ok: false;
      readonly why:
        "changed-on-disk" | "picture-changed" | "refused" | "not-found";
      readonly message: string;
      readonly revision?: string;
    };

export async function fetchPictureMakerState(
  knownRunId?: string,
): Promise<PictureMakerStateView> {
  const qs =
    knownRunId !== undefined ? `?runId=${encodeURIComponent(knownRunId)}` : "";
  return parseServerAnswer(
    pmStateSchema,
    await askJson(`${pictureMakerAddress}/state${qs}`, { cache: "no-store" }),
  );
}

// Five generated bursts were unusable. Offer burst again once four of four
// pass the page's checks and look good.
export const OFFERED_FRAMES_KINDS: Readonly<Record<FramesKind, boolean>> = {
  turn: true,
  burst: false,
};

export async function startPictureMaker(
  params: {
    readonly kind: FramesKind;
    readonly clipName: string;
    readonly subject: string;
    readonly style: string;
    readonly forEffectId?: string;
  },
  expectedRunId?: string | null,
): Promise<PictureMakerActionView> {
  if (!OFFERED_FRAMES_KINDS[params.kind]) {
    throw new Error("This kind of picture is not offered.");
  }
  const body = {
    kind: params.kind,
    clipName: params.clipName,
    subject: params.subject,
    style: params.style,
    ...(params.forEffectId !== undefined
      ? { forEffectId: params.forEffectId }
      : {}),
    ...(expectedRunId !== undefined ? { expectedRunId } : {}),
  };
  return parseServerAnswer(
    pmActionSchema,
    await askJson(`${pictureMakerAddress}/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export async function stopPictureMaker(
  runId: string,
): Promise<PictureMakerActionView> {
  return parseServerAnswer(
    pmActionSchema,
    await askJson(`${pictureMakerAddress}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runId }),
    }),
  );
}

export async function resumePictureMaker(
  runId: string,
): Promise<PictureMakerActionView> {
  return parseServerAnswer(
    pmActionSchema,
    await askJson(`${pictureMakerAddress}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runId }),
    }),
  );
}

export async function retryPictureMakerVersion(
  runId: string,
  index: number,
): Promise<PictureMakerActionView> {
  return parseServerAnswer(
    pmActionSchema,
    await askJson(`${pictureMakerAddress}/retry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ runId, index }),
    }),
  );
}

export async function discardPictureMakerRun(runId?: string): Promise<void> {
  await askJson(`${pictureMakerAddress}/discard`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(runId !== undefined ? { runId } : {}),
  });
}

export async function keepPictureMakerVersion(params: {
  readonly runId: string;
  readonly index: number;
  readonly revision: string;
  readonly clipName?: string;
  readonly keepPictures?: readonly string[];
  readonly pageId?: string;
}): Promise<KeepPictureMakerClientResult> {
  const body = {
    runId: params.runId,
    index: params.index,
    revision: params.revision,
    ...(params.clipName !== undefined ? { clipName: params.clipName } : {}),
    ...(params.keepPictures !== undefined
      ? { keepPictures: [...params.keepPictures] }
      : {}),
    ...(params.pageId !== undefined ? { pageId: params.pageId } : {}),
  };
  const parsed = parseServerAnswer(
    pmKeepResponseSchema,
    await askJson(`${pictureMakerAddress}/keep`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  if (!parsed.ok) {
    return {
      ok: false,
      why: parsed.why,
      message: parsed.message,
      ...(parsed.revision !== undefined ? { revision: parsed.revision } : {}),
    };
  }
  return {
    ok: true,
    revision: parsed.revision,
    added: parsed.added,
    scene: parsed.scene,
    motion: parsed.motion,
    motionChecksum: parsed.motionChecksum,
    pictureFiles: normalizePictureFiles(parsed.pictureFiles),
    ...(parsed.framesRecords !== undefined
      ? { framesRecords: parsed.framesRecords }
      : {}),
    clipId: parsed.clipId,
    sheetId: parsed.sheetId,
  };
}
