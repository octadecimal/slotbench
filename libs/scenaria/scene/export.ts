import fs from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { BuiltScene } from '@slotbench/scene';
import { artworkStore, findArtwork } from '../artwork/index.ts';
import type { openDatabase } from '../persistence/src/index.ts';
import { lookupModelLicense, type CommercialUse } from '../provider/licenses.ts';
import { openScene } from '../revisions/index.ts';

const MANIFEST_FILE_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const SOUND_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const ManifestLevel = z.strictObject({
  file: z.string().regex(MANIFEST_FILE_PATTERN),
});

const AssetManifest = z.strictObject({
  $schema: z.string().optional(),
  images: z.record(z.string().min(1), z.strictObject({ levels: z.array(ManifestLevel).length(1) })),
  sounds: z.record(
    z.string().regex(SOUND_ID_PATTERN),
    z.strictObject({ levels: z.array(ManifestLevel).length(1), seconds: z.number().positive() }),
  ),
});
type AssetManifest = z.infer<typeof AssetManifest>;

export type ImageProvenance = {
  readonly id: string;
  readonly file: string;
  readonly model: string;
  readonly workflow: string;
  readonly license: string;
  readonly commercialUse: CommercialUse;
  readonly note?: string;
};

export type ExportSceneOptions = {
  readonly db: ReturnType<typeof openDatabase>;
  readonly artworkRoot: string;
  readonly scope: { readonly ownerId: string; readonly projectId: string };
  readonly gameDir: string;
  readonly sceneName?: string;
  readonly removeStale?: boolean;
};

export type ExportSceneResult = {
  readonly sceneId: string;
  readonly sceneName: string;
  readonly revisionId: string;
  readonly gameJsonUpdated: boolean;
  readonly writtenImages: readonly string[];
  readonly staleImages: readonly string[];
  readonly removedStaleImages: readonly string[];
  readonly provenance: readonly ImageProvenance[];
};

function validateRelativeManifestPath(file: string) {
  if (!MANIFEST_FILE_PATTERN.test(file) || file.split('/').some(seg => seg === '..' || seg === '.')) {
    throw new Error(`Invalid manifest file path: ${file}`);
  }
}

async function assertSafePath(rootDir: string, relativeParts: readonly string[]) {
  const resolvedRoot = resolve(rootDir);
  let current = resolvedRoot;
  const rootStat = await fs.lstat(current);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Unsafe root directory (symlink or non-directory): ${current}`);
  }
  const realRoot = await fs.realpath(resolvedRoot);
  for (let i = 0; i < relativeParts.length; i++) {
    const part = relativeParts[i]!;
    if (!part || part === '.' || part === '..' || part.includes('/') || part.includes('\\')) {
      throw new Error(`Unsafe path segment: ${part}`);
    }
    current = join(current, part);
    const rel = relative(resolvedRoot, current);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`Path escapes target directory: ${current}`);
    }
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink escape detected at: ${current}`);
      }
      if (i < relativeParts.length - 1 && !stat.isDirectory()) {
        throw new Error(`Expected directory at: ${current}`);
      }
      if (stat.isDirectory()) {
        const real = await fs.realpath(current);
        const realRel = relative(realRoot, real);
        if (realRel.startsWith('..') || isAbsolute(realRel)) {
          throw new Error(`Directory resolves outside target root: ${current}`);
        }
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        continue;
      }
      throw error;
    }
  }
  return current;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Export a built Scenaria scene and its referenced artwork into a Mechanaria game folder.
 * Validates all source artwork, paths, symlinks, and manifest entries before modifying anything.
 */
