import { createHash } from "node:crypto";
import { mkdir, open, readdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  framesRecordDigestInput,
  FramesSheetRecordSchema,
  isAnimaticaPictureId,
  isValidKeepPageId,
  makeFramesSourceFileName,
  makePictureId,
  motionPictureIds,
  pruneAnimationPictures,
  referencedPictureIds,
  replaceTargetVariant,
  type AddedPicture,
  type AddPicturesRequest,
  type AddPicturesResult,
  type ClientSize,
  type FramesSheetRecord,
  type FramesSheetRecordBody,
  type OpenedScene,
  type PictureFile,
  type PictureSubject,
  type ReplacePictureRequest,
  type ReplacePictureResult,
  type ReplaceTarget,
  type SaveAnimationsRequest,
  type SaveAnimationsResult,
  type SceneStore,
  type StoreRefused,
} from "@slotbench/animatica-document";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene, Id, VariantRef } from "@slotbench/scene";
import { z } from "zod";
import { acquireFolderLock, DEFAULT_LOCK_WAIT_MS } from "./folder-lock.ts";
import {
  atomicCreateFile,
  atomicReplaceFile,
  checkedJsonContent,
  expectInPlace,
  hasCode,
  inTheFormOf,
  isInside,
  jsonOf,
  readIfThere,
  sha256Buffer,
  Unavailable,
} from "./json-file.ts";
import {
  decodeAndCheckPng,
  parsePictureHeaderDimensions,
  readPictureDimensions,
  type DeliveryFormat,
} from "./pictures.ts";

export type SaveStep =
  | "write-frames-source"
  | "write-frames-record"
  | "write-stored-picture"
  | "write-delivery-picture"
  | "write-manifest-add"
  | "write-motion"
  | "swap-scene"
  | "write-manifest-cleanup"
  | "remove-old-motion"
  | "remove-old-delivery-picture"
  | "remove-old-stored-picture"
  | "remove-old-frames-record"
  | "remove-old-frames-source";

export interface FolderStoreOptions {
  /** Called right before each filesystem step checks disk state and writes/renames/deletes. */
  readonly beforeStep?: (step: SaveStep) => void | Promise<void>;
  /** Called right after each filesystem step completes (used by crash/stop tests). */
  readonly afterStep?: (step: SaveStep) => void | Promise<void>;
  /** Called right before the additive manifest write in Step 3. */
  readonly beforeManifestAdd?: () => void | Promise<void>;
  /** Called right before the final check and atomic swap of scene/scene.json in Step 5. */
  readonly beforeSwap?: () => void | Promise<void>;
  /** Called right before the cleanup manifest write in Step 6. */
  readonly beforeManifestCleanup?: () => void | Promise<void>;
  /** Maximum milliseconds to wait for another process holding the folder lock before refusing. */
  readonly lockWaitMs?: number;
  /** Optional override path for Mechanaria's client-size.json (used in tests). */
  readonly clientSizeFile?: string;
  /** Maximum distinct pages whose keepPictures lists are tracked before disabling deletion. */
  readonly maxKeepPages?: number;
}

export interface SceneFolderStore extends SceneStore {
  readonly path: string;
  /** Reads a validated frames sheet record and its lossless source PNG from `scene/art/`. */
  readFramesSource(sheetId: string): Promise<
    | {
        readonly record: FramesSheetRecord;
        readonly sourcePng: Uint8Array;
      }
    | undefined
  >;
}

const manifestLevelSchema = z.strictObject({
  file: z
    .string()
    .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/),
});

const manifestSchema = z.strictObject({
  $schema: z.string().optional(),
  images: z.record(
    z.string().min(1),
    z.strictObject({ levels: z.array(manifestLevelSchema).length(1) }),
  ),
  sounds: z.record(
    z.string().min(1),
    z.strictObject({
      levels: z.array(manifestLevelSchema).length(1),
      seconds: z.number().positive(),
    }),
  ),
});
type AssetManifest = z.infer<typeof manifestSchema>;

const gameTitleSchema = z.looseObject({
  title: z.string().min(1).optional(),
});

const clientSizeFileSchema = z.looseObject({
  base: z.looseObject({
    gzip: z.number().int().nonnegative(),
  }),
  motionPlayer: z.looseObject({
    gzip: z.number().int().nonnegative(),
  }),
});

async function readClientSize(
  filePath: string,
): Promise<ClientSize | undefined> {
  const bytes = await readIfThere(filePath);
  if (!bytes) return undefined;
  const raw = jsonOf(bytes.toString("utf8"));
  if (raw instanceof SyntaxError) return undefined;
  const parsed = clientSizeFileSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  return {
    baseBytes: parsed.data.base.gzip,
    motionPlayerBytes: parsed.data.motionPlayer.gzip,
  };
}

const CHECKSUM_PREFIX_LENGTHS = [8, 12, 16, 24, 32, 64] as const;

const changedOnDisk: StoreRefused = {
  ok: false,
  why: "changed-on-disk",
  message: "The game folder has changed since Animatica read it.",
};

const refused = (message: string, revision?: string): StoreRefused => ({
  ok: false,
  why: "refused",
  message,
  ...(revision !== undefined ? { revision } : {}),
});

const pictureChanged = (message: string): StoreRefused => ({
  ok: false,
  why: "picture-changed",
  message,
});

function motionFileName(checksumHex: string, prefixLength = 8): string {
  return `motion-${checksumHex.slice(0, prefixLength)}.json`;
}

function computeRevision(
  sceneBytes: Buffer,
  motionBytes: Buffer | undefined,
  manifestBytes: Buffer,
): string {
  const hash = createHash("sha256");
  const len = Buffer.alloc(8);
  const append = (buf: Buffer) => {
    len.writeBigUInt64BE(BigInt(buf.length));
    hash.update(len).update(buf);
  };
  append(sceneBytes);
  hash.update(Buffer.from([motionBytes === undefined ? 0 : 1]));
  if (motionBytes !== undefined) append(motionBytes);
  append(manifestBytes);
  return hash.digest("hex");
}

interface FolderSnapshot {
  readonly sceneBytes: Buffer;
  readonly sceneText: string;
  readonly scene: BuiltScene;
  readonly motionFileName: string | undefined;
  readonly motionBytes: Buffer | undefined;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly motionError: string | undefined;
  readonly manifestBytes: Buffer;
  readonly manifestText: string;
  readonly manifest: AssetManifest;
  readonly revision: string;
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
  readonly framesRecords: Readonly<Record<string, FramesSheetRecord>>;
  readonly title: string | undefined;
}

interface StagedPicture {
  readonly id: string;
  readonly storedBytes: Buffer;
  readonly deliveryBytes: Buffer;
  readonly deliveryExt: DeliveryFormat;
  readonly width: number;
  readonly height: number;
  readonly reuseStored: boolean;
  readonly reuseDelivery: boolean;
  readonly recordFileName?: string;
  readonly recordBytes?: Buffer;
  readonly reuseRecord?: boolean;
  readonly parsedRecord?: FramesSheetRecord;
  readonly sourceFileName?: string;
  readonly sourceBytes?: Buffer;
  readonly reuseSource?: boolean;
}

const KNOWN_CLIP_KINDS = new Set(["movement", "frames", "effect", "sequence"]);

function hasUnknownClipKind(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || !("clips" in raw)) {
    return false;
  }
  const clips: unknown = Reflect.get(raw, "clips");
  if (!Array.isArray(clips)) return false;
  return clips.some((clip: unknown) => {
    if (typeof clip !== "object" || clip === null || !("kind" in clip)) {
      return false;
    }
    const kind: unknown = Reflect.get(clip, "kind");
    return typeof kind === "string" && !KNOWN_CLIP_KINDS.has(kind);
  });
}

function formatMotionReadError(raw: unknown, error: unknown): string {
  if (hasUnknownClipKind(raw)) {
    return "This game's animation file has a kind of clip that Animatica doesn't know.";
  }
  if (error instanceof z.ZodError) {
    const unknownClipIssue = error.issues.some(
      (issue) =>
        issue.code === "invalid_union" &&
        issue.path[0] === "clips" &&
        issue.path.at(-1) === "kind",
    );
    if (unknownClipIssue) {
      return "This game's animation file has a kind of clip that Animatica doesn't know.";
    }
    return "The motion document is not valid.";
  }
  return "The motion document is not valid.";
}

function parseMotionBytes(bytes: Buffer):
  | {
      readonly ok: true;
      readonly motion: MotionDocument;
      readonly checksum: string;
    }
  | { readonly ok: false; readonly error: string } {
  let motionText: string;
  try {
    motionText = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
  } catch {
    return { ok: false, error: "The motion document is not valid UTF-8." };
  }
  const parsedJson = jsonOf(motionText);
  if (parsedJson instanceof SyntaxError) {
    return { ok: false, error: "The motion document is not valid JSON." };
  }
  try {
    const motion = readMotion(parsedJson);
    const checksum = sha256Buffer(
      Buffer.from(JSON.stringify(MotionDocument.parse(motion)), "utf8"),
    );
    return { ok: true, motion, checksum };
  } catch (error) {
    return {
      ok: false,
      error: formatMotionReadError(parsedJson, error),
    };
  }
}

async function findMotionFile(
  sceneDir: string,
  expectedSha: string,
): Promise<
  | {
      readonly fileName: string;
      readonly bytes: Buffer;
      readonly motion: MotionDocument | undefined;
      readonly checksum: string | undefined;
      readonly error: string | undefined;
    }
  | undefined
> {
  let firstExisting:
    | {
        readonly fileName: string;
        readonly bytes: Buffer;
        readonly motion: MotionDocument | undefined;
        readonly checksum: string | undefined;
        readonly error: string | undefined;
      }
    | undefined;

  for (const len of CHECKSUM_PREFIX_LENGTHS) {
    const fileName = motionFileName(expectedSha, len);
    const bytes = await readIfThere(join(sceneDir, fileName));
    if (bytes === undefined) continue;
    const parsed = parseMotionBytes(bytes);
    if (parsed.ok && parsed.checksum === expectedSha) {
      return {
        fileName,
        bytes,
        motion: parsed.motion,
        checksum: parsed.checksum,
        error: undefined,
      };
    }
    firstExisting ??= parsed.ok
      ? {
          fileName,
          bytes,
          motion: parsed.motion,
          checksum: parsed.checksum,
          error: undefined,
        }
      : {
          fileName,
          bytes,
          motion: undefined,
          checksum: undefined,
          error: parsed.error,
        };
  }
  return firstExisting;
}

async function pickMotionFileName(
  sceneDir: string,
  checksumHex: string,
  compactBuf: Buffer,
): Promise<
  | { readonly ok: true; readonly fileName: string; readonly reuse: boolean }
  | { readonly ok: false; readonly message: string }
> {
  for (const len of CHECKSUM_PREFIX_LENGTHS) {
    const fileName = motionFileName(checksumHex, len);
    const existing = await readIfThere(join(sceneDir, fileName));
    if (existing === undefined) {
      return { ok: true, fileName, reuse: false };
    }
    if (existing.equals(compactBuf)) {
      return { ok: true, fileName, reuse: true };
    }
    // Reuse a formatted/CRLF version of the exact same motion document untouched.
    const parsed = parseMotionBytes(existing);
    if (parsed.ok && parsed.checksum === checksumHex) {
      return { ok: true, fileName, reuse: true };
    }
  }
  return {
    ok: false,
    message: "A different motion file already exists at that name.",
  };
}

async function pickSourceFileName(
  artDir: string,
  sha256Hex: string,
  sourceBytes: Buffer,
  staged: readonly StagedPicture[],
): Promise<
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly reuse: boolean;
    }
  | { readonly ok: false; readonly message: string }
