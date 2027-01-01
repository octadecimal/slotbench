import {
  studioPrivatePackages,
  verifierPrivateSourcePattern,
} from "../../module-layers.mjs";
import { resolve } from "node:path";
import { build } from "vite";
import type { Manifest } from "vite";
import { beforeAll, describe, expect, it, vi } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..").replaceAll(
  "\\",
  "/",
);

// The whole first load of Studio, uncompressed so the numbers don't depend on a
// compressor. Raise them deliberately, in the pull request that needs it.
// Raised for paid-round counter contract validation and Grid Effects controls.
// Pay-once Ways and until-no-win cascades on top of it measured 1,355,754 B.
// The rising cascade multiplier list and its controls bring it to 1,359,004 B.
// The collect marker checks and control bring it to 1,361,506 B.
// Reel shift authoring and event validation bring it to 1,368,482 B.
// Symbol drops authoring, board checks and playback bring it to 1,383,964 B.
// Stricter symbol drop ledger checks bring it to 1,384,209 B.
// Symbol conversion authoring, sample and replay feedback and reporting bring
// it to 1,394,308 B.
// Stricter conversion ledger checks and rule details bring it to 1,395,423 B.
const STUDIO_JS_BUDGET = 1_397_000;
const STUDIO_CSS_BUDGET = 268_000;

// Stages, the tour player and the account pages load on demand. The account
// buttons on Welcome are the exception.
const STUDIO_ON_DEMAND_PATTERN =
  /(?:^|\/)src\/(?:(?:optimize|analysis|export|playtest)\/|accounts\/(?!views\.tsx$)|chat\/(?:panel\/(?:dock\.tsx|session\.ts)|validate\.ts)$|generation\/generate(?:\.tsx$|\/)|tour\/controller\.tsx$)|\/react-joyride\//u;

interface BuiltChunkInfo {
  readonly code: string;
  readonly moduleIds: readonly string[];
  readonly dynamicImports: readonly string[];
}

async function buildProductionOutputs(): Promise<{
  manifest: Manifest;
  chunksByFile: ReadonlyMap<string, BuiltChunkInfo>;
  sizesByFile: ReadonlyMap<string, number>;
}> {
  const result = await build({
    mode: "production",
    logLevel: "silent",
    build: { write: false },
  });
  if (Array.isArray(result) || !("output" in result)) {
    throw new Error("Expected one Studio build output.");
  }
  const manifestAsset = result.output.find(
    (file) => file.fileName === ".vite/manifest.json",
  );
  if (
    manifestAsset?.type !== "asset" ||
    typeof manifestAsset.source !== "string"
  ) {
    throw new Error("Studio build did not emit .vite/manifest.json.");
  }
  const chunksByFile = new Map<string, BuiltChunkInfo>();
  const sizesByFile = new Map<string, number>();
  for (const item of result.output) {
    sizesByFile.set(
      item.fileName,
      Buffer.byteLength(item.type === "chunk" ? item.code : item.source),
    );
    if (item.type === "chunk") {
      chunksByFile.set(item.fileName, {
        code: item.code,
        moduleIds: [...item.moduleIds],
        dynamicImports: [...item.dynamicImports],
      });
    }
  }
  return {
    manifest: JSON.parse(manifestAsset.source) as Manifest,
    chunksByFile,
    sizesByFile,
  };
}

/** Every manifest key that a page loads before it can run. */
function staticClosure(manifest: Manifest, entry: string): ReadonlySet<string> {
  const keys = new Set([entry]);
  for (const key of keys) {
    const chunk = manifest[key];
    if (!chunk) throw new Error(`Missing ${entry} manifest dependency ${key}.`);
    for (const next of chunk.imports ?? []) keys.add(next);
  }
  return keys;
}

function repoRelative(moduleId: string): string {
  const normalized = moduleId.replaceAll("\\", "/");
  return normalized.startsWith(`${REPO_ROOT}/`)
    ? normalized.slice(REPO_ROOT.length + 1)
    : normalized;
}

