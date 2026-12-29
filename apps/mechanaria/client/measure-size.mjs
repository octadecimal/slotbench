import { execFileSync } from "node:child_process";
import console from "node:console";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const root = import.meta.dirname;
const dist = join(root, "dist");
const assetsDir = join(dist, "assets");
const outputFile = join(root, "client-size.json");

const html = await readFile(join(dist, "index.html"), "utf8");
const assetFiles = (await readdir(assetsDir)).sort();

const referencedInIndex = new Set(
  [...html.matchAll(/\.\/assets\/([^"'\s>]+)/g)].map((match) => match[1]),
);

const isWorkbenchOnly = (file) => /^workbench-/.test(file);
const isMotionChunk = (file) => /^motion-.*\.js$/.test(file);

const baseFiles = assetFiles.filter(
  (file) =>
    !isWorkbenchOnly(file) &&
    !isMotionChunk(file) &&
    (referencedInIndex.has(file) || /\.(?:js|css)$/.test(file)),
);
const motionFiles = assetFiles.filter((file) => isMotionChunk(file));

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
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: resolve(root, "../../.."),
  encoding: "utf8",
}).trim();

const report = {
  commit,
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
  total: {
    raw: base.raw + motion.raw,
    gzip: base.gzip + motion.gzip,
  },
};

await writeFile(outputFile, JSON.stringify(report, null, 2) + "\n");
console.log(
  `Wrote client-size.json (commit ${commit.slice(0, 8)}): base ${base.gzip} B gzip (${base.raw} B raw), motion player +${motion.gzip} B gzip (+${motion.raw} B raw), total ${report.total.gzip} B gzip.`,
);
