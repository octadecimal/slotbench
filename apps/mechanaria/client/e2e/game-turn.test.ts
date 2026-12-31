import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { runTurnCheck } from "../make-game/turn-check.ts";
import { copyGame } from "./game-folder.ts";
import { freePort } from "./server.ts";

for (const source of ["pocket-lines", "sample-six"] as const) {
  test(`turn-check passes for ${source} loss round`, async () => {
    const temp = await mkdtemp(
      join(tmpdir(), `mechanaria-e2e-turn-${source}-`),
    );
    try {
      const folder = await copyGame(temp, source);
      const clientPort = Number(await freePort());
      const serverPort = Number(await freePort());
      const result = await runTurnCheck({
        gameFolder: folder,
        clientPort,
        serverPort,
        rounds: ["loss"],
        log() {},
      });
      expect(result.ok, result.lines.join("\n")).toBe(true);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
}
