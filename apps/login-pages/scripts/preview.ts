import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { productMode } from "../products.ts";

const types = new Map([
  ["css", "text/css"],
  ["js", "text/javascript"],
  ["svg", "image/svg+xml"],
  ["woff2", "font/woff2"],
]);

export function servePreview(
  product: ReturnType<typeof productMode>,
  port: number,
) {
  const root = realpathSync(
    resolve(import.meta.dirname, "..", "dist", product),
  );
  return createServer((request, response) => {
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self' https://static.cloudflareinsights.com/beacon.min.js/; style-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'none'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    response.setHeader("X-Robots-Tag", "noindex, nofollow");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "text/plain; charset=utf-8");

    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      response.writeHead(405).end("Method not allowed\n");
      return;
    }

    const pathname = request.url?.split("?")[0];
    const page = pathname === "/" || pathname === "/index.html";
    const favicon = pathname === "/favicon.svg";
    const asset = /^\/assets\/([\w-]+)\.([a-z0-9]+)$/.exec(pathname ?? "");
    const type = page
      ? "text/html; charset=utf-8"
      : favicon
        ? "image/svg+xml"
        : types.get(asset?.[2] ?? "");
    if (!type || !pathname) {
      response.writeHead(404).end("Not found\n");
      return;
    }

    // The URL whitelist admits only direct children and one fixed asset directory.
    const file = resolve(root, page ? "index.html" : pathname.slice(1));
    try {
      if (realpathSync(file) !== file) {
        response.writeHead(404).end("Not found\n");
        return;
      }
      const data = readFileSync(file);
      response.setHeader("Content-Type", type);
      response.setHeader("Content-Length", data.length);
      if (asset)
        response.setHeader(
          "Cache-Control",
          "public, max-age=31536000, immutable",
        );
      response.end(request.method === "HEAD" ? undefined : data);
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        response.writeHead(404).end("Not found\n");
      } else {
        console.error(error);
        response.writeHead(500).end("Unable to serve file\n");
      }
    }
  }).listen(port, "127.0.0.1");
}

if (import.meta.main) {
  const product = productMode(process.argv[2] ?? "");
  const port = Number(process.argv[3]);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Specify a port from 1 to 65535.");
  servePreview(product, port).once("listening", () =>
    console.log(`http://127.0.0.1:${port}/`),
  );
}
