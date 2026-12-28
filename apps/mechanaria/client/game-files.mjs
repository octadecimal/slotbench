import { readFile, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { check, mustPass } from "mechanaria-engine-core/contract";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import { readGameFolder } from "mechanaria-game-folder";
import { checkFrontend } from "./src/check-frontend.ts";

const pocket = dirname(
  fileURLToPath(import.meta.resolve("mechanaria-pocket-lines/game.json")),
);
const publicDocs = [
  "game.json",
  "scene/scene.json",
  "math/facts.json",
  "assets/manifest.json",
];

function mount(server, prefix, files) {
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
    const decoded = path.replace(/%(2f|5c)/gi, "/").replaceAll("\\", "/");
    if (decoded !== prefix.slice(0, -1) && !decoded.startsWith(prefix))
      return next();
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
  for (const { levels } of [
    ...Object.values(manifest.images),
    ...Object.values(manifest.sounds),
  ]) {
    for (const { file } of levels) paths.add(`assets/${file}`);
  }
  return new Map(
    await Promise.all([...paths].map(async (name) => [name, await read(name)])),
  );
}

export async function gameFiles({ folder, preview }) {
  const opened = preview ? undefined : await readGameFolder(folder ?? pocket);
  if (opened) {
    const { errors } = checkFrontend(opened);
    if (errors.length)
      throw new Error(
        errors
          .map(({ at, message }) => `game.json ${at}: ${message}`)
          .join("\n"),
      );
  }
  return {
    name: "mechanaria-game-files",
    async configureServer(server) {
      mount(server, "/game/", opened.files);
      const fixed =
        folder === undefined ? opened : await readGameFolder(pocket);
      mount(server, "/e2e/pocket-lines/", fixed.files);
    },
    async configurePreviewServer(server) {
      mount(
        server,
        "/game/",
        await builtFiles(
          resolve(server.config.root, server.config.build.outDir),
        ),
      );
    },
    transformIndexHtml(_html, { path }) {
      if (!opened || path.startsWith("/e2e/")) return;
      const preload = publicDocs.map((file) => ({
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
        return [
          ...preload,
          {
            tag: "meta",
            attrs: { name: "mechanaria-game", content: opened.fingerprint },
            injectTo: "head",
          },
        ];
      }
      return [
        ...preload,
        {
          tag: "script",
          attrs: { type: "application/json", id: "recorded-rounds" },
          children: JSON.stringify(
            Object.fromEntries(opened.rounds),
          ).replaceAll("<", "\\u003c"),
          injectTo: "head",
        },
      ];
    },
    generateBundle() {
      for (const [file, source] of opened.files) {
        this.emitFile({ type: "asset", fileName: `game/${file}`, source });
      }
    },
  };
}
