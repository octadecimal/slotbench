import { mustPass } from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createEngine } from "mechanaria-engine-core/walk";
import { checkGameFingerprint } from "mechanaria-engine-core/wire";
import { createNetwork } from "mechanaria-engine-frontend/systems/network";
import { checkFrontendErrors } from "./check-frontend.ts";
import type { PageGame } from "./game-files.ts";
import { scenesOf } from "./game-parts.ts";
import { registry } from "./registry.ts";
import { showFailure, startSystems } from "./start-systems.ts";
import { showStatus } from "./status-line.ts";

const report = (failure: unknown) => console.error(failure);

/** Checks a game document, or says everything that keeps it from running. */
function mustRun(files: PageGame) {
  const errors = checkFrontendErrors(files);
  if (errors.length === 0) return;
  const lines = errors.map(({ at, message }) => `${at}: ${message}`);
  throw new Error(lines.join("\n"));
}

/**
 * Runs a game on a page, with the server of that page. The page then needs nothing more:
 * the server says what happens, the engine shows it, and presses come from the player.
 */
export async function openGame(
  page: Document,
  loading: PageGame | Promise<PageGame>,
) {
  const line = page.querySelector<HTMLElement>('[role="status"]');
  if (!line) throw new Error("The page has no status line.");
  let files;
  let fingerprint;
  try {
    files = await loading;
    mustRun(files);
    ({ fingerprint } = mustPass(
      "The game's fingerprint",
      checkGameFingerprint({
        fingerprint: page.querySelector<HTMLMetaElement>(
          'meta[name="mechanaria-game"]',
        )?.content,
      }),
    ));
  } catch (error) {
    showFailure(page, error);
    throw error;
  }
  const { game } = files;
  page.title = game.title;
  page.querySelector("canvas")?.setAttribute("aria-label", game.title);
  const search = page.defaultView?.location.search ?? "";
  const wantsFps = /[?&]fps\b/.test(search);
  const wantsCheck = /[?&]check\b/.test(search);
  const drawListeners = new Set<(now: number) => void>();
  const systems = await startSystems(page, files, {
    bank: game.sounds,
    onStage: game.stage,
    plays: game.scenes,
    ...(wantsFps || wantsCheck
      ? {
          onDraw: () => {
            const now = performance.now();
            for (const listener of drawListeners) listener(now);
          },
        }
      : {}),
  });
  const { stage, assets, audio, clock, input } = systems;
  const network = createNetwork({
    clock: clock.system,
    storage: () => sessionStorage,
    report,
    game: {
      fingerprint,
      mathIdentity: game.math.identity,
      base: page.baseURI,
      failed(error) {
        input.stop();
        line.textContent = "";
        showFailure(page, error);
      },
    },
  });
  const graph = mustPass(
    "The frontend of the game",
    buildGraph({
      game,
      side: "frontend",
      libraries: registry,
      systems: [stage, assets, audio, clock, input, network],
      engineFields,
      scenes: scenesOf(files),
      report,
    }),
  );
  const engine = createEngine({ graph, clock: clock.system, report });
  input.running.listen((event) => {
    if (event === "skipPressed") engine.skip();
  });
  const model = graph.model.reader;
  showStatus({
    line,
    network: network.running,
    model,
    word(key) {
      // Before the first session, only the page knows a language.
      const spoken = model.read("session.language") as string;
      return game.text[spoken || page.documentElement.lang]?.[key] ?? key;
    },
  });
  if (wantsCheck) {
    try {
      sessionStorage.clear();
    } catch {
      // Ignore unavailable storage.
    }
  }
  network.start(engine);
  let stopFps: (() => void) | undefined;
  let stopCheck: (() => void) | undefined;
  if (wantsFps) {
    void import("./fps-overlay.ts").then(({ startFpsOverlay }) => {
      stopFps = startFpsOverlay({
        page,
        model,
        stage,
        onDraw: (fn) => {
          drawListeners.add(fn);
          return () => drawListeners.delete(fn);
        },
      });
    });
  }
  if (wantsCheck) {
    void import("./check-overlay.ts").then(({ startCheckOverlay }) => {
      stopCheck = startCheckOverlay({
        page,
        game,
        model,
        stage,
        onDraw: (fn) => {
          drawListeners.add(fn);
          return () => drawListeners.delete(fn);
        },
      });
    });
  }
  if (new URLSearchParams(search).get("measure") === "part2") {
    (page.defaultView as
      | (Window & { __mechanariaStageDraw?: () => void })
      | null)!.__mechanariaStageDraw = () => stage.draw();
  }
  return {
    model,
    stage: stage.running,
    corners: (ref: Parameters<typeof stage.corners>[0]) => stage.corners(ref),
    /** Closes the game. Another one needs a new canvas. */
    stop() {
      stopFps?.();
      stopCheck?.();
      drawListeners.clear();
      engine.stop();
      network.stop();
      input.stop();
      audio.stop();
      stage.stop();
      clock.stop();
      line.textContent = "";
    },
  };
}
