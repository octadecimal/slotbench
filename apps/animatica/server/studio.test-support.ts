import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { request, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  motionChecksum,
  problems as motionProblems,
  readMotion,
} from "@slotbench/motion";
import sharp from "sharp";
import { createServer, type ViteDevServer } from "vite";
import { expect, onTestFinished } from "vitest";
import { z } from "zod";
import { sceneFolderPlugin } from "./index.ts";
import type { PictureMakerServiceOptions } from "./picture-maker.ts";
import { openSceneFolder } from "./scene-folder.ts";

export const pocketLinesDir = fileURLToPath(
  new URL("../../../libs/mechanaria/games/pocket-lines", import.meta.url),
);

export async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "animatica-studio-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** Creates an isolated temporary repository with a full copy of Pocket Lines. */
export async function makePocketLinesRepo(options?: {
  readonly lineEnding?: "\n" | "\r\n";
  /** Strips scene animation, motion files, and animation-only pictures for tests of first-time animation creation. */
  readonly withoutAnimation?: boolean;
}) {
  const repository = await temporaryFolder();
  const gameFolder = join(repository, "games", "pocket-lines");
  await mkdir(gameFolder, { recursive: true });
  for (const entry of ["game.json", "scene", "assets", "math"]) {
    await cp(join(pocketLinesDir, entry), join(gameFolder, entry), {
      recursive: true,
    });
  }

  if (options?.withoutAnimation) {
    const scenePath = join(gameFolder, "scene", "scene.json");
    const sceneDoc = z
      .looseObject({
        variants: z.array(
          z.looseObject({
            id: z.string(),
            maskId: z.string().optional(),
            effects: z
              .looseObject({ shadow: z.string(), glow: z.string() })
              .optional(),
          }),
        ),
        grid: z.looseObject({ maskId: z.string().optional() }),
        animation: z
          .looseObject({ pictures: z.array(z.string()).optional() })
          .optional(),
      })
      .parse(JSON.parse(await readFile(scenePath, "utf8")));
    const requiredIds = new Set<string>();
    for (const v of sceneDoc.variants) {
      requiredIds.add(v.id);
      if (v.maskId) requiredIds.add(v.maskId);
      if (v.effects) {
        requiredIds.add(v.effects.shadow);
        requiredIds.add(v.effects.glow);
      }
    }
    if (sceneDoc.grid.maskId) requiredIds.add(sceneDoc.grid.maskId);

    const animOnlyIds = new Set<string>(
      (sceneDoc.animation?.pictures ?? []).filter((id) => !requiredIds.has(id)),
    );
    const sceneFiles = await readdir(join(gameFolder, "scene"));
    for (const file of sceneFiles) {
      if (!/^motion-.*\.json$/.test(file)) continue;
      const motionPath = join(gameFolder, "scene", file);
      const motionDoc = readMotion(
        JSON.parse(await readFile(motionPath, "utf8")),
      );
      for (const rig of motionDoc.rigs) {
        for (const id of [
          rig.variant.id,
          rig.variant.effects?.shadow,
          rig.variant.effects?.glow,
          ...rig.parts.flatMap((part) => [
            part.pictureId,
            part.effects?.shadow,
            part.effects?.glow,
          ]),
        ]) {
          if (id && !requiredIds.has(id)) animOnlyIds.add(id);
        }
      }
      for (const clip of motionDoc.clips) {
        const id =
          clip.kind === "frames"
            ? clip.sheet
            : clip.kind === "effect" && clip.recipe.kind === "particles"
              ? clip.recipe.sprite.kind === "picture"
                ? clip.recipe.sprite.pictureId
                : clip.recipe.sprite.kind === "frames"
                  ? clip.recipe.sprite.sheet
                  : undefined
              : undefined;
        if (id && !requiredIds.has(id)) animOnlyIds.add(id);
      }
      await rm(motionPath);
    }

    const restScene = Object.fromEntries(
      Object.entries(sceneDoc).filter(([key]) => key !== "animation"),
    );
    await writeFile(scenePath, `${JSON.stringify(restScene, null, 2)}\n`);

    if (animOnlyIds.size > 0) {
      const manifestPath = join(gameFolder, "assets", "manifest.json");
      const manifest = z
        .looseObject({
          images: z.record(
            z.string(),
            z.looseObject({
              levels: z.array(z.looseObject({ file: z.string() })),
            }),
          ),
        })
        .parse(JSON.parse(await readFile(manifestPath, "utf8")));
      const keptFiles = new Set<string>();
      for (const [id, entry] of Object.entries(manifest.images)) {
        if (!animOnlyIds.has(id)) {
          for (const level of entry.levels) keptFiles.add(level.file);
        }
      }
      const removedFiles = new Set<string>();
      for (const id of animOnlyIds) {
        const entry = manifest.images[id];
        if (!entry) continue;
        for (const level of entry.levels) {
          if (!keptFiles.has(level.file)) removedFiles.add(level.file);
        }
      }
      const nextManifest = {
        ...manifest,
        images: Object.fromEntries(
          Object.entries(manifest.images).filter(
            ([id]) => !animOnlyIds.has(id),
          ),
        ),
      };
      await writeFile(
        manifestPath,
        `${JSON.stringify(nextManifest, null, 2)}\n`,
      );
      for (const rel of removedFiles) {
        await rm(join(gameFolder, "assets", rel), { force: true });
      }
    }
  }

  if (options?.lineEnding !== undefined) {
    const ending = options.lineEnding;
    for (const rel of [
      join("scene", "scene.json"),
      join("assets", "manifest.json"),
    ]) {
      const path = join(gameFolder, rel);
      const text = await readFile(path, "utf8");
      const converted = text.replace(/\r?\n/g, ending);
      await writeFile(path, converted, "utf8");
    }
  }

  if (options?.withoutAnimation) {
    const verified = await verifyFolderConsistency(repository, gameFolder);
    expect(verified.scene.animation).toBeUndefined();
    expect(verified.motion).toBeUndefined();
    const remainingMotion = (await readdir(join(gameFolder, "scene"))).filter(
      (file) => /^motion-.*\.json$/.test(file),
    );
    expect(remainingMotion).toEqual([]);
  }

  return {
    repository,
    gameFolder,
    copies: join(repository, "copies"),
  };
}

