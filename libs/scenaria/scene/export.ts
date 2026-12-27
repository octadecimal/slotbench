import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { BuiltScene } from '@slotbench/scene';
import { Artwork, artworkStore } from '../artwork/index.ts';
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
  readonly models: readonly string[];
  readonly workflows: readonly string[];
  readonly licenses: readonly string[];
  readonly commercialUse: CommercialUse;
  readonly notes: readonly string[];
};

export type ExportSceneOptions = {
  readonly db: ReturnType<typeof openDatabase>;
  readonly dbPath?: string;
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

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function validateRelativeManifestPath(file: string) {
  if (!MANIFEST_FILE_PATTERN.test(file) || file.split('/').some(seg => seg === '..' || seg === '.')) {
    throw new Error(`Invalid manifest file path: ${file}`);
  }
}

function normalizeForOverlap(p: string) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function pathsOverlap(a: string, b: string) {
  const na = normalizeForOverlap(a);
  const nb = normalizeForOverlap(b);
  if (na === nb) return true;
  const relAB = relative(na, nb);
  if (relAB && !relAB.startsWith('..') && !isAbsolute(relAB)) return true;
  const relBA = relative(nb, na);
  return Boolean(relBA && !relBA.startsWith('..') && !isAbsolute(relBA));
}

async function assertSafePath(rootDir: string, relativeParts: readonly string[], expectFile = false) {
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
      const isLast = i === relativeParts.length - 1;
      if (!isLast && !stat.isDirectory()) {
        throw new Error(`Expected directory at: ${current}`);
      }
      if (isLast && expectFile && !stat.isFile()) {
        throw new Error(`Expected regular file at: ${current}`);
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

function collectUsedImageIds(scene: BuiltScene): string[] {
  const usedVariantIds = new Set<string>();
  for (const el of scene.hierarchy.elements) {
    if ('variantId' in el) usedVariantIds.add(el.variantId);
  }
  for (const vid of Object.values(scene.layouts.portrait?.pictures ?? {})) {
    usedVariantIds.add(vid);
  }
  for (const look of scene.looks ?? []) {
    for (const vid of Object.values(look.pictures ?? {})) usedVariantIds.add(vid);
    for (const vid of Object.values(look.portraitPictures ?? {})) usedVariantIds.add(vid);
    for (const sym of look.symbols ?? []) {
      if (sym.variantId !== undefined) usedVariantIds.add(sym.variantId);
      if (sym.shadowVariantId !== undefined) usedVariantIds.add(sym.shadowVariantId);
    }
  }
  for (const sym of scene.symbols ?? []) {
    usedVariantIds.add(sym.variantId);
    if (sym.shadow) usedVariantIds.add(sym.shadow.variantId);
  }
  for (const fit of scene.animation?.fitted ?? []) {
    usedVariantIds.add(fit.variant);
    if (fit.kept !== undefined) usedVariantIds.add(fit.kept);
  }

  const variantsById = new Map(scene.variants.map(v => [v.id, v]));
  const imageIds = new Set<string>();
  for (const vid of usedVariantIds) {
    imageIds.add(vid);
    const v = variantsById.get(vid);
    if (v) {
      if (v.maskId !== undefined) imageIds.add(v.maskId);
      if (v.effects) {
        imageIds.add(v.effects.shadow);
        imageIds.add(v.effects.glow);
      }
    }
  }
  if (scene.grid.maskId !== undefined) imageIds.add(scene.grid.maskId);
  for (const pic of scene.animation?.pictures ?? []) imageIds.add(pic);

  return [...imageIds].sort();
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceSceneRevisionInRawGameJson(
  rawText: string,
  sceneKey: string,
  oldRevision: string | undefined,
  newRevision: string,
): string | undefined {
  if (oldRevision === undefined) return undefined;
  const keyPattern = new RegExp(
    `("${escapeRegExp(sceneKey)}"\\s*:\\s*\\{[^{}]*?"revision"\\s*:\\s*)"${escapeRegExp(oldRevision)}"`,
  );
  const match = keyPattern.exec(rawText);
  if (!match) return undefined;
  return rawText.slice(0, match.index) + match[1]! + JSON.stringify(newRevision) + rawText.slice(match.index + match[0].length);
}

/**
 * Export a built Scenaria scene and its referenced artwork into a Mechanaria game folder.
 * Validates all source artwork, paths, symlinks, hardlinks, and collisions before modifying anything.
 */
export async function exportScene(options: ExportSceneOptions): Promise<ExportSceneResult> {
  const { db, artworkRoot, scope, gameDir, removeStale = false } = options;

  // Check overlapping directories before any read/write
  const realGameDir = await fs.realpath(resolve(gameDir));
  const realArtworkRoot = await fs.realpath(resolve(artworkRoot));
  if (pathsOverlap(realGameDir, realArtworkRoot)) {
    throw new Error('Game directory overlaps the artwork directory');
  }
  if (options.dbPath !== undefined) {
    const realDbPath = await fs.realpath(resolve(options.dbPath));
    if (pathsOverlap(realGameDir, realDbPath)) {
      throw new Error('Game directory overlaps the database path');
    }
  }

  // 1. Read and validate scene, lineage, and project artwork files from database (read-only)
  const { scene, imageIds, artworkFilesMap, lineageById } = db.read(tx => {
    const opened = openScene(tx, scope);
    if (opened.scene.state !== 'built') {
      throw new Error(`Scene ${opened.scene.sceneId} is not built`);
    }
    const parsed = BuiltScene.parse(opened.scene);
    const ids = collectUsedImageIds(parsed);

    const filesMap = new Map<string, { format: string; sha256: string }>();
    for (const row of tx.all('SELECT id, format, sha256 FROM artwork_files WHERE project = ?', scope.projectId)) {
      filesMap.set(String(row.id), { format: String(row.format), sha256: String(row.sha256) });
    }

    const records: Artwork[] = [];
    for (const row of tx.all('SELECT record FROM artwork_variants WHERE project = ?', scope.projectId)) {
      records.push(Artwork.parse(JSON.parse(String(row.record))));
    }

    const byFileId = new Map<string, Artwork[]>();
    const addFileLink = (fid: string | undefined, rec: Artwork) => {
      if (!fid) return;
      const list = byFileId.get(fid) ?? [];
      list.push(rec);
      byFileId.set(fid, list);
    };
    const bySplitId = new Map<string, Artwork[]>();

    for (const rec of records) {
      addFileLink(rec.variant.id, rec);
      addFileLink(rec.variant.maskId, rec);
      addFileLink(rec.variant.effects?.shadow, rec);
      addFileLink(rec.variant.effects?.glow, rec);
      for (const deriv of rec.derivatives) addFileLink(deriv, rec);
      const splitId = rec.settings.split;
      if (typeof splitId === 'string') {
        const list = bySplitId.get(splitId) ?? [];
        list.push(rec);
        bySplitId.set(splitId, list);
      }
    }

    const lineageMap = new Map<string, { models: string[]; workflows: string[] }>();
    for (const id of ids) {
      const queue = [id];
      const visitedIds = new Set<string>();
      const visitedRecords = new Set<Artwork>();
      const models = new Set<string>();
      const workflows = new Set<string>();

      while (queue.length > 0) {
        const currentId = queue.shift()!;
        if (visitedIds.has(currentId)) continue;
        visitedIds.add(currentId);
        for (const rec of byFileId.get(currentId) ?? []) {
          if (visitedRecords.has(rec)) continue;
          visitedRecords.add(rec);
          models.add(rec.model);
          workflows.add(`${rec.workflow.id}/${rec.workflow.version}`);
          queue.push(rec.variant.id, rec.variant.sourceId);
          if (rec.variant.maskId) queue.push(rec.variant.maskId);
          for (const ref of rec.references) queue.push(ref);
          const splitId = rec.settings.split;
          if (typeof splitId === 'string') {
            for (const sibling of bySplitId.get(splitId) ?? []) {
              if (!visitedRecords.has(sibling)) {
                queue.push(sibling.variant.id);
              }
            }
          }
        }
      }

      lineageMap.set(id, {
        models: [...models].sort(),
        workflows: [...workflows].sort(),
      });
    }

    return { scene: parsed, imageIds: ids, artworkFilesMap: filesMap, lineageById: lineageMap };
  });

  // 2. Read and verify every required image from artworkStore before touching gameDir
  const store = artworkStore(db, artworkRoot);
  const loadedImages = new Map<string, { format: 'png' | 'jpeg' | 'webp'; bytes: Buffer; manifestFile: string }>();
  for (const id of imageIds) {
    const file = await store.read(scope.projectId, id);
    const manifestFile = `images/${id}.${file.format}`;
    validateRelativeManifestPath(manifestFile);
    loadedImages.set(id, { format: file.format, bytes: file.bytes, manifestFile });
  }

  // 3. Validate target paths, regular files, symlinks, existing manifest.json, and game.json
  const assetsDir = await assertSafePath(gameDir, ['assets']);
  await assertSafePath(gameDir, ['assets', 'images']);
  const sceneJsonPath = await assertSafePath(gameDir, ['scene', 'scene.json'], true);
  const manifestPath = await assertSafePath(gameDir, ['assets', 'manifest.json'], true);
  const gameJsonPath = await assertSafePath(gameDir, ['game.json'], true);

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
    await assertSafePath(gameDir, ['assets', ...file.split('/')], true);
  }
  for (const entry of Object.values(existingManifest.sounds)) {
    const file = entry.levels[0]!.file;
    validateRelativeManifestPath(file);
    await assertSafePath(gameDir, ['assets', ...file.split('/')], true);
  }

  for (const [id, img] of loadedImages) {
    const targetParts = img.manifestFile.split('/');
    const targetPath = await assertSafePath(gameDir, ['assets', ...targetParts], true);
    const prior = existingManifest.images[id];
    if (prior) {
      const priorFile = prior.levels[0]!.file;
      if (priorFile !== img.manifestFile) {
        throw new Error(
          `Name collision for image "${id}": manifest already maps it to "${priorFile}" instead of "${img.manifestFile}"`,
        );
      }
    }
    try {
      const existingBytes = await fs.readFile(targetPath);
      if (!existingBytes.equals(img.bytes)) {
        throw new Error(
          `Name collision for image "${id}": file "${img.manifestFile}" already exists with different contents`,
        );
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
  }

  // Read game.json if present and resolve existing scene key
  let rawGameJson: string | undefined;
  let existingGameJson: Record<string, unknown> | undefined;
  let targetGameSceneKey: string | undefined;
  try {
    rawGameJson = await fs.readFile(gameJsonPath, 'utf8');
    const parsedGame: unknown = JSON.parse(rawGameJson);
    if (!isPlainRecord(parsedGame) || !isPlainRecord(parsedGame.scenes)) {
      throw new Error('game.json must be a JSON object with a scenes object');
    }
    existingGameJson = parsedGame;
    const scenesObj = parsedGame.scenes;
    const sceneKeys = Object.keys(scenesObj);
    if (options.sceneName !== undefined) {
      if (Object.hasOwn(scenesObj, options.sceneName)) {
        targetGameSceneKey = options.sceneName;
      }
    } else if (Object.hasOwn(scenesObj, scene.sceneId)) {
      targetGameSceneKey = scene.sceneId;
    } else if (sceneKeys.length === 1) {
      targetGameSceneKey = sceneKeys[0]!;
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  // 4. Compute manifest updates and prove ownership of stale entries before deletion
  const usedIdSet = new Set(imageIds);
  const staleImages = Object.keys(existingManifest.images)
    .filter(id => !usedIdSet.has(id))
    .sort();

  const nextImagesMap = new Map<string, { levels: { file: string }[] }>();
  const removedStaleImages: string[] = [];

  for (const [id, entry] of Object.entries(existingManifest.images)) {
    if (usedIdSet.has(id)) continue;
    const file = entry.levels[0]!.file;
    const ownedRecord = artworkFilesMap.get(id);
    let provenOwned = false;
    if (removeStale && ownedRecord && file === `images/${id}.${ownedRecord.format}`) {
      const candidatePath = join(assetsDir, ...file.split('/'));
      try {
        const stat = await fs.lstat(candidatePath);
        if (stat.isFile() && !stat.isSymbolicLink()) {
          const diskBytes = await fs.readFile(candidatePath);
          if (sha256(diskBytes) === ownedRecord.sha256) {
            provenOwned = true;
          }
        }
      } catch {
        provenOwned = false;
      }
    }
    if (provenOwned) {
      removedStaleImages.push(id);
    } else {
      nextImagesMap.set(id, entry);
    }
  }
  for (const [id, img] of loadedImages) {
    nextImagesMap.set(id, { levels: [{ file: img.manifestFile }] });
  }

  // Case-insensitive collision check across all kept manifest paths
  const seenLowerPaths = new Map<string, string>();
  const checkCasePath = (file: string) => {
    const lower = file.toLowerCase();
    const prev = seenLowerPaths.get(lower);
    if (prev !== undefined && prev !== file) {
      throw new Error(`Case-insensitive path collision between "${prev}" and "${file}"`);
    }
    seenLowerPaths.set(lower, file);
  };
  for (const entry of nextImagesMap.values()) checkCasePath(entry.levels[0]!.file);
  for (const entry of Object.values(existingManifest.sounds)) checkCasePath(entry.levels[0]!.file);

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

  const keptFilesLower = new Set<string>([
    ...Object.values(nextManifest.images).map(e => e.levels[0]!.file.toLowerCase()),
    ...Object.values(nextManifest.sounds).map(e => e.levels[0]!.file.toLowerCase()),
  ]);
  const filesToUnlink: string[] = [];
  for (const id of removedStaleImages) {
    const file = existingManifest.images[id]!.levels[0]!.file;
    if (!keptFilesLower.has(file.toLowerCase())) {
      filesToUnlink.push(join(assetsDir, ...file.split('/')));
    }
  }

  // Prepare updated game.json content if updating
  let nextGameJsonText: string | undefined;
  if (existingGameJson && rawGameJson !== undefined && targetGameSceneKey !== undefined) {
    const scenesObj = existingGameJson.scenes;
    if (!isPlainRecord(scenesObj)) {
      throw new Error('game.json must contain a scenes object');
    }
    const existingEntry = scenesObj[targetGameSceneKey];
    const oldRevision = isPlainRecord(existingEntry) && typeof existingEntry.revision === 'string'
      ? existingEntry.revision
      : undefined;
    const targeted = replaceSceneRevisionInRawGameJson(rawGameJson, targetGameSceneKey, oldRevision, scene.revisionId);
    if (targeted !== undefined) {
      nextGameJsonText = targeted;
    } else {
      const updatedEntry = isPlainRecord(existingEntry)
        ? { ...existingEntry, revision: scene.revisionId }
        : { revision: scene.revisionId };
      nextGameJsonText = JSON.stringify({
        ...existingGameJson,
        scenes: { ...scenesObj, [targetGameSceneKey]: updatedEntry },
      }, null, 2) + '\n';
    }
  }

  // 5. Stage all temp files first, then atomically rename into place (preserving hardlinked originals)
  await fs.mkdir(join(gameDir, 'scene'), { recursive: true });
  await fs.mkdir(join(assetsDir, 'images'), { recursive: true });

  const staged: { tmp: string; target: string }[] = [];
  const stageFile = async (target: string, content: Buffer | string) => {
    const tmp = join(dirname(target), `.export-tmp-${randomUUID()}`);
    await fs.writeFile(tmp, content);
    staged.push({ tmp, target });
  };

  try {
    const writtenImages: string[] = [];
    for (const id of imageIds) {
      const img = loadedImages.get(id)!;
      const targetPath = join(assetsDir, ...img.manifestFile.split('/'));
      await stageFile(targetPath, img.bytes);
      writtenImages.push(img.manifestFile);
    }

    await stageFile(manifestPath, Buffer.from(JSON.stringify(nextManifest, null, 2) + '\n', 'utf8'));
    await stageFile(sceneJsonPath, Buffer.from(JSON.stringify(scene, null, 2) + '\n', 'utf8'));
    if (nextGameJsonText !== undefined) {
      await stageFile(gameJsonPath, Buffer.from(nextGameJsonText, 'utf8'));
    }

    for (const { tmp, target } of staged) {
      await fs.rename(tmp, target);
    }
    staged.length = 0;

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
      const info = lineageById.get(id) ?? { models: [], workflows: [] };
      const models = info.models.length > 0 ? info.models : ['unknown'];
      const workflows = info.workflows.length > 0 ? info.workflows : ['unknown'];
      const licenseInfos = models.map(m => lookupModelLicense(m));
      const nonLocal = licenseInfos.filter(l => l.model !== 'none' && l.model !== 'mask-composite');

      let commercialUse: CommercialUse;
      if (nonLocal.length === 0) {
        commercialUse = 'not checked';
      } else if (nonLocal.some(l => l.commercialUse === 'no')) {
        commercialUse = 'no';
      } else if (nonLocal.some(l => l.commercialUse === 'not checked')) {
        commercialUse = 'not checked';
      } else {
        commercialUse = 'yes';
      }

      const licenses = [...new Set(licenseInfos.map(l => l.license))];
      const notes = [...new Set(licenseInfos.flatMap(l => l.note ? [l.note] : []))];
      return {
        id,
        file: loadedImages.get(id)!.manifestFile,
        models,
        workflows,
        licenses,
        commercialUse,
        notes,
      };
    });

    return {
      sceneId: scene.sceneId,
      sceneName: targetGameSceneKey ?? options.sceneName ?? scene.sceneId,
      revisionId: scene.revisionId,
      gameJsonUpdated: nextGameJsonText !== undefined,
      writtenImages,
      staleImages,
      removedStaleImages: removedStaleImages.sort(),
      provenance,
    };
  } finally {
    for (const { tmp } of staged) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
    }
  }
}
