import { request as rawRequest } from "node:http";
import { execFile, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { createServer, preview } from "vite";
import { freePort } from "./server.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const pocket = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/pocket-lines/", import.meta.url),
);

function statusOf(address: string, path: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    const ask = rawRequest(address, { path }, (answer) => {
      answer.resume();
      resolve(answer.statusCode);
    });
    ask.on("error", reject);
    ask.end();
  });
}

async function servesOnlyGame(request: APIRequestContext, address: string) {
  const get = (path: string) => request.get(new URL(path, address).href);
  const game = await get("/game/game.json");
  expect(game.status()).toBe(200);
  expect(await game.json()).toMatchObject({ title: "Pocket Lines" });
  const manifest = await get("/game/assets/manifest.json");
  expect(manifest.status()).toBe(200);
  const { images, sounds } = (await manifest.json()) as Record<
    "images" | "sounds",
    Record<string, { levels: { file: string }[] }>
  >;
  const files = [...Object.values(images), ...Object.values(sounds)].flatMap(
    ({ levels }) => levels.map(({ file }) => file),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files)
    expect((await get(`/game/assets/${file}`)).status()).toBe(200);
  for (const file of ["scene/scene.json", "math/facts.json"]) {
    expect((await get(`/game/${file}`)).status()).toBe(200);
  }
  for (const path of [
    "/game/./game.json",
    "/game/assets/../game.json",
    "/game/assets/%2e%2e/game.json",
    "/game/assets/..\\game.json",
    "/game/C:/game.json",
    "/game/math/identity.json",
    "/game/math/README.md",
    "/game/math/pocket-lines.tar",
  ]) {
    const status = await statusOf(address, path);
    expect(status, path).toBe(404);
  }
}

test("serves a checked manifest and only the files it names", async ({
  request,
  baseURL,
}) => {
  if (!baseURL) throw new Error("The test needs the address of the client.");
  await servesOnlyGame(request, baseURL);
});

function buildGame(output: string, game = pocket) {
  return promisify(execFile)(process.execPath, [join(root, "build-game.mjs")], {
    cwd: root,
    env: { ...process.env, MECHANARIA_GAME: game, MECHANARIA_OUT: output },
  });
}

