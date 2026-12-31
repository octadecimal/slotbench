import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { once } from "node:events";
import { createServer as createPortProbe } from "node:net";
import { join, relative } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { build, createLogger, createServer, resolveConfig } from "vite";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { file, repository } from "./settings.ts";
import { ask } from "./studio.test-support.ts";

// Before the settings are read: whoever runs the tests may have settings of their own.
vi.hoisted(() => {
  for (const setting of ["FILE", "PORT", "EDIT_PORT", "TRY_PORT"]) {
    delete globalThis.process.env[`MECHANARIA_STUDIO_${setting}`];
  }
});

const root = join(import.meta.dirname, "..");
const gameFile = relative(join(root, "../../.."), file);

afterEach(() => void vi.unstubAllEnvs());

it("opens Pocket Lines' own document unless it is told otherwise", () => {
  expect(gameFile).toBe(join("libs/mechanaria/games/pocket-lines/game.json"));
});

/**
 * Points `edit` at a copy of the game for one test, because it opens the file itself. No
 * test may reach the game's own file through it.
 */
async function editsACopy() {
  await mkdir(join(root, "node_modules"), { recursive: true });
  const folder = await mkdtemp(join(root, "node_modules", ".test-game-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const copy = join(folder, "game.json");
  await copyFile(file, copy);
  const path = relative(join(root, "../../.."), copy);
  vi.stubEnv("MECHANARIA_STUDIO_FILE", path);
  return path;
}

/** Prepares the studio's own server, without listening, and gives what it prints. */
async function printedBy(mode: string) {
  const customLogger = createLogger("silent");
  const printed: string[] = [];
  customLogger.info = (message) => printed.push(message);
  customLogger.warn = (message) => printed.push(message);
  const server = await createServer({
    root,
    mode,
    customLogger,
    cacheDir: "node_modules/.vite/test",
    optimizeDeps: { noDiscovery: true },
    server: { watch: null },
  });
  onTestFinished(() => server.close());
  return printed.join("\n");
}

it("opens a copy with dev, on its own port", async () => {
  vi.stubEnv("MECHANARIA_STUDIO_PORT", "5291");
  const printed = await printedBy("development");
  expect(printed).toContain(
    `Opened a fresh copy: ${join("apps/mechanaria/studio/.copy/5291/game.json")}`,
  );
  expect(printed).toContain(`Saving does not change ${gameFile}`);
});

it.each([undefined, ""])(
  "takes its own port for the setting %j",
  async (none) => {
    vi.stubEnv("MECHANARIA_STUDIO_PORT", none);
    vi.stubEnv("MECHANARIA_STUDIO_EDIT_PORT", none);
    const dev = await resolveConfig({ root }, "serve");
    const edit = await resolveConfig({ root, mode: "edit" }, "serve");
    expect([dev.server.port, edit.server.port]).toEqual([5283, 5284]);
  },
);

it.each(["0", "65536", "-1", "80.5", "1e3", " 80", "port"])(
  "does not start on the port %j",
  async (port) => {
    for (const [mode, name] of [
      ["development", "MECHANARIA_STUDIO_PORT"],
      ["edit", "MECHANARIA_STUDIO_EDIT_PORT"],
    ] as const) {
      vi.stubEnv(name, port);
      await expect(resolveConfig({ root, mode }, "serve")).rejects.toThrow(
        `${name} is "${port}"`,
      );
      vi.stubEnv(name, undefined);
    }
  },
);

it.each([
  [{ MECHANARIA_STUDIO_PORT: "5284" }, "dev and edit"],
  [{ MECHANARIA_STUDIO_EDIT_PORT: "5283" }, "dev and edit"],
  [
    { MECHANARIA_STUDIO_PORT: "5299", MECHANARIA_STUDIO_EDIT_PORT: "5299" },
    "dev and edit",
  ],
  [{ MECHANARIA_STUDIO_EDIT_PORT: "5285" }, "edit and try-save"],
  [{ MECHANARIA_STUDIO_TRY_PORT: "5283" }, "dev and try-save"],
])("starts nothing when two commands have one port: %j", async (set, which) => {
  for (const [name, port] of Object.entries(set)) vi.stubEnv(name, port);
  for (const mode of ["development", "edit"]) {
    await expect(resolveConfig({ root, mode }, "serve")).rejects.toThrow(
      `${which} have the same port`,
    );
  }
});

it.each([
  ["development", { port: 5284 }, "MECHANARIA_STUDIO_PORT"],
  ["edit", { port: 5283 }, "MECHANARIA_STUDIO_EDIT_PORT"],
  ["edit", { port: 5299 }, "MECHANARIA_STUDIO_EDIT_PORT"],
  // Vite would then take the next port when this one is in use.
  ["edit", { strictPort: false }, "MECHANARIA_STUDIO_EDIT_PORT"],
])(
  "does not start in %s with Vite's own option %j",
  async (mode, own, name) => {
    await expect(
      createServer({
        root,
        mode,
        logLevel: "silent",
        cacheDir: "node_modules/.vite/test",
        optimizeDeps: { noDiscovery: true },
        server: { ...own, watch: null },
      }).then((server) => server.close()),
    ).rejects.toThrow(`Set ${name} instead`);
  },
);

async function freePort() {
  const probe = createPortProbe().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  await promisify(probe.close.bind(probe))();
  if (!address || typeof address === "string") throw new Error("No test port.");
  return address.port;
}

it("serves what the page needs, and no other file of the repository", async () => {
  const port = await freePort();
  vi.stubEnv("MECHANARIA_STUDIO_PORT", String(port));
  const server = await createServer({
    root,
    logLevel: "silent",
    cacheDir: "node_modules/.vite/test-files",
    server: { watch: null },
  });
  onTestFinished(() => server.close());
  await server.listen();

  const at = (path: string) =>
    `/@fs/${join(repository, path).replaceAll("\\", "/").replace(/^\//, "")}`;
  const app = "apps/mechanaria/studio";
  for (const path of [
    "/",
    "/src/index.ts",
    "/src/storage.ts",
    "/e2e/pages/storage.html",
    "/@vite/client",
    at("libs/mechanaria/engine/core/src/contract/index.ts"),
  ]) {
    expect((await ask(port, { path })).status, path).toBe(200);
  }
  // The packages that the page's own code names, where Vite says they are.
  const { body } = await ask(port, { path: "/src/index.ts" });
  const packages = [...body.matchAll(/from "(\/[^"]*node_modules[^"]*)"/g)];
  expect(packages.length).toBeGreaterThan(0);
  for (const [, path = ""] of packages) {
    expect((await ask(port, { path })).status, path).toBe(200);
  }

  for (const path of [
    at("package.json"),
    at("AGENTS.md"),
    at("docs/plans.md"),
    at("apps/mechanaria/client/package.json"),
    at(`${app}/server/settings.ts`),
    at(`${app}/.copy/${port}/game.json`),
    at(`${app}/vite.config.mjs`),
    "/server/settings.ts",
    "/server/endpoint.ts",
    `/.copy/${port}/game.json`,
    "/vite.config.mjs",
    "/package.json",
  ]) {
    for (const query of ["", "?raw", "?import&raw", "?url", "?import"]) {
      const answer = await ask(port, { path: `${path}${query}` });
      expect.soft(answer.status, `${path}${query}`).toBe(403);
    }
  }
});

it.each([
  ["edit", "EDIT"],
  ["try-save", "TRY"],
] as const)("refuses the Vite editor route in %s", async (mode, setting) => {
  await editsACopy();
  const port = await freePort();
  vi.stubEnv(`MECHANARIA_STUDIO_${setting}_PORT`, String(port));
  const server = await createServer({
    root,
    mode,
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    server: { watch: null },
  });
  onTestFinished(() => server.close());
  await server.listen();
  for (const path of ["/__open-in-editor", "/__OPEN-IN-EDITOR/extra?probe"]) {
    expect((await ask(port, { path })).status, path).toBe(404);
  }
});

it("opens the file itself with edit, and says not to share it", async () => {
  const copy = await editsACopy();
  const printed = await printedBy("edit");
  expect(printed).toContain(`Opened the game's own file: ${copy}`);
  expect(printed).toContain("Do not share this server.");
});

it("keeps the port of edit apart from the one of dev", async () => {
  vi.stubEnv("MECHANARIA_STUDIO_PORT", undefined);
  vi.stubEnv("MECHANARIA_STUDIO_EDIT_PORT", undefined);
  const serverOf = async (mode: string) =>
    (await resolveConfig({ root, mode }, "serve")).server;

  const common = { host: "127.0.0.1", strictPort: true };
  expect(await serverOf("development")).toMatchObject({
    ...common,
    port: 5283,
  });
  expect(await serverOf("edit")).toMatchObject({ ...common, port: 5284 });
  // A setting made for dev must not bring edit to a port that is shared.
  vi.stubEnv("MECHANARIA_STUDIO_PORT", "5291");
  expect(await serverOf("edit")).toMatchObject({ ...common, port: 5284 });
});

it(
  "shows one changed line when the owner tries a save",
  { timeout: 60_000 },
  async () => {
    const before = await readFile(file);
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(root, "server/try-save.ts")],
      {
        env: {
          ...process.env,
          MECHANARIA_STUDIO_TRY_PORT: String(await freePort()),
        },
      },
    );
    const lines = stdout
      .split(/\r?\n/)
      .filter((line) => /^[-+](?![-+]{2})/.test(line));
    expect(lines).toEqual([
      '-          "stagger": 280',
      '+          "stagger": 290',
    ]);
    // Git, which comes last, knows nothing of the copy.
    expect(stdout.split("What Git sees")[1]).not.toContain(".copy");
    expect(await readFile(file)).toEqual(before);
  },
);

it("puts none of the server in a build", { timeout: 60_000 }, async () => {
  const built = await build({
    root,
    logLevel: "silent",
    build: {
      write: false,
      rolldownOptions: {
        // The storage is what could bring the server along, once the page uses it.
        input: ["index.html", "src/storage.ts"],
        preserveEntrySignatures: "strict",
      },
    },
  });
  if (!("output" in built)) throw new Error("The build has no single output.");
  const modules = built.output.flatMap((file) =>
    file.type === "chunk" ? file.moduleIds : [],
  );
  const own = modules
    .map((id) => relative(root, id).replaceAll("\\", "/"))
    .filter((id) => !id.startsWith(".."));
  expect(own).toContain("src/storage.ts");
  expect(own).toContain("src/page.tsx");
  expect(own.filter((id) => id.startsWith("server/"))).toEqual([]);
});