> {
  for (const len of CHECKSUM_PREFIX_LENGTHS) {
    const fileName = makeFramesSourceFileName(sha256Hex, len);
    const inBatch = staged.find((item) => item.sourceFileName === fileName);
    if (inBatch !== undefined) {
      if (inBatch.sourceBytes?.equals(sourceBytes)) {
        return { ok: true, fileName, reuse: true };
      }
      continue;
    }
    const existing = await readIfThere(join(artDir, fileName));
    if (existing !== undefined) {
      if (existing.equals(sourceBytes)) {
        return { ok: true, fileName, reuse: true };
      }
      continue;
    }
    return { ok: true, fileName, reuse: false };
  }
  return {
    ok: false,
    message: "A different source picture already exists at that name.",
  };
}

async function pickPictureId(
  root: string,
  manifest: AssetManifest,
  subject: PictureSubject,
  sha256Hex: string,
  storedBytes: Buffer,
  deliveryBytes: Buffer,
  deliveryExt: DeliveryFormat,
  staged: readonly StagedPicture[],
  buildRecordForId?: (id: string) =>
    | {
        readonly ok: true;
        readonly parsedRecord: FramesSheetRecord;
        readonly recordBytes: Buffer;
      }
    | { readonly ok: false; readonly message: string },
): Promise<
  | {
      readonly ok: true;
      readonly id: string;
      readonly reuseStored: boolean;
      readonly reuseDelivery: boolean;
      readonly reuseRecord: boolean;
      readonly parsedRecord?: FramesSheetRecord;
      readonly recordBytes?: Buffer;
    }
  | { readonly ok: false; readonly message: string }
> {
  for (const len of CHECKSUM_PREFIX_LENGTHS) {
    const id = makePictureId(subject, sha256Hex, len);
    let parsedRecord: FramesSheetRecord | undefined;
    let recordBytes: Buffer | undefined;
    if (buildRecordForId !== undefined) {
      const built = buildRecordForId(id);
      if (!built.ok) return built;
      parsedRecord = built.parsedRecord;
      recordBytes = built.recordBytes;
    }
    const inBatch = staged.find((item) => item.id === id);
    if (inBatch !== undefined) {
      if (
        inBatch.storedBytes.equals(storedBytes) &&
        inBatch.deliveryBytes.equals(deliveryBytes) &&
        inBatch.deliveryExt === deliveryExt &&
        (recordBytes === undefined
          ? inBatch.recordBytes === undefined
          : inBatch.recordBytes?.equals(recordBytes) === true)
      ) {
        return {
          ok: true,
          id,
          reuseStored: inBatch.reuseStored,
          reuseDelivery: inBatch.reuseDelivery,
          reuseRecord: inBatch.reuseRecord ?? false,
          ...(parsedRecord !== undefined ? { parsedRecord } : {}),
          ...(recordBytes !== undefined ? { recordBytes } : {}),
        };
      }
      continue;
    }

    const existingStored = await readIfThere(
      join(root, "scene", "art", `${id}.png`),
    );
    if (existingStored !== undefined && !existingStored.equals(storedBytes)) {
      continue;
    }
    const deliveryFile = `images/${id}.${deliveryExt}`;
    const existingDelivery = await readIfThere(
      join(root, "assets", "images", `${id}.${deliveryExt}`),
    );
    if (
      existingDelivery !== undefined &&
      !existingDelivery.equals(deliveryBytes)
    ) {
      continue;
    }
    const existingManifest = manifest.images[id];
    if (
      existingManifest !== undefined &&
      existingManifest.levels[0]?.file !== deliveryFile
    ) {
      continue;
    }
    let reuseRecord = false;
    if (recordBytes !== undefined) {
      const existingRecord = await readIfThere(
        join(root, "scene", "art", `${id}.json`),
      );
      if (existingRecord !== undefined) {
        if (!existingRecord.equals(recordBytes)) {
          continue;
        }
        reuseRecord = true;
      }
    }
    return {
      ok: true,
      id,
      reuseStored: existingStored !== undefined,
      reuseDelivery: existingDelivery !== undefined,
      reuseRecord,
      ...(parsedRecord !== undefined ? { parsedRecord } : {}),
      ...(recordBytes !== undefined ? { recordBytes } : {}),
    };
  }
  return {
    ok: false,
    message: "A different picture already exists at that name.",
  };
}

const ANIMATICA_SCENE_SHEET_ID_PATTERN = /^animatica-scene-([0-9a-f]{8,64})$/;
const ANIMATICA_SOURCE_HASH_PATTERN =
  /^animatica-source-([0-9a-f]{8,64})\.png$/;

function extractSceneSheetHash(sheetId: string): string | undefined {
  return ANIMATICA_SCENE_SHEET_ID_PATTERN.exec(sheetId)?.[1];
}

function extractSourceFileHash(fileName: string): string | undefined {
  return ANIMATICA_SOURCE_HASH_PATTERN.exec(fileName)?.[1];
}

function bytesMatchHashPrefix(bytes: Buffer, expectedPrefix: string): boolean {
  return sha256Buffer(bytes).startsWith(expectedPrefix);
}

function computeFramesRecordSha256(body: FramesSheetRecordBody): string {
  return sha256Buffer(Buffer.from(framesRecordDigestInput(body), "utf8"));
}

const SOURCE_FILE_SCAN_PATTERN = /animatica-source-[0-9a-f]{8,64}\.png/g;

function extractMentionedSourceFiles(bytes: Buffer): readonly string[] {
  const text = bytes.toString("utf8");
  return text.match(SOURCE_FILE_SCAN_PATTERN) ?? [];
}

/**
 * Parses a frames record JSON buffer and verifies that it is whole:
 * - valid UTF-8 JSON matching `FramesSheetRecordSchema`,
 * - `record.sheet === expectedSheetId`,
 * - `record.recordSha256` matches SHA-256 over the canonical record content,
 * - internal file names match the sheet ID (`${sheetId}.png`, `${sheetId}.webp|png`) and `record.source.file`.
 */
function parseWholeFramesRecord(
  recordBytes: Buffer,
  expectedSheetId: string,
): FramesSheetRecord | undefined {
  let recordText: string;
  try {
    recordText = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(recordBytes);
  } catch {
    return undefined;
  }
  const raw = jsonOf(recordText);
  if (raw instanceof SyntaxError) return undefined;
  const parsed = FramesSheetRecordSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const record = parsed.data;
  if (record.sheet !== expectedSheetId) return undefined;
  if (record.files.stored.file !== `${expectedSheetId}.png`) return undefined;
  if (record.files.source.file !== record.source.file) return undefined;
  if (
    record.files.delivery.file !== `${expectedSheetId}.webp` &&
    record.files.delivery.file !== `${expectedSheetId}.png`
  ) {
    return undefined;
  }
  const expectedDigest = computeFramesRecordSha256(record);
  if (record.recordSha256 !== expectedDigest) return undefined;
  return record;
}

/**
 * Reads and strictly validates `scene/art/<sheetId>.json`, verifying:
 * 1. `sheetId` has an Animatica content hash and `scene/art/<sheetId>.png` matches both
 *    the hash in its name and `record.files.stored.sha256`;
 * 2. the JSON is whole (`parseWholeFramesRecord`, including `recordSha256`);
 * 3. the referenced source PNG exists as a non-symlink PNG, matches both the hash in its filename
 *    and `record.files.source.sha256`, and has the exact expected dimensions.
 * Any missing, damaged, foreign, or mismatched file returns `undefined` (counts as missing).
 */
async function readValidatedFramesRecord(
  root: string,
  sheetId: string,
): Promise<
  | {
      readonly record: FramesSheetRecord;
      readonly sheetBytes: Buffer;
      readonly sourceBytes: Buffer;
    }
  | undefined
> {
  if (!Id.safeParse(sheetId).success) return undefined;
  const sheetHash = extractSceneSheetHash(sheetId);
  if (sheetHash === undefined) return undefined;
  const artDir = join(root, "scene", "art");

  // Verify the record JSON exists and is whole (checksum + schema + internal consistency).
  const recordPath = join(artDir, `${sheetId}.json`);
  if (!isInside(artDir, recordPath)) return undefined;
  let recordBytes: Buffer | undefined;
  try {
    await expectInPlace(recordPath);
    recordBytes = await readIfThere(recordPath);
  } catch {
    return undefined;
  }
  if (!recordBytes) return undefined;
  const record = parseWholeFramesRecord(recordBytes, sheetId);
  if (!record) return undefined;

  // Verify the stored sheet PNG exists and matches both its filename hash and the record's full SHA-256.
  const sheetPath = join(artDir, record.files.stored.file);
  if (!isInside(artDir, sheetPath)) return undefined;
  let sheetBytes: Buffer | undefined;
  try {
    await expectInPlace(sheetPath);
    sheetBytes = await readIfThere(sheetPath);
  } catch {
    return undefined;
  }
  if (
    !sheetBytes ||
    !bytesMatchHashPrefix(sheetBytes, sheetHash) ||
    sha256Buffer(sheetBytes) !== record.files.stored.sha256
  ) {
    return undefined;
  }

  // Verify the source PNG exists, matches both its filename hash and the record's full SHA-256, and has exact dimensions.
  const sourceHash = extractSourceFileHash(record.source.file);
  if (sourceHash === undefined) return undefined;
  const sourcePath = join(artDir, record.source.file);
  if (!isInside(artDir, sourcePath)) return undefined;
  let sourceBytes: Buffer | undefined;
  try {
    await expectInPlace(sourcePath);
    sourceBytes = await readIfThere(sourcePath);
  } catch {
    return undefined;
  }
  if (
    !sourceBytes ||
    !bytesMatchHashPrefix(sourceBytes, sourceHash) ||
    sha256Buffer(sourceBytes) !== record.files.source.sha256
  ) {
    return undefined;
  }
  const expectedWidth = record.source.frameWidth * record.source.columns;
  const expectedRows = Math.ceil(record.source.frames / record.source.columns);
  const expectedHeight = record.source.frameHeight * expectedRows;
  const dims = await readPictureDimensions(sourceBytes);
  if (!dims || dims.width !== expectedWidth || dims.height !== expectedHeight) {
    return undefined;
  }
  return { record, sheetBytes, sourceBytes };
}

interface SelfDescribingLeftovers {
  readonly manifestIds: readonly string[];
  readonly deliveryFiles: ReadonlyMap<string, string>;
  readonly storedFiles: ReadonlyMap<string, string>;
  readonly recordFiles: ReadonlyMap<string, string>;
  readonly sourceFiles: ReadonlyMap<string, string>;
}

/**
 * Rule 1 (self-describing cleanup after restart/crash), run ONLY under the folder lock during a
 * normal save (never on open):
 * - A file is deleted ONLY when its record is whole (`recordSha256` valid) AND the file's name and
 *   full SHA-256 bytes match what the record itself names.
 * - A manifest entry is removed ONLY when it points at `images/<record.files.delivery.file>` alone
 *   and no other manifest entry references that file.
 * - If anything in a set differs (another file beside it, a replaced file, a remapped manifest entry,
 *   a symlink, or a non-whole record), the WHOLE set is left alone, source included.
 * - A source without any remaining record goes ONLY if its bytes match its filename hash and no
 *   record in the folder (whole or not) names it.
 */
