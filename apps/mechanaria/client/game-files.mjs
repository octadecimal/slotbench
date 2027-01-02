import { Buffer } from "node:buffer";
import { readFile, realpath } from "node:fs/promises";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { check, mustPass } from "mechanaria-engine-core/contract";
import { checkPage, pageFeatures } from "mechanaria-engine-core/document";
import {
  assetManifestSchema,
  soundFiles,
} from "mechanaria-engine-core/systems/frontend/assets";
import { checkStandaloneData } from "mechanaria-engine-core/wire";
import { prepareStandaloneData, readGameFolder } from "mechanaria-game-folder";
import sharp from "sharp";
import { z } from "zod";
import { checkFrontend } from "./src/check-made-game.ts";

const pocket = dirname(
  fileURLToPath(import.meta.resolve("mechanaria-pocket-lines/game.json")),
);
const publicDocs = [
  "game.json",
  "scene/scene.json",
  "math/facts.json",
  "assets/manifest.json",
];
const playerRequests = new Set([
  "/api/game",
  "/api/session",
  "/api/spin",
  "/api/check/plan",
  "/api/check/session",
  "/api/check/spin",
]);

export const inventoryFile = ".mechanaria-build.json";
export const inventorySchema = z.strictObject({
  files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
});

function mount(server, prefix, files, previewPaths) {
  const paths = new Map(
    [...files].map(([name, bytes]) => [
      prefix + name,
      {
        bytes,
        gzip: name.endsWith(".json") ? gzipSync(bytes) : undefined,
      },
    ]),
  );
  server.middlewares.use((request, response, next) => {
    const path = request.url?.split("?", 1)[0] ?? "";
    let normalized;
    try {
      normalized = posix
        .normalize(decodeURIComponent(path).replaceAll("\\", "/"))
        .toLowerCase();
    } catch {
      response.statusCode = 400;
      return response.end();
    }
    if (
      normalized !== prefix.slice(0, -1) &&
      !normalized.startsWith(prefix) &&
      !path.startsWith(prefix)
    ) {
      if (
        previewPaths &&
        !previewPaths.has(path) &&
        !playerRequests.has(path)
      ) {
        response.statusCode = 404;
        return response.end();
      }
      return next();
    }
    const file = paths.get(path);
    if (!file) {
      response.statusCode = 404;
      return response.end();
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { allow: "GET, HEAD" });
      return response.end();
    }
    const acceptsGzip =
      file.gzip &&
      request.headers["accept-encoding"]?.split(",").some((entry) => {
        const [encoding, quality] = entry.trim().split(/\s*;\s*/, 2);
        return (
          encoding === "gzip" &&
          (quality === undefined || Number(quality.slice(2)) > 0)
        );
      });
    const bytes = acceptsGzip ? file.gzip : file.bytes;
    response.writeHead(200, {
      "content-type": file.gzip
        ? "application/json"
        : "application/octet-stream",
      "content-length": bytes.length,
      ...(file.gzip && { vary: "Accept-Encoding" }),
      ...(acceptsGzip && { "content-encoding": "gzip" }),
      "x-content-type-options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : bytes);
  });
}

async function previewPaths(out) {
  let json;
  try {
    json = await readFile(resolve(out, inventoryFile), "utf8");
  } catch (error) {
    if (error instanceof Error && error.code === "ENOENT") return undefined;
    throw error;
  }
  const root = await realpath(out);
  const allowed = new Set(["/"]);
  const { files } = mustPass(
    "The build inventory",
    check(inventorySchema, JSON.parse(json)),
  );
  for (const name of Object.keys(files)) {
    if (name.startsWith("game/")) continue;
    if (
      !/^(?:index\.html|workbench\.html|assets\/[a-zA-Z0-9_.-]+)$/.test(name)
    ) {
      throw new Error(
        `Unexpected preview file in the build inventory: ${name}`,
      );
    }
    const path = resolve(root, name);
    if ((await realpath(path)) !== path)
      throw new Error(`${name} has moved since the build.`);
    allowed.add(`/${name}`);
  }
  return allowed;
}

async function builtFiles(out) {
  const root = await realpath(out);
  const read = async (name) => {
    const path = resolve(root, "game", name);
    if ((await realpath(path)) !== path)
      throw new Error(`game/${name} has moved since the build.`);
    return readFile(path);
  };
  const manifest = mustPass(
    "assets/manifest.json",
    check(assetManifestSchema, JSON.parse(await read("assets/manifest.json"))),
  );
  const paths = new Set(publicDocs);
  try {
    const pageBytes = await read("page.json");
    mustPass("The page", checkPage(JSON.parse(pageBytes.toString("utf8"))));
    paths.add("page.json");
  } catch (error) {
    if (!(error instanceof Error && error.code === "ENOENT")) throw error;
  }
  try {
    const standaloneBytes = await read("standalone.json");
    const factsJson = JSON.parse(
      (await read("math/facts.json")).toString("utf8"),
    );
    mustPass(
      "The standalone game data",
      checkStandaloneData(
        JSON.parse(standaloneBytes.toString("utf8")),
        factsJson?.grid,
        factsJson?.events,
      ),
    );
    paths.add("standalone.json");
  } catch (error) {
    if (!(error instanceof Error && error.code === "ENOENT")) throw error;
  }
  const sceneJson = JSON.parse(await read("scene/scene.json"));
  const requiredImageIds = new Set();
  for (const variant of sceneJson?.variants ?? []) {
    if (typeof variant?.id === "string") requiredImageIds.add(variant.id);
    if (typeof variant?.maskId === "string")
      requiredImageIds.add(variant.maskId);
    if (typeof variant?.effects?.shadow === "string")
      requiredImageIds.add(variant.effects.shadow);
    if (typeof variant?.effects?.glow === "string")
      requiredImageIds.add(variant.effects.glow);
  }
  if (typeof sceneJson?.grid?.maskId === "string") {
    requiredImageIds.add(sceneJson.grid.maskId);
  }
  const animationOnlyIds = new Set(
    (Array.isArray(sceneJson?.animation?.pictures)
      ? sceneJson.animation.pictures
      : []
    ).filter((id) => typeof id === "string" && !requiredImageIds.has(id)),
  );
  const motionHash = sceneJson?.animation?.motion;
  if (typeof motionHash === "string" && /^[0-9a-f]{64}$/.test(motionHash)) {
    const motionFile = `scene/motion-${motionHash.slice(0, 8)}.json`;
    try {
      const motionBytes = await read(motionFile);
      paths.add(motionFile);
      try {
        const motionJson = JSON.parse(motionBytes.toString("utf8"));
        for (const rig of motionJson?.rigs ?? []) {
          for (const id of [
            rig?.variant?.id,
            rig?.variant?.effects?.shadow,
            rig?.variant?.effects?.glow,
            ...(rig?.parts ?? []).flatMap((part) => [
              part?.pictureId,
              ...Object.values(part?.pictures ?? {}).map(
                (alt) => alt?.pictureId,
              ),
              part?.effects?.shadow,
              part?.effects?.glow,
            ]),
          ]) {
            if (typeof id === "string" && !requiredImageIds.has(id)) {
              animationOnlyIds.add(id);
            }
          }
        }
        for (const clip of motionJson?.clips ?? []) {
          const id =
            clip?.kind === "frames"
              ? clip.sheet
              : clip?.kind === "effect" && clip?.recipe?.kind === "particles"
                ? (clip.recipe.sprite?.pictureId ?? clip.recipe.sprite?.sheet)
                : undefined;
          if (typeof id === "string" && !requiredImageIds.has(id)) {
            animationOnlyIds.add(id);
          }
        }
      } catch {
        // Invalid motion JSON is handled cleanly by the browser.
      }
    } catch (error) {
      if (!(error instanceof Error && error.code === "ENOENT")) throw error;
    }
  }
  const requiredPaths = new Set(paths);
  for (const [id, { levels }] of Object.entries(manifest.images)) {
    for (const { file } of levels) {
      const name = `assets/${file}`;
      paths.add(name);
      if (!animationOnlyIds.has(id)) requiredPaths.add(name);
    }
  }
  for (const sound of Object.values(manifest.sounds)) {
    for (const file of soundFiles(sound).flat()) {
      const name = `assets/${file}`;
      paths.add(name);
      requiredPaths.add(name);
    }
  }
  const entries = [];
  for (const name of paths) {
    try {
      entries.push([name, await read(name)]);
    } catch (error) {
      if (
        !requiredPaths.has(name) &&
        error instanceof Error &&
        error.code === "ENOENT"
      ) {
        continue;
      }
      throw error;
    }
  }
  return new Map(entries);
}

/** Converts emitted PNG images to WebP for standalone builds, keeping masks lossless. */
async function convertFilesToWebp(opened) {
  const out = new Map(opened.files);
  const manifest = JSON.parse(JSON.stringify(opened.manifest));
  const converted = new Map();
  for (const entry of Object.values(manifest.images)) {
    for (const level of entry.levels) {
      if (!level.file.endsWith(".png")) continue;
      const oldName = `assets/${level.file}`;
      const newRel = `${level.file.slice(0, -4)}.webp`;
      const newName = `assets/${newRel}`;
      let webpBytes = converted.get(oldName);
      if (!webpBytes) {
        const pngBytes = out.get(oldName);
        if (!pngBytes) continue;
        const isMaskOrTiny =
          /(?:^|\/)(?:.*-mask|clear)\.png$/i.test(level.file) ||
          pngBytes.byteLength <= 4096;
        webpBytes = await sharp(pngBytes)
          .webp(
            isMaskOrTiny
              ? { lossless: true, effort: 4 }
              : { quality: 90, alphaQuality: 100, effort: 4 },
          )
          .toBuffer();
        converted.set(oldName, webpBytes);
        out.delete(oldName);
        out.set(newName, webpBytes);
      }
      level.file = newRel;
    }
  }
  out.set("assets/manifest.json", Buffer.from(JSON.stringify(manifest)));
  return out;
}

export async function gameFiles({ folder, preview, standalone = false }) {
  const opened = preview ? undefined : await readGameFolder(folder ?? pocket);
  let standaloneBytes;
  let bundledFiles;
  if (opened) {
    const { errors } = checkFrontend(opened);
    if (errors.length)
      throw new Error(
        errors
          .map(({ at, message }) => `game.json ${at}: ${message}`)
          .join("\n"),
      );
    if (standalone) {
      const standaloneData = prepareStandaloneData(opened);
      standaloneBytes = Buffer.from(JSON.stringify(standaloneData));
      bundledFiles = await convertFilesToWebp(opened);
      bundledFiles.set("standalone.json", standaloneBytes);
    } else {
      bundledFiles = opened.files;
    }
  }
  return {
    name: "mechanaria-game-files",
    async configureServer(server) {
      mount(server, "/game/", bundledFiles);
      const fixed =
        folder === undefined ? opened : await readGameFolder(pocket);
      mount(server, "/e2e/pocket-lines/", fixed.files);
    },
    async configurePreviewServer(server) {
      const out = resolve(server.config.root, server.config.build.outDir);
      mount(server, "/game/", await builtFiles(out), await previewPaths(out));
    },
    transformIndexHtml(html, { path }) {
      if (!opened || path.startsWith("/e2e/")) return;
      const preloaded = [
        ...publicDocs,
        ...(opened.files.has("page.json") ? ["page.json"] : []),
        ...(standalone ? ["standalone.json"] : []),
        ...[...opened.files.keys()].filter((file) =>
          /^scene\/motion-[0-9a-f]{8}\.json$/.test(file),
        ),
      ];
      const preload = preloaded.map((file) => ({
        tag: "link",
        attrs: {
          rel: "preload",
          as: "fetch",
          crossorigin: "anonymous",
          href: `./game/${file}`,
        },
        injectTo: "head-prepend",
      }));
      if (!path.endsWith("/workbench.html")) {
        const features = pageFeatures(opened.page);
        const hasPagePart = Boolean(
          features.loading ||
          features.borders ||
          features.fullscreen ||
          features.credit ||
          features.info ||
          features.controls ||
          (standalone && features.recordedRounds?.length),
        );
        const nextHtml = hasPagePart
          ? html.replace(
              'content="width=device-width, initial-scale=1"',
              'content="width=device-width, initial-scale=1, viewport-fit=cover"',
            )
          : html;
        return {
          html: nextHtml,
          tags: [
            ...preload,
            {
              tag: "meta",
              attrs: { name: "mechanaria-game", content: opened.fingerprint },
              injectTo: "head",
            },
            ...(standalone
              ? [
                  {
                    tag: "meta",
                    attrs: {
                      name: "mechanaria-standalone",
                      content: "./game/standalone.json",
                    },
                    injectTo: "head",
                  },
                  ...(features.noIndex
                    ? [
                        {
                          tag: "meta",
                          attrs: { name: "robots", content: "noindex" },
                          injectTo: "head",
                        },
                      ]
                    : []),
                ]
              : []),
            ...(features.loading
              ? [
                  {
                    tag: "style",
                    attrs: {
                      id: "mechanaria-page-boot",
                      "data-powered-by": String(features.loading.poweredBy),
                    },
                    children:
                      "body.game>progress{display:none}body.game{background:#0b0f14}",
                    injectTo: "head",
                  },
                ]
              : []),
          ],
        };
      }
      return [
        ...preload,
        {
          tag: "script",
          attrs: { type: "application/json", id: "recorded-rounds" },
          children: JSON.stringify(
            Object.fromEntries(
              [...opened.rounds].sort(([, a], [, b]) => {
                if ((a.total === "0") !== (b.total === "0")) {
                  return Number(a.total === "0") - Number(b.total === "0");
                }
                const diff = BigInt(a.total) - BigInt(b.total);
                return diff < 0n ? -1 : diff > 0n ? 1 : 0;
              }),
            ),
          ).replaceAll("<", "\\u003c"),
          injectTo: "head",
        },
      ];
    },
    generateBundle() {
      for (const [file, source] of bundledFiles) {
        this.emitFile({ type: "asset", fileName: `game/${file}`, source });
      }
    },
  };
}
