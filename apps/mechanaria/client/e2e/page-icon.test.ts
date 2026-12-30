import { execFile, spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { readGameFolder } from "mechanaria-game-folder";
import { createServer as createViteServer } from "vite";
import { freePort } from "./server.ts";

const clientRoot = fileURLToPath(new URL("../", import.meta.url));
const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const pocketLines = resolve(repoRoot, "libs/mechanaria/games/pocket-lines");
const ansiPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function startCheckServer(folder: string, port: string, dataDir: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["NODE_ENV"];
  const proc = spawn(
    process.execPath,
    [
      resolve(repoRoot, "apps/mechanaria/server/src/main.ts"),
      "--game",
      folder,
      "--data",
      dataDir,
      "--port",
      port,
      "--check",
    ],
    { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const ready = new Promise<void>((res, rej) => {
    let out = "";
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout.off("data", onData);
      proc.stderr.off("data", onData);
      proc.off("exit", onExit);
      proc.off("error", onError);
    };
    const timer = setTimeout(() => {
      cleanup();
      rej(new Error(`Server timeout:\n${out}`));
    }, 15_000);
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      if (/http:\/\/127\.0\.0\.1:/.test(out.replace(ansiPattern, ""))) {
        cleanup();
        res();
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      rej(
        new Error(
          `Server exited before listening (code=${String(code)}, signal=${String(signal)}):\n${out}`,
        ),
      );
    };
    const onError = (error: Error) => {
      cleanup();
      rej(new Error(`Server failed to start: ${error.message}\n${out}`));
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.once("exit", onExit);
    proc.once("error", onError);
  });
  return {
    ready,
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill();
        await new Promise((r) => setTimeout(r, 200));
      }
    },
  };
}

function watchPageErrors(page: Page) {
  const problems: string[] = [];
  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() === "error") problems.push(`console error: ${msg.text()}`);
  };
  const onPageError = (error: Error) => {
    problems.push(`pageerror: ${error.message}`);
  };
  const onRequestFailed = (req: {
    url: () => string;
    failure: () => { errorText: string } | null;
  }) => {
    problems.push(
      `requestfailed: ${req.url()} (${req.failure()?.errorText ?? "unknown"})`,
    );
  };
  const onResponse = (res: { status: () => number; url: () => string }) => {
    if (res.status() >= 400) {
      problems.push(`http ${res.status()}: ${res.url()}`);
    }
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  return {
    problems,
    stop() {
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
      page.off("requestfailed", onRequestFailed);
      page.off("response", onResponse);
    },
  };
}

async function assertIconAndPlayRound(
  page: Page,
  url: string,
  checkMode = false,
) {
  if (checkMode) {
    const plan = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/api/check/plan") &&
        response.ok(),
    );
    const checkSpin = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/api/check/spin") &&
        response.ok(),
    );
    await page.goto(url);
    await plan;
    await checkSpin;
    await expect(page.locator("#mechanaria-check-result")).toBeVisible();
  } else {
    const ready = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/api/session") &&
        response.ok(),
    );
    await page.goto(url);
    await ready;
    const up = page.getByRole("button", { name: "Raise the bet" });
    await expect(up).toBeEnabled();

    const spin = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/api/spin"),
    );
    await page.keyboard.press("Space");
    await spin;
    await expect(up).toBeEnabled();
  }

  const iconHref = await page.evaluate(() => {
    const link = document.querySelector<HTMLLinkElement>(
      'link[rel="icon"][type="image/svg+xml"]',
    );
    return link?.href ?? null;
  });
  return iconHref;
}

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

async function withClientAndCheckServer(run: (base: string) => Promise<void>) {
  const temp = await mkdtemp(join(tmpdir(), "mechanaria-icon-"));
  const port = await freePort();
  const checkServer = startCheckServer(pocketLines, port, join(temp, "data"));
  const prevGame = process.env.MECHANARIA_GAME;
  const prevPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = pocketLines;
  process.env.MECHANARIA_SERVER_PORT = port;
  let dev: Awaited<ReturnType<typeof createViteServer>> | undefined;
  try {
    await checkServer.ready;
    dev = await createViteServer({
      configFile,
      cacheDir: join(temp, "vite"),
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
    const addr = dev.httpServer?.address();
    const clientPort = typeof addr === "object" && addr ? addr.port : 0;
    await run(`http://127.0.0.1:${clientPort}/`);
  } finally {
    if (prevGame === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = prevGame;
    if (prevPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = prevPort;
    await dev?.close();
    await checkServer.stop();
    await rm(temp, { recursive: true, force: true });
  }
}

test("game opens cleanly with a tab icon and zero console or HTTP errors in normal and ?fps modes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await withClientAndCheckServer(async (base) => {
    const watcher = watchPageErrors(page);
    try {
      for (const query of ["", "?fps"] as const) {
        const iconHref = await assertIconAndPlayRound(
          page,
          `${base}${query}`,
          false,
        );
        await page.waitForTimeout(100);
        expect(
          watcher.problems,
          `no console or HTTP errors for ${query || "normal"}`,
        ).toEqual([]);
        expect(iconHref, `${base}${query} has svg tab icon`).not.toBeNull();
        if (iconHref && !iconHref.startsWith("data:image/svg+xml")) {
          const res = await page.request.get(iconHref);
          expect(res.status(), `icon ${iconHref}`).toBe(200);
          expect(await res.text()).toContain("<svg");
        }
      }
    } finally {
      watcher.stop();
    }
  });
});

test("game opens cleanly with a tab icon and zero console or HTTP errors in ?check mode", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await withClientAndCheckServer(async (base) => {
    const watcher = watchPageErrors(page);
    try {
      const iconHref = await assertIconAndPlayRound(
        page,
        `${base}?check`,
        true,
      );
      await page.waitForTimeout(100);
      expect(watcher.problems, "no console or HTTP errors for ?check").toEqual(
        [],
      );
      expect(iconHref, `${base}?check has svg tab icon`).not.toBeNull();
      if (iconHref && !iconHref.startsWith("data:image/svg+xml")) {
        const res = await page.request.get(iconHref);
        expect(res.status(), `icon ${iconHref}`).toBe(200);
        expect(await res.text()).toContain("<svg");
      }
    } finally {
      watcher.stop();
    }
  });
});

