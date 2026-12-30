import {
  FramesSheetRecordSchema,
  type AddPicturesRequest,
  type AddPicturesResult,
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

/** Fixed base address where Animatica's development server answers for the open scene. */
export const sceneStoreAddress = "/scene-store";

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

export interface RebuildFramesClipRequest {
  readonly revision: string;
  readonly clipId: string;
  readonly count: number;
  readonly size: number;
  readonly fps?: number;
  readonly keepPictures?: readonly string[];
}

export async function rebuildFramesClip(
  request: RebuildFramesClipRequest,
): Promise<AddPicturesResult> {
  const body = {
    revision: request.revision,
    clipId: request.clipId,
    count: request.count,
    size: request.size,
    ...(request.fps !== undefined ? { fps: request.fps } : {}),
    ...(request.keepPictures !== undefined
      ? { keepPictures: [...request.keepPictures] }
      : {}),
  };
  const parsed = parseServerAnswer(
    addPicturesSchema,
    await askJson(`${sceneStoreAddress}/frames/rebuild`, {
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
}