export async function exportScene(options: ExportSceneOptions): Promise<ExportSceneResult> {
  const { db, artworkRoot, scope, gameDir, removeStale = false } = options;

  // 1. Read and validate scene from database (read-only)
  const { scene, provenanceById } = db.read(tx => {
    const opened = openScene(tx, scope);
    if (opened.scene.state !== 'built') {
      throw new Error(`Scene ${opened.scene.sceneId} is not built`);
    }
    const parsed = BuiltScene.parse(opened.scene);
    const provenanceMap = new Map<string, { model: string; workflow: string }>();

    const recordFromArtwork = (id: string, fallback?: { model: string; workflow: string }) => {
      if (provenanceMap.has(id)) return;
      const art = findArtwork(tx, scope.projectId, id);
      if (art) {
        provenanceMap.set(id, {
          model: art.model,
          workflow: `${art.workflow.id}/${art.workflow.version}`,
        });
      } else if (fallback) {
        provenanceMap.set(id, fallback);
      } else {
        provenanceMap.set(id, { model: 'unknown', workflow: 'unknown' });
      }
    };

    for (const variant of parsed.variants) {
      const art = findArtwork(tx, scope.projectId, variant.id);
      const fallback = art
        ? { model: art.model, workflow: `${art.workflow.id}/${art.workflow.version}` }
        : { model: 'unknown', workflow: 'unknown' };
      recordFromArtwork(variant.id, fallback);
      if (variant.maskId) recordFromArtwork(variant.maskId, fallback);
      if (variant.effects) {
        recordFromArtwork(variant.effects.shadow, fallback);
        recordFromArtwork(variant.effects.glow, fallback);
      }
    }
    if (parsed.grid.maskId) {
      recordFromArtwork(parsed.grid.maskId);
    }
    for (const picId of parsed.animation?.pictures ?? []) {
      recordFromArtwork(picId);
    }

    return { scene: parsed, provenanceById: provenanceMap };
  });

  const sceneName = options.sceneName ?? scene.sceneId;
  if (!sceneName || sceneName === '__proto__' || sceneName === 'constructor' || sceneName === 'prototype') {
    throw new Error(`Invalid scene name: ${sceneName}`);
  }

  const imageIds = [...provenanceById.keys()].sort();

  // 2. Read and verify every required image from artworkStore before touching gameDir
  const store = artworkStore(db, artworkRoot);
  const loadedImages = new Map<string, { format: 'png' | 'jpeg' | 'webp'; bytes: Buffer; manifestFile: string }>();
  for (const id of imageIds) {
    const file = await store.read(scope.projectId, id);
    const manifestFile = `images/${id}.${file.format}`;
    validateRelativeManifestPath(manifestFile);
    loadedImages.set(id, { format: file.format, bytes: file.bytes, manifestFile });
  }

  // 3. Validate target directory, symlinks, existing manifest.json, and game.json before writing
  const assetsDir = await assertSafePath(gameDir, ['assets']);
  await assertSafePath(gameDir, ['assets', 'images']);
  await assertSafePath(gameDir, ['scene', 'scene.json']);
  const manifestPath = await assertSafePath(gameDir, ['assets', 'manifest.json']);
  const gameJsonPath = await assertSafePath(gameDir, ['game.json']);

  let existingManifest: AssetManifest = { images: {}, sounds: {} };
  try {
    const rawManifest = await fs.readFile(manifestPath, 'utf8');
    existingManifest = AssetManifest.parse(JSON.parse(rawManifest));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  for (const entry of Object.values(existingManifest.images)) {
    const file = entry.levels[0]!.file;
    validateRelativeManifestPath(file);
    await assertSafePath(gameDir, ['assets', ...file.split('/')]);
  }
  for (const entry of Object.values(existingManifest.sounds)) {
    const file = entry.levels[0]!.file;
    validateRelativeManifestPath(file);
    await assertSafePath(gameDir, ['assets', ...file.split('/')]);
  }

  for (const [id, img] of loadedImages) {
    const targetParts = img.manifestFile.split('/');
    const targetPath = await assertSafePath(gameDir, ['assets', ...targetParts]);
    const prior = existingManifest.images[id];
    if (prior) {
      const priorFile = prior.levels[0]!.file;
      if (priorFile !== img.manifestFile) {
        throw new Error(
          `Name collision for image "${id}": manifest already maps it to "${priorFile}" instead of "${img.manifestFile}"`,
        );
      }
    } else {
      try {
        const existingBytes = await fs.readFile(targetPath);
        if (!existingBytes.equals(img.bytes)) {
          throw new Error(
            `Name collision for image "${id}": unmanifested file "${img.manifestFile}" already exists with different contents`,
          );
        }
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error;
        }
      }
    }
  }

  let existingGameJson: Record<string, unknown> | undefined;
  try {
    const rawGame = await fs.readFile(gameJsonPath, 'utf8');
    const parsedGame: unknown = JSON.parse(rawGame);
    if (!isPlainRecord(parsedGame)) {
      throw new Error('game.json must be a JSON object');
    }
    if (!isPlainRecord(parsedGame.scenes)) {
      throw new Error('game.json must contain a scenes object');
    }
    existingGameJson = parsedGame;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  // 4. Compute manifest updates and stale entries
  const usedIdSet = new Set(imageIds);
  const staleImages = Object.keys(existingManifest.images)
    .filter(id => !usedIdSet.has(id))
    .sort();

  const nextImagesMap = new Map<string, { levels: { file: string }[] }>();
  const removedStaleImages: string[] = [];

  for (const [id, entry] of Object.entries(existingManifest.images)) {
    if (usedIdSet.has(id)) continue;
    const file = entry.levels[0]!.file;
    const isOwned = file.startsWith('images/');
    if (removeStale && isOwned) {
      removedStaleImages.push(id);
    } else {
      nextImagesMap.set(id, entry);
    }
  }
  for (const [id, img] of loadedImages) {
    nextImagesMap.set(id, { levels: [{ file: img.manifestFile }] });
  }

  const sortedImages: AssetManifest['images'] = {};
  for (const id of [...nextImagesMap.keys()].sort()) {
    sortedImages[id] = nextImagesMap.get(id)!;
  }

  const sortedSounds: AssetManifest['sounds'] = {};
  for (const id of Object.keys(existingManifest.sounds).sort()) {
    sortedSounds[id] = existingManifest.sounds[id]!;
  }

  const nextManifest: AssetManifest = {
    ...(existingManifest.$schema !== undefined ? { $schema: existingManifest.$schema } : {}),
    images: sortedImages,
    sounds: sortedSounds,
  };

  // Determine owned stale files safe to unlink (never unlink if still referenced by any kept entry)
  const keptFiles = new Set<string>([
    ...Object.values(nextManifest.images).map(e => e.levels[0]!.file),
    ...Object.values(nextManifest.sounds).map(e => e.levels[0]!.file),
  ]);
  const filesToUnlink: string[] = [];
  for (const id of removedStaleImages) {
    const file = existingManifest.images[id]!.levels[0]!.file;
    if (!keptFiles.has(file)) {
      filesToUnlink.push(join(assetsDir, ...file.split('/')));
    }
  }

  // 5. Write deterministic outputs
  await fs.mkdir(join(gameDir, 'scene'), { recursive: true });
  await fs.mkdir(join(assetsDir, 'images'), { recursive: true });

  const writtenImages: string[] = [];
  for (const id of imageIds) {
    const img = loadedImages.get(id)!;
    const targetPath = join(assetsDir, ...img.manifestFile.split('/'));
    await fs.writeFile(targetPath, img.bytes);
    writtenImages.push(img.manifestFile);
  }

  await fs.writeFile(manifestPath, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8');
  await fs.writeFile(join(gameDir, 'scene', 'scene.json'), JSON.stringify(scene, null, 2) + '\n', 'utf8');

  let gameJsonUpdated = false;
  if (existingGameJson) {
    const scenesObj = existingGameJson.scenes;
    if (!isPlainRecord(scenesObj)) {
      throw new Error('game.json must contain a scenes object');
    }
    const existingSceneEntry = scenesObj[sceneName];
    const updatedEntry = isPlainRecord(existingSceneEntry)
      ? { ...existingSceneEntry, revision: scene.revisionId }
      : { revision: scene.revisionId };
    const updatedGameJson = {
      ...existingGameJson,
      scenes: {
        ...scenesObj,
        [sceneName]: updatedEntry,
      },
    };
    await fs.writeFile(gameJsonPath, JSON.stringify(updatedGameJson, null, 2) + '\n', 'utf8');
    gameJsonUpdated = true;
  }

  for (const filePath of filesToUnlink) {
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
  }

  const provenance: ImageProvenance[] = imageIds.map(id => {
    const info = provenanceById.get(id) ?? { model: 'unknown', workflow: 'unknown' };
    const license = lookupModelLicense(info.model);
    return {
      id,
      file: loadedImages.get(id)!.manifestFile,
      model: info.model,
      workflow: info.workflow,
      license: license.license,
      commercialUse: license.commercialUse,
      ...(license.note !== undefined ? { note: license.note } : {}),
    };
  });

  return {
    sceneId: scene.sceneId,
    sceneName,
    revisionId: scene.revisionId,
    gameJsonUpdated,
    writtenImages,
    staleImages,
    removedStaleImages: removedStaleImages.sort(),
    provenance,
  };
}
