
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";

const types = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".mp4", "video/mp4"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
]);

export async function serveSite(directory: string, port = 0) {
  const root = resolve(directory);
  const clips: string[] = [];
  const serve = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
      const asset = pathname === "/" ? "/index.html" : extname(pathname) ? pathname : pathname + ".html";
      const file = resolve(root, "." + asset);
      if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) {
        response.writeHead(404).end();
        return;
      }
      const bytes = await readFile(file);
      if (extname(file) === ".mp4") clips.push(pathname);
      // Reproduce the deployed host: a Range request still gets the whole file.
      response.writeHead(200, {
        "Content-Type": types.get(extname(file)) ?? "application/octet-stream",
        "Content-Length": bytes.length,
      }).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  };
  const server = createServer((request, response) => { void serve(request, response); });
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", ready);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing static server address");
  return {
    url: "http://127.0.0.1:" + address.port,
    clips,
    stop: () => new Promise<void>((done, fail) => {
      server.close((error) => error ? fail(error) : done());
      server.closeAllConnections();
    }),
  };
}
