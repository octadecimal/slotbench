import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BuiltScene } from "@slotbench/scene";
import { check, mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import {
  loadSceneMotion,
  motionFileName,
} from "mechanaria-engine-frontend/motion";
import { readScene } from "mechanaria-engine-frontend/scene";
import { readMathPackage } from "mechanaria-round-picker-backend";
import sharp from "sharp";
import { z } from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const identitySchema = z.strictObject({
  archive: z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/),
  mathHash: digest,
  sha256: digest,
});

const gameFile = "game.json";
const sceneFile = "scene/scene.json";
const manifestFile = "assets/manifest.json";
const identityFile = "math/identity.json";
const factsFile = "math/facts.json";
const roundsFolder = "math/rounds";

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
  const sceneBytes = await read(sceneFile, true);
  const built =
    sceneBytes &&
    checked(sceneFile, () =>
      mustPass("The scene", check(BuiltScene, parse(sceneBytes))),
    );
  let scene = built && checked(sceneFile, () => readScene(built));
  if (built?.animation && scene) {
    const motionFile = motionFileName(built.animation.motion);
    let motionBytes: Buffer | undefined;
    let motionReadProblem: string | undefined;
    try {
      const path = await inside(root, motionFile);
      if (!(await stat(path)).isFile()) {
        motionReadProblem = "This must be a file.";
      } else {
        motionBytes = await readFile(path);
        files.set(motionFile, motionBytes);
      }
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        motionReadProblem = "The scene's animation file is missing.";
      } else {
        const message = reason(error);
        if (
          message.includes("outside the game folder") ||
          message.includes("link to another path")
        ) {
          problem(motionFile, message);
        } else {
          motionReadProblem = message;
        }
      }
    }
    if (motionBytes) {
      let parsedMotion: unknown;
      try {
        parsedMotion = parse(motionBytes);
      } catch (error) {
        motionReadProblem = reason(error);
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
  const manifest =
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
    const names = new Set(
      [
        ...Object.values(manifest.images),
        ...Object.values(manifest.sounds),
      ].flatMap(({ levels }) => levels.map(({ file }) => `assets/${file}`)),
    );
    for (const name of names) await read(name, true);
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
          for (const id of [effects.shadow, effects.glow]) {
            if (!dimensions.has(id)) dimensions.set(id, undefined);
          }
        }
      }
      for (const id of built.animation?.pictures ?? []) {
        if (!dimensions.has(id)) dimensions.set(id, undefined);
      }
      if (built.grid.maskId && !dimensions.has(built.grid.maskId)) {
        dimensions.set(built.grid.maskId, built.layouts.landscape.size);
      }
    }
    for (const [id] of dimensions) {
      if (!Object.hasOwn(manifest.images, id))
        problem(manifestFile, `No file for picture "${id}" from ${sceneFile}.`);
    }
    for (const [id, { levels }] of Object.entries(manifest.images)) {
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
    if (math && facts && !isDeepStrictEqual(math.facts, facts)) {
      problem(factsFile, "The facts do not match the math package.");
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
    rounds.set(file.slice(0, -5), round);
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