let outputs: Awaited<ReturnType<typeof buildProductionOutputs>>;
beforeAll(async () => {
  // Vitest sets NODE_ENV to "test", which would bundle React's larger
  // development build instead of the one that ships.
  vi.stubEnv("NODE_ENV", "production");
  try {
    outputs = await buildProductionOutputs();
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

describe("index.html first load", () => {
  it("stays within its budget and holds no stage, tour player or account page", () => {
    const { manifest, chunksByFile, sizesByFile } = outputs;
    const files = new Set<string>();
    for (const key of staticClosure(manifest, "index.html")) {
      const chunk = manifest[key]!;
      files.add(chunk.file);
      for (const css of chunk.css ?? []) files.add(css);
    }
    const total = (extension: string) =>
      [...files]
        .filter((file) => file.endsWith(extension))
        .reduce((sum, file) => sum + sizesByFile.get(file)!, 0);
    const modules = [...files].flatMap((file) =>
      (chunksByFile.get(file)?.moduleIds ?? []).map(repoRelative),
    );

    // Without these the checks below would pass on an empty closure.
    expect(modules).toContain("apps/emotiona/studio/src/studio/shell.tsx");
    expect(total(".css")).toBeGreaterThan(0);

    expect(modules.filter((id) => STUDIO_ON_DEMAND_PATTERN.test(id))).toEqual(
      [],
    );
    expect(total(".js")).toBeLessThanOrEqual(STUDIO_JS_BUDGET);
    expect(total(".css")).toBeLessThanOrEqual(STUDIO_CSS_BUDGET);
  });
});

describe("connect.html production build isolation", () => {
  it("bundles nothing of Studio but the brand and the styles", () => {
    const { manifest, chunksByFile } = outputs;
    expect(manifest["connect.html"]?.isEntry).toBe(true);
    const chunks = [...staticClosure(manifest, "connect.html")].map((key) =>
      chunksByFile.get(manifest[key]!.file)!,
    );
    const src = "apps/emotiona/studio/src/";
    const ours = chunks
      .flatMap(({ moduleIds }) => moduleIds.map(repoRelative))
      .filter((id) => id.startsWith(src))
      .map((id) => id.slice(src.length).split("?")[0]);
    expect([...new Set(ours)].sort()).toEqual([
      "brand.tsx",
      "connect-main.tsx",
      "emotiona.svg",
      "styles.css",
    ]);
    expect(chunks.flatMap(({ dynamicImports }) => dynamicImports)).toEqual([]);
    expect(
      chunks
        .flatMap(({ moduleIds }) => moduleIds)
        .filter((id) => id.includes("@radix-ui")),
    ).toEqual([]);
  });
});

describe("verify.html production build isolation", () => {
  it("emits verify.html as an entry whose static import closure leaks zero Studio private chunks and inlines sample archives", () => {
    const { manifest, chunksByFile } = outputs;
    const verifyEntry = manifest["verify.html"];
    const indexEntry = manifest["index.html"];
    expect(verifyEntry?.isEntry).toBe(true);
    expect(indexEntry?.isEntry).toBe(true);

    const visited = staticClosure(manifest, "verify.html");
    const closureFiles = new Set<string>();
    for (const key of visited) {
      const chunk = manifest[key]!;
      closureFiles.add(chunk.file);
      for (const css of chunk.css ?? []) closureFiles.add(css);
      for (const asset of chunk.assets ?? []) closureFiles.add(asset);
    }

    // verify.html must never statically import Studio's authenticated entry or its private modules.
    expect(visited.has("index.html")).toBe(false);
    expect(visited.has("sign-in.html")).toBe(false);
    expect(closureFiles.has(indexEntry!.file)).toBe(false);

    for (const key of visited) {
      const chunk = manifest[key]!;
      expect(
        (chunk.dynamicImports ?? []).length,
        `verify.html closure chunk ${key} must not have dynamicImports`,
      ).toBe(0);
      expect(
        verifierPrivateSourcePattern.test(key),
        `verify.html closure unexpectedly imported private key ${key}`,
      ).toBe(false);
      if (chunk.src) {
        expect(
          verifierPrivateSourcePattern.test(chunk.src),
          `verify.html closure unexpectedly imported private src ${chunk.src}`,
        ).toBe(false);
      }
    }

    // No JS chunk in verify.html's static closure may reference Studio-only modules, runtime packages, or authenticated API paths.
    for (const file of closureFiles) {
      const builtChunk = chunksByFile.get(file);
      if (builtChunk === undefined) continue;
      expect(
        builtChunk.dynamicImports,
        `${file} must not emit dynamic imports`,
      ).toEqual([]);
      for (const moduleId of builtChunk.moduleIds) {
        const repoRelativeId = repoRelative(moduleId);
        expect(
          verifierPrivateSourcePattern.test(repoRelativeId),
          `${file} unexpectedly bundled private module ${repoRelativeId}`,
        ).toBe(false);
        for (const pkg of studioPrivatePackages) {
          expect(
            repoRelativeId,
            `${file} unexpectedly bundled private package ${pkg} (${repoRelativeId})`,
          ).not.toContain(pkg);
        }
      }
      for (const pkg of studioPrivatePackages) {
        expect(
          builtChunk.code,
          `${file} should not bundle ${pkg}`,
        ).not.toContain(pkg);
      }
      expect(
        builtChunk.code,
        `${file} should not reference /api/auth/login`,
      ).not.toContain("/api/auth/login");
      expect(
        builtChunk.code,
        `${file} should not reference /api/games`,
      ).not.toContain("/api/games");
    }

    // Bundled sample `.tar` fixtures must be inlined into JS so zero external `.tar` assets are fetched.
    const externalTarAssets = [...closureFiles].filter((file) =>
      file.endsWith(".tar"),
    );
    expect(externalTarAssets).toEqual([]);
  });
});
