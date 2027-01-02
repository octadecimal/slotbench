import { mustPass } from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createEngine } from "mechanaria-engine-core/walk";
import {
  checkGameFingerprint,
  type RoundValidator,
} from "mechanaria-engine-core/wire";
import { createNetwork } from "mechanaria-engine-frontend/systems/network";
import { checkFrontendErrors, frontendWorld } from "./check-frontend.ts";
import type { PageGame } from "./game-files.ts";
import { scenesOf } from "./game-parts.ts";
import { registry } from "./registry.ts";
import { showFailure, startSystems } from "./start-systems.ts";
import { showStatus } from "./status-line.ts";

const report = (failure: unknown) => console.error(failure);

/** Shared runtime helpers passed into the lazy `page-host` chunk without splitting `index`. */
const hostHelpers = {
  mustRun,
  frontendWorld,
  scenesOf,
  registry,
  showFailure,
  startSystems,
  showStatus,
};

export type HostHelpers = typeof hostHelpers;

/** Checks a game document, or says everything that keeps it from running. */
function mustRun(files: PageGame) {
  const errors = checkFrontendErrors(files);
  if (errors.length === 0) return;
  const lines = errors.map(({ at, message }) => `${at}: ${message}`);
  throw new Error(lines.join("\n"));
}

const openViaHost = async (
  page: Document,
  loading: PageGame | Promise<PageGame>,
) => {
  try {
    const { openPageGame } = await import("./page-host.ts");
    return await openPageGame(page, loading, hostHelpers);
  } catch (error) {
    report(error);
    showFailure(page, error);
    return undefined;
  }
};

/**
 * Runs a game on a page, with the server of that page. Games with `page.json` or standalone
 * metadata delegate lazily to `page-host.ts` so games without a page carry no page code.
 */
export async function openGame(
  page: Document,
  loading: PageGame | Promise<PageGame>,
) {
  if (
    page.querySelector(
      'link[href="./game/page.json"],meta[name="mechanaria-standalone"]',
    )
  ) {
    return openViaHost(page, loading);
  }

  const line = page.querySelector<HTMLElement>('[role="status"]');
  if (!line) throw new Error("The page has no status line.");
  let files;
  let fingerprint;
  let validateRound: RoundValidator | undefined;
  try {
    files = await loading;
    if (files.page !== undefined || files.rawPage !== undefined) {
      return await openViaHost(page, files);
    }
    mustRun(files);
    ({ fingerprint } = mustPass(
      "The game's fingerprint",
      checkGameFingerprint({
        fingerprint: page.querySelector<HTMLMetaElement>(
          'meta[name="mechanaria-game"]',
        )?.content,
      }),
    ));
    if (files.facts.events.includes("grid-transformed")) {
      validateRound = (await import("./cascade-rules.ts")).roundProblems;
    }
  } catch (error) {
    report(error);
    showFailure(page, error);
    return undefined;
  }
  const { game } = files;
  page.title = game.title;
  page.querySelector("canvas")?.setAttribute("aria-label", game.title);
  const search = page.defaultView?.location.search ?? "";
  const wantsFps = /[?&]fps\b/.test(search);
  const wantsCheck = /[?&]check\b/.test(search);
  const wantsProbe = /[?&]speed-probe\b/.test(search);
  const wantsProbeCheck = /[?&]speed-probe=check\b/.test(search);
  const useCheckEndpoints = wantsCheck || wantsProbeCheck;
  let systems;
  try {
    systems = await startSystems(page, files, {
      bank: game.sounds,
      limiter: game.limiter,
      onStage: game.stage,
      plays: game.scenes,
      handleFailure: false,
    });
  } catch (error) {
    report(error);
    showFailure(page, error);
    return undefined;
  }
  const { stage, assets, audio, clock, input } = systems;
  // `?check` and `?speed-probe` use an isolated in-memory store so every run starts a
  // fresh session without mutating or clearing the user's `sessionStorage`.
  const ephemeralStore = new Map<string, string>();
  const ephemeralMemory = {
    getItem: (key: string) => ephemeralStore.get(key) ?? null,
    setItem: (key: string, value: string) => {
      ephemeralStore.set(key, value);
    },
  };
  let requestedCheckRound: string | undefined;
  let checkUnsupportedError: Error | undefined;
  const checkUnsupportedListeners = new Set<(error: Error) => void>();
  const notifyCheckUnsupported = (error: Error) => {
    checkUnsupportedError = error;
    for (const listener of [...checkUnsupportedListeners]) listener(error);
  };
  const onCheckUnsupported = (listener: (error: Error) => void) => {
    if (checkUnsupportedError) {
      listener(checkUnsupportedError);
      return () => {};
    }
    checkUnsupportedListeners.add(listener);
    return () => void checkUnsupportedListeners.delete(listener);
  };
  if (wantsCheck) {
    // Human keyboard/pointer/button presses must do nothing during `?check`.
    input.setUserInputBlocked(true);
  }
  const network = createNetwork({
    clock: clock.system,
    storage: () =>
      wantsCheck || wantsProbe ? ephemeralMemory : sessionStorage,
    report,
    ...(validateRound && { validateRound }),
    ...(useCheckEndpoints && {
      check: {
        roundName: () => requestedCheckRound,
        unsupported: notifyCheckUnsupported,
      },
    }),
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
  network.start(engine);
  let stopped = false;
  const cleanups: (() => void)[] = [];
  const startLate = <Module>(
    load: Promise<Module>,
    start: (loaded: Module) => () => void,
  ) => {
    void load.then((loaded) => {
      if (stopped) return;
      cleanups.push(start(loaded));
    });
  };
  if (wantsFps) {
    startLate(import("./fps-overlay.ts"), ({ startFpsOverlay }) =>
      startFpsOverlay({ page, stage }),
    );
  }
  if (wantsCheck) {
    startLate(import("./check-overlay.ts"), ({ startCheckOverlay }) =>
      startCheckOverlay({
        page,
        model,
        stage,
        setCheckRound: (roundName) => {
          requestedCheckRound = roundName;
        },
        triggerSpin: input.triggerSpin,
        onCheckUnsupported,
      }),
    );
  }
  if (wantsProbe) {
    startLate(import("./speed-probe.ts"), ({ attachSpeedProbe }) =>
      attachSpeedProbe({
        page,
        model,
        stage,
        setCheckRound: (roundName) => {
          requestedCheckRound = roundName;
        },
        triggerSpin: input.triggerSpin,
      }),
    );
  }
  return {
    model,
    stage: stage.running,
    texts: () => stage.texts(),
    corners: (ref: Parameters<typeof stage.corners>[0]) => stage.corners(ref),
    ...(import.meta.env.DEV
      ? { motionState: (sceneId: string) => stage.motionState?.(sceneId) }
      : {}),
    /** Closes the game. Another one needs a new canvas. */
    stop() {
      if (stopped) return;
      stopped = true;
      let failure: unknown;
      let failed = false;
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
      cleanups.length = 0;
      engine.stop();
      network.stop();
      input.stop();
      audio.stop();
      stage.stop();
      clock.stop();
      line.textContent = "";
      if (failed) throw failure;
    },
  };
}
