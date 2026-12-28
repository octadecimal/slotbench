import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

// The real rule, on temporary projects of two products in a real Nx workspace.
// Windows can name the folder in its short form, which ESLint and Nx take for another.
const root = realpathSync.native(
  mkdtempSync(join(tmpdir(), "product-boundaries-")),
);
after(() => rmSync(root, { recursive: true, force: true }));

const lint = fileURLToPath(new URL("..", import.meta.url));

function write(path: string, content: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}
function link(name: string, target: string) {
  const path = join(root, "node_modules", name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, "junction");
}
function project(folder: string, name: string, product: string) {
  write(
    `${folder}/project.json`,
    JSON.stringify({ name, tags: [`product:${product}`] }),
  );
  write(
    `${folder}/package.json`,
    JSON.stringify({ name, type: "module", exports: "./src/index.js" }),
  );
  write(`${folder}/src/index.js`, "export const part = 1;\n");
  write(
    `${folder}/eslint.config.js`,
    `import { productBoundaries } from "@slotbench/lint/product-boundaries";
export default productBoundaries("${product}");
`,
  );
  link(name, join(root, folder));
}
function run(script: string, ...args: string[]) {
  return execFileSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !/^NX_/i.test(name)),
      ),
      NX_DAEMON: "false",
    },
  });
}

const otherProduct =
  /^A project tagged with "product:(one|shared)" can only depend on libs tagged with /;
const byPath = /^Projects cannot be imported by a relative or absolute path/;

const one = "libs/one/game";
const reader = "libs/shared/reader";
const animatica = "apps/animatica";
const motionPixi =
  "Only apps/animatica/src/live-picture and apps/animatica/trials/motion/src/player-mount may import";
const bypasses = [
  'export * from "../../../libs/shared/motion/src/pixi/index.js";',
  'export * from "../../../libs/shared/motion/dist/pixi/index.js";',
  'export * from "../../../libs/shared/motion/dist/../src/pixi/index.js";',
  'export type Renderer = import("@slotbench/motion/pixi").RigLayer;',
  "export const load = () => import(`@slotbench/motion/pixi`);",
  "export const load = (name: string) => import(name);",
  "export const drawing = require(`@slotbench/motion/pixi`);",
  "export const load = (name: string) => require(name);",
  'import drawing = require("@slotbench/motion/pixi"); export { drawing };',
];
const cases: readonly (readonly [
  what: string,
  from: string,
  imported: string,
  refused?: RegExp,
])[] = [
  ["its own product", one, "one-math"],
  ["a shared library", one, "shared-reader"],
  ["another product", one, "two-game", otherProduct],
  ["its own product by path", one, "../../../../libs/one/math/src/index.js"],
  ["a document of its own product", one, "../../../../docs/one/table.js"],
  [
    "a shared library by path",
    one,
    "../../../../libs/shared/reader/src/index.js",
  ],
  [
    "another product by path",
    one,
    "../../../../libs/two/game/src/index.js",
    byPath,
  ],
  [
    "another product by a path through a shared library",
    one,
    "../../../../libs/shared/../two/game/src/index.js",
    byPath,
  ],
  ["a script of the workspace", one, "../../../../scripts/ci/tool.js"],
  ["another shared library", reader, "shared-parts"],
  ["a product into a shared library", reader, "one-math", otherProduct],
];

await test("a project imports only its own product and shared libraries", async (t) => {
  write("nx.json", '{ "neverConnectToCloud": true }');
  write("package.json", '{ "name": "temporary", "private": true }');
  write("scripts/ci/tool.js", "export const part = 1;\n");
  write("docs/one/table.js", "export const part = 1;\n");
  for (const name of [
    "@nx/devkit",
    "@nx/eslint-plugin",
    "eslint",
    "nx",
    "typescript-eslint",
  ]) {
    link(name, join(lint, "node_modules", name));
  }
  link("@slotbench/lint", lint);
  project(one, "one-game", "one");
  project("libs/one/math", "one-math", "one");
  project("libs/two/game", "two-game", "two");
  project(reader, "shared-reader", "shared");
  project("libs/shared/parts", "shared-parts", "shared");
  project(animatica, "animatica", "animatica");
  write(
    `${animatica}/eslint.config.js`,
    `
    import tseslint from "typescript-eslint";
    import { productBoundaries } from "@slotbench/lint/product-boundaries";
    export default [
      ...productBoundaries("animatica"),
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
    ];
  `,
  );
  for (const [i, code] of bypasses.entries())
    write(`${animatica}/src/bypass-${i}.ts`, code);
  write(
    `${animatica}/src/live-picture.ts`,
    'export * from "@slotbench/motion/pixi";',
  );
  write(
    `${animatica}/trials/motion/src/player-mount.ts`,
    'export * from "@slotbench/motion/pixi";',
  );
  write(
    `${animatica}/src/forbidden.js`,
    'export const load = () => import("@slotbench/motion/pixi");',
  );
  write(
    `${animatica}/src/views/live-picture.ts`,
    'export * from "@slotbench/motion/pixi";',
  );
  for (const [index, [, from, imported]] of cases.entries()) {
    write(`${from}/src/case-${index}.js`, `export * from "${imported}";\n`);
  }
  write(
    "lint.mjs",
    `import { ESLint } from "eslint";
const found = {};
for (const folder of ${JSON.stringify([one, reader])}) {
  const eslint = new ESLint({ cwd: ${JSON.stringify(root)} + "/" + folder });
  for (const { filePath, messages } of await eslint.lintFiles("src/case-*.js")) {
    found[/case-(\\d+)/.exec(filePath)[1]] = messages.map(({ message }) => message);
  }
}
const animatica = new ESLint({ cwd: ${JSON.stringify(join(root, animatica))} });
for (const { filePath, messages } of await animatica.lintFiles(["src/live-picture.ts", "trials/motion/src/player-mount.ts", "src/forbidden.js", "src/views/live-picture.ts", "src/bypass-*.ts"])) {
  found[filePath.replaceAll("\\\\", "/").split("/src/").at(-1)] = messages.map(({ message }) => message);
}
console.log("found" + JSON.stringify(found));
`,
  );

  await t.test("fails when Nx has not read the workspace", () => {
    assert.throws(() => run("lint.mjs"), /ProjectGraph/);
  });

  run(fileURLToPath(import.meta.resolve("nx")), "graph", "--file=graph.json");
  const output = run("lint.mjs");
  const found = JSON.parse(
    output.slice(output.lastIndexOf("found{") + 5),
  ) as Record<string, string[]>;
  await t.test(
    "only the Animatica app's live-picture module can import drawing",
    () => {
      assert.deepEqual(found["live-picture.ts"], []);
      assert.deepEqual(found["player-mount.ts"], []);
      for (const [i, code] of bypasses.entries())
        assert.ok(
          found[`bypass-${i}.ts`]?.some((message) =>
            message.includes(motionPixi),
          ),
          code,
        );
      assert.match(found["forbidden.js"]?.[0] ?? "", new RegExp(motionPixi));
      assert.match(
        found["views/live-picture.ts"]?.[0] ?? "",
        new RegExp(motionPixi),
      );
    },
  );
  for (const [index, [what, , , refused]] of cases.entries()) {
    await t.test(`${refused ? "refuses" : "allows"} ${what}`, () => {
      const messages = found[index];
      assert.ok(messages, "was not linted");
      if (!refused) return assert.deepEqual(messages, []);
      assert.equal(messages.length, 1, messages.join("\n"));
      assert.match(messages[0] ?? "", refused);
    });
  }
});
