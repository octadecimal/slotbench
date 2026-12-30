import { mustPass } from "mechanaria-engine-core/contract";
import { pageFeatures } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createEngine } from "mechanaria-engine-core/walk";
import { checkGameFingerprint } from "mechanaria-engine-core/wire";
import { createNetwork } from "mechanaria-engine-frontend/systems/network";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import { checkFrontendErrors } from "./check-frontend.ts";
import type { PageGame } from "./game-files.ts";
import { scenesOf } from "./game-parts.ts";
import type { PageBorders } from "./page-borders.ts";
import type { PageChrome } from "./page-chrome.ts";
import type { PageLoader } from "./page-loading.ts";
import type { ElementRef, PageRounds } from "./page-rounds.ts";
import { registry } from "./registry.ts";
import type { StandaloneResponder } from "./standalone-network.ts";
import { showFailure, startSystems } from "./start-systems.ts";
import { showStatus } from "./status-line.ts";

const report = (failure: unknown) => console.error(failure);

const CHOSEN_ROUND_NOTE =
  "The round buttons play an ordinary round with a chosen result.";
const FIRST_DRAW_TIMEOUT_MS = 10_000;

function collectProtectedRefs(files: PageGame): {
  readonly backgroundRef?: ElementRef;
  readonly protectedRefs: readonly ElementRef[];
} {
  const seen = new Set<string>();
  const refs: ElementRef[] = [];
  const add = (scene: string, element: string) => {
    const key = `${scene}:${element}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ scene, element });
  };
  const walk = (children: PageGame["game"]["frontend"]["children"]) => {
    for (const child of Object.values(children)) {
      if ("group" in child) {
        walk(child.group.children);
        continue;
      }
      for (const [key, target] of Object.entries(child.references)) {
        if (
          (key === "root" || key.endsWith(".root")) &&
          "scene" in target &&
          "element" in target
        ) {
          add(target.scene, target.element);
        }
      }
    }
  };
  walk(files.game.frontend.children);
  let backgroundRef: ElementRef | undefined;
  if (files.scene) {
    for (const element of files.scene.elements) {
      if (element.kind === "reels") add(files.scene.id, element.id);
      if (element.kind === "background" && !backgroundRef) {
        backgroundRef = { scene: files.scene.id, element: element.id };
      }
    }
  }
  return {
    ...(backgroundRef !== undefined && { backgroundRef }),
    protectedRefs: refs,
  };
}

/** Checks a game document, or says everything that keeps it from running. */
function mustRun(files: PageGame) {
  const errors = checkFrontendErrors(files);
  if (errors.length === 0) return;
  const lines = errors.map(({ at, message }) => `${at}: ${message}`);
  throw new Error(lines.join("\n"));
}

function nextPaint(page: Document): Promise<void> {
  const win = page.defaultView;
  if (!win || typeof win.requestAnimationFrame !== "function") {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    win.requestAnimationFrame(() => resolve());
  });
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

  let loader: PageLoader | undefined;
  let stopped = false;
  const cleanups: (() => void)[] = [];

  const teardownStarted = () => {
    let failure: unknown;
    let failed = false;
    for (const cleanup of cleanups.splice(0).toReversed()) {
      try {
        cleanup();
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }
    line.textContent = "";
    if (failed) throw failure;
  };

  const failStartup = (error: unknown) => {
    stopped = true;
    try {
      teardownStarted();
    } catch (cleanupError) {
      report(cleanupError);
    }
    if (loader) loader.fail();
    else showFailure(page, error);
  };

  try {
    const bootStyle = page.querySelector<HTMLElement>("#mechanaria-page-boot");
    if (bootStyle) {
      const poweredBy = bootStyle.getAttribute("data-powered-by") !== "false";
      const { openPageLoader } = await import("./page-loading.ts");
      loader = openPageLoader({ page, poweredBy });
    }

    const files = await loading;
    mustRun(files);
    const { fingerprint } = mustPass(
      "The game's fingerprint",
      checkGameFingerprint({
        fingerprint: page.querySelector<HTMLMetaElement>(
          'meta[name="mechanaria-game"]',
        )?.content,
      }),
    );

    const features = pageFeatures(files.page);
    if (features.loading && !loader) {
      const { openPageLoader } = await import("./page-loading.ts");
      loader = openPageLoader({ page, poweredBy: features.loading.poweredBy });
    }
    loader?.progress(0.1);

    const { game } = files;
    page.title = game.title;
    page.querySelector("canvas")?.setAttribute("aria-label", game.title);
    const search = page.defaultView?.location.search ?? "";
    const wantsFps = /[?&]fps\b/.test(search);
    const wantsCheck = /[?&]check\b/.test(search);
    const wantsProbe = /[?&]speed-probe\b/.test(search);
    const wantsProbeCheck = /[?&]speed-probe=check\b/.test(search);
    const useCheckEndpoints = wantsCheck || wantsProbeCheck;

    let borders: PageBorders | undefined;
    let chrome: PageChrome | undefined;
    let roundsUi: PageRounds | undefined;
    let standaloneResponder: StandaloneResponder | undefined;
    const standaloneHref = page.querySelector<HTMLMetaElement>(
      'meta[name="mechanaria-standalone"]',
    )?.content;
    const standaloneButtons =
      Boolean(standaloneHref) && !wantsCheck && !wantsProbe
        ? (features.recordedRounds ?? [])
        : [];
    const hasStandaloneRounds = standaloneButtons.length > 0;
    let chosenRound: string | undefined;
    let stageRef: PageStage | undefined;
    let lastBorderLook: string | null = null;
    const primarySceneId = Array.isArray(game.stage)
      ? (game.stage[0] ?? files.scene?.id)
      : files.scene?.id;
    const syncBorderLook = () => {
      if (!borders || !stageRef || !primarySceneId) return;
      const look = stageRef.running.read("look", {
        scene: primarySceneId,
      }) as string | null;
      if (look !== lastBorderLook) {
        lastBorderLook = look;
        borders.setLook(look);
      }
    };

    const canvas = page.querySelector("canvas");
    const isGraphicsLost = (): boolean => {
      if (!canvas) return true;
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      return gl !== null && gl.isContextLost();
    };
    let stageDrawn = false;
    let resolveFirstDraw: (() => void) | undefined;
    const onAfterDraw = () => {
      if (!stageDrawn && !isGraphicsLost()) {
        stageDrawn = true;
        const done = resolveFirstDraw;
        resolveFirstDraw = undefined;
        done?.();
      }
      syncBorderLook();
      roundsUi?.onStageDraw();
    };

    const waitForFirstDraw = (timeoutMs: number): Promise<void> => {
      if (stageDrawn) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          resolveFirstDraw = undefined;
          reject(
            new Error("The stage did not draw a first picture in time."),
          );
        }, timeoutMs);
        cleanups.push(() => {
          clearTimeout(timer);
          resolveFirstDraw = undefined;
        });
        resolveFirstDraw = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    };

    let requestedCheckRound: string | undefined;
    const standalonePromise = standaloneHref
      ? import("./standalone-network.ts").then(async (mod) => ({
          mod,
          data: await mod.loadStandaloneData(
            new URL(standaloneHref, page.baseURI).href,
          ),
        }))
      : undefined;

    const activeLoader = loader;
    const [systemsResult, standaloneResult] = await Promise.allSettled([
      startSystems(page, files, {
        bank: game.sounds,
        onStage: game.stage,
        plays: game.scenes,
        hasLoader: Boolean(activeLoader),
        ...(activeLoader && {
          onProgress: (value) => activeLoader.progress(value),
        }),
        ...((Boolean(activeLoader) ||
          features.borders ||
          hasStandaloneRounds) && {
          afterDraw: onAfterDraw,
        }),
      }),
      standalonePromise ?? Promise.resolve(undefined),
    ]);

    if (systemsResult.status === "fulfilled") {
      const started = systemsResult.value;
      cleanups.push(
        () => started.clock.stop(),
        () => started.stage.stop(),
        () => started.audio.stop(),
        () => started.input.stop(),
      );
      if (wantsCheck || Boolean(loader)) {
        // Block human spins until loading completes (and throughout `?check`).
        started.input.setUserInputBlocked(true);
      }
    }
    if (systemsResult.status === "rejected") throw systemsResult.reason;
    if (standaloneResult.status === "rejected") throw standaloneResult.reason;

    const systems = systemsResult.value;
    if (standaloneResult.value) {
      const { mod, data } = standaloneResult.value;
      standaloneResponder = mod.createStandaloneResponder({
        data,
        storage: () => sessionStorage,
        checkRoundName: () => requestedCheckRound,
        takeChosenRound: () => {
          const picked = chosenRound;
          chosenRound = undefined;
          return picked;
        },
      });
    }

    stageRef = systems.stage;
    if (features.borders) {
      const { startPageBorders } = await import("./page-borders.ts");
      borders = await startPageBorders({
        page,
        scene: files.scene,
        assets: systems.assets.system,
      });
      cleanups.push(() => borders?.stop());
      syncBorderLook();
    }
    if (
      features.fullscreen ||
      features.credit ||
      features.info ||
      hasStandaloneRounds
    ) {
      const { startPageChrome } = await import("./page-chrome.ts");
      const effectiveInfo =
        features.info ??
        (hasStandaloneRounds
          ? { title: game.title, summary: CHOSEN_ROUND_NOTE }
          : undefined);
      chrome = startPageChrome({
        page,
        fullscreen: features.fullscreen,
        credit: features.credit,
        ...(effectiveInfo !== undefined && { info: effectiveInfo }),
        ...(features.info !== undefined &&
          hasStandaloneRounds && { chosenRoundNote: CHOSEN_ROUND_NOTE }),
        initiallyHidden: Boolean(loader),
      });
      cleanups.push(() => chrome?.stop());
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

    const network = createNetwork({
      clock: clock.system,
      storage: () =>
        wantsCheck || wantsProbe ? ephemeralMemory : sessionStorage,
      report,
      ...(standaloneResponder && {
        get: standaloneResponder.get,
        post: standaloneResponder.post,
      }),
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
    cleanups.push(() => network.stop());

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
    cleanups.push(() => engine.stop());

    input.running.listen((event) => {
      if (event === "skipPressed") engine.skip();
    });
    const model = graph.model.reader;
    if (borders) {
      const activeBorders = borders;
      const unsubBorders = model.subscribe(["lifecycle"], () => {
        activeBorders.setRoundActive(model.read("lifecycle") !== "idle");
      });
      cleanups.push(unsubBorders);
    }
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

    if (hasStandaloneRounds) {
      const { startPageRounds } = await import("./page-rounds.ts");
      const { backgroundRef, protectedRefs } = collectProtectedRefs(files);
      const activeChrome = chrome;
      roundsUi = startPageRounds({
        page,
        buttons: standaloneButtons,
        model,
        stage,
        ...(backgroundRef !== undefined && { backgroundRef }),
        protectedRefs,
        queueRound: (round) => {
          chosenRound = round;
        },
        clearQueuedRound: () => {
          chosenRound = undefined;
        },
        triggerSpin: input.triggerSpin,
        ...(activeChrome?.infoDialog && {
          infoDialog: activeChrome.infoDialog,
          closeInfoDialog: () => activeChrome.closeInfo(true, true),
        }),
        initiallyHidden: Boolean(loader),
      });
      cleanups.push(() => roundsUi?.stop());
    }

    network.start(engine);

    const startLate = <Module>(
      load: Promise<Module>,
      start: (loaded: Module) => () => void,
    ) => {
      void load.then((loaded) => {
        if (stopped) return;
        cleanups.push(start(loaded));
      });
    };
    const startOverlays = () => {
      if (stopped) return;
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
            ...(standaloneResponder && {
              fetchPlan: standaloneResponder.fetchCheckPlan,
            }),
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
    };

    if (loader) {
      const activeLoader = loader;
      // Wait until the stage has actually drawn a visible picture behind the loader
      // before fading it out; fail cleanly after the limit if graphics never recover.
      void waitForFirstDraw(FIRST_DRAW_TIMEOUT_MS)
        .then(() => {
          if (stopped) return;
          return nextPaint(page);
        })
        .then(() => {
          if (stopped) return;
          return activeLoader.finish(() => {
            if (!stopped) {
              chrome?.show();
              roundsUi?.show();
            }
          });
        })
        .then(() => {
          if (stopped) return;
          chrome?.show();
          roundsUi?.show();
          if (!wantsCheck) input.setUserInputBlocked(false);
          startOverlays();
        })
        .catch((error: unknown) => {
          if (!stopped) failStartup(error);
        });
    } else {
      roundsUi?.show();
      startOverlays();
    }

    return {
      model,
      stage: stage.running,
      texts: () => stage.texts(),
      corners: (ref: Parameters<typeof stage.corners>[0]) => stage.corners(ref),
      /** Closes the game. Another one needs a new canvas. */
      stop() {
        if (stopped) return;
        stopped = true;
        loader?.close();
        teardownStarted();
      },
    };
  } catch (error) {
    failStartup(error);
    throw error;
  }
}