async function discoverSelfDescribingLeftovers(
  root: string,
  manifest: AssetManifest,
  keep: ReadonlySet<string>,
): Promise<SelfDescribingLeftovers> {
  const artDir = join(root, "scene", "art");
  const imagesDir = join(root, "assets", "images");
  let artEntries: string[];
  try {
    artEntries = await readdir(artDir);
  } catch {
    artEntries = [];
  }
  let imageEntries: string[];
  try {
    imageEntries = await readdir(imagesDir);
  } catch {
    imageEntries = [];
  }

  const manifestIds: string[] = [];
  const deliveryFiles = new Map<string, string>();
  const storedFiles = new Map<string, string>();
  const recordFiles = new Map<string, string>();
  const sourceFiles = new Map<string, string>();
  const protectedSources = new Set<string>();

  const protectFromRaw = (bytes: Buffer | undefined): void => {
    if (!bytes) return;
    for (const src of extractMentionedSourceFiles(bytes)) {
      protectedSources.add(src);
    }
  };

  for (const fileName of artEntries) {
    if (!fileName.endsWith(".json")) continue;
    const recordPath = join(artDir, fileName);
    if (!isInside(artDir, recordPath)) continue;

    let recordBytes: Buffer | undefined;
    try {
      await expectInPlace(recordPath);
      recordBytes = await readIfThere(recordPath);
    } catch {
      continue;
    }
    if (!recordBytes) continue;

    const sheetId = fileName.slice(0, -5);
    const sheetHash = extractSceneSheetHash(sheetId);
    if (sheetHash === undefined || keep.has(sheetId)) {
      protectFromRaw(recordBytes);
      continue;
    }

    const record = parseWholeFramesRecord(recordBytes, sheetId);
    if (!record) {
      // Non-whole record -> leave the whole set alone, source included.
      protectFromRaw(recordBytes);
      continue;
    }

    const sourceFileName = record.files.source.file;
    const deliveryFileName = record.files.delivery.file;
    const storedFileName = record.files.stored.file;
    const expectedManifestFile = `images/${deliveryFileName}`;

    // Check for any other file beside the named delivery file (e.g. a user PNG beside our WebP).
    const hasSideFile = imageEntries.some((entry) => {
      if (entry === deliveryFileName) return false;
      const dot = entry.indexOf(".");
      const stem = dot === -1 ? entry : entry.slice(0, dot);
      return stem === sheetId;
    });
    if (hasSideFile) {
      protectedSources.add(sourceFileName);
      continue;
    }

    // Check manifest entry: if present, must point solely at our named delivery file.
    const manifestEntry = Object.hasOwn(manifest.images, sheetId)
      ? manifest.images[sheetId]
      : undefined;
    if (manifestEntry !== undefined) {
      if (
        manifestEntry.levels.length !== 1 ||
        manifestEntry.levels[0]?.file !== expectedManifestFile
      ) {
        protectedSources.add(sourceFileName);
        continue;
      }
    }
    const referencedByOtherManifestEntry = Object.entries(manifest.images).some(
      ([otherId, entry]) =>
        otherId !== sheetId &&
        entry.levels.some((l) => l.file === expectedManifestFile),
    );
    if (referencedByOtherManifestEntry) {
      protectedSources.add(sourceFileName);
      continue;
    }

    // Verify stored PNG (if present) matches record.files.stored.sha256 and filename hash.
    const storedPath = join(artDir, storedFileName);
    if (!isInside(artDir, storedPath)) {
      protectedSources.add(sourceFileName);
      continue;
    }
    let storedBytes: Buffer | undefined;
    try {
      storedBytes = await readIfThere(storedPath);
      if (storedBytes !== undefined) await expectInPlace(storedPath);
    } catch {
      protectedSources.add(sourceFileName);
      continue;
    }
    if (
      storedBytes !== undefined &&
      (sha256Buffer(storedBytes) !== record.files.stored.sha256 ||
        !bytesMatchHashPrefix(storedBytes, sheetHash))
    ) {
      protectedSources.add(sourceFileName);
      continue;
    }

    // Verify delivered file (if present) matches record.files.delivery.sha256.
    const deliveryPath = join(imagesDir, deliveryFileName);
    if (!isInside(imagesDir, deliveryPath)) {
      protectedSources.add(sourceFileName);
      continue;
    }
    let deliveryBytes: Buffer | undefined;
    try {
      deliveryBytes = await readIfThere(deliveryPath);
      if (deliveryBytes !== undefined) await expectInPlace(deliveryPath);
    } catch {
      protectedSources.add(sourceFileName);
      continue;
    }
    if (
      deliveryBytes !== undefined &&
      sha256Buffer(deliveryBytes) !== record.files.delivery.sha256
    ) {
      protectedSources.add(sourceFileName);
      continue;
    }

    // Verify source PNG (if present) matches record.files.source.sha256 and filename hash.
    const sourceHash = extractSourceFileHash(sourceFileName);
    const sourcePath = join(artDir, sourceFileName);
    if (sourceHash === undefined || !isInside(artDir, sourcePath)) {
      protectedSources.add(sourceFileName);
      continue;
    }
    let sourceBytes: Buffer | undefined;
    try {
      sourceBytes = await readIfThere(sourcePath);
      if (sourceBytes !== undefined) await expectInPlace(sourcePath);
    } catch {
      protectedSources.add(sourceFileName);
      continue;
    }
    if (
      sourceBytes !== undefined &&
      (sha256Buffer(sourceBytes) !== record.files.source.sha256 ||
        !bytesMatchHashPrefix(sourceBytes, sourceHash))
    ) {
      protectedSources.add(sourceFileName);
      continue;
    }

    // Every present piece of the set matches the whole record: mark ONLY those exact named items.
    if (manifestEntry !== undefined) {
      manifestIds.push(sheetId);
    }
    if (deliveryBytes !== undefined) {
      deliveryFiles.set(deliveryFileName, record.files.delivery.sha256);
    }
    if (storedBytes !== undefined) {
      storedFiles.set(storedFileName, record.files.stored.sha256);
    }
    recordFiles.set(fileName, sha256Buffer(recordBytes));
  }

  // Sweep orphaned source PNGs ONLY if their bytes match their name AND no remaining record names them.
  for (const fileName of artEntries) {
    const sourceHash = extractSourceFileHash(fileName);
    if (sourceHash === undefined) continue;
    if (protectedSources.has(fileName)) continue;
    const sourcePath = join(artDir, fileName);
    if (!isInside(artDir, sourcePath)) continue;
    let sourceBytes: Buffer | undefined;
    try {
      await expectInPlace(sourcePath);
      sourceBytes = await readIfThere(sourcePath);
    } catch {
      continue;
    }
    if (sourceBytes && bytesMatchHashPrefix(sourceBytes, sourceHash)) {
      sourceFiles.set(fileName, sha256Buffer(sourceBytes));
    }
  }

  return {
    manifestIds,
    deliveryFiles,
    storedFiles,
    recordFiles,
    sourceFiles,
  };
}

const missingPictureMessage = (id: string): string =>
  `Picture "${id}" is missing from disk. Save the scene again in Scenaria, or put the file back.`;

/**
 * Rule A: single gate checked under the lock before every write operation.
 * Returns undefined when the folder is whole, or the refusal reason why not.
 */
function checkFolderWhole(snapshot: FolderSnapshot): string | undefined {
  if (snapshot.scene.animation !== undefined) {
    if (snapshot.motionError !== undefined) return snapshot.motionError;
    if (snapshot.motionBytes === undefined) {
      return "The motion document referenced by the scene is missing.";
    }
    if (snapshot.motionChecksum !== snapshot.scene.animation.motion) {
      return "The motion document checksum does not match the scene.";
    }
  }
  const requiredIds = new Set<string>([
    ...referencedPictureIds(snapshot.scene, snapshot.motion),
    ...Object.keys(snapshot.manifest.images),
  ]);
  for (const id of requiredIds) {
    if (!Object.hasOwn(snapshot.pictureFiles, id)) {
      return missingPictureMessage(id);
    }
  }
  return undefined;
}

function manifestFileSet(manifest: AssetManifest): Set<string> {
  const files = new Set<string>();
  for (const entry of Object.values(manifest.images)) {
    const level = entry.levels[0];
    if (level) files.add(level.file);
  }
  return files;
}

async function readInsideNoLink(
  root: string,
  relPath: string,
): Promise<Buffer> {
  const expected = join(root, relPath);
  const bytes = await readIfThere(expected);
  if (!bytes) {
    throw new Unavailable("A required game file is missing.");
  }
  if (!isInside(root, expected)) {
    throw new Unavailable("A game file path leaves the game folder.");
  }
  return bytes;
}

