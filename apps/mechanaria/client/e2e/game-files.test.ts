import { request as rawRequest } from "node:http";
import { execFile } from "node:child_process";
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
import { preview } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const pocket = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/pocket-lines/", import.meta.url),
);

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
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const ask = rawRequest(address, { path }, (answer) => {
        answer.resume();
        resolve(answer.statusCode);
      });
      ask.on("error", reject);
      ask.end();
    });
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
      const workbench = await request.get(new URL("/workbench.html", url).href);
      expect(await workbench.text()).toContain('id="recorded-rounds"');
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
  } finally {
    await rm(directory, { recursive: true });
  }
});
