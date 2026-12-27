import { expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { products } from "../products.ts";

async function readBuild(directory: string) {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const files = new Map<string, Buffer>();
  for (const entry of entries) {
    expect(entry.isSymbolicLink()).toBe(false);
    if (!entry.isFile()) continue;
    const filename = join(entry.parentPath, entry.name);
    files.set(
      filename.slice(directory.length + 1).replaceAll("\\", "/"),
      await readFile(filename),
    );
  }
  return files;
}

it.each(products)(
  "builds only reproducible public files for %s",
  async (mode) => {
    const temp = await mkdtemp(join(tmpdir(), "slotbench-login-build-"));
    try {
      const first = join(temp, "first");
      const second = join(temp, "second");
      for (const outDir of [first, second])
        await build({ mode, logLevel: "error", build: { outDir } });
      const files = await readBuild(first);
      expect(files).toEqual(await readBuild(second));
      expect(
        [...files.keys()].filter((name) => !name.startsWith("assets/")).sort(),
      ).toEqual(["favicon.svg", "index.html"]);
      expect(
        [...files.keys()].filter((name) => name.startsWith("assets/")),
      ).toHaveLength(4);
      const excluded = new RegExp(
        [
          "mockup",
          "mock-strip",
          "mach" + "inaria",
          "mira",
          "C:/",
          "localhost",
          "127\\.0\\.0\\.1",
        ].join("|"),
        "i",
      );
      for (const [name, contents] of files) {
        if (name.startsWith("assets/"))
          expect(name).toMatch(
            /^assets\/[\w-]+-[\w-]{8}\.(?:css|js|svg|woff2)$/,
          );
        if (!name.endsWith(".woff2"))
          expect(contents.toString()).not.toMatch(excluded);
      }
      const html = files.get("index.html")!.toString();
      expect(html).not.toMatch(
        /<style\b|\sstyle\s*=|<script\b(?![^>]*\ssrc=)/i,
      );
      expect(html).toContain(`href="/favicon.svg"`);
      expect(html).toContain(`content="noindex, nofollow"`);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);
