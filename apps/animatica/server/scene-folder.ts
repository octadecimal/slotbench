import { createHash } from "node:crypto";
import { mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  isAnimaticaPictureId,
  makePictureId,
  referencedPictureIds,
  type AddedPicture,
  type AddPicturesRequest,
  type AddPicturesResult,
  type OpenedScene,
  type PictureFile,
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
  /** Called right before the final check and atomic swap of scene/scene.json. */
  readonly beforeSwap?: () => void | Promise<void>;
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

const MOTION_FILE_PATTERN = /^motion-[0-9a-f]{8}\.json$/;
const PNG_FILE_PATTERN = /^([a-zA-Z0-9][a-zA-Z0-9_-]*)\.png$/;

const changedOnDisk: StoreRefused = {
  ok: false,
  why: "changed-on-disk",
  message: "The game folder has changed since Animatica read it.",
};

const refused = (message: string): StoreRefused => ({
  ok: false,
  why: "refused",
  message,
});

const pictureChanged = (message: string): StoreRefused => ({
  ok: false,
  why: "picture-changed",
  message,
});

function motionFileName(checksumHex: string): string {
  return `motion-${checksumHex.slice(0, 8)}.json`;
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
  readonly motionBytes: Buffer | undefined;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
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

  let motionBytes: Buffer | undefined;
  let motion: MotionDocument | undefined;
  let motionChecksum: string | undefined;
  if (scene.animation) {
    const motionPath = join(
      root,
      "scene",
      motionFileName(scene.animation.motion),
    );
    motionBytes = await readIfThere(motionPath);
    if (motionBytes !== undefined) {
      let motionText: string;
      try {
        motionText = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(motionBytes);
      } catch {
        throw new Unavailable("The motion document is not valid UTF-8.");
      }
      const parsedJson = jsonOf(motionText);
      if (parsedJson instanceof SyntaxError) {
        throw new Unavailable("The motion document is not valid JSON.");
      }
      try {
        motion = readMotion(parsedJson);
      } catch (error) {
        throw new Unavailable(
          error instanceof Error
            ? `The motion document is invalid. ${error.message}`
            : "The motion document is invalid.",
        );
      }
      motionChecksum = sha256Buffer(
        Buffer.from(JSON.stringify(MotionDocument.parse(motion)), "utf8"),
      );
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
    motionBytes,
    motion,
    motionChecksum,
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

  let last: Promise<unknown> = Promise.resolve();
  /** One operation at a time in one server. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next;
    return next;
  };

  async function hasUnusedAnimaticaArtifacts(
    scene: BuiltScene,
    motion: MotionDocument | undefined,
    manifest: AssetManifest,
    keep: ReadonlySet<string>,
  ): Promise<boolean> {
    for (const id of Object.keys(manifest.images)) {
      if (isAnimaticaPictureId(id) && !keep.has(id)) return true;
    }
    const activeMotionFile = scene.animation
      ? motionFileName(scene.animation.motion)
      : undefined;
    const sceneEntries = await readdir(join(root, "scene"));
    for (const name of sceneEntries) {
      if (MOTION_FILE_PATTERN.test(name) && name !== activeMotionFile) {
        return true;
      }
    }
    for (const dir of [
      join(root, "assets", "images"),
      join(root, "scene", "art"),
    ]) {
      try {
        const names = await readdir(dir);
        for (const name of names) {
          const match = PNG_FILE_PATTERN.exec(name);
          const id = match?.[1];
          if (id && isAnimaticaPictureId(id) && !keep.has(id)) {
            return true;
          }
        }
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
      }
    }
    return false;
  }

  /**
   * Executes the 9-step atomic commit:
   * 1. Stored pictures (scene/art/<id>.png)
   * 2. Delivery pictures (assets/images/<id>.png)
   * 3. Manifest additions only (assets/manifest.json)
   * 4. New motion document (scene/motion-<sha8>.json)
   * 5. Swap scene/scene.json in one atomic rename (the single deciding step)
   * 6. Clean up unused Animatica entries from assets/manifest.json
   * 7. Clean up unused scene/motion-<8hex>.json
   * 8. Clean up unused Animatica delivery files in assets/images/
   * 9. Clean up unused Animatica stored files in scene/art/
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
      for (const pic of stagedPictures) {
        const target = join(artDir, `${pic.id}.png`);
        const existing = await readIfThere(target);
        if (!existing || !existing.equals(pic.storedBytes)) {
          const outcome = await atomicReplaceFile(target, pic.storedBytes);
          if (outcome === "in-use") {
            return refused(
              "Another program has a picture file in use. Save again.",
            );
          }
        }
      }
      await options?.afterStep?.("write-stored-picture");
    }

    // Step 2: Write new lossless PNG delivery pictures (assets/images/<id>.png).
    if (stagedPictures.length > 0) {
      await mkdir(imagesDir, { recursive: true });
      await expectInPlace(imagesDir);
      for (const pic of stagedPictures) {
        const target = join(imagesDir, `${pic.id}.png`);
        const existing = await readIfThere(target);
        if (!existing || !existing.equals(pic.deliveryBytes)) {
          const outcome = await atomicReplaceFile(target, pic.deliveryBytes);
          if (outcome === "in-use") {
            return refused(
              "Another program has a delivery picture file in use. Save again.",
            );
          }
        }
      }
      await options?.afterStep?.("write-delivery-picture");
    }

    // Step 3: Add new entries to assets/manifest.json (ONLY gains names here, never removes).
    let activeManifest = before.manifest;
    let activeManifestText = before.manifestText;
    if (stagedPictures.length > 0) {
      const addedImages = { ...before.manifest.images };
      let manifestGained = false;
      for (const pic of stagedPictures) {
        const file = `images/${pic.id}.png`;
        const prev = addedImages[pic.id];
        if (prev?.levels[0]?.file !== file) {
          addedImages[pic.id] = { levels: [{ file }] };
          manifestGained = true;
        }
      }
      if (manifestGained) {
        const nextManifest: AssetManifest = {
          ...before.manifest,
          images: addedImages,
        };
        const formatted = await inTheFormOf(
          manifestPath,
          before.manifestText,
          nextManifest,
        );
        const outcome = await atomicReplaceFile(
          manifestPath,
          Buffer.from(formatted, "utf8"),
        );
        if (outcome === "in-use") {
          return refused(
            "Another program has the asset manifest in use. Save again.",
          );
        }
        activeManifest = nextManifest;
        activeManifestText = formatted;
        await options?.afterStep?.("write-manifest-add");
      }
    }

    // Step 4: Write new motion document under its content-addressed name.
    const nextMotionSha = nextScene.animation?.motion;
    if (
      nextMotion !== undefined &&
      nextMotionCompact !== undefined &&
      nextMotionSha
    ) {
      const motionPath = join(sceneDir, motionFileName(nextMotionSha));
      const motionBuf = Buffer.from(nextMotionCompact, "utf8");
      const existing = await readIfThere(motionPath);
      if (!existing || !existing.equals(motionBuf)) {
        const outcome = await atomicReplaceFile(motionPath, motionBuf);
        if (outcome === "in-use") {
          return refused(
            "Another program has the motion document in use. Save again.",
          );
        }
      }
      await options?.afterStep?.("write-motion");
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
          if (before.scene.animation) {
            const oldMotionPath = join(
              sceneDir,
              motionFileName(before.scene.animation.motion),
            );
            const currentOldMotion = await readIfThere(oldMotionPath);
            if (
              before.motionBytes !== undefined &&
              (!currentOldMotion ||
                !currentOldMotion.equals(before.motionBytes))
            ) {
              return "abort";
            }
          }
          return "proceed";
        },
      });
      if (swapResult === "aborted") {
        return changedOnDisk;
      }
      if (swapResult === "in-use") {
        return refused(
          "Another program has the scene file in use. Save again.",
        );
      }
      await options?.afterStep?.("swap-scene");
    }

    // Steps 6-9: Clean up ONLY what is surely Animatica's and unused.
    // Once scene.json is swapped, clean-up failures are logged and never undo the save.
    const keep = referencedPictureIds(nextScene, nextMotion);
    for (const id of keepPictures) keep.add(id);

    // Step 6: Remove unused Animatica entries from manifest BEFORE deleting files on disk.
    let manifestAfterCleanup = activeManifest;
    const unusedManifestKeys = Object.keys(activeManifest.images).filter(
      (id) => isAnimaticaPictureId(id) && !keep.has(id),
    );
    if (unusedManifestKeys.length > 0) {
      try {
        const cleanedImages = Object.fromEntries(
          Object.entries(activeManifest.images).filter(
            ([id]) => !(isAnimaticaPictureId(id) && !keep.has(id)),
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
        const outcome = await atomicReplaceFile(
          manifestPath,
          Buffer.from(formatted, "utf8"),
        );
        if (outcome === "written") {
          manifestAfterCleanup = cleanedManifest;
        }
      } catch (error) {
        console.error(
          "Failed to clean up unused entries in asset manifest.",
          error,
        );
      }
      await options?.afterStep?.("write-manifest-cleanup");
    }

    // Step 7: Remove unused scene/motion-<8 hex>.json files.
    const activeMotionFile = nextMotionSha
      ? motionFileName(nextMotionSha)
      : undefined;
    try {
      const sceneNames = await readdir(sceneDir);
      let removedAnyMotion = false;
      for (const name of sceneNames) {
        if (MOTION_FILE_PATTERN.test(name) && name !== activeMotionFile) {
          const target = join(sceneDir, name);
          await expectInPlace(target);
          await rm(target, { force: true });
          removedAnyMotion = true;
        }
      }
      if (removedAnyMotion) {
        await options?.afterStep?.("remove-old-motion");
      }
    } catch (error) {
      if (error instanceof SimulatedStopError) throw error;
      console.error("Failed to remove old motion document.", error);
    }

    // Step 8: Remove unused Animatica delivery files in assets/images/.
    try {
      const imageNames = await readdir(imagesDir);
      let removedAnyDelivery = false;
      for (const name of imageNames) {
        const match = PNG_FILE_PATTERN.exec(name);
        const id = match?.[1];
        if (
          id &&
          isAnimaticaPictureId(id) &&
          !keep.has(id) &&
          !Object.hasOwn(manifestAfterCleanup.images, id)
        ) {
          const target = join(imagesDir, name);
          await expectInPlace(target);
          await rm(target, { force: true });
          removedAnyDelivery = true;
        }
      }
      if (removedAnyDelivery) {
        await options?.afterStep?.("remove-old-delivery-picture");
      }
    } catch (error) {
      if (error instanceof SimulatedStopError) throw error;
      if (!hasCode(error, "ENOENT")) {
        console.error("Failed to remove old delivery picture.", error);
      }
    }

    // Step 9: Remove unused Animatica stored files in scene/art/.
    try {
      const artNames = await readdir(artDir);
      let removedAnyStored = false;
      for (const name of artNames) {
        const match = PNG_FILE_PATTERN.exec(name);
        const id = match?.[1];
        if (
          id &&
          isAnimaticaPictureId(id) &&
          !keep.has(id) &&
          !Object.hasOwn(manifestAfterCleanup.images, id)
        ) {
          const target = join(artDir, name);
          await expectInPlace(target);
          await rm(target, { force: true });
          removedAnyStored = true;
        }
      }
      if (removedAnyStored) {
        await options?.afterStep?.("remove-old-stored-picture");
      }
    } catch (error) {
      if (error instanceof SimulatedStopError) throw error;
      if (!hasCode(error, "ENOENT")) {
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
      inTurn(async (): Promise<SaveAnimationsResult> => {
        const before = await readFolderSnapshot(root);
        if (request.revision !== before.revision) return changedOnDisk;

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
          const checksum = sha256Buffer(Buffer.from(nextMotionCompact, "utf8"));
          for (const picId of request.pictures) {
            if (!Object.hasOwn(before.manifest.images, picId)) {
              return refused(
                `Animation picture "${picId}" is missing from the asset manifest.`,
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

        // No-op check: preserve every byte of every file untouched when nothing changed.
        const keep = referencedPictureIds(nextScene, nextMotion);
        for (const id of request.keepPictures ?? []) keep.add(id);
        const motionUnchanged =
          (before.motion === undefined && nextMotion === undefined) ||
          (before.motion !== undefined &&
            nextMotion !== undefined &&
            before.motionChecksum === nextScene.animation?.motion &&
            before.motionBytes?.toString("utf8") === nextMotionCompact);
        const sceneUnchanged =
          JSON.stringify(before.scene) === JSON.stringify(nextScene);

        if (
          sceneUnchanged &&
          motionUnchanged &&
          !(await hasUnusedAnimaticaArtifacts(
            nextScene,
            nextMotion,
            before.manifest,
            keep,
          ))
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

    addPictures: (request: AddPicturesRequest) =>
      inTurn(async (): Promise<AddPicturesResult> => {
        const before = await readFolderSnapshot(root);
        if (request.revision !== before.revision) return changedOnDisk;
        if (request.pictures.length === 0) {
          return refused("Provide at least one picture to add.");
        }

        const staged: StagedPicture[] = [];
        const added: AddedPicture[] = [];
        for (const item of request.pictures) {
          const checked = await decodeAndCheckPng(item.png, item.expectedSize);
          if (!checked.ok) return refused(checked.message);
          const id = makePictureId(item.subject, checked.sha256);
          if (!staged.some((s) => s.id === id)) {
            staged.push({
              id,
              storedBytes: checked.storedBytes,
              deliveryBytes: checked.deliveryBytes,
              width: checked.width,
              height: checked.height,
            });
          }
          added.push({
            id,
            width: checked.width,
            height: checked.height,
            deliveryFile: `images/${id}.png`,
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

    replacePicture: (request: ReplacePictureRequest) =>
      inTurn(async (): Promise<ReplacePictureResult> => {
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
              const expectedId = makePictureId(request.target, checked.sha256);
              if (expectedId !== candidate.id) {
                return refused(
                  "Restored picture bytes do not match the variant id.",
                );
              }
              staged.push({
                id: candidate.id,
                storedBytes: checked.storedBytes,
                deliveryBytes: checked.deliveryBytes,
                width: checked.width,
                height: checked.height,
              });
            } else if (!Object.hasOwn(before.manifest.images, candidate.id)) {
              return refused("Restored picture bytes are missing.");
            }
          } else if (!Object.hasOwn(before.manifest.images, candidate.id)) {
            return refused(
              `Picture "${candidate.id}" is missing from the asset manifest.`,
            );
          }
          nextVariant = candidate;
        } else if (request.png !== undefined) {
          const checked = await decodeAndCheckPng(
            request.png,
            oldVariant.crop.output,
          );
          if (!checked.ok) return refused(checked.message);
          const id = makePictureId(request.target, checked.sha256);
          nextVariant = {
            id,
            assetId: oldVariant.assetId,
            sourceId: `${id}-source`,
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
            id,
            storedBytes: checked.storedBytes,
            deliveryBytes: checked.deliveryBytes,
            width: checked.width,
            height: checked.height,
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
