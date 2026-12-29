import { createHash } from "node:crypto";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  isAnimaticaPictureId,
  makePictureId,
  motionPictureIds,
  referencedPictureIds,
  type AddedPicture,
  type AddPicturesRequest,
  type AddPicturesResult,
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
import { decodeAndCheckPng } from "./pictures.ts";

export type SaveStep =
  | "write-stored-picture"
  | "write-delivery-picture"
  | "write-manifest-add"
  | "write-motion"
  | "swap-scene"
  | "write-manifest-cleanup"
  | "remove-old-motion"
  | "remove-old-delivery-picture"
  | "remove-old-stored-picture";

export interface FolderStoreOptions {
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
}

export interface SceneFolderStore extends SceneStore {
  readonly path: string;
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

function isVariantStillReferenced(
  scene: BuiltScene,
  variantId: string,
): boolean {
  for (const el of scene.hierarchy.elements) {
    if ("variantId" in el && el.variantId === variantId) return true;
  }
  for (const sym of scene.symbols ?? []) {
    if (sym.variantId === variantId) return true;
    if (sym.shadow?.variantId === variantId) return true;
  }
  const portraitPics = scene.layouts.portrait?.pictures;
  if (portraitPics && Object.values(portraitPics).includes(variantId)) {
    return true;
  }
  for (const look of scene.looks ?? []) {
    if (look.pictures && Object.values(look.pictures).includes(variantId)) {
      return true;
    }
    if (
      look.portraitPictures &&
      Object.values(look.portraitPictures).includes(variantId)
    ) {
      return true;
    }
    for (const entry of look.symbols ?? []) {
      if (
        entry.variantId === variantId ||
        entry.shadowVariantId === variantId
      ) {
        return true;
      }
    }
  }
  return false;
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
  readonly title: string | undefined;
}

interface StagedPicture {
  readonly id: string;
  readonly storedBytes: Buffer;
  readonly deliveryBytes: Buffer;
  readonly width: number;
  readonly height: number;
  readonly reuseStored: boolean;
  readonly reuseDelivery: boolean;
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
      error:
        error instanceof Error
          ? `The motion document is invalid. ${error.message}`
          : "The motion document is invalid.",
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

async function pickPictureId(
  root: string,
  manifest: AssetManifest,
  subject: PictureSubject,
  sha256Hex: string,
  storedBytes: Buffer,
  deliveryBytes: Buffer,
  staged: readonly StagedPicture[],
): Promise<
  | {
      readonly ok: true;
      readonly id: string;
      readonly reuseStored: boolean;
      readonly reuseDelivery: boolean;
    }
  | { readonly ok: false; readonly message: string }
> {
  for (const len of CHECKSUM_PREFIX_LENGTHS) {
    const id = makePictureId(subject, sha256Hex, len);
    const inBatch = staged.find((item) => item.id === id);
    if (inBatch !== undefined) {
      if (
        inBatch.storedBytes.equals(storedBytes) &&
        inBatch.deliveryBytes.equals(deliveryBytes)
      ) {
        return {
          ok: true,
          id,
          reuseStored: inBatch.reuseStored,
          reuseDelivery: inBatch.reuseDelivery,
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
    const existingDelivery = await readIfThere(
      join(root, "assets", "images", `${id}.png`),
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
      existingManifest.levels[0]?.file !== `images/${id}.png`
    ) {
      continue;
    }
    return {
      ok: true,
      id,
      reuseStored: existingStored !== undefined,
      reuseDelivery: existingDelivery !== undefined,
    };
  }
  return {
    ok: false,
    message: "A different picture already exists at that name.",
  };
}

function existingMotionProblem(before: FolderSnapshot): string | undefined {
  if (before.scene.animation === undefined) return undefined;
  if (before.motionError !== undefined) return before.motionError;
  if (before.motionBytes === undefined) {
    return "The motion document referenced by the scene is missing.";
  }
  if (before.motionChecksum !== before.scene.animation.motion) {
    return "The motion document checksum does not match the scene.";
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
  for (const [id, entry] of Object.entries(manifest.images)) {
    const level = entry.levels[0];
    if (!level) continue;
    const size = await statInsideNoLink(root, join("assets", level.file));
    if (size !== undefined) {
      pictureFiles[id] = { file: level.file, bytes: size };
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
    title,
  };
}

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

  // Clean-up ownership: this store only ever removes files it created since opening
  // (plus the single motion file replaced by its own save).
  const ownedStoredFiles = new Set<string>();
  const ownedDeliveryFiles = new Set<string>();
  const ownedManifestIds = new Set<string>();
  const ownedMotionFiles = new Set<string>();

  let last: Promise<unknown> = Promise.resolve();
  /** One operation at a time in one server. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next;
    return next;
  };

  /** Cross-process lock held from before the revision check through scene swap & cleanup. */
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

  function hasPendingOwnedCleanup(
    before: FolderSnapshot,
    nextScene: BuiltScene,
    nextMotion: MotionDocument | undefined,
    keep: ReadonlySet<string>,
  ): boolean {
    for (const id of ownedManifestIds) {
      if (Object.hasOwn(before.manifest.images, id) && !keep.has(id)) {
        return true;
      }
    }
    const activeMotionFile =
      nextScene.animation !== undefined ? before.motionFileName : undefined;
    for (const name of ownedMotionFiles) {
      if (name !== activeMotionFile) return true;
    }
    if (
      before.motionFileName !== undefined &&
      before.motionFileName !== activeMotionFile
    ) {
      return true;
    }
    const manifestFiles = manifestFileSet(before.manifest);
    for (const fileName of ownedDeliveryFiles) {
      const id = fileName.endsWith(".png") ? fileName.slice(0, -4) : fileName;
      if (!keep.has(id) && !manifestFiles.has(`images/${fileName}`)) {
        return true;
      }
    }
    for (const fileName of ownedStoredFiles) {
      const id = fileName.endsWith(".png") ? fileName.slice(0, -4) : fileName;
      if (!keep.has(id) && !manifestFiles.has(`images/${fileName}`)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Executes the 9-step atomic commit:
   * 1. Stored pictures (scene/art/<id>.png)
   * 2. Delivery pictures (assets/images/<id>.png)
   * 3. Manifest additions only (assets/manifest.json), re-checking expected manifest bytes
   * 4. New motion document (scene/motion-<sha>.json), reusing formatted identical motion
   * 5. Swap scene/scene.json in one atomic rename, re-checking scene, old motion, and manifest
   * 6. Clean up unused owned entries from assets/manifest.json, re-checking manifest bytes
   * 7. Clean up unused owned motion files + replaced motion file
   * 8. Clean up unused owned delivery files in assets/images/ (never deleting manifest-referenced files)
   * 9. Clean up unused owned stored files in scene/art/
   */
  async function commitChanges(params: {
    readonly before: FolderSnapshot;
    readonly nextScene: BuiltScene;
    readonly nextMotion: MotionDocument | undefined;
    readonly nextMotionCompact: string | undefined;
    readonly stagedPictures: readonly StagedPicture[];
    readonly keepPictures: readonly string[];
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
    } = params;

    const sceneDir = join(root, "scene");
    const artDir = join(sceneDir, "art");
    const assetsDir = join(root, "assets");
    const imagesDir = join(assetsDir, "images");
    const scenePath = join(sceneDir, "scene.json");
    const manifestPath = join(assetsDir, "manifest.json");

    // Step 1: Write new stored pictures (scene/art/<id>.png).
    if (stagedPictures.length > 0) {
      await mkdir(artDir, { recursive: true });
      await expectInPlace(artDir);
      let wroteAnyStored = false;
      for (const pic of stagedPictures) {
        if (pic.reuseStored) continue;
        const fileName = `${pic.id}.png`;
        const target = join(artDir, fileName);
        const existing = await readIfThere(target);
        if (existing !== undefined) {
          if (!existing.equals(pic.storedBytes)) {
            return refused(
              "A different picture file appeared at that name on disk.",
            );
          }
          continue;
        }
        const outcome = await atomicReplaceFile(target, pic.storedBytes);
        if (outcome === "in-use") {
          return refused(
            "Another program has a picture file in use. Save again.",
          );
        }
        ownedStoredFiles.add(fileName);
        wroteAnyStored = true;
      }
      if (wroteAnyStored) {
        await options?.afterStep?.("write-stored-picture");
      }
    }

    // Step 2: Write new lossless PNG delivery pictures (assets/images/<id>.png).
    if (stagedPictures.length > 0) {
      await mkdir(imagesDir, { recursive: true });
      await expectInPlace(imagesDir);
      let wroteAnyDelivery = false;
      for (const pic of stagedPictures) {
        if (pic.reuseDelivery) continue;
        const fileName = `${pic.id}.png`;
        const target = join(imagesDir, fileName);
        const existing = await readIfThere(target);
        if (existing !== undefined) {
          if (!existing.equals(pic.deliveryBytes)) {
            return refused(
              "A different delivery picture file appeared at that name on disk.",
            );
          }
          continue;
        }
        const outcome = await atomicReplaceFile(target, pic.deliveryBytes);
        if (outcome === "in-use") {
          return refused(
            "Another program has a delivery picture file in use. Save again.",
          );
        }
        ownedDeliveryFiles.add(fileName);
        wroteAnyDelivery = true;
      }
      if (wroteAnyDelivery) {
        await options?.afterStep?.("write-delivery-picture");
      }
    }

    // Step 3: Add new entries to assets/manifest.json (ONLY gains names here, never removes).
    let activeManifest = before.manifest;
    let activeManifestText = before.manifestText;
    let expectedManifestBytes = before.manifestBytes;
    const newlyAddedManifestIds: string[] = [];
    let didWriteManifestAdd = false;

    const rollbackManifestAdd = async (): Promise<string | undefined> => {
      if (!didWriteManifestAdd) return undefined;
      try {
        const outcome = await atomicReplaceFile(
          manifestPath,
          before.manifestBytes,
          {
            beforeRename: async () => {
              const current = await readIfThere(manifestPath);
              if (!current || !current.equals(expectedManifestBytes)) {
                return "abort";
              }
              return "proceed";
            },
          },
        );
        if (outcome === "written") {
          for (const id of newlyAddedManifestIds) {
            ownedManifestIds.delete(id);
          }
          expectedManifestBytes = before.manifestBytes;
          didWriteManifestAdd = false;
          return undefined;
        }
      } catch (error) {
        console.error("Failed to roll back manifest additions.", error);
      }
      try {
        return (await readFolderSnapshot(root)).revision;
      } catch (error) {
        console.error(
          "Failed to read revision after manifest rollback.",
          error,
        );
        return undefined;
      }
    };

    if (stagedPictures.length > 0) {
      const addedImages = { ...before.manifest.images };
      for (const pic of stagedPictures) {
        const file = `images/${pic.id}.png`;
        if (!Object.hasOwn(addedImages, pic.id)) {
          addedImages[pic.id] = { levels: [{ file }] };
          newlyAddedManifestIds.push(pic.id);
        }
      }
      if (newlyAddedManifestIds.length > 0) {
        await options?.beforeManifestAdd?.();
        const nextManifest: AssetManifest = {
          ...before.manifest,
          images: addedImages,
        };
        const formatted = await inTheFormOf(
          manifestPath,
          before.manifestText,
          nextManifest,
        );
        const addedManifestBuf = Buffer.from(formatted, "utf8");
        const outcome = await atomicReplaceFile(
          manifestPath,
          addedManifestBuf,
          {
            beforeRename: async () => {
              const currentManifest = await readIfThere(manifestPath);
              if (
                !currentManifest ||
                !currentManifest.equals(expectedManifestBytes)
              ) {
                return "abort";
              }
              return "proceed";
            },
          },
        );
        if (outcome === "aborted") {
          return changedOnDisk;
        }
        if (outcome === "in-use") {
          return refused(
            "Another program has the asset manifest in use. Save again.",
          );
        }
        for (const id of newlyAddedManifestIds) {
          ownedManifestIds.add(id);
        }
        activeManifest = nextManifest;
        activeManifestText = formatted;
        expectedManifestBytes = addedManifestBuf;
        didWriteManifestAdd = true;
        await options?.afterStep?.("write-manifest-add");
      }
    }

    // Step 4: Write new motion document under its collision-safe content-addressed name.
    const nextMotionSha = nextScene.animation?.motion;
    let activeMotionFile: string | undefined;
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
      if (!picked.ok) {
        const updatedRev = await rollbackManifestAdd();
        return refused(picked.message, updatedRev);
      }
      activeMotionFile = picked.fileName;
      if (!picked.reuse) {
        const motionPath = join(sceneDir, picked.fileName);
        const outcome = await atomicReplaceFile(motionPath, motionBuf);
        if (outcome === "in-use") {
          const updatedRev = await rollbackManifestAdd();
          return refused(
            "Another program has the motion document in use. Save again.",
            updatedRev,
          );
        }
        ownedMotionFiles.add(picked.fileName);
        await options?.afterStep?.("write-motion");
      }
    }

    // Step 5: Format scene/scene.json and swap it in one atomic rename.
    const formattedScene = await inTheFormOf(
      scenePath,
      before.sceneText,
      nextScene,
    );
    const nextSceneBuf = Buffer.from(formattedScene, "utf8");
    const sceneChanged = !nextSceneBuf.equals(before.sceneBytes);

    if (sceneChanged) {
      await options?.beforeSwap?.();
      await expectInPlace(root);
      await expectInPlace(sceneDir);
      const swapResult = await atomicReplaceFile(scenePath, nextSceneBuf, {
        beforeRename: async () => {
          // No userspace filesystem call can make rename conditional on the destination's contents, so a change by another program or a folder swap between this check and rename cannot be prevented.
          const currentSceneBytes = await readIfThere(scenePath);
          if (
            !currentSceneBytes ||
            !currentSceneBytes.equals(before.sceneBytes)
          ) {
            return "abort";
          }
          if (
            before.motionFileName !== undefined &&
            before.motionBytes !== undefined
          ) {
            const oldMotionPath = join(sceneDir, before.motionFileName);
            const currentOldMotion = await readIfThere(oldMotionPath);
            if (
              !currentOldMotion ||
              !currentOldMotion.equals(before.motionBytes)
            ) {
              return "abort";
            }
          }
          const currentManifestBytes = await readIfThere(manifestPath);
          if (
            !currentManifestBytes ||
            !currentManifestBytes.equals(expectedManifestBytes)
          ) {
            return "abort";
          }
          return "proceed";
        },
      });
      if (swapResult === "aborted") {
        await rollbackManifestAdd();
        return changedOnDisk;
      }
      if (swapResult === "in-use") {
        const updatedRev = await rollbackManifestAdd();
        return refused(
          "Another program has the scene file in use. Save again.",
          updatedRev,
        );
      }
      await options?.afterStep?.("swap-scene");
    }

    // Steps 6-9: Clean up ONLY files this store created (plus the replaced motion file),
    // and only when neither scene, motion, manifest file entries, nor undo needs them.
    // Once scene.json is swapped, clean-up failures are logged and never undo the save.
    const keep = referencedPictureIds(nextScene, nextMotion);
    for (const id of keepPictures) keep.add(id);

    // Step 6: Remove unused owned entries from manifest BEFORE deleting files on disk.
    let manifestAfterCleanup = activeManifest;
    const unusedManifestKeys = [...ownedManifestIds].filter(
      (id) => Object.hasOwn(activeManifest.images, id) && !keep.has(id),
    );
    if (unusedManifestKeys.length > 0) {
      const removeSet = new Set(unusedManifestKeys);
      try {
        await options?.beforeManifestCleanup?.();
        const cleanedImages = Object.fromEntries(
          Object.entries(activeManifest.images).filter(
            ([id]) => !removeSet.has(id),
          ),
        );
        const cleanedManifest: AssetManifest = {
          ...activeManifest,
          images: cleanedImages,
        };
        const formatted = await inTheFormOf(
          manifestPath,
          activeManifestText,
          cleanedManifest,
        );
        const cleanedBuf = Buffer.from(formatted, "utf8");
        const outcome = await atomicReplaceFile(manifestPath, cleanedBuf, {
          beforeRename: async () => {
            const currentManifest = await readIfThere(manifestPath);
            if (
              !currentManifest ||
              !currentManifest.equals(expectedManifestBytes)
            ) {
              return "abort";
            }
            return "proceed";
          },
        });
        if (outcome === "written") {
          manifestAfterCleanup = cleanedManifest;
          expectedManifestBytes = cleanedBuf;
          for (const id of unusedManifestKeys) {
            ownedManifestIds.delete(id);
          }
        } else {
          // Someone else changed manifest.json: re-read so we never delete files they referenced.
          const currentSnap = await readFolderSnapshot(root);
          manifestAfterCleanup = currentSnap.manifest;
        }
      } catch (error) {
        if (error instanceof SimulatedStopError) throw error;
        console.error(
          "Failed to clean up unused entries in asset manifest.",
          error,
        );
      }
      await options?.afterStep?.("write-manifest-cleanup");
    }

    const referencedManifestFiles = manifestFileSet(manifestAfterCleanup);

    // Step 7: Remove unused owned motion files and the single motion file just replaced.
    const motionToRemove = new Set<string>();
    for (const name of ownedMotionFiles) {
      if (name !== activeMotionFile) motionToRemove.add(name);
    }
    if (
      before.motionFileName !== undefined &&
      before.motionFileName !== activeMotionFile
    ) {
      motionToRemove.add(before.motionFileName);
    }
    if (motionToRemove.size > 0) {
      try {
        let removedAnyMotion = false;
        for (const name of motionToRemove) {
          const target = join(sceneDir, name);
          try {
            await expectInPlace(target);
            await rm(target, { force: true });
            ownedMotionFiles.delete(name);
            removedAnyMotion = true;
          } catch (error) {
            if (!hasCode(error, "ENOENT")) throw error;
            ownedMotionFiles.delete(name);
          }
        }
        if (removedAnyMotion) {
          await options?.afterStep?.("remove-old-motion");
        }
      } catch (error) {
        if (error instanceof SimulatedStopError) throw error;
        console.error("Failed to remove old motion document.", error);
      }
    }

    // Step 8: Remove unused owned delivery files in assets/images/.
    if (ownedDeliveryFiles.size > 0) {
      try {
        let removedAnyDelivery = false;
        for (const fileName of [...ownedDeliveryFiles]) {
          const id = fileName.endsWith(".png")
            ? fileName.slice(0, -4)
            : fileName;
          if (
            !keep.has(id) &&
            !referencedManifestFiles.has(`images/${fileName}`)
          ) {
            const target = join(imagesDir, fileName);
            try {
              await expectInPlace(target);
              await rm(target, { force: true });
              ownedDeliveryFiles.delete(fileName);
              removedAnyDelivery = true;
            } catch (error) {
              if (!hasCode(error, "ENOENT")) throw error;
              ownedDeliveryFiles.delete(fileName);
            }
          }
        }
        if (removedAnyDelivery) {
          await options?.afterStep?.("remove-old-delivery-picture");
        }
      } catch (error) {
        if (error instanceof SimulatedStopError) throw error;
        console.error("Failed to remove old delivery picture.", error);
      }
    }

    // Step 9: Remove unused owned stored files in scene/art/.
    if (ownedStoredFiles.size > 0) {
      try {
        let removedAnyStored = false;
        for (const fileName of [...ownedStoredFiles]) {
          const id = fileName.endsWith(".png")
            ? fileName.slice(0, -4)
            : fileName;
          if (
            !keep.has(id) &&
            !referencedManifestFiles.has(`images/${fileName}`)
          ) {
            const target = join(artDir, fileName);
            try {
              await expectInPlace(target);
              await rm(target, { force: true });
              ownedStoredFiles.delete(fileName);
              removedAnyStored = true;
            } catch (error) {
              if (!hasCode(error, "ENOENT")) throw error;
              ownedStoredFiles.delete(fileName);
            }
          }
        }
        if (removedAnyStored) {
          await options?.afterStep?.("remove-old-stored-picture");
        }
      } catch (error) {
        if (error instanceof SimulatedStopError) throw error;
        console.error("Failed to remove old stored picture.", error);
      }
    }

    const after = await readFolderSnapshot(root);
    return { ok: true, snapshot: after };
  }

  return {
    path: root,

    open: () =>
      inTurn(async (): Promise<OpenedScene> => {
        const snap = await readFolderSnapshot(root);
        return {
          scene: snap.scene,
          motion: snap.motion,
          motionChecksum: snap.motionChecksum,
          ...(snap.motionError !== undefined
            ? { motionError: snap.motionError }
            : {}),
          revision: snap.revision,
          pictureFiles: snap.pictureFiles,
          ...(snap.title !== undefined ? { title: snap.title } : {}),
        };
      }),

    readPicture: (pictureId) =>
      inTurn(async (): Promise<Uint8Array> => {
        if (!Id.safeParse(pictureId).success) {
          throw new Unavailable("Invalid picture id.");
        }
        await expectInPlace(root);
        const storedPath = join(root, "scene", "art", `${pictureId}.png`);
        const stored = await readIfThere(storedPath);
        if (stored) return new Uint8Array(stored);

        const snap = await readFolderSnapshot(root);
        const entry = snap.manifest.images[pictureId];
        const level = entry?.levels[0];
        if (!level) {
          throw new Unavailable("Picture was not found.");
        }
        const delivery = await readInsideNoLink(
          root,
          join("assets", level.file),
        );
        return new Uint8Array(delivery);
      }),

    saveAnimations: (request: SaveAnimationsRequest) =>
      inTurn(() =>
        withFolderLock(async (): Promise<SaveAnimationsResult> => {
          const before = await readFolderSnapshot(root);
          if (request.revision !== before.revision) return changedOnDisk;

          const brokenMotion = existingMotionProblem(before);
          if (brokenMotion !== undefined) {
            return refused(brokenMotion);
          }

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
            for (const picId of request.pictures) {
              if (!Object.hasOwn(before.pictureFiles, picId)) {
                return refused(
                  `Animation picture "${picId}" is missing from disk.`,
                );
              }
            }
            for (const picId of motionPictureIds(nextMotion)) {
              if (!Object.hasOwn(before.pictureFiles, picId)) {
                return refused(
                  `Picture "${picId}" referenced by motion is missing from disk.`,
                );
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
          const keep = referencedPictureIds(nextScene, nextMotion);
          for (const id of request.keepPictures ?? []) keep.add(id);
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
            !hasPendingOwnedCleanup(before, nextScene, nextMotion, keep)
          ) {
            return {
              ok: true,
              revision: before.revision,
              scene: before.scene,
              motion: before.motion,
              motionChecksum: before.motionChecksum,
              pictureFiles: before.pictureFiles,
            };
          }

          const committed = await commitChanges({
            before,
            nextScene,
            nextMotion,
            nextMotionCompact,
            stagedPictures: [],
            keepPictures: request.keepPictures ?? [],
          });
          if (!committed.ok) return committed;

          return {
            ok: true,
            revision: committed.snapshot.revision,
            scene: committed.snapshot.scene,
            motion: committed.snapshot.motion,
            motionChecksum: committed.snapshot.motionChecksum,
            pictureFiles: committed.snapshot.pictureFiles,
          };
        }),
      ),

    addPictures: (request: AddPicturesRequest) =>
      inTurn(() =>
        withFolderLock(async (): Promise<AddPicturesResult> => {
          const before = await readFolderSnapshot(root);
          if (request.revision !== before.revision) return changedOnDisk;
          if (request.pictures.length === 0) {
            return refused("Provide at least one picture to add.");
          }

          const brokenMotion = existingMotionProblem(before);
          if (brokenMotion !== undefined) {
            return refused(brokenMotion);
          }

          const staged: StagedPicture[] = [];
          const added: AddedPicture[] = [];
          for (const item of request.pictures) {
            const checked = await decodeAndCheckPng(
              item.png,
              item.expectedSize,
            );
            if (!checked.ok) return refused(checked.message);
            const picked = await pickPictureId(
              root,
              before.manifest,
              item.subject,
              checked.sha256,
              checked.storedBytes,
              checked.deliveryBytes,
              staged,
            );
            if (!picked.ok) return refused(picked.message);
            if (!staged.some((s) => s.id === picked.id)) {
              staged.push({
                id: picked.id,
                storedBytes: checked.storedBytes,
                deliveryBytes: checked.deliveryBytes,
                width: checked.width,
                height: checked.height,
                reuseStored: picked.reuseStored,
                reuseDelivery: picked.reuseDelivery,
              });
            }
            added.push({
              id: picked.id,
              width: checked.width,
              height: checked.height,
              deliveryFile: `images/${picked.id}.png`,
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

          const nextPictureList = [
            ...new Set([
              ...(before.scene.animation?.pictures ?? []),
              ...added.map((a) => a.id),
            ]),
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
          };
        }),
      ),

    replacePicture: (request: ReplacePictureRequest) =>
      inTurn(() =>
        withFolderLock(async (): Promise<ReplacePictureResult> => {
          const before = await readFolderSnapshot(root);
          if (request.revision !== before.revision) return changedOnDisk;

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
              width: checked.width,
              height: checked.height,
              reuseStored: picked.reuseStored,
              reuseDelivery: picked.reuseDelivery,
            });
          } else {
            return refused("Provide PNG bytes or a variant to restore.");
          }

          // Update the target element or symbol in a copy of the scene.
          let updatedScene: BuiltScene;
          if (request.target.kind === "element") {
            updatedScene = {
              ...before.scene,
              hierarchy: {
                ...before.scene.hierarchy,
                elements: before.scene.hierarchy.elements.map((el) =>
                  el.id === request.target.id && "variantId" in el
                    ? { ...el, variantId: nextVariant.id }
                    : el,
                ),
              },
            };
          } else {
            updatedScene = {
              ...before.scene,
              symbols: before.scene.symbols?.map((s) =>
                s.id === request.target.id
                  ? { ...s, variantId: nextVariant.id }
                  : s,
              ),
            };
          }

          // Keep oldVariant only if still referenced elsewhere (e.g. shared arrow-1).
          const keepOld = isVariantStillReferenced(updatedScene, oldVariant.id);
          const alreadyHasNext = before.scene.variants.some(
            (v) => v.id === nextVariant.id,
          );
          const nextVariants: VariantRef[] = [];
          for (const v of before.scene.variants) {
            if (v.id === oldVariant.id) {
              if (keepOld) {
                nextVariants.push(v);
                if (!alreadyHasNext) nextVariants.push(nextVariant);
              } else if (!alreadyHasNext) {
                nextVariants.push(nextVariant);
              }
            } else if (v.id === nextVariant.id) {
              nextVariants.push(nextVariant);
            } else {
              nextVariants.push(v);
            }
          }
          updatedScene = { ...updatedScene, variants: nextVariants };

          const parsedScene = BuiltScene.safeParse(updatedScene);
          if (!parsedScene.success) {
            return refused(
              `Replacing the picture produced an invalid scene: ${parsedScene.error.issues.map((i) => i.message).join("; ")}`,
            );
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
          });
          if (!committed.ok) return committed;

          return {
            ok: true,
            revision: committed.snapshot.revision,
            pictureId: nextVariant.id,
            variant: nextVariant,
            scene: committed.snapshot.scene,
            pictureFiles: committed.snapshot.pictureFiles,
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