export async function makePng(
  width: number,
  height: number,
  color: {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    readonly alpha?: number;
  } = {
    r: 220,
    g: 80,
    b: 120,
    alpha: 1,
  },
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: {
        r: color.r,
        g: color.g,
        b: color.b,
        alpha: color.alpha ?? 1,
      },
    },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export interface StartedServer {
  readonly server: ViteDevServer;
  readonly port: number;
  readonly address: {
    readonly address: string;
    readonly family: string;
    readonly port: number;
  };
}

export async function startServer(
  options: {
    readonly repository: string;
    readonly gameFolder: string;
    readonly copies?: string | undefined;
    readonly pictureMakerOrigin?: string | undefined;
    readonly pictureMakerOptions?:
      Omit<PictureMakerServiceOptions, "store" | "origin"> | undefined;
  },
  host: string | boolean = "127.0.0.1",
  port = 0,
): Promise<StartedServer> {
  const server = await createServer({
    configFile: false,
    root: options.repository,
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    plugins: [
      sceneFolderPlugin({
        repository: options.repository,
        gameFolder: options.gameFolder,
        copies: options.copies,
        listensOn: { setting: "ANIMATICA_PORT", port },
        ...(options.pictureMakerOrigin !== undefined
          ? { pictureMakerOrigin: options.pictureMakerOrigin }
          : {}),
        ...(options.pictureMakerOptions !== undefined
          ? { pictureMakerOptions: options.pictureMakerOptions }
          : {}),
      }),
    ],
    server: {
      host,
      port,
      strictPort: true,
      watch: null,
    },
  });
  onTestFinished(() => server.close());
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") {
    throw new Error("Server did not bind to a TCP port.");
  }
  return { server, port: address.port, address };
}

export interface AskOptions {
  readonly method?: string;
  readonly path?: string;
  readonly headers?: Record<string, string | undefined>;
  readonly body?: string | Buffer;
}

export interface AskResponse {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  readonly rawBody: Buffer;
}