test("built game folder keeps the icon working under a sub-path without changing the game fingerprint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 360 });
  const temp = await mkdtemp(join(tmpdir(), "mechanaria-icon-built-"));
  const out = join(temp, "out");
  const expectedFingerprint = (await readGameFolder(pocketLines)).fingerprint;
  await promisify(execFile)(
    process.execPath,
    [join(clientRoot, "build-game.mjs")],
    {
      cwd: clientRoot,
      env: {
        ...process.env,
        MECHANARIA_GAME: pocketLines,
        MECHANARIA_OUT: out,
      },
    },
  );
  const builtHtml = await readFile(join(out, "index.html"), "utf8");
  expect(builtHtml).toContain(
    `<meta name="mechanaria-game" content="${expectedFingerprint}">`,
  );

  // Serve the built game folder under a sub-path /play/sub/ with API proxied to a live server.
  const apiPort = await freePort();
  const checkServer = startCheckServer(
    pocketLines,
    apiPort,
    join(temp, "data"),
  );
  await checkServer.ready;

  const prefix = "/play/sub/";
  const httpServer = createHttpServer((req, res) => {
    const rawPath = (req.url ?? "/").split("?", 1)[0] ?? "/";
    if (rawPath.startsWith("/play/sub/api/") || rawPath.startsWith("/api/")) {
      const apiPath = rawPath.startsWith("/play/sub/")
        ? rawPath.slice("/play/sub".length)
        : rawPath;
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        fetch(`http://127.0.0.1:${apiPort}${apiPath}`, {
          method: req.method ?? "GET",
          headers: req.headers["content-type"]
            ? { "content-type": String(req.headers["content-type"]) }
            : {},
          ...(body.length > 0 ? { body } : {}),
        })
          .then(async (upstream) => {
            const buf = Buffer.from(await upstream.arrayBuffer());
            res.writeHead(upstream.status, {
              "content-type":
                upstream.headers.get("content-type") ?? "application/json",
            });
            res.end(buf);
          })
          .catch(() => {
            res.statusCode = 502;
            res.end();
          });
      });
      return;
    }
    if (!rawPath.startsWith(prefix)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const rel = rawPath.slice(prefix.length) || "index.html";
    const filePath = join(out, rel);
    readFile(filePath)
      .then((bytes) => {
        res.writeHead(200, {
          "content-type":
            mimeTypes[extname(filePath)] ?? "application/octet-stream",
        });
        res.end(bytes);
      })
      .catch(() => {
        res.statusCode = 404;
        res.end();
      });
  });

  await new Promise<void>((res) => httpServer.listen(0, "127.0.0.1", res));
  const address = httpServer.address();
  const subPort = typeof address === "object" && address ? address.port : 0;
  const subUrl = `http://127.0.0.1:${subPort}${prefix}`;

  const watcher = watchPageErrors(page);
  try {
    const iconHref = await assertIconAndPlayRound(page, subUrl);
    await page.waitForTimeout(100);
    expect(
      watcher.problems,
      "no console or HTTP errors under sub-path",
    ).toEqual([]);
    expect(iconHref, `${subUrl} has svg tab icon`).not.toBeNull();
    if (iconHref && !iconHref.startsWith("data:image/svg+xml")) {
      const res = await page.request.get(iconHref);
      expect(res.status(), `icon ${iconHref}`).toBe(200);
      expect(await res.text()).toContain("<svg");
    }
  } finally {
    watcher.stop();
    httpServer.closeAllConnections();
    await new Promise<void>((res) => httpServer.close(() => res()));
    await checkServer.stop();
    await rm(temp, { recursive: true, force: true });
  }
});
