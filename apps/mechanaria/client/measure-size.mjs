import { execFileSync } from "node:child_process";
import console from "node:console";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const root = import.meta.dirname;
const dist = join(root, "dist");
const assetsDir = join(dist, "assets");
const outputFile = join(root, "client-size.json");

const assetFiles = (await readdir(assetsDir)).sort();

for (const file of assetFiles) {
  if (!file.endsWith(".js")) continue;
  const code = await readFile(join(assetsDir, file), "utf8");
  for (const forbidden of ["motionState", "rigTopY", "playMeta"]) {
    if (code.includes(forbidden)) {
      throw new Error(
        `Built bundle ${file} must not include dev-only test hook identifier "${forbidden}".`,
      );
    }
  }
}

const isWorkbenchOnly = (file) => /^workbench-/.test(file);
const isMotionChunk = (file) => /^motion-.*\.js$/.test(file);
const isPagePartChunk = (file) =>
  /^(?:page-|standalone-).*\.(?:js|css)$/.test(file);
const isScriptOrStyle = (file) => /\.(?:js|css)$/.test(file);

const baseFiles = assetFiles.filter(
  (file) =>
    !isWorkbenchOnly(file) &&
    !isMotionChunk(file) &&
    !isPagePartChunk(file) &&
    isScriptOrStyle(file),
);
const motionFiles = assetFiles.filter((file) => isMotionChunk(file));
const pagePartFiles = assetFiles.filter((file) => isPagePartChunk(file));

async function measure(files) {
  let raw = 0;
  let gzip = 0;
  const items = [];
  for (const file of files) {
    const bytes = await readFile(join(assetsDir, file));
    const gz = gzipSync(bytes, { level: 9 }).byteLength;
    raw += bytes.byteLength;
    gzip += gz;
    items.push({ file, raw: bytes.byteLength, gzip: gz });
  }
  return { raw, gzip, files: items };
}

const base = await measure(baseFiles);
const motion = await measure(motionFiles);
const pageParts = await measure(pagePartFiles);
const indexHtml = await readFile(join(dist, "index.html"), "utf8");
const firstJsNames = [
  ...new Set(
    [...indexHtml.matchAll(/(?:src|href)="\.\/assets\/([^"]+\.js)"/g)].map(
      (match) => match[1],
    ),
  ),
].sort();
const firstJs = await measure(firstJsNames);
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: resolve(root, "../../.."),
  encoding: "utf8",
}).trim();

const report = {
  commit,
  firstJs: {
    raw: firstJs.raw,
    gzip: firstJs.gzip,
    files: firstJs.files,
  },
  base: {
    raw: base.raw,
    gzip: base.gzip,
    files: base.files,
  },
  motionPlayer: {
    raw: motion.raw,
    gzip: motion.gzip,
    files: motion.files,
  },
  pageParts: {
    raw: pageParts.raw,
    gzip: pageParts.gzip,
    files: pageParts.files,
  },
  total: {
    raw: base.raw + motion.raw + pageParts.raw,
    gzip: base.gzip + motion.gzip + pageParts.gzip,
  },
};

await writeFile(outputFile, JSON.stringify(report, null, 2) + "\n");
console.log(
  `Wrote client-size.json (commit ${commit.slice(0, 8)}): firstJs ${firstJs.gzip} B gzip (${firstJs.raw} B raw), base ${base.gzip} B gzip (${base.raw} B raw), motion player +${motion.gzip} B gzip, page parts +${pageParts.gzip} B gzip, total ${report.total.gzip} B gzip.`,
);
