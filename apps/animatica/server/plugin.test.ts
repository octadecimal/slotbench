import { once } from "node:events";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer as createHttpServer, request } from "node:http";
import { createServer as createPortProbe } from "node:net";
import { networkInterfaces } from "node:os";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";
import type { MotionDocument } from "@slotbench/motion";
import { build, createLogger, createServer, resolveConfig } from "vite";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { endpoint, LARGEST_BODY_BYTES, LONGEST_WAIT_MS } from "./endpoint.ts";
import { openSceneFolder } from "./scene-folder.ts";
import { repository } from "./settings.ts";
import {
  ask,
  askRaw,
  makePng,
  makePocketLinesRepo,
  startServer,
  temporaryFolder,
  verifyFolderConsistency,
  type AskOptions,
} from "./studio.test-support.ts";

vi.hoisted(() => {
  for (const setting of ["GAME_FOLDER", "PORT", "EDIT_PORT"]) {
    Reflect.deleteProperty(globalThis.process.env, `ANIMATICA_${setting}`);
  }
});

const appRoot = join(import.meta.dirname, "..");

afterEach(() => {
  vi.unstubAllEnvs();
});

const sampleMotion: MotionDocument = {
  schemaVersion: 1,
  rigs: [],
  clips: [
    {
      kind: "effect",
      id: "sparkle",
      name: "Sparkle",
      place: { kind: "screen" },
      length: 900,
      recipe: {
        kind: "glow",
        color: 0xffdd44,
        opacity: 0.9,
        radius: 20,
      },
    },
  ],
};

const openedBodySchema = z.looseObject({
  revision: z.string(),
  scene: z.looseObject({ projectId: z.string() }),
});

const addedBodySchema = z.looseObject({
  ok: z.literal(true),
  revision: z.string(),
  added: z.array(z.looseObject({ id: z.string() })),
});

async function runningStore() {
  const place = await makePocketLinesRepo();
  const running = await startServer({
    repository: place.repository,
    gameFolder: place.gameFolder,
  });
  const opened = openedBodySchema.parse(
    JSON.parse((await ask(running.port)).body),
  );
  const body = JSON.stringify({
    revision: opened.revision,
    motion: sampleMotion,
    pictures: [],
    fitted: [],
  });
  return { ...place, ...running, opened, body };
}

async function freePort(): Promise<number> {
  const probe = createPortProbe().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  await promisify(probe.close.bind(probe))();
  if (!address || typeof address === "string") throw new Error("No free port.");
  return address.port;
}

