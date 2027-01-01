import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BuiltScene } from "@slotbench/scene";
import { check, mustPass } from "mechanaria-engine-core/contract";
import {
  checkGame,
  checkPage,
  type Page,
} from "mechanaria-engine-core/document";
import { quietFallProblems } from "mechanaria-engine-core/game-check";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import {
  loadSceneMotion,
  motionFileName,
  readMotionPictures,
} from "mechanaria-engine-frontend/motion";
import type { SceneWarning } from "mechanaria-engine-frontend/scene";
import { readScene } from "mechanaria-engine-frontend/scene";
import { readMathPackage } from "mechanaria-round-picker-backend";
import { winHighlight } from "mechanaria-win-highlight-frontend";
import { winPresentation } from "mechanaria-win-presentation-frontend";
import sharp from "sharp";
import { z } from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const identitySchema = z.strictObject({
  archive: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/),
  mathHash: digest,
  sha256: digest,
});

const gameFile = "game.json";
const pageFile = "page.json";
const sceneFile = "scene/scene.json";
const manifestFile = "assets/manifest.json";
const identityFile = "math/identity.json";
const factsFile = "math/facts.json";
const roundsFolder = "math/rounds";

/** Maximum size of a scene motion JSON file read by `readGameFolder` (2 MiB). */
export const MAX_MOTION_BYTES = 2 * 1024 * 1024;

/**
 * What `quietFallProblems` must know to find a highlight, also inside a group. A new
 * group that wraps the highlight belongs here too.
 */
const highlights = {
  libraries: [winHighlight, winPresentation],
  systems: [],
  engineFields: {},
};

const parse = (bytes: Buffer): unknown => JSON.parse(bytes.toString("utf8"));
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function inside(root: string, name: string) {
  const expected = join(root, name);
  const path = await realpath(expected);
  const fromRoot = relative(root, path);
  if (
    isAbsolute(fromRoot) ||
    fromRoot === ".." ||
    fromRoot.startsWith(".." + sep)
  ) {
    throw new Error("This path leads outside the game folder.");
  }
  if (path !== expected)
    throw new Error("A game file cannot be a link to another path.");
  return path;
}

function fingerprint(parts: readonly Buffer[]) {
  const hash = createHash("sha256");
  const length = Buffer.alloc(8);
  for (const bytes of parts) {
    length.writeBigUInt64BE(BigInt(bytes.length));
    hash.update(length).update(bytes);
  }
  return hash.digest("hex");
}

export {
  backendRegistryFor,
  prepareStandaloneData,
  validateBackendGame,
  type OpenedGameFolder,
  type ValidatedBackendGame,
} from "./standalone.ts";

