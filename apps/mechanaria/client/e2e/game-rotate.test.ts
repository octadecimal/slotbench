import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  formatViewport,
  ROTATE_SIZE_PAIRS,
  runRotateCheck,
  type ViewportSize,
} from "../make-game/rotate-check.ts";
import { copyGame } from "./game-folder.ts";
import { freePort } from "./server.ts";

const phonePair = ROTATE_SIZE_PAIRS[0]!;
const desktopPair = ROTATE_SIZE_PAIRS[1]!;

async function withCopiedGame<T>(
  source: "pocket-lines" | "sample-six",
  run: (folder: string) => Promise<T>,
  options?: { readonly includePage?: boolean },
): Promise<T> {
  const temp = await mkdtemp(
    join(tmpdir(), `mechanaria-e2e-rotate-${source}-`),
  );
  try {
    const folder = await copyGame(temp, source);
    if (options?.includePage) {
      const srcPage = resolve(
        import.meta.dirname,
        `../../../../libs/mechanaria/games/${source}/page.json`,
      );
      if (existsSync(srcPage)) {
        await copyFile(srcPage, join(folder, "page.json"));
      }
    }
    return await run(folder);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function runCheck(
  gameFolder: string,
  options: {
    readonly rounds: readonly string[];
    readonly sizePairs?: readonly (readonly [ViewportSize, ViewportSize])[];
    readonly directions?: readonly (readonly [ViewportSize, ViewportSize])[];
    readonly maxRoundMs?: number;
    readonly injectFaultScript?: string;
    readonly artifactsDir?: string;
    readonly cpuThrottleRate?: number;
  },
) {
  const clientPort = Number(await freePort());
  const serverPort = Number(await freePort());
  return runRotateCheck({
    gameFolder,
    clientPort,
    serverPort,
    ...options,
    log() {},
  });
}

const positiveCases: readonly {
  readonly source: "pocket-lines" | "sample-six";
  readonly round: string;
  readonly direction: readonly [ViewportSize, ViewportSize];
}[] = [
  {
    source: "pocket-lines",
    round: "loss",
    direction: [desktopPair[1], desktopPair[0]],
  },
  {
    source: "pocket-lines",
    round: "loss",
    direction: [desktopPair[0], desktopPair[1]],
  },
  {
    source: "pocket-lines",
    round: "win",
    direction: [phonePair[1], phonePair[0]],
  },
  {
    source: "pocket-lines",
    round: "win",
    direction: [phonePair[0], phonePair[1]],
  },
  {
    source: "sample-six",
    round: "loss",
    direction: [phonePair[1], phonePair[0]],
  },
  {
    source: "sample-six",
    round: "loss",
    direction: [phonePair[0], phonePair[1]],
  },
  {
    source: "sample-six",
    round: "small-win",
    direction: [desktopPair[1], desktopPair[0]],
  },
  {
    source: "sample-six",
    round: "small-win",
    direction: [desktopPair[0], desktopPair[1]],
  },
];

for (const { source, round, direction } of positiveCases) {
  test(`rotate-check passes for ${source} ${round} ending in ${formatViewport(direction[1])}`, async () => {
    await withCopiedGame(source, async (folder) => {
      const result = await runCheck(folder, {
        rounds: [round],
        directions: [direction],
      });
      expect(result.ok, result.lines.join("\n")).toBe(true);
      expect(result.lines).toHaveLength(1);
    });
  });
}

test("rotate-check catches a black landscape at rest in a game with page.json while portrait stays intact", async () => {
  await withCopiedGame(
    "sample-six",
    async (folder) => {
      expect(existsSync(join(folder, "page.json"))).toBe(true);
      const scenePath = join(folder, "scene", "scene.json");
      const scene = JSON.parse(await readFile(scenePath, "utf8")) as {
        layouts: {
          landscape: { placements: Record<string, { visible: boolean }> };
        };
      };
      for (const placement of Object.values(
        scene.layouts.landscape.placements,
      )) {
        placement.visible = false;
      }
      await writeFile(scenePath, JSON.stringify(scene));

      const artifactsDir = await mkdtemp(
        join(tmpdir(), "mechanaria-e2e-rotate-diff-"),
      );
      try {
        const result = await runCheck(folder, {
          rounds: ["loss"],
          sizePairs: [phonePair],
          artifactsDir,
        });
        expect(result.ok).toBe(false);
        const failLine = result.lines.find(
          (line) =>
            line.includes("round loss, 844 x 390:") &&
            line.includes("empty or all black"),
        );
        expect(failLine, result.lines.join("\n")).toBeDefined();
        const savedDir = join(artifactsDir, "loss-844x390");
        expect(failLine).toContain(savedDir);
        expect(existsSync(join(savedDir, "baseline.png"))).toBe(true);
        expect(existsSync(join(savedDir, "rotated.png"))).toBe(true);
        expect(existsSync(join(savedDir, "diff.png"))).toBe(true);
        expect(
          result.lines.some(
            (line) =>
              line.includes("round loss, 390 x 844:") && line.includes(": ok"),
          ),
          result.lines.join("\n"),
        ).toBe(true);
      } finally {
        await rm(artifactsDir, { recursive: true, force: true });
      }
    },
    { includePage: true },
  );
});

test("rotate-check catches a resting picture changed only after rotating", async () => {
  await withCopiedGame("pocket-lines", async (folder) => {
    const artifactsDir = await mkdtemp(
      join(tmpdir(), "mechanaria-e2e-rotate-diff-"),
    );
    try {
      const result = await runCheck(folder, {
        rounds: ["loss"],
        directions: [[phonePair[1], phonePair[0]]],
        artifactsDir,
        injectFaultScript: `
          window.addEventListener("resize", () => {
            const canvas = document.querySelector("canvas");
            if (canvas) canvas.style.opacity = "0.2";
          });
        `,
      });
      expect(result.ok).toBe(false);
      const failLine = result.lines.find((line) =>
        line.includes("differs from opening in that layout"),
      );
      expect(failLine, result.lines.join("\n")).toBeDefined();
      const savedDir = join(artifactsDir, "loss-390x844");
      expect(failLine).toContain(savedDir);
      expect(existsSync(join(savedDir, "baseline.png"))).toBe(true);
      expect(existsSync(join(savedDir, "rotated.png"))).toBe(true);
      expect(existsSync(join(savedDir, "diff.png"))).toBe(true);
    } finally {
      await rm(artifactsDir, { recursive: true, force: true });
    }
  });
});

test("rotate-check catches an extra non-spin request caused by rotating", async () => {
  await withCopiedGame("pocket-lines", async (folder) => {
    const result = await runCheck(folder, {
      rounds: ["loss"],
      directions: [[phonePair[1], phonePair[0]]],
      injectFaultScript: `
        let fired = false;
        window.addEventListener("resize", () => {
          if (fired) return;
          fired = true;
          void fetch("/src/mark.svg");
        });
      `,
    });
    expect(result.ok).toBe(false);
    expect(
      result.lines.some((line) => line.includes("GET /src/mark.svg")),
      result.lines.join("\n"),
    ).toBe(true);
  });
});

test("rotate-check catches a console error caused by rotating", async () => {
  await withCopiedGame("pocket-lines", async (folder) => {
    const result = await runCheck(folder, {
      rounds: ["loss"],
      directions: [[phonePair[1], phonePair[0]]],
      injectFaultScript: `
        let fired = false;
        window.addEventListener("resize", () => {
          if (fired) return;
          fired = true;
          console.error("broken after rotation");
        });
      `,
    });
    expect(result.ok).toBe(false);
    expect(
      result.lines.some((line) =>
        line.includes("console error after rotating: broken after rotation"),
      ),
      result.lines.join("\n"),
    ).toBe(true);
  });
});

test("rotate-check catches a shifted step caused by rotating", async () => {
  await withCopiedGame("pocket-lines", async (folder) => {
    const result = await runCheck(folder, {
      rounds: ["loss"],
      directions: [[phonePair[1], phonePair[0]]],
      injectFaultScript: `
        let shifted = false;
        window.addEventListener("resize", () => {
          if (shifted) return;
          const steps = globalThis.__rotateSteps;
          if (Array.isArray(steps) && steps.length > 0) {
            shifted = true;
            steps[0].atMs += 50;
          }
        });
      `,
    });
    expect(result.ok).toBe(false);
    expect(
      result.lines.some(
        (line) =>
          line.includes("step #") && line.includes("shifted after rotation"),
      ),
      result.lines.join("\n"),
    ).toBe(true);
  });
});

test("rotate-check catches a shifted sound caused by rotating", async () => {
  await withCopiedGame("pocket-lines", async (folder) => {
    const result = await runCheck(folder, {
      rounds: ["loss"],
      directions: [[phonePair[1], phonePair[0]]],
      injectFaultScript: `
        let armed = false;
        let delayed = false;
        window.addEventListener("resize", () => {
          armed = true;
        });
        const origStart = Reflect.get(AudioBufferSourceNode.prototype, "start");
        Reflect.set(AudioBufferSourceNode.prototype, "start", function (...args) {
          if (armed && !delayed) {
            delayed = true;
            setTimeout(() => {
              Reflect.apply(origStart, this, args);
            }, 50);
            return;
          }
          return Reflect.apply(origStart, this, args);
        });
      `,
    });
    expect(result.ok).toBe(false);
    expect(
      result.lines.some(
        (line) =>
          line.includes("the sound ") &&
          line.includes("shifted after rotation"),
      ),
      result.lines.join("\n"),
    ).toBe(true);
  });
});

test("rotate-check catches a round that never reaches idle", async () => {
  await withCopiedGame("pocket-lines", async (folder) => {
    const gamePath = join(folder, "game.json");
    const game = JSON.parse(await readFile(gamePath, "utf8")) as {
      frontend: { orchestrations: Record<string, unknown> };
    };
    game.frontend.orchestrations["hangAfterRound"] = {
      title: "Hang after round",
      phase: "main",
      on: { round: "round-completed" },
      do: [{ block: "wait-for-time", ms: 60_000 }],
    };
    await writeFile(gamePath, JSON.stringify(game));

    const result = await runCheck(folder, {
      rounds: ["loss"],
      directions: [[phonePair[1], phonePair[0]]],
      maxRoundMs: 2500,
    });
    expect(result.ok).toBe(false);
    expect(
      result.lines.some((line) => line.includes("did not reach idle")),
      result.lines.join("\n"),
    ).toBe(true);
  });
});