export function ask(
  port: number,
  options: AskOptions = {},
): Promise<AskResponse> {
  const method = options.method ?? "GET";
  const path = options.path ?? "/scene-store";
  const host = `127.0.0.1:${port.toString()}`;
  const defaults: Record<string, string> = {
    host,
    ...(method !== "GET"
      ? {
          origin: `http://${host}`,
          "content-type": "application/json",
        }
      : {}),
  };
  const headerMap = new Map<string, string>(Object.entries(defaults));
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    const lower = key.toLowerCase();
    if (value === undefined) {
      headerMap.delete(lower);
      headerMap.delete(key);
    } else {
      headerMap.delete(lower);
      headerMap.set(key, value);
    }
  }
  const headers = Object.fromEntries(headerMap);

  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const rawBody = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: rawBody.toString("utf8"),
            rawBody,
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

export function askRaw(
  port: number,
  ...chunks: readonly string[]
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let response = "";
    let index = 0;
    const sendNext = () => {
      while (index < chunks.length && !socket.destroyed && socket.writable) {
        const chunk = chunks[index];
        index += 1;
        if (chunk !== undefined && !socket.write(chunk)) {
          socket.once("drain", sendNext);
          return;
        }
      }
    };
    socket.on("connect", sendNext);
    socket.on("data", (data) => {
      response += data.toString("utf8");
    });
    socket.on("end", () => {
      resolve(response);
    });
    socket.on("close", () => {
      resolve(response);
    });
    socket.on("error", (err) => {
      if (response.length > 0) resolve(response);
      else reject(err);
    });
  });
}

/**
 * Verifies every invariant of a game folder after a save or simulated crash:
 * - Fresh open succeeds
 * - Motion checksum matches scene.animation.motion (zero checksum/missing-document problems)
 * - Every picture referenced by scene/motion is in manifest
 * - Every file in manifest exists on disk and decodes as a valid PNG with expected dimensions
 */
export async function verifyFolderConsistency(
  repository: string,
  gameFolder: string,
) {
  const store = await openSceneFolder(repository, gameFolder);
  const opened = await store.open();

  if (opened.scene.animation) {
    expect(opened.motion).toBeDefined();
    expect(opened.motionChecksum).toBe(opened.scene.animation.motion);
    if (opened.motion) {
      expect(await motionChecksum(opened.motion)).toBe(
        opened.scene.animation.motion,
      );
    }
    const issues = motionProblems(
      opened.scene,
      opened.motion && opened.motionChecksum
        ? { document: opened.motion, checksum: opened.motionChecksum }
        : undefined,
    );
    expect(
      issues.filter(
        (i) => i.code === "missing-document" || i.code === "wrong-checksum",
      ),
    ).toEqual([]);
  }

  const manifestCheckSchema = z.looseObject({
    images: z.record(
      z.string(),
      z.looseObject({
        levels: z.array(z.looseObject({ file: z.string() })),
      }),
    ),
  });
  const manifestRaw = manifestCheckSchema.parse(
    JSON.parse(
      await readFile(join(gameFolder, "assets", "manifest.json"), "utf8"),
    ),
  );

  const expectedDims = new Map<string, { width: number; height: number }>();
  for (const v of opened.scene.variants) {
    expectedDims.set(v.id, v.crop.output);
    expect(Object.hasOwn(manifestRaw.images, v.id)).toBe(true);
    if (v.maskId) {
      expectedDims.set(v.maskId, v.crop.output);
      expect(Object.hasOwn(manifestRaw.images, v.maskId)).toBe(true);
    }
    if (v.effects) {
      expect(Object.hasOwn(manifestRaw.images, v.effects.shadow)).toBe(true);
      expect(Object.hasOwn(manifestRaw.images, v.effects.glow)).toBe(true);
    }
  }
  for (const picId of opened.scene.animation?.pictures ?? []) {
    expect(Object.hasOwn(manifestRaw.images, picId)).toBe(true);
  }

  for (const [id, entry] of Object.entries(manifestRaw.images)) {
    const relFile = entry.levels[0]?.file;
    expect(relFile).toBeDefined();
    if (!relFile) continue;
    const bytes = await readFile(join(gameFolder, "assets", relFile));
    const meta = await sharp(bytes).metadata();
    expect(meta.format).toBe(relFile.endsWith(".webp") ? "webp" : "png");
    const dim = expectedDims.get(id);
    if (dim) {
      expect(meta.width).toBe(dim.width);
      expect(meta.height).toBe(dim.height);
    }
  }

  return opened;
}