/** Checks a game before anything serves it, and takes a snapshot of its public files. */
export async function readGameFolder(folder: string) {
  const root = await realpath(folder);
  if (!(await stat(root)).isDirectory()) {
    throw new Error(`${folder}: This must be a game folder.`);
  }
  const faults: string[] = [];
  const files = new Map<string, Buffer>();
  const problem = (name: string, message: string) =>
    faults.push(`${name}: ${message}`);
  const read = async (name: string, publicFile = false) => {
    try {
      const path = await inside(root, name);
      if (!(await stat(path)).isFile()) throw new Error("This must be a file.");
      const bytes = await readFile(path);
      if (publicFile) files.set(name, bytes);
      return bytes;
    } catch (error) {
      problem(name, reason(error));
    }
  };
  const readOptional = async (
    name: string,
    options?: { readonly maxBytes?: number; readonly publicFile?: boolean },
  ): Promise<{ readonly bytes?: Buffer; readonly problem?: string }> => {
    try {
      const path = await inside(root, name);
      const info = await stat(path);
      if (!info.isFile()) return { problem: "This must be a file." };
      if (options?.maxBytes !== undefined && info.size > options.maxBytes) {
        return {
          problem: `The scene's animation file is ${info.size} bytes, over the ${options.maxBytes}-byte limit.`,
        };
      }
      const bytes = await readFile(path);
      if (options?.publicFile) files.set(name, bytes);
      return { bytes };
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return {};
      }
      return { problem: reason(error) };
    }
  };
  const checked = <T>(name: string, readValue: () => T) => {
    try {
      return readValue();
    } catch (error) {
      problem(name, reason(error));
    }
  };

  const gameBytes = await read(gameFile, true);
  const game =
    gameBytes &&
    checked(gameFile, () => mustPass("The game", checkGame(parse(gameBytes))));
  const pageRead = await readOptional(pageFile, { publicFile: true });
  if (pageRead.problem) problem(pageFile, pageRead.problem);
  const pageBytes = pageRead.bytes;
  const page: Page | undefined =
    pageBytes &&
    checked(pageFile, () => mustPass("The page", checkPage(parse(pageBytes))));
  const sceneBytes = await read(sceneFile, true);
  const built =
    sceneBytes &&
    checked(sceneFile, () =>
      mustPass("The scene", check(BuiltScene, parse(sceneBytes))),
    );
  const baseScene = built && checked(sceneFile, () => readScene(built));
  let scene = baseScene;
  let motionFile: string | undefined;
  let motionPictures: readonly string[] = [];
  if (built?.animation && scene) {
    motionFile = motionFileName(built.animation.motion);
    const motionRead = await readOptional(motionFile, {
      maxBytes: MAX_MOTION_BYTES,
    });
    const motionBytes = motionRead.bytes;
    let motionReadProblem = motionRead.problem;
    if (motionBytes) {
      let parsedMotion: unknown;
      try {
        parsedMotion = parse(motionBytes);
      } catch (error) {
        motionReadProblem = reason(error);
      }
      if (motionReadProblem === undefined) {
        motionPictures = readMotionPictures(built, parsedMotion);
      }
      scene =
        motionReadProblem !== undefined
          ? await loadSceneMotion(
              scene,
              undefined,
              motionFile,
              motionReadProblem,
            )
          : await loadSceneMotion(scene, parsedMotion, motionFile);
      if (scene.motion) files.set(motionFile, motionBytes);
    } else {
      scene = await loadSceneMotion(
        scene,
        undefined,
        motionFile,
        motionReadProblem,
      );
    }
  }
  if (game && scene) {
    const sceneNames = Object.keys(game.scenes);
    const declared = sceneNames.includes(scene.id)
      ? game.scenes[scene.id]
      : undefined;
    if (!declared || sceneNames.length !== 1) {
      problem(
        sceneFile,
        `Scene "${scene.id}" must match the scene named in ${gameFile}: ${sceneNames.join(", ")}.`,
      );
    } else if (declared.revision !== scene.revision) {
      problem(
        sceneFile,
        `The game is made for revision ${declared.revision}, and this is ${scene.revision}.`,
      );
    }
  }

  const manifestBytes = await read(manifestFile, true);
  let manifest =
    manifestBytes &&
    checked(manifestFile, () =>
      mustPass(
        "The asset manifest",
        check(assetManifestSchema, parse(manifestBytes)),
      ),
    );
  if (manifest) {
    for (const id of Object.keys(game?.sounds ?? {})) {
      if (!Object.hasOwn(manifest.sounds, id)) {
        problem(manifestFile, `No file for sound "${id}" from ${gameFile}.`);
      }
    }
    const dimensions = new Map<
      string,
      { width: number; height: number } | undefined
    >();
    if (built) {
      for (const { id, crop, maskId, effects } of built.variants) {
        dimensions.set(id, crop.output);
        if (maskId && !dimensions.has(maskId))
          dimensions.set(maskId, crop.output);
        if (effects) {
          for (const effectId of [effects.shadow, effects.glow]) {
            if (!dimensions.has(effectId)) dimensions.set(effectId, undefined);
          }
        }
      }
      if (built.grid.maskId && !dimensions.has(built.grid.maskId)) {
        dimensions.set(built.grid.maskId, built.layouts.landscape.size);
      }
    }
    const animationOnlyIds = new Set<string>(
      [
        ...(built?.animation?.pictures ?? []),
        ...motionPictures,
        ...(scene?.motion?.pictures ?? []),
      ].filter((id) => !dimensions.has(id)),
    );
    const requiredNames = new Set(
      [
        ...Object.entries(manifest.images)
          .filter(([id]) => !animationOnlyIds.has(id))
          .map(([, entry]) => entry),
        ...Object.values(manifest.sounds),
      ].flatMap(({ levels }) => levels.map(({ file }) => `assets/${file}`)),
    );
    for (const name of requiredNames) await read(name, true);
    for (const [id] of dimensions) {
      if (!Object.hasOwn(manifest.images, id))
        problem(manifestFile, `No file for picture "${id}" from ${sceneFile}.`);
    }
    for (const [id, { levels }] of Object.entries(manifest.images)) {
      if (animationOnlyIds.has(id)) continue;
      for (const { file } of levels) {
        const name = `assets/${file}`;
        const bytes = files.get(name);
        if (!bytes) continue;
        try {
          const { width, height } = await sharp(bytes).metadata();
          const size = dimensions.get(id);
          if (size && (size.width !== width || size.height !== height)) {
            problem(
              name,
              `Picture "${id}" is ${width} × ${height} pixels, expected ${size.width} × ${size.height}.`,
            );
          }
        } catch (error) {
          problem(name, reason(error));
        }
      }
    }
    if (animationOnlyIds.size > 0 && scene) {
      if (scene.motion) {
        const animWarnings: SceneWarning[] = [];
        const animFiles = new Map<string, Buffer>();
        for (const id of animationOnlyIds) {
          const entry = Object.hasOwn(manifest.images, id)
            ? manifest.images[id]
            : undefined;
          if (!entry) {
            animWarnings.push({
              kind: "animation",
              file: manifestFile,
              message: `${manifestFile}: No file for animation picture "${id}".`,
            });
            continue;
          }
          for (const { file } of entry.levels) {
            const name = `assets/${file}`;
            if (requiredNames.has(name) || animFiles.has(name)) continue;
            try {
              const path = await inside(root, name);
              if (!(await stat(path)).isFile()) {
                throw new Error("This must be a file.");
              }
              const bytes = await readFile(path);
              await sharp(bytes).raw().toBuffer();
              animFiles.set(name, bytes);
            } catch (error) {
              animWarnings.push({
                kind: "animation",
                file: name,
                message: `${name}: ${reason(error)}`,
              });
            }
          }
        }
        if (animWarnings.length > 0 && baseScene) {
          // Omit all animations for this scene when any animation-only picture is unusable.
          if (motionFile) files.delete(motionFile);
          scene = {
            ...baseScene,
            warnings: [...(scene.warnings ?? []), ...animWarnings],
          };
        } else if (animWarnings.length === 0) {
          for (const [name, bytes] of animFiles) files.set(name, bytes);
        }
      }
      if (!scene.motion) {
        const trimmedImages = Object.fromEntries(
          Object.entries(manifest.images).filter(
            ([id]) => !animationOnlyIds.has(id),
          ),
        );
        manifest = { ...manifest, images: trimmedImages };
        files.set(manifestFile, Buffer.from(JSON.stringify(manifest)));
      }
    }
  }

  const identityBytes = await read(identityFile);
  const identity =
    identityBytes &&
    checked(identityFile, () =>
      mustPass(
        "The math identity",
        check(identitySchema, parse(identityBytes)),
      ),
    );
  const factsBytes = await read(factsFile, true);
  const facts =
    factsBytes &&
    checked(factsFile, () =>
      mustPass("The math facts", checkMathFacts(parse(factsBytes))),
    );
  let math;
  if (identity) {
    if (game && identity.mathHash !== game.math.identity) {
      problem(identityFile, `The math identity does not match ${gameFile}.`);
    }
    const name = `math/${identity.archive}`;
    const archive = await read(name);
    if (archive) {
      math = checked(name, () => readMathPackage(archive, identity.mathHash));
      if (
        createHash("sha256").update(archive).digest("hex") !== identity.sha256
      ) {
        problem(name, `The checksum does not match ${identityFile}.`);
      }
    }
    if (math && facts) {
      if (
        facts.grid.reels !== math.facts.grid.reels ||
        facts.grid.rows !== math.facts.grid.rows
      ) {
        problem(
          factsFile,
          `The math facts have ${facts.grid.reels} by ${facts.grid.rows}, and the math package has ${math.facts.grid.reels} by ${math.facts.grid.rows}.`,
        );
      } else if (!isDeepStrictEqual(math.facts, facts)) {
        problem(factsFile, "The facts do not match the math package.");
      }
    }
  }

  const targetFacts = math?.facts ?? facts;
  const targetGrid = targetFacts?.grid;
  if (scene && (scene.document.layouts.portrait?.rowScale ?? 1) !== 1) {
    for (const id of targetFacts?.symbols ?? []) {
      if (!scene.symbols.has(id)) {
        problem(
          sceneFile,
          `Mechanaria cannot draw layouts.portrait.rowScale because symbol "${id}" has no picture.`,
        );
      }
    }
  }
  if (scene && targetGrid) {
    const checkSceneLayout = (
      layoutName: string,
      grid: { readonly columns: number; readonly rows: number },
    ) => {
      if (grid.columns !== targetGrid.reels || grid.rows !== targetGrid.rows) {
        problem(
          sceneFile,
          `The scene's ${layoutName} layout has ${grid.columns} by ${grid.rows}, and the math has ${targetGrid.reels} by ${targetGrid.rows}.`,
        );
      }
    };
    checkSceneLayout("landscape", scene.grid);
    if (scene.portrait) checkSceneLayout("portrait", scene.portrait.grid);
    if (scene.looks) {
      for (const [lookId, look] of scene.looks) {
        checkSceneLayout(`look "${lookId}" landscape`, look.landscape.grid);
        if (look.portrait) {
          checkSceneLayout(`look "${lookId}" portrait`, look.portrait.grid);
        }
      }
    }
  }

  const rounds = new Map<string, RecordedRound>();
  let roundFiles: string[] = [];
  try {
    roundFiles = await readdir(await inside(root, roundsFolder));
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    )) {
      problem(roundsFolder, reason(error));
    }
  }
  for (const file of roundFiles.sort()) {
    if (!file.endsWith(".json")) continue;
    const name = `${roundsFolder}/${file}`;
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.json$/.test(file)) {
      problem(name, "Use a portable file name for the round.");
      continue;
    }
    const bytes = await read(name);
    if (!bytes) continue;
    const round = checked(name, () =>
      mustPass("The recorded round", checkRecordedRound(parse(bytes))),
    );
    if (!round) continue;
    if (identity && round.snapshotId !== identity.mathHash) {
      problem(name, "The recorded round belongs to other math.");
    }
    if (targetGrid) {
      const roundGrid =
        round.dimensions ??
        (() => {
          const revealed = round.events.find(
            (e) => e.payload.kind === "grid-revealed",
          );
          if (
            revealed?.payload.kind === "grid-revealed" &&
            revealed.payload.columns.length > 0
          ) {
            return {
              reels: revealed.payload.columns.length,
              rows: revealed.payload.columns[0]?.length ?? 0,
            };
          }
          return undefined;
        })();
      if (
        roundGrid &&
        (roundGrid.reels !== targetGrid.reels ||
          roundGrid.rows !== targetGrid.rows)
      ) {
        problem(
          name,
          `The recorded round has ${roundGrid.reels} by ${roundGrid.rows}, and the math has ${targetGrid.reels} by ${targetGrid.rows}.`,
        );
      }
    }
    rounds.set(file.slice(0, -5), round);
  }
  if (page?.recordedRounds) {
    for (const [index, entry] of page.recordedRounds.entries()) {
      if (!rounds.has(entry.round)) {
        problem(
          pageFile,
          `recordedRounds/${index}/round: Unknown recorded round "${entry.round}".`,
        );
      }
    }
  }

  if (game) {
    // The math's rounds are what the game plays. The samples beside them are optional.
    const played = math?.rounds ?? [];
    for (const { at, message } of quietFallProblems(game, highlights, played)) {
      problem(gameFile, `${at}: ${message}`);
    }
  }

  if (
    faults.length ||
    !game ||
    !scene ||
    !sceneBytes ||
    !manifest ||
    !math ||
    !facts ||
    !identityBytes
  ) {
    throw new Error(
      ["The game folder cannot be opened.", ...faults].join("\n"),
    );
  }
  return {
    game,
    ...(page !== undefined && { page }),
    scene,
    manifest,
    math,
    facts,
    rounds,
    files,
    warnings: scene.warnings ?? [],
    fingerprint: fingerprint([gameBytes, sceneBytes, identityBytes]),
  };
}