async function statInsideNoLink(
  root: string,
  relPath: string,
): Promise<number | undefined> {
  const expected = join(root, relPath);
  if (!isInside(root, expected)) {
    throw new Unavailable("A picture path leaves the game folder.");
  }
  try {
    const real = await realpath(expected);
    if (real !== expected) {
      throw new Unavailable("A game file cannot be a link to another path.");
    }
    const info = await stat(real);
    return info.isFile() ? info.size : undefined;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

async function expectInPlaceIfExists(expectedPath: string): Promise<void> {
  try {
    await expectInPlace(expectedPath);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
}

async function readHeaderDimensionsFromFile(
  filePath: string,
): Promise<{ readonly width: number; readonly height: number } | undefined> {
  let handle;
  try {
    handle = await open(filePath, "r");
    const buf = Buffer.alloc(32);
    const { bytesRead } = await handle.read(buf, 0, 32, 0);
    return parsePictureHeaderDimensions(buf.subarray(0, bytesRead));
  } catch {
    return undefined;
  } finally {
    await handle?.close();
  }
}

async function readFolderSnapshot(root: string): Promise<FolderSnapshot> {
  await expectInPlace(root);
  await expectInPlace(join(root, "scene"));
  await expectInPlace(join(root, "assets"));
  await expectInPlaceIfExists(join(root, "scene", "art"));
  await expectInPlaceIfExists(join(root, "assets", "images"));
  const scenePath = join(root, "scene", "scene.json");
  const manifestPath = join(root, "assets", "manifest.json");

  const sceneBytes = await readInsideNoLink(root, join("scene", "scene.json"));
  const { text: sceneText, document: sceneRaw } = await checkedJsonContent(
    scenePath,
    sceneBytes,
    "The scene file",
  );
  const sceneParsed = BuiltScene.safeParse(sceneRaw);
  if (!sceneParsed.success) {
    throw new Unavailable("The scene file is not a valid built scene.");
  }
  const scene = sceneParsed.data;

  const manifestBytes = await readInsideNoLink(
    root,
    join("assets", "manifest.json"),
  );
  const { text: manifestText, document: manifestRaw } =
    await checkedJsonContent(manifestPath, manifestBytes, "The asset manifest");
  const manifestParsed = manifestSchema.safeParse(manifestRaw);
  if (!manifestParsed.success) {
    throw new Unavailable("The asset manifest is not valid.");
  }
  const manifest = manifestParsed.data;

  let foundMotionFileName: string | undefined;
  let motionBytes: Buffer | undefined;
  let motion: MotionDocument | undefined;
  let motionChecksum: string | undefined;
  let motionError: string | undefined;
  if (scene.animation) {
    const found = await findMotionFile(
      join(root, "scene"),
      scene.animation.motion,
    );
    if (found !== undefined) {
      foundMotionFileName = found.fileName;
      motionBytes = found.bytes;
      motion = found.motion;
      motionChecksum = found.checksum;
      motionError = found.error;
    }
  }

  const pictureFiles: Record<string, PictureFile> = {};
  const framesRecords: Record<string, FramesSheetRecord> = {};
  const animPicSet = new Set(scene.animation?.pictures ?? []);
  let artJsonFiles: Set<string> | undefined;
  try {
    const names = await readdir(join(root, "scene", "art"));
    artJsonFiles = new Set(names.filter((n) => n.endsWith(".json")));
  } catch {
    artJsonFiles = new Set();
  }
  for (const [id, entry] of Object.entries(manifest.images)) {
    const level = entry.levels[0];
    if (!level) continue;
    const size = await statInsideNoLink(root, join("assets", level.file));
    if (size !== undefined) {
      const checkExtra = animPicSet.has(id) || isAnimaticaPictureId(id);
      const dims = checkExtra
        ? await readHeaderDimensionsFromFile(join(root, "assets", level.file))
        : undefined;
      pictureFiles[id] = {
        file: level.file,
        bytes: size,
        ...(dims !== undefined
          ? { width: dims.width, height: dims.height }
          : {}),
      };
      if (checkExtra && artJsonFiles.has(`${id}.json`)) {
        const validated = await readValidatedFramesRecord(root, id);
        if (validated !== undefined) {
          framesRecords[id] = validated.record;
        }
      }
    }
  }

  let title: string | undefined;
  const gameBytes = await readIfThere(join(root, "game.json"));
  if (gameBytes) {
    const raw = jsonOf(gameBytes.toString("utf8"));
    const parsedGame = gameTitleSchema.safeParse(raw);
    if (parsedGame.success && parsedGame.data.title) {
      title = parsedGame.data.title;
    }
  }

  const revision = computeRevision(sceneBytes, motionBytes, manifestBytes);
  return {
    sceneBytes,
    sceneText,
    scene,
    motionFileName: foundMotionFileName,
    motionBytes,
    motion,
    motionChecksum,
    motionError,
    manifestBytes,
    manifestText,
    manifest,
    revision,
    pictureFiles,
    framesRecords,
    title,
  };
}

/** Default maximum number of distinct page keep-lists remembered per store session. */
export const DEFAULT_MAX_KEEP_PAGES = 64;

/**
 * Opens a game folder as an atomic SceneStore.
 * Rejects folders outside the repository, symlinks, or unreadable scene/manifest files.
 */
export async function openSceneFolder(
  repository: string,
  folder: string,
  options?: FolderStoreOptions,
): Promise<SceneFolderStore> {
  const repoRoot = await realpath(repository);
  const root = await realpath(folder);
  if (!isInside(repoRoot, root)) {
    throw new Error(`${folder} is outside the repository.`);
  }
  const info = await stat(root);
  if (!info.isDirectory()) {
    throw new Error(`${folder} is not a folder.`);
  }

  // Validate immediately on startup so broken folders fail fast.
  await readFolderSnapshot(root);

  // Clean-up ownership for ordinary (non-recorded) pictures and motion files:
  // filename -> SHA-256 of the exact bytes THIS store wrote, and manifest ID -> exact JSON.
  // Recorded frames sheets (manifest entry, WebP, PNG, record, source) are cleaned up ONLY by
  // their verified record (`discoverSelfDescribingLeftovers`) in both same-session and restart.
  const ownedStoredFiles = new Map<string, string>();
  const ownedDeliveryFiles = new Map<string, string>();
  const ownedMotionFiles = new Map<string, string>();
  const ownedManifestEntries = new Map<string, string>();

  // Fault 2 (one rule in one place): per-page keepPictures holds for the life of this store.
  // Each page's latest list replaces its own old one; requests without a pageId share one slot.
  // Only pictures named by NO page's latest list (and not referenced by the scene/motion) may be
  // deleted. Beyond maxKeepPages distinct pages, delete nothing instead of forgetting a page.
  const maxKeepPages = Math.max(
    1,
    options?.maxKeepPages ?? DEFAULT_MAX_KEEP_PAGES,
  );
  const SHARED_PAGE_KEY = "__shared__";
  const pageKeepLists = new Map<string, ReadonlySet<string>>();
  let pageHoldLimitExceeded = false;

  const resolvePageHolds = (
    pageId: string | undefined,
    keepPictures: readonly string[],
    commit: boolean,
  ): {
    readonly allowDelete: boolean;
    readonly heldIds: ReadonlySet<string>;
  } => {
    const key = pageId ?? SHARED_PAGE_KEY;
    const alreadyKnown = pageKeepLists.has(key);
    const wouldExceed =
      pageHoldLimitExceeded ||
      (!alreadyKnown && pageKeepLists.size >= maxKeepPages);
    if (commit) {
      if (wouldExceed) {
        pageHoldLimitExceeded = true;
      } else {
        pageKeepLists.set(key, new Set(keepPictures));
      }
    }
    if (wouldExceed) {
      return { allowDelete: false, heldIds: new Set() };
    }
    const union = new Set<string>();
    for (const [k, list] of pageKeepLists) {
      if (k === key) continue;
      for (const id of list) union.add(id);
    }
    for (const id of keepPictures) union.add(id);
    return { allowDelete: true, heldIds: union };
  };

  let last: Promise<unknown> = Promise.resolve();
  /** One operation at a time in one server. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next;
    return next;
  };

  /** Cross-process OS-held lock held from before the revision check through scene swap & cleanup. */
  const withFolderLock = async <T>(
    work: () => Promise<T>,
  ): Promise<T | StoreRefused> => {
    const lock = await acquireFolderLock(
      root,
      options?.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS,
    );
    if (!lock.ok) {
      return refused(lock.message);
    }
    try {
      return await work();
    } finally {
      await lock.handle.release();
    }
  };

  async function hasPendingOwnedCleanup(
    before: FolderSnapshot,
    nextScene: BuiltScene,
    keep: ReadonlySet<string>,
  ): Promise<boolean> {
    for (const [id, expectedEntryJson] of [...ownedManifestEntries]) {
      const currentEntry = before.manifest.images[id];
      if (
        currentEntry === undefined ||
        JSON.stringify(currentEntry) !== expectedEntryJson
      ) {
        ownedManifestEntries.delete(id);
        continue;
      }
      if (!keep.has(id)) return true;
    }
    const activeMotionFile =
      nextScene.animation !== undefined ? before.motionFileName : undefined;
    for (const [name, expectedSha] of [...ownedMotionFiles]) {
      if (name === activeMotionFile) continue;
      const bytes = await readIfThere(join(root, "scene", name));
      if (bytes !== undefined && sha256Buffer(bytes) === expectedSha) {
        return true;
      }
      ownedMotionFiles.delete(name);
    }
    if (
      before.motionFileName !== undefined &&
      before.motionFileName !== activeMotionFile
    ) {
      return true;
    }
    const manifestFiles = manifestFileSet(before.manifest);
    const stripPictureExt = (fileName: string): string =>
      fileName.endsWith(".png")
        ? fileName.slice(0, -4)
        : fileName.endsWith(".webp")
          ? fileName.slice(0, -5)
          : fileName.endsWith(".json")
            ? fileName.slice(0, -5)
            : fileName;
    for (const [fileName, expectedSha] of [...ownedDeliveryFiles]) {
      const id = stripPictureExt(fileName);
      if (!keep.has(id) && !manifestFiles.has(`images/${fileName}`)) {
        const bytes = await readIfThere(
          join(root, "assets", "images", fileName),
        );
        if (bytes !== undefined && sha256Buffer(bytes) === expectedSha) {
          return true;
        }
        ownedDeliveryFiles.delete(fileName);
      }
    }
    for (const [fileName, expectedSha] of [...ownedStoredFiles]) {
      const id = stripPictureExt(fileName);
      if (!keep.has(id) && !Object.hasOwn(before.manifest.images, id)) {
        const bytes = await readIfThere(join(root, "scene", "art", fileName));
        if (bytes !== undefined && sha256Buffer(bytes) === expectedSha) {
          return true;
        }
        ownedStoredFiles.delete(fileName);
      }
    }
    const selfDescribing = await discoverSelfDescribingLeftovers(
      root,
      before.manifest,
      keep,
    );
    if (
      selfDescribing.manifestIds.length > 0 ||
      selfDescribing.deliveryFiles.size > 0 ||
      selfDescribing.storedFiles.size > 0 ||
      selfDescribing.recordFiles.size > 0 ||
      selfDescribing.sourceFiles.size > 0
    ) {
      return true;
    }
    return false;
  }

  /**
   * Executes the 9-step atomic commit under Rules B, C and D:
   * every create, replace and delete goes through `changeDisk`, which asks `inspectDiskState`
   * directly before touching disk.
   */
  async function commitChanges(params: {
    readonly before: FolderSnapshot;
    readonly nextScene: BuiltScene;
    readonly nextMotion: MotionDocument | undefined;
    readonly nextMotionCompact: string | undefined;
    readonly stagedPictures: readonly StagedPicture[];
    readonly keepPictures: readonly string[];
    readonly pageId: string | undefined;
  }): Promise<
    { readonly ok: true; readonly snapshot: FolderSnapshot } | StoreRefused
  > {
    const {
      before,
      nextScene,
      nextMotion,
      nextMotionCompact,
      stagedPictures,
      keepPictures,
      pageId,
    } = params;

    const sceneDir = join(root, "scene");
    const artDir = join(sceneDir, "art");
    const assetsDir = join(root, "assets");
    const imagesDir = join(assetsDir, "images");
    const scenePath = join(sceneDir, "scene.json");
    const manifestPath = join(assetsDir, "manifest.json");

    // Compute the exact complete "after" state (scene, motion, manifest) BEFORE writing anything.
    const addedImages = { ...before.manifest.images };
    const newlyAddedManifestEntries: {
      readonly id: string;
      readonly json: string;
      readonly hasFramesRecord: boolean;
    }[] = [];
    for (const pic of stagedPictures) {
      if (!Object.hasOwn(addedImages, pic.id)) {
        const entry = {
          levels: [{ file: `images/${pic.id}.${pic.deliveryExt}` }],
        };
        addedImages[pic.id] = entry;
        newlyAddedManifestEntries.push({
          id: pic.id,
          json: JSON.stringify(entry),
          hasFramesRecord: pic.parsedRecord !== undefined,
        });
      }
    }
    const manifestWillBeAdded = newlyAddedManifestEntries.length > 0;
    const afterManifest: AssetManifest = manifestWillBeAdded
      ? { ...before.manifest, images: addedImages }
      : before.manifest;
    const afterManifestText = manifestWillBeAdded
      ? await inTheFormOf(manifestPath, before.manifestText, afterManifest)
      : before.manifestText;
    const afterManifestBytes = manifestWillBeAdded
      ? Buffer.from(afterManifestText, "utf8")
      : before.manifestBytes;

    const nextMotionSha = nextScene.animation?.motion;
    let afterMotionFileName: string | undefined;
    let afterMotionBytes: Buffer | undefined;
    let reuseMotionFile = false;
    if (
      nextMotion !== undefined &&
      nextMotionCompact !== undefined &&
      nextMotionSha
    ) {
      const motionBuf = Buffer.from(nextMotionCompact, "utf8");
      const picked = await pickMotionFileName(
        sceneDir,
        nextMotionSha,
        motionBuf,
      );
      if (!picked.ok) return refused(picked.message);
      afterMotionFileName = picked.fileName;
      reuseMotionFile = picked.reuse;
      if (picked.reuse) {
        const existingMotion = await readIfThere(
          join(sceneDir, picked.fileName),
        );
        afterMotionBytes = existingMotion ?? motionBuf;
      } else {
        afterMotionBytes = motionBuf;
      }
    }

    const formattedScene = await inTheFormOf(
      scenePath,
      before.sceneText,
      nextScene,
    );
    const afterSceneBytes = Buffer.from(formattedScene, "utf8");
    const sceneChanged = !afterSceneBytes.equals(before.sceneBytes);

    // Rule D: files this save relies on (reused before writing, plus every file written so far).
    const requiredFilesSoFar = new Map<string, Buffer>();
    for (const pic of stagedPictures) {
      if (pic.reuseSource && pic.sourceFileName && pic.sourceBytes) {
        requiredFilesSoFar.set(
          join(artDir, pic.sourceFileName),
          pic.sourceBytes,
        );
      }
      if (pic.reuseRecord && pic.recordFileName && pic.recordBytes) {
        requiredFilesSoFar.set(
          join(artDir, pic.recordFileName),
          pic.recordBytes,
        );
      }
      if (pic.reuseStored) {
        requiredFilesSoFar.set(join(artDir, `${pic.id}.png`), pic.storedBytes);
      }
      if (pic.reuseDelivery) {
        requiredFilesSoFar.set(
          join(imagesDir, `${pic.id}.${pic.deliveryExt}`),
          pic.deliveryBytes,
        );
      }
    }
    if (
      afterMotionFileName !== undefined &&
      afterMotionBytes !== undefined &&
      reuseMotionFile
    ) {
      requiredFilesSoFar.set(
        join(sceneDir, afterMotionFileName),
        afterMotionBytes,
      );
    }

    let cleanedManifestBytes: Buffer | undefined;

    type DiskState =
      | "before"
      | "manifest-ours"
      | "manifest-only"
      | "after"
      | "after-cleaned"
      | "somebody-else";

    /**
     * Rule C + Rule D: single state inspector comparing disk against this save's exact "before",
     * "after", cleaned manifest, and all files written or reused so far.
     * Another program that does not use our lock can still write in the instant between this check and the change itself.
     */
    const inspectDiskState = async (): Promise<DiskState> => {
      const nowScene = await readIfThere(scenePath);
      const nowManifest = await readIfThere(manifestPath);
      const nowBeforeMotion =
        before.motionFileName !== undefined
          ? await readIfThere(join(sceneDir, before.motionFileName))
          : undefined;
      const nowAfterMotion =
        afterMotionFileName !== undefined
          ? await readIfThere(join(sceneDir, afterMotionFileName))
          : undefined;

      let filesOk = true;
      for (const [filePath, expectedBytes] of requiredFilesSoFar) {
        const nowFile = await readIfThere(filePath);
        if (nowFile === undefined || !nowFile.equals(expectedBytes)) {
          filesOk = false;
          break;
        }
      }

      const beforeSceneSame =
        nowScene !== undefined && nowScene.equals(before.sceneBytes);
      const beforeMotionSame =
        before.motionBytes === undefined
          ? nowBeforeMotion === undefined
          : nowBeforeMotion !== undefined &&
            nowBeforeMotion.equals(before.motionBytes);
      const beforeManifestSame =
        nowManifest !== undefined && nowManifest.equals(before.manifestBytes);

      const afterSceneSame =
        nowScene !== undefined && nowScene.equals(afterSceneBytes);
      const afterMotionSame =
        afterMotionBytes === undefined
          ? true
          : nowAfterMotion !== undefined &&
            nowAfterMotion.equals(afterMotionBytes);
      const afterManifestSame =
        nowManifest !== undefined && nowManifest.equals(afterManifestBytes);
      const cleanedManifestSame =
        cleanedManifestBytes !== undefined &&
        nowManifest !== undefined &&
        nowManifest.equals(cleanedManifestBytes);

      if (filesOk && afterSceneSame && afterMotionSame && cleanedManifestSame) {
        return "after-cleaned";
      }
      if (
        filesOk &&
        sceneChanged &&
        afterSceneSame &&
        afterMotionSame &&
        afterManifestSame
      ) {
        return "after";
      }
      if (
        filesOk &&
        beforeSceneSame &&
        beforeMotionSame &&
        beforeManifestSame
      ) {
        return "before";
      }
      if (
        manifestWillBeAdded &&
        beforeSceneSame &&
        beforeMotionSame &&
        afterManifestSame
      ) {
        return filesOk ? "manifest-ours" : "manifest-only";
      }
      return "somebody-else";
    };

    type DiskChange =
      | {
          readonly kind: "create";
          readonly path: string;
          readonly bytes: Buffer;
          readonly label: string;
        }
      | {
          readonly kind: "replace";
          readonly path: string;
          readonly bytes: Buffer;
          readonly label: string;
        }
      | {
          readonly kind: "delete";
          readonly path: string;
          readonly expectedSha256: string;
        };

    type DoorResult =
      | {
          readonly ok: true;
          readonly changed: boolean;
          readonly owned: boolean;
        }
      | {
          readonly ok: false;
          readonly why: "aborted" | "in-use";
          readonly message: string;
        };

    const matchesState = (
      actual: DiskState,
      expected: DiskState | readonly DiskState[],
    ): boolean =>
      Array.isArray(expected) ? expected.includes(actual) : actual === expected;

    /**
     * Rule D: the one door through which every create, replace and delete passes.
     * Checks `inspectDiskState()` directly before every change; does nothing if state differs.
     */
    const changeDisk = async (
      step: SaveStep | undefined,
      expected: DiskState | readonly DiskState[],
      change: DiskChange,
    ): Promise<DoorResult> => {
      if (step === "write-manifest-add") await options?.beforeManifestAdd?.();
      if (step === "swap-scene") await options?.beforeSwap?.();
      if (step === "write-manifest-cleanup") {
        await options?.beforeManifestCleanup?.();
      }
      if (step !== undefined) await options?.beforeStep?.(step);

      const check = async (): Promise<"proceed" | "abort"> =>
        matchesState(await inspectDiskState(), expected) ? "proceed" : "abort";

      if (change.kind === "create") {
        if ((await check()) === "abort") {
          return { ok: false, why: "aborted", message: changedOnDisk.message };
        }
        await mkdir(dirname(change.path), { recursive: true });
        const outcome = await atomicCreateFile(change.path, change.bytes, {
          beforeCommit: check,
        });
        if (outcome === "created") {
          requiredFilesSoFar.set(change.path, change.bytes);
          return { ok: true, changed: true, owned: true };
        }
        if (outcome === "exists-same") {
          requiredFilesSoFar.set(change.path, change.bytes);
          return { ok: true, changed: false, owned: false };
        }
        if (outcome === "exists-other" || outcome === "aborted") {
          return { ok: false, why: "aborted", message: changedOnDisk.message };
        }
        return {
          ok: false,
          why: "in-use",
          message: `Another program has ${change.label} in use. Save again.`,
        };
      }

      if (change.kind === "replace") {
        const outcome = await atomicReplaceFile(change.path, change.bytes, {
          beforeRename: check,
        });
        if (outcome === "written") {
          return { ok: true, changed: true, owned: true };
        }
        if (outcome === "aborted") {
          return { ok: false, why: "aborted", message: changedOnDisk.message };
        }
        return {
          ok: false,
          why: "in-use",
          message: `Another program has ${change.label} in use. Save again.`,
        };
      }

      if ((await check()) === "abort") {
        return { ok: false, why: "aborted", message: changedOnDisk.message };
      }
      const currentBytes = await readIfThere(change.path);
      if (
        currentBytes === undefined ||
        sha256Buffer(currentBytes) !== change.expectedSha256
      ) {
        return { ok: true, changed: false, owned: false };
      }
      await expectInPlace(change.path);
      await rm(change.path, { force: true });
      return { ok: true, changed: true, owned: false };
    };

    const dropNewManifestOwnership = () => {
      for (const item of newlyAddedManifestEntries) {
        ownedManifestEntries.delete(item.id);
      }
    };

    /**
     * Rule B + Rule C + Rule D: one way out of every failure before scene swap completes.
     * Returns `"committed"` when disk already holds exact "after" (e.g. exception right after scene rename).
     */
    const recoverAfterFailure = async (
      why: "refused" | "changed-on-disk",
      message: string,
    ): Promise<StoreRefused | "committed"> => {
      const state = await inspectDiskState();
      if (state === "after") {
        for (const item of newlyAddedManifestEntries) {
          if (!item.hasFramesRecord) {
            ownedManifestEntries.set(item.id, item.json);
          }
        }
        return "committed";
      }
      if (state === "before") {
        dropNewManifestOwnership();
        return why === "changed-on-disk" ? changedOnDisk : refused(message);
      }
      if (state === "manifest-ours" || state === "manifest-only") {
        try {
          const rollback = await changeDisk(
            undefined,
            ["manifest-ours", "manifest-only"],
            {
              kind: "replace",
              path: manifestPath,
              bytes: before.manifestBytes,
              label: "the asset manifest",
            },
          );
          if (rollback.ok) {
            dropNewManifestOwnership();
            return why === "changed-on-disk" ? changedOnDisk : refused(message);
          }
          if (rollback.why === "aborted") return changedOnDisk;
        } catch (error) {
          if (error instanceof Unavailable) throw error;
          console.error("Failed to roll back manifest additions.", error);
        }

        // After a failed or interrupted rollback: check whether the old state or our manifest stands.
        const afterRollback = await inspectDiskState();
        if (afterRollback === "before") {
          dropNewManifestOwnership();
          return why === "changed-on-disk" ? changedOnDisk : refused(message);
        }
        if (afterRollback === "manifest-ours" && why === "refused") {
          for (const item of newlyAddedManifestEntries) {
            ownedManifestEntries.set(item.id, item.json);
          }
          return refused(
            message,
            computeRevision(
              before.sceneBytes,
              before.motionBytes,
              afterManifestBytes,
            ),
          );
        }
        return changedOnDisk;
      }
      return changedOnDisk;
    };

    const handlePreSwapDoorFailure = async (
      result: Extract<DoorResult, { readonly ok: false }>,
    ): Promise<StoreRefused | undefined> => {
      const recovered = await recoverAfterFailure(
        result.why === "aborted" ? "changed-on-disk" : "refused",
        result.message,
      );
      return recovered === "committed" ? undefined : recovered;
    };

    const writeStagedFiles = async (
      dir: string,
      owned: Map<string, string> | undefined,
      label: string,
      step: SaveStep,
      select: (pic: StagedPicture) =>
        | {
            readonly fileName: string;
            readonly reuse: boolean;
            readonly bytes: Buffer;
          }
        | undefined,
    ): Promise<StoreRefused | undefined> => {
      let wroteAny = false;
      for (const pic of stagedPictures) {
        const picked = select(pic);
        if (!picked || picked.reuse) continue;
        const { fileName, bytes } = picked;
        const outcome = await changeDisk(step, "before", {
          kind: "create",
          path: join(dir, fileName),
          bytes,
          label,
        });
        if (!outcome.ok) return handlePreSwapDoorFailure(outcome);
        if (
          outcome.owned &&
          owned !== undefined &&
          pic.parsedRecord === undefined
        ) {
          owned.set(fileName, sha256Buffer(bytes));
        }
        if (outcome.changed) wroteAny = true;
      }
      if (wroteAny) await options?.afterStep?.(step);
      return undefined;
    };

    // Steps 1–5: every write goes through `changeDisk`; any failure exits through `recoverAfterFailure`.
    try {
      // Step 1a: Write new frames source pictures (scene/art/animatica-source-<hash>.png).
      const sourceErr = await writeStagedFiles(
        artDir,
        undefined,
        "a frames source picture",
        "write-frames-source",
        (pic) =>
          pic.sourceFileName !== undefined && pic.sourceBytes !== undefined
            ? {
                fileName: pic.sourceFileName,
                reuse: pic.reuseSource ?? false,
                bytes: pic.sourceBytes,
              }
            : undefined,
      );
      if (sourceErr) return sourceErr;

      // Step 1b: Write new frames records (scene/art/<id>.json).
      const recordErr = await writeStagedFiles(
        artDir,
        undefined,
        "a frames record",
        "write-frames-record",
        (pic) =>
          pic.recordFileName !== undefined && pic.recordBytes !== undefined
            ? {
                fileName: pic.recordFileName,
                reuse: pic.reuseRecord ?? false,
                bytes: pic.recordBytes,
              }
            : undefined,
      );
      if (recordErr) return recordErr;

      // Step 1: Write new stored pictures (scene/art/<id>.png).
      const storedErr = await writeStagedFiles(
        artDir,
        ownedStoredFiles,
        "a picture file",
        "write-stored-picture",
        (pic) => ({
          fileName: `${pic.id}.png`,
          reuse: pic.reuseStored,
          bytes: pic.storedBytes,
        }),
      );
      if (storedErr) return storedErr;

      // Step 2: Write new delivery pictures (assets/images/<id>.png or .webp).
      const deliveryErr = await writeStagedFiles(
        imagesDir,
        ownedDeliveryFiles,
        "a delivery picture file",
        "write-delivery-picture",
        (pic) => ({
          fileName: `${pic.id}.${pic.deliveryExt}`,
          reuse: pic.reuseDelivery,
          bytes: pic.deliveryBytes,
        }),
      );
      if (deliveryErr) return deliveryErr;

      // Step 3: Add new entries to assets/manifest.json (ONLY gains names here, never removes).
      if (manifestWillBeAdded) {
        const outcome = await changeDisk("write-manifest-add", "before", {
          kind: "replace",
          path: manifestPath,
          bytes: afterManifestBytes,
          label: "the asset manifest",
        });
        if (!outcome.ok) {
          const err = await handlePreSwapDoorFailure(outcome);
          if (err) return err;
        } else {
          for (const item of newlyAddedManifestEntries) {
            if (!item.hasFramesRecord) {
              ownedManifestEntries.set(item.id, item.json);
            }
          }
          await options?.afterStep?.("write-manifest-add");
        }
      }

      const expectedPreSwap: DiskState = manifestWillBeAdded
        ? "manifest-ours"
        : "before";

      // Step 4: Write new motion document without ever replacing an existing file.
      if (
        afterMotionFileName !== undefined &&
        afterMotionBytes !== undefined &&
        !reuseMotionFile
      ) {
        const outcome = await changeDisk("write-motion", expectedPreSwap, {
          kind: "create",
          path: join(sceneDir, afterMotionFileName),
          bytes: afterMotionBytes,
          label: "the motion document",
        });
        if (!outcome.ok) {
          const err = await handlePreSwapDoorFailure(outcome);
          if (err) return err;
        } else {
          if (outcome.owned) {
            ownedMotionFiles.set(
              afterMotionFileName,
              sha256Buffer(afterMotionBytes),
            );
          }
          if (outcome.changed) await options?.afterStep?.("write-motion");
        }
      }

      // Step 5: Swap scene/scene.json in one atomic rename.
      if (sceneChanged) {
        await expectInPlace(root);
        await expectInPlace(sceneDir);
        const swapResult = await changeDisk("swap-scene", expectedPreSwap, {
          kind: "replace",
          path: scenePath,
          bytes: afterSceneBytes,
          label: "the scene file",
        });
        if (!swapResult.ok) {
          const err = await handlePreSwapDoorFailure(swapResult);
          if (err) return err;
        } else {
          await options?.afterStep?.("swap-scene");
        }
      }
    } catch (error) {
      if (error instanceof SimulatedStopError || error instanceof Unavailable) {
        throw error;
      }
      const message = hasCode(error, "ENOSPC")
        ? "Not enough disk space to save. Free space and save again."
        : error instanceof Error
          ? `Could not finish saving (${error.message}). Save again.`
          : "Could not finish saving. Save again.";
      const recovered = await recoverAfterFailure("refused", message);
      if (recovered !== "committed") return recovered;
    }

    // Rule C Place 1: verify disk holds our exact committed state BEFORE any cleanup and BEFORE handing out a revision.
    let committedState: DiskState = sceneChanged ? "after" : "before";
    if ((await inspectDiskState()) !== committedState) {
      return changedOnDisk;
    }

    // Steps 6-11: every cleanup change goes through `changeDisk`.
    // The first unexpected disk state stops cleanup immediately and returns `changed-on-disk` without a revision;
    // disk errors (ENOSPC/EIO/in-use) leave the leftover harmlessly because the save has already happened.
    const holdPolicy = resolvePageHolds(pageId, keepPictures, true);
    const keep = referencedPictureIds(nextScene, nextMotion);
    for (const id of holdPolicy.heldIds) keep.add(id);

    let manifestAfterCleanup = afterManifest;
    let finalManifestText = afterManifestText;
    let finalManifestBytes = afterManifestBytes;
    const removedManifestIds = new Set<string>();
    const committedFramesRecords: Record<string, FramesSheetRecord> = {
      ...before.framesRecords,
    };
    for (const pic of stagedPictures) {
      if (pic.parsedRecord !== undefined) {
        committedFramesRecords[pic.id] = pic.parsedRecord;
      }
    }

    if (holdPolicy.allowDelete) {
      // Self-describing leftovers (survive restart & crashes without a transaction log).
      const selfLeftovers = await discoverSelfDescribingLeftovers(
        root,
        afterManifest,
        keep,
      );

      // Step 6: Remove unused owned and self-describing entries from manifest BEFORE deleting files on disk.
      const unusedManifestKeySet = new Set<string>();
      for (const [id, expectedEntryJson] of [...ownedManifestEntries]) {
        const currentEntry = afterManifest.images[id];
        if (
          currentEntry === undefined ||
          JSON.stringify(currentEntry) !== expectedEntryJson
        ) {
          ownedManifestEntries.delete(id);
          continue;
        }
        if (!keep.has(id)) unusedManifestKeySet.add(id);
      }
      for (const id of selfLeftovers.manifestIds) {
        if (!keep.has(id) && Object.hasOwn(afterManifest.images, id)) {
          unusedManifestKeySet.add(id);
        }
      }
      const unusedManifestKeys = [...unusedManifestKeySet];
      if (unusedManifestKeys.length > 0) {
        const removeSet = new Set(unusedManifestKeys);
        let cleanedManifest: AssetManifest | undefined;
        let cleanedText: string | undefined;
        let cleanedBuf: Buffer | undefined;
        const adoptCleanedManifest = () => {
          if (!cleanedManifest || !cleanedText || !cleanedBuf) return;
          manifestAfterCleanup = cleanedManifest;
          finalManifestText = cleanedText;
          finalManifestBytes = cleanedBuf;
          cleanedManifestBytes = cleanedBuf;
          committedState = "after-cleaned";
          for (const id of unusedManifestKeys) {
            ownedManifestEntries.delete(id);
            removedManifestIds.add(id);
          }
        };
        try {
          const cleanedImages = Object.fromEntries(
            Object.entries(afterManifest.images).filter(
              ([id]) => !removeSet.has(id),
            ),
          );
          cleanedManifest = {
            ...afterManifest,
            images: cleanedImages,
          };
          cleanedText = await inTheFormOf(
            manifestPath,
            afterManifestText,
            cleanedManifest,
          );
          cleanedBuf = Buffer.from(cleanedText, "utf8");
          const outcome = await changeDisk(
            "write-manifest-cleanup",
            committedState,
            {
              kind: "replace",
              path: manifestPath,
              bytes: cleanedBuf,
              label: "the asset manifest",
            },
          );
          if (outcome.ok) {
            adoptCleanedManifest();
          } else if (outcome.why === "aborted") {
            return changedOnDisk;
          }
        } catch (error) {
          if (error instanceof SimulatedStopError) throw error;
          console.error(
            "Failed to clean up unused entries in asset manifest.",
            error,
          );
          if (
            cleanedBuf !== undefined &&
            (await readIfThere(manifestPath))?.equals(cleanedBuf)
          ) {
            adoptCleanedManifest();
          }
        }
        await options?.afterStep?.("write-manifest-cleanup");
      }

      const referencedManifestFiles = manifestFileSet(manifestAfterCleanup);

      // Step 7: Remove unused owned motion files (only if bytes still match) and the replaced motion file.
      const motionToRemove = new Map<string, string>();
      for (const [name, expectedSha] of ownedMotionFiles) {
        if (name !== afterMotionFileName) motionToRemove.set(name, expectedSha);
      }
      if (
        before.motionFileName !== undefined &&
        before.motionBytes !== undefined &&
        before.motionFileName !== afterMotionFileName
      ) {
        motionToRemove.set(
          before.motionFileName,
          sha256Buffer(before.motionBytes),
        );
      }
      if (motionToRemove.size > 0) {
        let removedAnyMotion = false;
        for (const [name, expectedSha] of motionToRemove) {
          try {
            const outcome = await changeDisk(
              "remove-old-motion",
              committedState,
              {
                kind: "delete",
                path: join(sceneDir, name),
                expectedSha256: expectedSha,
              },
            );
            if (!outcome.ok) return changedOnDisk;
            ownedMotionFiles.delete(name);
            if (outcome.changed) removedAnyMotion = true;
          } catch (error) {
            if (error instanceof SimulatedStopError) throw error;
            console.error("Failed to remove old motion document.", error);
          }
        }
        if (removedAnyMotion) {
          await options?.afterStep?.("remove-old-motion");
        }
      }

      // Steps 8–11: Remove unused owned delivery, stored picture, frames record, and frames source files.
      const stripOwnedExt = (fileName: string): string =>
        fileName.endsWith(".png")
          ? fileName.slice(0, -4)
          : fileName.endsWith(".webp")
            ? fileName.slice(0, -5)
            : fileName.endsWith(".json")
              ? fileName.slice(0, -5)
              : fileName;

      const cleanOwnedPictures = async (
        dir: string,
        owned: Map<string, string> | undefined,
        extra: ReadonlyMap<string, string>,
        label: string,
        step: SaveStep,
        checkManifestFile: boolean,
      ): Promise<StoreRefused | undefined> => {
        const targets = new Map<string, string>(owned);
        for (const [fileName, sha] of extra) {
          if (!targets.has(fileName)) targets.set(fileName, sha);
        }
        if (targets.size === 0) return undefined;
        let removedAny = false;
        for (const [fileName, expectedSha] of targets) {
          const id = stripOwnedExt(fileName);
          if (
            keep.has(id) ||
            (checkManifestFile
              ? referencedManifestFiles.has(`images/${fileName}`)
              : Object.hasOwn(manifestAfterCleanup.images, id))
          ) {
            continue;
          }
          try {
            const outcome = await changeDisk(step, committedState, {
              kind: "delete",
              path: join(dir, fileName),
              expectedSha256: expectedSha,
            });
            if (!outcome.ok) return changedOnDisk;
            owned?.delete(fileName);
            if (outcome.changed) removedAny = true;
          } catch (error) {
            if (error instanceof SimulatedStopError) throw error;
            console.error(`Failed to remove old ${label}.`, error);
          }
        }
        if (removedAny) await options?.afterStep?.(step);
        return undefined;
      };
      const deliveryCleanupErr = await cleanOwnedPictures(
        imagesDir,
        ownedDeliveryFiles,
        selfLeftovers.deliveryFiles,
        "delivery picture",
        "remove-old-delivery-picture",
        true,
      );
      if (deliveryCleanupErr) return deliveryCleanupErr;
      const storedCleanupErr = await cleanOwnedPictures(
        artDir,
        ownedStoredFiles,
        selfLeftovers.storedFiles,
        "stored picture",
        "remove-old-stored-picture",
        false,
      );
      if (storedCleanupErr) return storedCleanupErr;
      const recordCleanupErr = await cleanOwnedPictures(
        artDir,
        undefined,
        selfLeftovers.recordFiles,
        "frames record",
        "remove-old-frames-record",
        false,
      );
      if (recordCleanupErr) return recordCleanupErr;

      for (const id of removedManifestIds) {
        Reflect.deleteProperty(committedFramesRecords, id);
      }

      if (selfLeftovers.sourceFiles.size > 0) {
        const survivingIds = new Set<string>([
          ...keep,
          ...Object.keys(manifestAfterCleanup.images),
        ]);
        const activeSourceFiles = new Set<string>();
        for (const id of survivingIds) {
          const known = committedFramesRecords[id];
          if (known !== undefined) {
            activeSourceFiles.add(known.source.file);
            continue;
          }
          const validated = await readValidatedFramesRecord(root, id);
          if (validated !== undefined) {
            activeSourceFiles.add(validated.record.source.file);
          }
        }
        let removedAnySource = false;
        for (const [fileName, expectedSha] of selfLeftovers.sourceFiles) {
          if (activeSourceFiles.has(fileName)) continue;
          try {
            const outcome = await changeDisk(
              "remove-old-frames-source",
              committedState,
              {
                kind: "delete",
                path: join(artDir, fileName),
                expectedSha256: expectedSha,
              },
            );
            if (!outcome.ok) return changedOnDisk;
            if (outcome.changed) removedAnySource = true;
          } catch (error) {
            if (error instanceof SimulatedStopError) throw error;
            console.error("Failed to remove old frames source picture.", error);
          }
        }
        if (removedAnySource) {
          await options?.afterStep?.("remove-old-frames-source");
        }
      }
    }

    // Return the revision and snapshot of THIS save's committed bytes — never one read from an externally changed disk.
    const committedPictureFiles: Record<string, PictureFile> = {
      ...before.pictureFiles,
    };
    for (const pic of stagedPictures) {
      committedPictureFiles[pic.id] = {
        file: `images/${pic.id}.${pic.deliveryExt}`,
        bytes: pic.deliveryBytes.byteLength,
        width: pic.width,
        height: pic.height,
      };
    }
    for (const id of removedManifestIds) {
      Reflect.deleteProperty(committedPictureFiles, id);
    }

    const committedRevision = computeRevision(
      afterSceneBytes,
      afterMotionBytes,
      finalManifestBytes,
    );
    return {
      ok: true,
      snapshot: {
        sceneBytes: afterSceneBytes,
        sceneText: formattedScene,
        scene: nextScene,
        motionFileName: afterMotionFileName,
        motionBytes: afterMotionBytes,
        motion: nextMotion,
        motionChecksum: nextMotionSha,
        motionError: undefined,
        manifestBytes: finalManifestBytes,
        manifestText: finalManifestText,
        manifest: manifestAfterCleanup,
        revision: committedRevision,
        pictureFiles: committedPictureFiles,
        framesRecords: committedFramesRecords,
        title: before.title,
      },
    };
  }

  return {
    path: root,

    open: () =>
      inTurn(async (): Promise<OpenedScene> => {
        const [snap, clientSize] = await Promise.all([
          readFolderSnapshot(root),
          readClientSize(
            options?.clientSizeFile ??
              join(
                repoRoot,
                "apps",
                "mechanaria",
                "client",
                "client-size.json",
              ),
          ),
        ]);
        return {
          scene: snap.scene,
          motion: snap.motion,
          motionChecksum: snap.motionChecksum,
          ...(snap.motionError !== undefined
            ? { motionError: snap.motionError }
            : {}),
          revision: snap.revision,
          pictureFiles: snap.pictureFiles,
          framesRecords: snap.framesRecords,
          ...(clientSize !== undefined ? { clientSize } : {}),
          ...(snap.title !== undefined ? { title: snap.title } : {}),
        };
      }),

    readFramesSource: (sheetId) =>
      inTurn(async () => {
        const locked = await withFolderLock(async () => {
          await expectInPlace(root);
          const found = await readValidatedFramesRecord(root, sheetId);
          if (!found) return { ok: true as const, value: undefined };
          return {
            ok: true as const,
            value: {
              record: found.record,
              sourcePng: new Uint8Array(found.sourceBytes),
            },
          };
        });
        if (!locked.ok) return undefined;
        return locked.value;
      }),

    readPicture: (pictureId) =>
      inTurn(async (): Promise<Uint8Array> => {
        if (!Id.safeParse(pictureId).success) {
          throw new Unavailable("Invalid picture id.", "not-found");
        }
        await expectInPlace(root);
        const storedPath = join(root, "scene", "art", `${pictureId}.png`);
        const stored = await readIfThere(storedPath);
        if (stored) return new Uint8Array(stored);

        const snap = await readFolderSnapshot(root);
        const entry = snap.manifest.images[pictureId];
        const level = entry?.levels[0];
        if (!level) {
          throw new Unavailable(missingPictureMessage(pictureId), "not-found");
        }
        const deliveryPath = join(root, "assets", level.file);
        if (!isInside(root, deliveryPath)) {
          throw new Unavailable("A game file path leaves the game folder.");
        }
        const delivery = await readIfThere(deliveryPath);
        if (!delivery) {
          throw new Unavailable(missingPictureMessage(pictureId), "not-found");
        }
        return new Uint8Array(delivery);
      }),

    saveAnimations: (request: SaveAnimationsRequest) =>
      inTurn(() =>
        withFolderLock(async (): Promise<SaveAnimationsResult> => {
          if (
            request.pageId !== undefined &&
            !isValidKeepPageId(request.pageId)
          ) {
            return refused("Invalid page id.");
          }
          const before = await readFolderSnapshot(root);
          if (request.revision !== before.revision) return changedOnDisk;

          const notWhole = checkFolderWhole(before);
          if (notWhole !== undefined) return refused(notWhole);

          let nextMotion: MotionDocument | undefined;
          let nextMotionCompact: string | undefined;
          let nextSceneCandidate: BuiltScene;

          if (request.motion === undefined) {
            if (request.pictures.length > 0 || request.fitted.length > 0) {
              return refused(
                "Animation pictures or fitted entries require a motion document.",
              );
            }
            const copy: BuiltScene = { ...before.scene };
            delete copy.animation;
            nextSceneCandidate = copy;
          } else {
            const parsedMotion = MotionDocument.safeParse(request.motion);
            if (!parsedMotion.success) {
              return refused(
                `Invalid motion document: ${parsedMotion.error.issues.map((i) => i.message).join("; ")}`,
              );
            }
            nextMotion = parsedMotion.data;
            nextMotionCompact = JSON.stringify(nextMotion);
            const checksum = sha256Buffer(
              Buffer.from(nextMotionCompact, "utf8"),
            );
            for (const picId of [
              ...request.pictures,
              ...motionPictureIds(nextMotion),
            ]) {
              if (!Object.hasOwn(before.pictureFiles, picId)) {
                return refused(`Picture "${picId}" is missing from disk.`);
              }
            }
            nextSceneCandidate = {
              ...before.scene,
              animation: {
                motion: checksum,
                pictures: [...request.pictures],
                fitted: [...request.fitted],
              },
            };
          }

          const parsedScene = BuiltScene.safeParse(nextSceneCandidate);
          if (!parsedScene.success) {
            return refused(
              `Invalid scene animation: ${parsedScene.error.issues.map((i) => i.message).join("; ")}`,
            );
          }
          const nextScene = parsedScene.data;

          // No-op check: preserve every byte of every file untouched when nothing changed
          // (including formatted / CRLF motion files).
          const previewHolds = resolvePageHolds(
            request.pageId,
            request.keepPictures ?? [],
            false,
          );
          const keep = referencedPictureIds(nextScene, nextMotion);
          for (const id of previewHolds.heldIds) keep.add(id);
          const motionUnchanged =
            (before.motion === undefined && nextMotion === undefined) ||
            (before.motion !== undefined &&
              nextMotion !== undefined &&
              before.motionChecksum === nextScene.animation?.motion &&
              before.scene.animation?.motion === nextScene.animation?.motion);
          const sceneUnchanged =
            JSON.stringify(before.scene) === JSON.stringify(nextScene);

          if (
            sceneUnchanged &&
            motionUnchanged &&
            !(
              previewHolds.allowDelete &&
              (await hasPendingOwnedCleanup(before, nextScene, keep))
            )
          ) {
            resolvePageHolds(request.pageId, request.keepPictures ?? [], true);
            return {
              ok: true,
              revision: before.revision,
              scene: before.scene,
              motion: before.motion,
              motionChecksum: before.motionChecksum,
              pictureFiles: before.pictureFiles,
              framesRecords: before.framesRecords,
            };
          }

          const committed = await commitChanges({
            before,
            nextScene,
            nextMotion,
            nextMotionCompact,
            stagedPictures: [],
            keepPictures: request.keepPictures ?? [],
            pageId: request.pageId,
          });
          if (!committed.ok) return committed;

          return {
            ok: true,
            revision: committed.snapshot.revision,
            scene: committed.snapshot.scene,
            motion: committed.snapshot.motion,
            motionChecksum: committed.snapshot.motionChecksum,
            pictureFiles: committed.snapshot.pictureFiles,
            framesRecords: committed.snapshot.framesRecords,
          };
        }),
      ),

    addPictures: (request: AddPicturesRequest) =>
      inTurn(() =>
        withFolderLock(async (): Promise<AddPicturesResult> => {
          if (
            request.pageId !== undefined &&
            !isValidKeepPageId(request.pageId)
          ) {
            return refused("Invalid page id.");
          }
          const before = await readFolderSnapshot(root);
          if (request.revision !== before.revision) return changedOnDisk;
          if (request.pictures.length === 0) {
            return refused("Provide at least one picture to add.");
          }

          const notWhole = checkFolderWhole(before);
          if (notWhole !== undefined) return refused(notWhole);

          const artDir = join(root, "scene", "art");
          const staged: StagedPicture[] = [];
          const added: AddedPicture[] = [];
          for (const item of request.pictures) {
            const deliveryFormat: DeliveryFormat =
              item.deliveryFormat ??
              (item.framesRecord !== undefined ? "webp" : "png");
            const checked = await decodeAndCheckPng(
              item.png,
              item.expectedSize,
              deliveryFormat,
            );
            if (!checked.ok) return refused(checked.message);

            let sourceFileName: string | undefined;
            let sourceBytes: Buffer | undefined;
            let reuseSource = false;

            const framesRec = item.framesRecord;
            if (framesRec !== undefined) {
              const fr = framesRec;
              const expectedSourceW = fr.source.frameWidth * fr.source.columns;
              const expectedSourceRows = Math.ceil(
                fr.source.frames / Math.max(1, fr.source.columns),
              );
              const expectedSourceH =
                fr.source.frameHeight * expectedSourceRows;
              if (fr.sourcePng !== undefined) {
                const checkedSource = await decodeAndCheckPng(fr.sourcePng, {
                  width: expectedSourceW,
                  height: expectedSourceH,
                });
                if (!checkedSource.ok) {
                  return refused(`Frames source: ${checkedSource.message}`);
                }
                const pickedSource = await pickSourceFileName(
                  artDir,
                  checkedSource.sha256,
                  checkedSource.storedBytes,
                  staged,
                );
                if (!pickedSource.ok) return refused(pickedSource.message);
                sourceFileName = pickedSource.fileName;
                sourceBytes = checkedSource.storedBytes;
                reuseSource = pickedSource.reuse;
              } else if (fr.source.file !== undefined) {
                const sourceHash = extractSourceFileHash(fr.source.file);
                if (sourceHash === undefined) {
                  return refused("Invalid frames source file name.");
                }
                const existingSourcePath = join(artDir, fr.source.file);
                if (!isInside(artDir, existingSourcePath)) {
                  return refused("Frames source path leaves scene/art.");
                }
                await expectInPlace(existingSourcePath);
                const existingSource = await readIfThere(existingSourcePath);
                if (!existingSource) {
                  return refused(
                    `Frames source "${fr.source.file}" is missing from disk.`,
                  );
                }
                if (!bytesMatchHashPrefix(existingSource, sourceHash)) {
                  return refused(
                    `Frames source "${fr.source.file}" does not match its checksum.`,
                  );
                }
                const checkedSource = await decodeAndCheckPng(existingSource, {
                  width: expectedSourceW,
                  height: expectedSourceH,
                });
                if (!checkedSource.ok) {
                  return refused(`Frames source: ${checkedSource.message}`);
                }
                sourceFileName = fr.source.file;
                sourceBytes = existingSource;
                reuseSource = true;
              } else {
                return refused(
                  "A frames record must supply source PNG bytes or an existing source file.",
                );
              }
            }

            const picked = await pickPictureId(
              root,
              before.manifest,
              item.subject,
              checked.sha256,
              checked.storedBytes,
              checked.deliveryBytes,
              checked.deliveryExt,
              staged,
              framesRec !== undefined &&
                sourceFileName !== undefined &&
                sourceBytes !== undefined
                ? (candidateId) => {
                    const fr = framesRec;
                    const body: FramesSheetRecordBody = {
                      schemaVersion: 1,
                      sheet: candidateId,
                      kind: fr.kind,
                      subject: fr.subject,
                      art: { style: fr.art.style },
                      seed: fr.seed,
                      source: {
                        file: sourceFileName,
                        frames: fr.source.frames,
                        columns: fr.source.columns,
                        frameWidth: fr.source.frameWidth,
                        frameHeight: fr.source.frameHeight,
                        maxVisibleSide: fr.source.maxVisibleSide,
                      },
                      count: fr.count,
                      size: fr.size,
                      files: {
                        stored: {
                          file: `${candidateId}.png`,
                          sha256: checked.sha256,
                        },
                        delivery: {
                          file: `${candidateId}.${checked.deliveryExt}`,
                          sha256: sha256Buffer(checked.deliveryBytes),
                        },
                        source: {
                          file: sourceFileName,
                          sha256: sha256Buffer(sourceBytes),
                        },
                      },
                    };
                    const recordCandidate = FramesSheetRecordSchema.safeParse({
                      ...body,
                      recordSha256: computeFramesRecordSha256(body),
                    });
                    if (!recordCandidate.success) {
                      return {
                        ok: false,
                        message: `Invalid frames record: ${recordCandidate.error.issues.map((i) => i.message).join("; ")}`,
                      };
                    }
                    return {
                      ok: true,
                      parsedRecord: recordCandidate.data,
                      recordBytes: Buffer.from(
                        `${JSON.stringify(recordCandidate.data, null, 2)}\n`,
                        "utf8",
                      ),
                    };
                  }
                : undefined,
            );
            if (!picked.ok) return refused(picked.message);
            if (!staged.some((s) => s.id === picked.id)) {
              staged.push({
                id: picked.id,
                storedBytes: checked.storedBytes,
                deliveryBytes: checked.deliveryBytes,
                deliveryExt: checked.deliveryExt,
                width: checked.width,
                height: checked.height,
                reuseStored: picked.reuseStored,
                reuseDelivery: picked.reuseDelivery,
                ...(picked.recordBytes !== undefined &&
                picked.parsedRecord !== undefined
                  ? {
                      recordFileName: `${picked.id}.json`,
                      recordBytes: picked.recordBytes,
                      reuseRecord: picked.reuseRecord,
                      parsedRecord: picked.parsedRecord,
                    }
                  : {}),
                ...(sourceFileName !== undefined && sourceBytes !== undefined
                  ? {
                      sourceFileName,
                      sourceBytes,
                      reuseSource,
                    }
                  : {}),
              });
            }
            added.push({
              id: picked.id,
              width: checked.width,
              height: checked.height,
              deliveryFile: `images/${picked.id}.${checked.deliveryExt}`,
              deliveryBytes: checked.deliveryBytes.byteLength,
            });
          }

          const candidateMotion = request.motion ??
            before.motion ?? { schemaVersion: 1 as const, rigs: [], clips: [] };
          const parsedMotion = MotionDocument.safeParse(candidateMotion);
          if (!parsedMotion.success) {
            return refused(
              `Invalid motion document: ${parsedMotion.error.issues.map((i) => i.message).join("; ")}`,
            );
          }
          const nextMotion = parsedMotion.data;
          const availablePics = new Set<string>([
            ...Object.keys(before.pictureFiles),
            ...staged.map((s) => s.id),
          ]);
          for (const picId of motionPictureIds(nextMotion)) {
            if (!availablePics.has(picId)) {
              return refused(
                `Picture "${picId}" referenced by motion is missing from disk.`,
              );
            }
          }
          const nextMotionCompact = JSON.stringify(nextMotion);
          const nextMotionSha = sha256Buffer(
            Buffer.from(nextMotionCompact, "utf8"),
          );

          const prunedExisting = pruneAnimationPictures(
            before.scene,
            before.motion,
            nextMotion,
          );
          const nextPictureList = [
            ...new Set([...prunedExisting, ...added.map((a) => a.id)]),
          ];
          const nextFitted = [
            ...(request.fitted ?? before.scene.animation?.fitted ?? []),
          ];
          const parsedScene = BuiltScene.safeParse({
            ...before.scene,
            animation: {
              motion: nextMotionSha,
              pictures: nextPictureList,
              fitted: nextFitted,
            },
          });
          if (!parsedScene.success) {
            return refused(
              `Invalid scene animation: ${parsedScene.error.issues.map((i) => i.message).join("; ")}`,
            );
          }

          const committed = await commitChanges({
            before,
            nextScene: parsedScene.data,
            nextMotion,
            nextMotionCompact,
            stagedPictures: staged,
            keepPictures: request.keepPictures ?? [],
            pageId: request.pageId,
          });
          if (!committed.ok) return committed;

          return {
            ok: true,
            revision: committed.snapshot.revision,
            added,
            scene: committed.snapshot.scene,
            motion: committed.snapshot.motion,
            motionChecksum: committed.snapshot.motionChecksum,
            pictureFiles: committed.snapshot.pictureFiles,
            framesRecords: committed.snapshot.framesRecords,
          };
        }),
      ),

    replacePicture: (request: ReplacePictureRequest) =>
      inTurn(() =>
        withFolderLock(async (): Promise<ReplacePictureResult> => {
          if (
            request.pageId !== undefined &&
            !isValidKeepPageId(request.pageId)
          ) {
            return refused("Invalid page id.");
          }
          const before = await readFolderSnapshot(root);
          if (request.revision !== before.revision) return changedOnDisk;

          const notWhole = checkFolderWhole(before);
          if (notWhole !== undefined) return refused(notWhole);

          const targetInfo = resolveReplaceTarget(before.scene, request.target);
          if (!targetInfo.ok) return refused(targetInfo.message);

          if (targetInfo.currentVariantId !== request.expectedPictureId) {
            return pictureChanged(
              `Expected picture "${request.expectedPictureId}", but the scene now has "${targetInfo.currentVariantId}".`,
            );
          }

          const oldVariant = before.scene.variants.find(
            (v) => v.id === targetInfo.currentVariantId,
          );
          if (!oldVariant) {
            return refused(
              `Current variant "${targetInfo.currentVariantId}" is missing from the scene.`,
            );
          }

          const staged: StagedPicture[] = [];
          let nextVariant: VariantRef;

          if (request.restore !== undefined) {
            const parsedVariant = VariantRef.safeParse(request.restore.variant);
            if (!parsedVariant.success) {
              return refused("Invalid variant to restore.");
            }
            const candidate = parsedVariant.data;
            if (candidate.assetId !== targetInfo.assetId) {
              return refused(
                "Restored variant does not belong to the target asset.",
              );
            }
            if (isAnimaticaPictureId(candidate.id)) {
              if (request.restore.png !== undefined) {
                const checked = await decodeAndCheckPng(
                  request.restore.png,
                  candidate.crop.output,
                );
                if (!checked.ok) return refused(checked.message);
                const matchesId = CHECKSUM_PREFIX_LENGTHS.some(
                  (len) =>
                    makePictureId(request.target, checked.sha256, len) ===
                    candidate.id,
                );
                if (!matchesId) {
                  return refused(
                    "Restored picture bytes do not match the variant id.",
                  );
                }
                const existingStored = await readIfThere(
                  join(root, "scene", "art", `${candidate.id}.png`),
                );
                const existingDelivery = await readIfThere(
                  join(root, "assets", "images", `${candidate.id}.png`),
                );
                if (
                  existingStored !== undefined &&
                  !existingStored.equals(checked.storedBytes)
                ) {
                  return refused(
                    "A different stored picture already exists at the restored variant name.",
                  );
                }
                if (
                  existingDelivery !== undefined &&
                  !existingDelivery.equals(checked.deliveryBytes)
                ) {
                  return refused(
                    "A different delivery picture already exists at the restored variant name.",
                  );
                }
                staged.push({
                  id: candidate.id,
                  storedBytes: checked.storedBytes,
                  deliveryBytes: checked.deliveryBytes,
                  deliveryExt: checked.deliveryExt,
                  width: checked.width,
                  height: checked.height,
                  reuseStored: existingStored !== undefined,
                  reuseDelivery: existingDelivery !== undefined,
                });
              } else if (!Object.hasOwn(before.pictureFiles, candidate.id)) {
                return refused("Restored picture bytes are missing.");
              }
            } else if (!Object.hasOwn(before.pictureFiles, candidate.id)) {
              return refused(`Picture "${candidate.id}" is missing from disk.`);
            }
            nextVariant = candidate;
          } else if (request.png !== undefined) {
            const checked = await decodeAndCheckPng(
              request.png,
              oldVariant.crop.output,
            );
            if (!checked.ok) return refused(checked.message);
            const picked = await pickPictureId(
              root,
              before.manifest,
              request.target,
              checked.sha256,
              checked.storedBytes,
              checked.deliveryBytes,
              checked.deliveryExt,
              staged,
            );
            if (!picked.ok) return refused(picked.message);
            nextVariant = {
              id: picked.id,
              assetId: oldVariant.assetId,
              sourceId: `${picked.id}-source`,
              crop: {
                source: { width: checked.width, height: checked.height },
                region: {
                  x: 0,
                  y: 0,
                  width: checked.width,
                  height: checked.height,
                },
                output: { width: checked.width, height: checked.height },
              },
              pivot: { ...oldVariant.pivot },
              ...(oldVariant.maskId !== undefined
                ? { maskId: oldVariant.maskId }
                : {}),
              ...(oldVariant.effects !== undefined
                ? { effects: { ...oldVariant.effects } }
                : {}),
            };
            staged.push({
              id: picked.id,
              storedBytes: checked.storedBytes,
              deliveryBytes: checked.deliveryBytes,
              deliveryExt: checked.deliveryExt,
              width: checked.width,
              height: checked.height,
              reuseStored: picked.reuseStored,
              reuseDelivery: picked.reuseDelivery,
            });
          } else {
            return refused("Provide PNG bytes or a variant to restore.");
          }

          const updatedScene = replaceTargetVariant(
            before.scene,
            request.target,
            nextVariant,
          );
          const parsedScene = BuiltScene.safeParse(updatedScene);
          if (!parsedScene.success) {
            return refused("Replacing the picture produced an invalid scene.");
          }

          const committed = await commitChanges({
            before,
            nextScene: parsedScene.data,
            nextMotion: before.motion,
            nextMotionCompact: before.motion
              ? JSON.stringify(before.motion)
              : undefined,
            stagedPictures: staged,
            keepPictures: request.keepPictures ?? [],
            pageId: request.pageId,
          });
          if (!committed.ok) return committed;

          return {
            ok: true,
            revision: committed.snapshot.revision,
            pictureId: nextVariant.id,
            variant: nextVariant,
            scene: committed.snapshot.scene,
            pictureFiles: committed.snapshot.pictureFiles,
            framesRecords: committed.snapshot.framesRecords,
          };
        }),
      ),
  };
}

/** Marker error class that crash-stop tests can throw from `afterStep`. */
export class SimulatedStopError extends Error {
  readonly step: SaveStep;
  constructor(step: SaveStep) {
    super(`Simulated server stop after ${step}`);
    this.step = step;
  }
}

function resolveReplaceTarget(
  scene: BuiltScene,
  target: ReplaceTarget,
):
  | {
      readonly ok: true;
      readonly assetId: string;
      readonly currentVariantId: string;
    }
  | { readonly ok: false; readonly message: string } {
  if (target.kind === "element") {
    const element = scene.hierarchy.elements.find((el) => el.id === target.id);
    if (!element) {
      return { ok: false, message: `Element "${target.id}" was not found.` };
    }
    if (element.kind !== "prop") {
      return {
        ok: false,
        message: `Only prop and symbol pictures can be replaced (not "${element.kind}").`,
      };
    }
    if (element.lock === "artwork" || element.lock === "all") {
      return {
        ok: false,
        message: `Element "${target.id}" has locked artwork.`,
      };
    }
    return {
      ok: true,
      assetId: element.assetId,
      currentVariantId: element.variantId,
    };
  }
  const sym = scene.symbols?.find((s) => s.id === target.id);
  if (!sym) {
    return { ok: false, message: `Symbol "${target.id}" was not found.` };
  }
  return {
    ok: true,
    assetId: sym.assetId,
    currentVariantId: sym.variantId,
  };
}
