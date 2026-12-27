import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const server = resolve("src/server.ts");
const sha = "1".repeat(40);
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pages-"));
  const pages = join(root, "public");
  mkdirSync(join(pages, "assets"), { recursive: true });
  writeFileSync(join(root, "REVISION"), sha + "\n");
  writeFileSync(join(pages, "index.html"), "page");
  writeFileSync(join(pages, "favicon.svg"), "<svg/>");
  for (const ext of ["js", "css", "woff2", "svg"])
    writeFileSync(join(pages, "assets/page-abcdef12." + ext), "script");
  return { pages, root };
}

async function start(t: TestContext) {
  const { pages, root } = fixture();
  writeFileSync(join(pages, "large"), Buffer.alloc(4 * 1024 * 1024));
  const child = spawn(process.execPath, [server, "0"], {
    cwd: root,
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(async () => {
    if (child.kill()) await once(child, "exit");
    rmSync(root, { recursive: true, force: true });
  });
  const url = await new Promise<string>((resolve, reject) => {
    child.once("exit", (code) =>
      reject(new Error("start failed: " + String(code))),
    );
    child.stdout.once("data", (data: Buffer) =>
      resolve(data.toString().trim()),
    );
  });
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  return { url, pages, port: Number(new URL(url).port) };
}

const tunnel = "CONNECT localhost:443 HTTP/1.1\r\nHost: localhost\r\n\r\n";
const health = "GET /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n";

void test("a client reset leaves the listener healthy", async (t) => {
  const { url, port } = await start(t);
  for (const request of [
    tunnel,
    "GET /large HTTP/1.1\r\nHost: localhost\r\n\r\n",
    "HEAD / HTTP/1.1\r\nHost: localhost\r\n\r\n",
    "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    "GET / HTTP/1.1\r\nInvalid Header\r\n\r\n",
  ]) {
    const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    await once(socket, "connect");
    socket.write(request);
    await delay(20);
    socket.resetAndDestroy();
    await once(socket, "close");
    assert.deepEqual(await (await fetch(url + "/healthz")).json(), { sha });
  }
});

async function exchange(port: number, request: string) {
  const socket = connect(port, "127.0.0.1");
  socket.end(request);
  let reply = "";
  socket.setEncoding("utf8").on("data", (part: string) => {
    reply += part;
  });
  await once(socket, "end");
  return reply;
}

void test("CONNECT can follow a request on the same connection", async (t) => {
  const { url, port } = await start(t);
  const reply = await exchange(port, health + tunnel);
  assert.match(reply, /^HTTP\/1\.1 200 [\s\S]*HTTP\/1\.1 405 /);
  assert.deepEqual(await (await fetch(url + "/healthz")).json(), { sha });
});

void test("only known files and health are public, with the policy even on errors", async (t) => {
  const { pages, url, port } = await start(t);
  const reply = await exchange(port, tunnel);
  assert.match(reply, /^HTTP\/1\.1 405 /);
  assert.match(reply, /Allow: GET, HEAD/i);
  assert.match(reply, /Cache-Control: no-store/i);
  const denied = await fetch(url, { method: "POST" });
  for (const header of [
    "Content-Security-Policy",
    "X-Content-Type-Options",
    "Referrer-Policy",
    "Permissions-Policy",
    "X-Robots-Tag",
    "Strict-Transport-Security",
  ]) {
    assert.ok(
      reply.includes(
        header + ": " + String(denied.headers.get(header)) + "\r\n",
      ),
      header,
    );
  }
  writeFileSync(join(pages, "index.html"), "changed");
  writeFileSync(join(pages, "new"), "new");
  for (const [name, mime] of Object.entries({
    "/": "text/html",
    "/favicon.svg": "image/svg+xml",
    "/assets/page-abcdef12.js": "text/javascript",
    "/assets/page-abcdef12.css": "text/css",
    "/assets/page-abcdef12.woff2": "font/woff2",
    "/assets/page-abcdef12.svg": "image/svg+xml",
  })) {
    const response = await fetch(url + name, { method: "HEAD" });
    assert.equal(response.headers.get("content-type")?.split(";")[0], mime);
  }
  for (const [method, path, status, body] of [
    ["GET", "/?v=1", 200, "page"],
    ["GET", "/index.html", 200, "page"],
    ["GET", "/favicon.svg", 200, "<svg/>"],
    ["GET", "/assets/page-abcdef12.js", 200, "script"],
    ["HEAD", "/", 200, ""],
    ["HEAD", "/healthz", 200, ""],
    ["GET", "/healthz", 200, JSON.stringify({ sha })],
    ["POST", "/healthz", 405, ""],
    ["OPTIONS", "/", 405, ""],
    ["HEAD", "/unknown", 404, ""],
    ...[
      "/REVISION",
      "/new",
      "/assets/..%2fREVISION",
      "//index.html",
      "/session",
      "/assets/missing.js",
    ].map((path) => ["GET", path, 404, ""] as const),
  ] as const) {
    const res = await fetch(url + path, { method });
    assert.equal(res.status, status, path);
    assert.equal(await res.text(), body);
    const headers = res.headers;
    assert.equal(
      headers.get("content-security-policy"),
      "default-src 'none'; script-src 'self' https://static.cloudflareinsights.com/beacon.min.js/; style-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'none'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    assert.equal(headers.get("strict-transport-security"), "max-age=31536000");
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.equal(headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(headers.get("referrer-policy"), "no-referrer");
    assert.match(headers.get("permissions-policy") ?? "", /camera=\(\)/);
    assert.equal(headers.get("set-cookie"), null);
    assert.equal(
      headers.get("cache-control"),
      status === 200 && path.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-store",
    );
    if (status === 405) assert.equal(headers.get("allow"), "GET, HEAD");
    if (path.endsWith(".js") && status === 200)
      assert.match(headers.get("content-type") ?? "", /javascript/);
    if (method === "HEAD" && path === "/")
      assert.equal(headers.get("content-length"), "4");
  }
});
void test("production requires one socket for this process and previews refuse links", (t) => {
  const { pages, root } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const env of [{}, { LISTEN_PID: "1", LISTEN_FDS: "1" }]) {
    const result = spawnSync(process.execPath, [server], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, ...env },
      timeout: 3000,
    });
    assert.match(result.stderr, /Expected one systemd listener/);
  }
  symlinkSync(root, join(pages, "link"), "junction");
  const result = spawnSync(process.execPath, [server, "0"], {
    cwd: root,
    encoding: "utf8",
    timeout: 3000,
  });
  assert.match(result.stderr, /Unsupported entry/);
});