test("an outside build can be rebuilt and preview serves only the checked files", async ({
  request,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "mechanaria ü build "));
  const output = join(directory, "built game");
  try {
    await buildGame(output);
    await buildGame(output);
    await writeFile(join(directory, "other.txt"), "outside");
    await symlink(directory, join(output, "game/link"), "junction");
    await symlink(directory, join(output, "toplink"), "junction");
    await writeFile(join(output, "game/extra.txt"), "unlisted");
    await writeFile(join(output, "top.txt"), "unlisted");
    const server = await preview({
      root,
      configFile: join(root, "vite.config.mjs"),
      build: { outDir: output },
      preview: { port: 0, strictPort: true },
    });
    try {
      const url = server.resolvedUrls?.local[0];
      if (!url) throw new Error("The preview did not start.");
      await servesOnlyGame(request, url);
      expect(
        (await request.get(new URL("/game/link/other.txt", url).href)).status(),
      ).toBe(404);
      for (const path of [
        "/%67ame/link/other.txt",
        "/%67ame/extra.txt",
        "//game/link/other.txt",
        "/./game/link/other.txt",
        "/x/../game/link/other.txt",
        "/GAME/link/other.txt",
        "/top.txt",
        "/toplink/other.txt",
      ])
        expect(await statusOf(url, path), path).toBe(404);
      expect(await statusOf(url, "/game/%zz")).toBe(400);
      const workbench = await request.get(new URL("/workbench.html", url).href);
      const html = await workbench.text();
      expect(html).toContain('id="recorded-rounds"');
      expect(html).toMatch(/id="recorded-rounds">\s*\{"win":/);
    } finally {
      await server.close();
    }
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("an outside build refuses Git paths, junctions into Git and unrelated files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mechanaria output "));
  try {
    await expect(buildGame(join(root, "forbidden-build"))).rejects.toThrow(
      "outside Git repositories and worktrees",
    );
    const link = join(directory, "link");
    await symlink(root, link, "junction");
    await expect(buildGame(join(link, "forbidden-build"))).rejects.toThrow(
      "outside Git repositories and worktrees",
    );
    const bare = join(directory, "bare.git");
    await promisify(execFile)("git", ["init", "--bare", bare]);
    await expect(buildGame(join(bare, "forbidden-build"))).rejects.toThrow(
      "outside Git repositories and worktrees",
    );
    const unrelated = join(directory, "unrelated");
    await mkdir(unrelated);
    const note = join(unrelated, "keep.txt");
    await writeFile(note, "keep");
    await expect(buildGame(unrelated)).rejects.toThrow(
      "unowned file: keep.txt",
    );
    expect(await readFile(note, "utf8")).toBe("keep");

    const locked = join(
      directory,
      ".locked.mechanaria-build-lock",
      "build-interrupted",
    );
    await mkdir(locked, { recursive: true });
    await expect(buildGame(join(directory, "locked"))).rejects.toThrow(
      /Destination lock exists.*build-interrupted/s,
    );

    const previous = join(directory, "previous");
    await buildGame(previous);
    const html = join(previous, "index.html");
    await writeFile(html, "keep this edit");
    await expect(buildGame(previous)).rejects.toThrow(
      "changed file: index.html",
    );
    expect(await readFile(html, "utf8")).toBe("keep this edit");
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("preview refuses a listed file that has moved", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mechanaria moved "));
  try {
    const output = join(directory, "site");
    await buildGame(output);
    await rm(join(output, "game/assets/images"), { recursive: true });
    await symlink(
      join(pocket, "assets/images"),
      join(output, "game/assets/images"),
      "junction",
    );
    await expect(
      preview({
        root,
        configFile: join(root, "vite.config.mjs"),
        build: { outDir: output },
        preview: { port: 0 },
      }),
    ).rejects.toThrow("has moved since the build");
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("dev denies direct access to the selected folder and math archives", async ({
  baseURL,
}) => {
  if (!baseURL) throw new Error("The test needs the client address.");
  const cacheDir = await mkdtemp(join(tmpdir(), "mechanaria dev cache "));
  const before = process.env.MECHANARIA_GAME;
  process.env.MECHANARIA_GAME = pocket;
  const dev = await createServer({
    root,
    configFile: join(root, "vite.config.mjs"),
    cacheDir,
    mode: "test",
    server: { port: 0, watch: null, hmr: false },
  }).finally(() => {
    if (before === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = before;
  });
  await dev.listen(0);
  try {
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    const source = (name: string) =>
      "/@fs/" + join(pocket, name).replaceAll("\\", "/");
    expect(await statusOf(baseURL, source("math/pocket-lines.tar"))).toBe(403);
    expect(await statusOf(address, source("scene/README.md"))).toBe(403);
  } finally {
    await dev.close();
    await rm(cacheDir, { recursive: true });
  }
});

test("preview forwards /api/check/* only to a --check server and keeps 404 for other paths", async ({
  request,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "mechanaria check preview "));
  const output = join(directory, "built");
  const checkData = join(directory, "check-data");
  const plainData = join(directory, "plain-data");
  await mkdir(checkData);
  await mkdir(plainData);
  const startBackend = (port: string, dataDir: string, withCheck: boolean) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env["NODE_ENV"];
    const proc = spawn(
      process.execPath,
      [
        join(repoRoot, "apps/mechanaria/server/src/main.ts"),
        "--game",
        pocket,
        "--data",
        dataDir,
        "--port",
        port,
        ...(withCheck ? ["--check"] : []),
      ],
      { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const ready = new Promise<void>((resolveReady, rejectReady) => {
      let out = "";
      const timer = setTimeout(
        () => rejectReady(new Error(`Server timeout:\n${out}`)),
        15_000,
      );
      const onData = (chunk: Buffer) => {
        out += chunk.toString();
        if (out.includes(`127.0.0.1:${port}`)) {
          clearTimeout(timer);
          resolveReady();
        }
      };
      proc.stdout.on("data", onData);
      proc.stderr.on("data", onData);
      proc.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`Server exited (${code}):\n${out}`));
      });
    });
    return {
      ready,
      stop: () =>
        new Promise<void>((resolveStop) => {
          if (proc.exitCode !== null || proc.killed) {
            resolveStop();
            return;
          }
          proc.once("exit", () => resolveStop());
          proc.kill("SIGTERM");
        }),
    };
  };

  const prevPort = process.env["MECHANARIA_SERVER_PORT"];
  try {
    await buildGame(output);
    const checkPort = await freePort();
    const plainPort = await freePort();
    const checkServer = startBackend(checkPort, checkData, true);
    const plainServer = startBackend(plainPort, plainData, false);
    try {
      await Promise.all([checkServer.ready, plainServer.ready]);

      process.env["MECHANARIA_SERVER_PORT"] = checkPort;
      const checkPreview = await preview({
        root,
        configFile: join(root, "vite.config.mjs"),
        build: { outDir: output },
        preview: { port: 0, strictPort: true },
      });
      try {
        const url = checkPreview.resolvedUrls?.local[0];
        if (!url) throw new Error("The preview did not start.");

        const plan = await request.get(new URL("/api/check/plan", url).href);
        expect(plan.status()).toBe(200);
        const { fingerprint, check } = (await plan.json()) as {
          fingerprint: string;
          check?: { moments: { round: string }[] };
        };
        const roundName = check?.moments[0]?.round;
        expect(roundName).toBeTruthy();

        const sess = await request.post(
          new URL("/api/check/session", url).href,
          { data: {} },
        );
        expect(sess.status()).toBe(200);
        const { sessionId, rules } = (await sess.json()) as {
          sessionId: string;
          rules: { betLevels: string[] };
        };

        const spin = await request.post(new URL("/api/check/spin", url).href, {
          headers: {
            "x-mechanaria-game": fingerprint,
            ...(roundName && { "x-mechanaria-check-round": roundName }),
          },
          data: {
            sessionId,
            requestId: "check-req-1234",
            bet: rules.betLevels[0],
          },
        });
        expect(spin.status()).toBe(200);

        for (const path of ["/api/check/other", "/api/other", "/top.txt"]) {
          expect(await statusOf(url, path), path).toBe(404);
        }
      } finally {
        await checkPreview.close();
      }

      process.env["MECHANARIA_SERVER_PORT"] = plainPort;
      const plainPreview = await preview({
        root,
        configFile: join(root, "vite.config.mjs"),
        build: { outDir: output },
        preview: { port: 0, strictPort: true },
      });
      try {
        const url = plainPreview.resolvedUrls?.local[0];
        if (!url) throw new Error("The preview did not start.");

        for (const [method, path, body] of [
          ["get", "/api/check/plan", undefined],
          ["post", "/api/check/session", {}],
          [
            "post",
            "/api/check/spin",
            {
              sessionId: "a".repeat(32),
              requestId: "req-12345678",
              bet: "100",
            },
          ],
        ] as const) {
          const res =
            method === "get"
              ? await request.get(new URL(path, url).href)
              : await request.post(new URL(path, url).href, { data: body });
          expect(res.status(), path).toBe(404);
          expect(await res.json(), path).toMatchObject({
            error: "bad-request",
          });
        }
      } finally {
        await plainPreview.close();
      }
    } finally {
      await Promise.all([checkServer.stop(), plainServer.stop()]);
    }
  } finally {
    if (prevPort === undefined) delete process.env["MECHANARIA_SERVER_PORT"];
    else process.env["MECHANARIA_SERVER_PORT"] = prevPort;
    await rm(directory, { recursive: true, force: true });
  }
});

test("vite build rejects MECHANARIA_GAME", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mechanaria default "));
  try {
    await expect(
      promisify(execFile)(
        process.execPath,
        [
          join(root, "node_modules/vite/bin/vite.js"),
          "build",
          "--outDir",
          directory,
        ],
        { cwd: root, env: { ...process.env, MECHANARIA_GAME: pocket } },
      ),
    ).rejects.toThrow("The cached build is for Pocket Lines");
  } finally {
    await rm(directory, { recursive: true });
  }
});
