import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";

const headers = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self' https://static.cloudflareinsights.com/beacon.min.js/; style-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'none'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy":
    "accelerometer=(), autoplay=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), fullscreen=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), usb=(), xr-spatial-tracking=()",
  "X-Robots-Tag": "noindex, nofollow",
  "Strict-Transport-Security": "max-age=31536000",
  "Cache-Control": "no-store",
};
const types = new Map(
  Object.entries({
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
  }),
);
const files = new Map<string, { body: Buffer; type: string }>();

function load(path: string, url: string) {
  const info = lstatSync(path);
  if (info.isDirectory()) {
    for (const name of readdirSync(path))
      load(join(path, name), url + "/" + name);
  } else if (info.isFile()) {
    files.set(url, {
      body: readFileSync(path),
      type: types.get(extname(path)) ?? "application/octet-stream",
    });
  } else throw new Error("Unsupported entry: " + path);
}

const [, , port, folder] = process.argv;
const sha = folder ? "0".repeat(40) : readFileSync("REVISION", "ascii").trim();
if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Invalid revision");
load(folder ?? "public", "");
const index = files.get("/index.html");
if (!index) throw new Error("Missing index.html");
files.set("/", index);
files.set("/healthz", {
  body: Buffer.from(JSON.stringify({ sha })),
  type: "application/json",
});

const disallowed = { ...headers, Allow: "GET, HEAD" };
const server = createServer(
  {
    headersTimeout: 5000,
    requestTimeout: 10000,
    connectionsCheckingInterval: 1000,
  },
  (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, disallowed).end();
      return;
    }
    const path = req.url?.split("?", 1)[0] ?? "";
    const file = files.get(path);
    if (!file) {
      res.writeHead(404, headers).end();
      return;
    }
    res
      .writeHead(200, {
        ...headers,
        "Content-Type": file.type,
        "Content-Length": file.body.length,
        "Cache-Control": path.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-store",
      })
      .end(req.method === "HEAD" ? undefined : file.body);
  },
);
// Node detaches CONNECT even when a previous response still owns the socket.
const connectReply = [
  "HTTP/1.1 405 Method Not Allowed",
  ...Object.entries(disallowed).map(([name, value]) => name + ": " + value),
  "Connection: close",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");
server.on("connect", (_, socket) => {
  socket.on("error", () => socket.destroy());
  socket.end(connectReply, () => socket.destroy());
});

if (port === undefined) {
  if (
    process.env.LISTEN_PID !== String(process.pid) ||
    process.env.LISTEN_FDS !== "1"
  )
    throw new Error("Expected one systemd listener");
  server.listen({ fd: 3 });
} else {
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("http://127.0.0.1:" + String(address.port));
  });
}