describe("HTTP endpoint security checks", () => {
  it("opens and saves animations and accepts localhost too", async () => {
    const { port, body, repository: repo, gameFolder } = await runningStore();
    const host = `localhost:${port.toString()}`;
    expect((await ask(port, { headers: { host } })).status).toBe(200);
    const saved = await ask(port, {
      method: "PUT",
      headers: { host, origin: `http://${host}` },
      body,
    });
    expect(saved.status).toBe(200);
    const verified = await verifyFolderConsistency(repo, gameFolder);
    expect(verified.motion?.clips[0]?.id).toBe("sparkle");
  });

  const refusedCases: readonly [
    string,
    number,
    (ctx: Awaited<ReturnType<typeof runningStore>>) => AskOptions,
  ][] = [
    [
      "another page origin",
      403,
      () => ({ headers: { origin: "http://evil.test" } }),
    ],
    [
      "another local port origin",
      403,
      ({ port }) => ({
        headers: { origin: `http://127.0.0.1:${(port + 1).toString()}` },
      }),
    ],
    [
      "https origin",
      403,
      ({ port }) => ({
        headers: { origin: `https://127.0.0.1:${port.toString()}` },
      }),
    ],
    ["null origin", 403, () => ({ headers: { origin: "null" } })],
    [
      "missing origin on write",
      403,
      () => ({ headers: { origin: undefined } }),
    ],
    [
      "other host header",
      403,
      ({ port }) => ({
        headers: {
          host: `evil.test:${port.toString()}`,
          origin: `http://evil.test:${port.toString()}`,
        },
      }),
    ],
    [
      "subdomain of localhost",
      403,
      ({ port }) => ({
        headers: {
          host: `a.localhost:${port.toString()}`,
          origin: `http://a.localhost:${port.toString()}`,
        },
      }),
    ],
    [
      "non-loopback IP host",
      403,
      ({ port }) => ({
        headers: {
          host: `10.0.0.1:${port.toString()}`,
          origin: `http://10.0.0.1:${port.toString()}`,
        },
      }),
    ],
    [
      "wrong content-type text/plain",
      415,
      () => ({ headers: { "content-type": "text/plain" } }),
    ],
    [
      "missing content-type",
      415,
      () => ({ headers: { "content-type": undefined } }),
    ],
    ["malformed JSON body", 400, () => ({ body: "{" })],
    [
      "extra path field in body",
      400,
      ({ opened }) => ({
        body: JSON.stringify({
          revision: opened.revision,
          motion: sampleMotion,
          pictures: [],
          fitted: [],
          path: "scene/other.json",
        }),
      }),
    ],
    [
      "stale revision",
      409,
      () => ({
        body: JSON.stringify({
          revision: "0".repeat(64),
          motion: sampleMotion,
          pictures: [],
          fitted: [],
        }),
      }),
    ],
    ["path in URL", 404, () => ({ path: "/scene-store/other.json" })],
    [
      "climbing path in URL",
      404,
      () => ({ path: "/scene-store/..%2f..%2fgame.json" }),
    ],
    [
      "path in query string",
      404,
      () => ({ path: "/scene-store?path=scene.json" }),
    ],
    [
      "path traversal on picture read",
      404,
      () => ({
        method: "GET",
        path: "/scene-store/pictures/..%2fscene.json",
        body: undefined,
      }),
    ],
    [
      "file extension on picture read",
      404,
      () => ({
        method: "GET",
        path: "/scene-store/pictures/cherry.png",
        body: undefined,
      }),
    ],
    ["unsupported HTTP method", 405, () => ({ method: "POST" })],
  ];

  it.each(refusedCases)(
    "refuses %s with status %i",
    async (_name, status, mutate) => {
      const ctx = await runningStore();
      const scenePath = join(ctx.gameFolder, "scene", "scene.json");
      const before = await readFile(scenePath);
      const response = await ask(ctx.port, {
        method: "PUT",
        body: ctx.body,
        ...mutate(ctx),
      });
      expect(response.status).toBe(status);
      expect(await readFile(scenePath)).toEqual(before);
    },
  );

  it("refuses a request with two Host headers", async () => {
    const { port } = await runningStore();
    const own = `127.0.0.1:${port.toString()}`;
    for (const hosts of [
      [own, "evil.test"],
      [own, own],
    ]) {
      const hostLines = hosts.map((h) => `Host: ${h}\r\n`).join("");
      const response = await askRaw(
        port,
        `GET /scene-store HTTP/1.1\r\n${hostLines}Connection: close\r\n\r\n`,
      );
      expect(response).toMatch(/^HTTP\/1\.1 403 /);
      expect(response).not.toContain("pocket-lines");
    }
  });

  it("refuses cross-origin GET/OPTIONS/HEAD and sets no CORS headers", async () => {
    const { port } = await runningStore();
    for (const origin of [
      "http://evil.test",
      "http://127.0.0.1:9999",
      "null",
    ]) {
      for (const method of ["GET", "OPTIONS", "HEAD"]) {
        const res = await ask(port, { method, headers: { origin } });
        expect(res.status).toBe(403);
        expect(res.headers).not.toHaveProperty("access-control-allow-origin");
        expect(res.body).not.toContain("pocket-lines");
      }
      const viteClient = await ask(port, {
        path: "/@vite/client",
        headers: { origin },
      });
      expect(viteClient.headers).not.toHaveProperty(
        "access-control-allow-origin",
      );
    }
  });

  it("supports raw image/png upload, read, and replacement, and refuses non-PNG bytes", async () => {
    const { port, opened, repository: repo, gameFolder } = await runningStore();
    const host = `127.0.0.1:${port.toString()}`;
    const origin = `http://${host}`;

    // Non-PNG bytes sent with image/png are refused (422).
    const badPng = await ask(port, {
      method: "POST",
      path: "/scene-store/pictures",
      headers: {
        host,
        origin,
        "content-type": "image/png",
        "x-animatica-revision": opened.revision,
        "x-animatica-subject-kind": "scene",
      },
      body: Buffer.from("not-a-png"),
    });
    expect(badPng.status).toBe(422);

    // Valid PNG upload works.
    const png64 = await makePng(64, 64, { r: 20, g: 160, b: 220 });
    const uploaded = await ask(port, {
      method: "POST",
      path: "/scene-store/pictures",
      headers: {
        host,
        origin,
        "content-type": "image/png",
        "x-animatica-revision": opened.revision,
        "x-animatica-subject-kind": "scene",
      },
      body: png64,
    });
    expect(uploaded.status).toBe(200);
    const addedBody = addedBodySchema.parse(JSON.parse(uploaded.body));
    const addedId = addedBody.added[0]?.id ?? "";
    expect(addedId).toMatch(/^animatica-scene-[0-9a-f]{8}$/);

    // Read picture back over HTTP as image/png.
    const fetched = await ask(port, {
      method: "GET",
      path: `/scene-store/pictures/${addedId}`,
    });
    expect(fetched.status).toBe(200);
    expect(fetched.headers["content-type"]).toBe("image/png");
    expect(fetched.rawBody).toEqual(png64);

    // Replace cherry with wrong expectedPictureId -> 409 picture-changed.
    const cherryPng = await makePng(320, 320, { r: 230, g: 30, b: 60 });
    const staleReplace = await ask(port, {
      method: "PUT",
      path: "/scene-store/replace-picture",
      headers: {
        host,
        origin,
        "content-type": "image/png",
        "x-animatica-revision": addedBody.revision,
        "x-animatica-target-kind": "symbol",
        "x-animatica-target-id": "cherry",
        "x-animatica-expected-picture": "cherry-old",
      },
      body: cherryPng,
    });
    expect(staleReplace.status).toBe(409);

    // Replace cherry with right expectedPictureId -> 200.
    const replaced = await ask(port, {
      method: "PUT",
      path: "/scene-store/replace-picture",
      headers: {
        host,
        origin,
        "content-type": "image/png",
        "x-animatica-revision": addedBody.revision,
        "x-animatica-target-kind": "symbol",
        "x-animatica-target-id": "cherry",
        "x-animatica-expected-picture": "cherry-1",
      },
      body: cherryPng,
    });
    expect(replaced.status).toBe(200);
    await verifyFolderConsistency(repo, gameFolder);
  });

  const putHead = (port: number, extra: string) =>
    `PUT /scene-store HTTP/1.1\r\nHost: 127.0.0.1:${port.toString()}\r\nOrigin: http://127.0.0.1:${port.toString()}\r\nContent-Type: application/json\r\n${extra}\r\n\r\n`;

  it("refuses a body declaring Content-Length above the limit before reading", async () => {
    const { port } = await runningStore();
    const started = Date.now();
    const res = await askRaw(
      port,
      putHead(port, `Content-Length: ${(LARGEST_BODY_BYTES + 1).toString()}`),
      "{",
    );
    expect(res).toMatch(/^HTTP\/1\.1 413 /);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("stops reading a chunked body that exceeds the size limit", async () => {
    const { port } = await runningStore();
    const chunkSize = 100_000;
    const chunk = `${chunkSize.toString(16)}\r\n${"x".repeat(chunkSize)}\r\n`;
    const count = Math.ceil(LARGEST_BODY_BYTES / chunkSize) + 1;
    const started = Date.now();
    const res = await askRaw(
      port,
      putHead(port, "Transfer-Encoding: chunked"),
      ...Array.from({ length: count }, () => chunk),
    );
    expect(res).toMatch(/^HTTP\/1\.1 413 /);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("times out a body that stops arriving", async () => {
    const { port } = await runningStore();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const pending = askRaw(port, putHead(port, "Content-Length: 100"), "{");
    await vi.waitFor(() => {
      expect(vi.getTimerCount()).toBeGreaterThan(0);
    });
    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS);
    expect(await pending).toMatch(/^HTTP\/1\.1 408 /);
  });

  it("never leaks a machine path in a 500 error response", async () => {
    const { port, repository: repo, gameFolder, body } = await runningStore();
    const scenePath = join(gameFolder, "scene", "scene.json");
    await rm(scenePath);
    await mkdir(scenePath);
    for (const req of [{}, { method: "PUT", body }]) {
      const res = await ask(port, req);
      expect(res.status).toBe(500);
      expect(res.body).toContain("terminal");
      expect(res.body).not.toContain("scene.json");
      expect(res.body).not.toContain(basename(repo));
    }
  });
});

describe("server startup, ports, copies, fs allowlist, and build exclusion", () => {
  it("listens on 127.0.0.1 only and rejects other hosts", async () => {
    const { address, port } = await runningStore();
    expect(address).toMatchObject({ address: "127.0.0.1", family: "IPv4" });
    const others = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter((a) => a.family === "IPv4" && a.address !== "127.0.0.1")
      .map((a) => a.address);
    await Promise.all(
      ["::1", ...others].map((host) =>
        expect(
          new Promise((resolve, reject) => {
            const req = request({ host, port, timeout: 2500 }, resolve);
            req.on("timeout", () => {
              req.destroy(new Error("timeout"));
            });
            req.on("error", reject);
            req.end();
          }),
        ).rejects.toThrow(),
      ),
    );

    const { repository: repo, gameFolder } = await makePocketLinesRepo();
    for (const badHost of [true, "0.0.0.0", "::", "localhost"]) {
      await expect(
        startServer({ repository: repo, gameFolder }, badHost),
      ).rejects.toThrow("127.0.0.1");
    }
  });

  it("uses fresh copies in dev without modifying the original and refuses symlinked copies", async () => {
    const place = await makePocketLinesRepo();
    const originalScene = await readFile(
      join(place.gameFolder, "scene", "scene.json"),
    );

    const s1 = await startServer(place);
    const o1 = openedBodySchema.parse(JSON.parse((await ask(s1.port)).body));
    const saved = await ask(s1.port, {
      method: "PUT",
      body: JSON.stringify({
        revision: o1.revision,
        motion: sampleMotion,
        pictures: [],
        fitted: [],
      }),
    });
    expect(saved.status).toBe(200);
    await s1.server.close();
    // Original folder untouched!
    expect(
      await readFile(join(place.gameFolder, "scene", "scene.json")),
    ).toEqual(originalScene);

    // Symlinked copies dir is refused.
    const outside = await temporaryFolder();
    const linkedCopies = join(place.repository, "linked-copies");
    await symlink(outside, linkedCopies, "junction");
    await expect(
      startServer({ ...place, copies: linkedCopies }),
    ).rejects.toThrow("link");

    // Refuses opening its own copy.
    const copyFolder = join(place.copies, "0");
    await expect(
      startServer({ ...place, gameFolder: copyFolder }),
    ).rejects.toThrow("own copy");
  });

  it("protects a running dev server's copy when a second server tries the same port", async () => {
    const place = await makePocketLinesRepo();
    const running = await startServer({ ...place, copies: undefined });
    const copyMarker = join(
      place.copies,
      running.port.toString(),
      "marker.txt",
    );
    await mkdir(join(place.copies, running.port.toString()), {
      recursive: true,
    });
    await writeFile(copyMarker, "keep-me");

    await expect(
      startServer(place, "127.0.0.1", running.port),
    ).rejects.toThrow();
    expect(await readFile(copyMarker, "utf8")).toBe("keep-me");
  });

  it("enforces default ports 5293/5294, rejects port collisions and Vite --port override", async () => {
    const devCfg = await resolveConfig({ root: appRoot }, "serve");
    const editCfg = await resolveConfig(
      { root: appRoot, mode: "edit" },
      "serve",
    );
    expect([devCfg.server.port, editCfg.server.port]).toEqual([5293, 5294]);

    vi.stubEnv("ANIMATICA_PORT", "5294");
    await expect(resolveConfig({ root: appRoot }, "serve")).rejects.toThrow(
      "same port",
    );
    vi.stubEnv("ANIMATICA_PORT", "0");
    await expect(resolveConfig({ root: appRoot }, "serve")).rejects.toThrow(
      "ANIMATICA_PORT",
    );
    vi.stubEnv("ANIMATICA_PORT", undefined);

    await expect(
      createServer({
        root: appRoot,
        mode: "development",
        logLevel: "silent",
        cacheDir: "node_modules/.vite/test-port",
        optimizeDeps: { noDiscovery: true },
        server: { port: 5299, watch: null },
      }).then((s) => s.close()),
    ).rejects.toThrow("Set ANIMATICA_PORT instead");
  });

  it("refuses /__open-in-editor and blocks files outside served folders", async () => {
    const port = await freePort();
    vi.stubEnv("ANIMATICA_PORT", port.toString());
    const server = await createServer({
      root: appRoot,
      logLevel: "silent",
      cacheDir: "node_modules/.vite/test-served",
      server: { watch: null },
    });
    onTestFinished(() => server.close());
    await server.listen();

    for (const editorPath of [
      "/__open-in-editor",
      "/__open-in-editor?file=package.json",
    ]) {
      expect((await ask(port, { path: editorPath })).status, editorPath).toBe(
        404,
      );
    }

    const at = (rel: string) =>
      `/@fs/${join(repository, rel).replaceAll("\\", "/").replace(/^\//, "")}`;

    // Allowed page files return 200.
    for (const allowed of ["/", "/src/storage.ts", "/@vite/client"]) {
      expect((await ask(port, { path: allowed })).status, allowed).toBe(200);
    }

    // Disallowed repository and server files return 403.
    for (const forbidden of [
      at("package.json"),
      at("AGENTS.md"),
      at("apps/animatica/server/settings.ts"),
      at("apps/animatica/server/endpoint.ts"),
      at(`apps/animatica/.copy/${port.toString()}/scene/scene.json`),
      "/server/settings.ts",
      "/server/endpoint.ts",
      "/vite.config.ts",
      "/package.json",
    ]) {
      for (const query of ["", "?raw", "?url", "?import"]) {
        const res = await ask(port, { path: `${forbidden}${query}` });
        expect.soft(res.status, `${forbidden}${query}`).toBe(403);
      }
    }
  });

  it("prints a do-not-share warning in edit mode on a temporary copy", async () => {
    const place = await makePocketLinesRepo();
    const copyInRepo = join(
      appRoot,
      "node_modules",
      `.test-edit-game-${Date.now().toString()}`,
    );
    await mkdir(copyInRepo, { recursive: true });
    onTestFinished(() => rm(copyInRepo, { recursive: true, force: true }));
    // Copy Pocket Lines from temporary copy into node_modules inside repo.
    const { cp } = await import("node:fs/promises");
    await cp(place.gameFolder, copyInRepo, { recursive: true });

    vi.stubEnv("ANIMATICA_GAME_FOLDER", relative(repository, copyInRepo));
    vi.stubEnv("ANIMATICA_EDIT_PORT", (await freePort()).toString());

    const printed: string[] = [];
    const customLogger = createLogger("silent");
    customLogger.warn = (msg) => {
      printed.push(msg);
    };
    const server = await createServer({
      root: appRoot,
      mode: "edit",
      customLogger,
      cacheDir: "node_modules/.vite/test-edit",
      optimizeDeps: { noDiscovery: true },
      server: { watch: null },
    });
    onTestFinished(() => server.close());
    expect(printed.join("\n")).toContain("Do not share this server.");
    expect(await readdir(copyInRepo)).toContain("scene");
  });

  it(
    "excludes all server files from the production Vite build",
    { timeout: 60_000 },
    async () => {
      const built = await build({
        root: appRoot,
        logLevel: "silent",
        build: {
          write: false,
          rolldownOptions: {
            input: ["index.html", "src/storage.ts"],
            preserveEntrySignatures: "strict",
          },
        },
      });
      if (!("output" in built))
        throw new Error("Expected single build output.");
      const modules = built.output.flatMap((item) =>
        item.type === "chunk" ? item.moduleIds : [],
      );
      const own = modules
        .map((id) => relative(appRoot, id).replaceAll("\\", "/"))
        .filter((id) => !id.startsWith(".."));
      expect(own).toContain("src/storage.ts");
      expect(own.filter((id) => id.startsWith("server/"))).toEqual([]);
    },
  );

  it("answers 404 without reporting for a missing picture and 500 with reporting for an unreadable one", async () => {
    const { repository, gameFolder } = await makePocketLinesRepo();
    const store = await openSceneFolder(repository, gameFolder);
    const reported: Error[] = [];
    const handler = endpoint(store, (err) => {
      reported.push(err);
    });
    const server = createHttpServer((req, res) => {
      handler(req, res, () => {
        res.statusCode = 404;
        res.end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    onTestFinished(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
    );
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected TCP server address.");
    }

    const missing = await ask(address.port, {
      method: "GET",
      path: "/scene-store/pictures/nonexistent-pic-123",
    });
    expect(missing.status).toBe(404);
    expect(reported).toEqual([]);

    await mkdir(join(gameFolder, "scene", "art", "unreadable-pic.png"), {
      recursive: true,
    });
    const unreadable = await ask(address.port, {
      method: "GET",
      path: "/scene-store/pictures/unreadable-pic",
    });
    expect(unreadable.status).toBe(500);
    expect(reported).toHaveLength(1);
  });
});
