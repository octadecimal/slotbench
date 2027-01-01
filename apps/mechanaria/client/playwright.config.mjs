import process from "node:process";
import { defineConfig, devices } from "@playwright/test";

const port = process.env.MECHANARIA_CLIENT_E2E_PORT ?? "5274";
// Where the tests of a round start the server. They read it here too.
process.env.MECHANARIA_SERVER_E2E_PORT ??= "5275";
// These start a real server, most of them on that one port, so they run one after the other.
const withServer = [
  "**/round.test.ts",
  "**/round-turn.test.ts",
  "**/game-match.test.ts",
  "**/round-symbols.test.ts",
  "**/symbol-motion.test.ts",
  "**/special-win.test.ts",
  "**/page-icon.test.ts",
  // With ports of its own, and here so that no group gets long in CI.
  "**/win-dim.test.ts",
];
// Each test of these two groups starts a page and a server of its own, on per-worker ports.
const folderTests = ["**/folder-play.test.ts"];
const gameTests = [
  "**/falling-six.test.ts",
  "**/game-rotate.test.ts",
  "**/page-around-game.test.ts",
  "**/standalone-page.test.ts",
];
// The tests of the shared interface take as long as the rest of the games, so CI gives them
// a runner of their own.
const controlsTests = ["**/page-controls.test.ts"];
const winTests = ["**/win-sizes.test.ts"];
const boxTests = [
  "**/win-boxes.test.ts",
  "**/win-dim-turns.test.ts",
  "**/picture-budget.test.ts",
];
// The tests that skip a win and those of a quiet round are a group of their own, so that every
// group stays short in CI.
const skipTests = /skips cleanly at/;
const quietTests = /quiet rounds in the browser/;
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  ...(process.env.CI ? { reporter: "list" } : {}),
  // CI has no graphics card, so the processor draws every picture. With several tests
  // side by side, one picture and its comparison can take longer than the usual 5 seconds.
  expect: { timeout: 20_000 },
  timeout: 90_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: url,
    launchOptions: {
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
    // The size of the scene, so that one pixel of the page is one of the scene.
    viewport: { width: 1600, height: 900 },
  },
  projects: [
    {
      name: "pages",
      testIgnore: [
        ...withServer,
        ...folderTests,
        ...gameTests,
        ...controlsTests,
        ...winTests,
        ...boxTests,
      ],
    },
    { name: "server", testMatch: withServer, workers: 1 },
    {
      name: "folder",
      testMatch: folderTests,
      grepInvert: quietTests,
      workers: 2,
    },
    {
      name: "games",
      testMatch: gameTests,
      workers: 2,
      // The check of rotating plays each round more than once.
      timeout: 180_000,
    },
    {
      name: "controls",
      testMatch: controlsTests,
      workers: 2,
      // Auto plays many rounds in one test.
      timeout: 180_000,
    },
    { name: "wins", testMatch: winTests, workers: 1, timeout: 180_000 },
    {
      name: "boxes",
      testMatch: boxTests,
      grepInvert: skipTests,
      workers: 1,
    },
    {
      name: "skips",
      testMatch: [...boxTests, ...folderTests],
      grep: [skipTests, quietTests],
      workers: 1,
    },
  ],
  webServer: {
    command: "vite",
    env: {
      MECHANARIA_CLIENT_PORT: port,
      MECHANARIA_SERVER_PORT: process.env.MECHANARIA_SERVER_E2E_PORT,
    },
    url,
  },
});
