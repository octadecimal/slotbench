import { mustPass } from "mechanaria-engine-core/contract";
import { checkPage, pageFeatures } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createEngine } from "mechanaria-engine-core/walk";
import { checkGameFingerprint } from "mechanaria-engine-core/wire";
import { createNetwork } from "mechanaria-engine-frontend/systems/network";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import type { PageGame } from "./game-files.ts";
import type { HostHelpers } from "./open-game.ts";
import { controlsErrors, ROUND_MS } from "./page-controls-check.ts";
import type { PageBorders } from "./page-borders.ts";
import type { PageChrome } from "./page-chrome.ts";
import type { PageControls } from "./page-controls.ts";
import type { PageLoader } from "./page-loading.ts";
import type { ElementRef, PageRounds } from "./page-rounds.ts";
import type { StandaloneResponder, TabStorage } from "./standalone-network.ts";

const report = (failure: unknown) => console.error(failure);

const CHOSEN_ROUND_NOTE =
  "The round buttons play an ordinary round with a chosen result.";
const FIRST_DRAW_TIMEOUT_MS = 10_000;
const MAX_LOADER_START_TRIES = 6;

function createGuardedStorage(getRaw: () => TabStorage): TabStorage {
  const memory = new Map<string, string>();
  let refused = false;
  let warned = false;
  const warnOnce = (error: unknown) => {
    refused = true;
    if (warned) return;
    warned = true;
    console.warn(
      "Tab storage refused session persistence; continuing in memory.",
      error,
    );
  };
  return {
    getItem(key) {
      if (refused) return memory.get(key) ?? null;
      try {
        const value = getRaw().getItem(key);
        if (value !== null) memory.set(key, value);
        return value;
      } catch (error) {
        warnOnce(error);
        return memory.get(key) ?? null;
      }
    },
    setItem(key, value) {
      memory.set(key, value);
      if (refused) return;
      try {
        getRaw().setItem(key, value);
      } catch (error) {
        warnOnce(error);
      }
    },
  };
}

function nextPaint(page: Document, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  const win = page.defaultView;
  if (!win || typeof win.requestAnimationFrame !== "function") {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      win.cancelAnimationFrame(rafId);
      resolve();
    };
    const rafId = win.requestAnimationFrame(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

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
      if (element.kind === "reels" || element.id === "game-logo") {
        add(files.scene.id, element.id);
      }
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

export async function openPageGame(
  page: Document,
  loading: PageGame | Promise<PageGame>,
  helpers: HostHelpers,
) {
  const {
    mustRun,
    frontendWorld,
    scenesOf,
    registry,
    showFailure,
    startSystems,
    showStatus,
  } = helpers;
  const line = page.querySelector<HTMLElement>('[role="status"]');
  if (!line) throw new Error("The page has no status line.");

  const hostAbort = new AbortController();
  const { signal } = hostAbort;
  let loader: PageLoader | undefined;
  let loaderClosed = false;
  let openLoaderFactory: (() => PageLoader) | undefined;
  let stopped = false;
  const cleanups: (() => void)[] = [];

  const teardownStarted = () => {
    hostAbort.abort();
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
    if (stopped) return;
    stopped = true;
    try {
      teardownStarted();
    } catch (cleanupError) {
      report(cleanupError);
    }
    if (loader && !loaderClosed) {
      loader.fail();
    } else if (openLoaderFactory) {
      loader = openLoaderFactory();
      loaderClosed = false;
      loader.fail();
    } else {
      showFailure(page, error);
    }
  };

  try {
    const bootStyle = page.querySelector<HTMLElement>("#mechanaria-page-boot");
    if (bootStyle) {
      const poweredBy = bootStyle.getAttribute("data-powered-by") !== "false";
      const { openPageLoader } = await import("./page-loading.ts");
      openLoaderFactory = () => openPageLoader({ page, poweredBy });
      loader = openLoaderFactory();
    }

    const loaded = await loading;
    const files: PageGame =
      loaded.page === undefined && loaded.rawPage !== undefined
        ? {
            ...loaded,
            page: mustPass("The page", checkPage(loaded.rawPage)),
          }
        : loaded;
    mustRun(files);
    const refused = controlsErrors(files, frontendWorld, scenesOf(files));
    if (refused.length > 0) {
      const lines = refused.map(({ at, message }) => `${at}: ${message}`);
      throw new Error(lines.join("\n"));
    }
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
      const poweredBy = features.loading.poweredBy;
      openLoaderFactory = () => openPageLoader({ page, poweredBy });
      loader = openLoaderFactory();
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
    let controls: PageControls | undefined;
    let roundsUi: PageRounds | undefined;
    let standaloneResponder: StandaloneResponder | undefined;
    const standaloneHref = page.querySelector<HTMLMetaElement>(
      'meta[name="mechanaria-standalone"]',
    )?.content;
    // Show recorded-round buttons on standalone pages, and also (disabled) during `?check`
    // and `?speed-probe` so measurements and checks exercise all parts of the page.
    const showRoundsButtons =
      Boolean(standaloneHref) || wantsProbe || wantsCheck;
    const standaloneButtons = showRoundsButtons
      ? (features.recordedRounds ?? [])
      : [];
    const hasStandaloneRounds = standaloneButtons.length > 0;
    let chosenRound: string | undefined;
    const stageBox: { current?: PageStage } = {};
    let lastBorderLook: string | null = null;
    const primarySceneId = Array.isArray(game.stage)
      ? (game.stage[0] ?? files.scene?.id)
      : files.scene?.id;
    const syncBorderLook = () => {
      if (!borders || !stageBox.current || !primarySceneId) return;
      const look = stageBox.current.running.read("look", {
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
    // Register context-loss listener BEFORE startSystems so losing WebGL at any point
    // during startup invalidates any earlier drawn frame until a fresh restored draw occurs.
    canvas?.addEventListener(
      "webglcontextlost",
      () => {
        stageDrawn = false;
        if (!loaderClosed) loader?.abortFade();
      },
      { signal },
    );
    const isStageReady = (): boolean => stageDrawn && !isGraphicsLost();
    const onAfterDraw = () => {
      if (!isGraphicsLost()) {
        stageDrawn = true;
        const done = resolveFirstDraw;
        resolveFirstDraw = undefined;
        done?.();
      }
      syncBorderLook();
      chrome?.onStageDraw();
      roundsUi?.onStageDraw();
    };

    const waitForFirstDraw = (timeoutMs: number): Promise<void> => {
      if (isStageReady()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          resolveFirstDraw = undefined;
          reject(new Error("The stage did not draw a first picture in time."));
        }, timeoutMs);
        const onAbort = () => {
          clearTimeout(timer);
          resolveFirstDraw = undefined;
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        resolveFirstDraw = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
      });
    };

    let requestedCheckRound: string | undefined;
    const guardedTabStorage = createGuardedStorage(() => sessionStorage);
    const standalonePromise = standaloneHref
      ? import("./standalone-network.ts").then(async (mod) => ({
          mod,
          data: await mod.loadStandaloneData(
            new URL(standaloneHref, page.baseURI).href,
            signal,
            files.facts.grid,
            files.facts.events,
          ),
        }))
      : undefined;

    const cascadeRulesPromise = files.facts.events.includes("grid-transformed")
      ? import("./cascade-rules.ts").then((mod) => mod.roundProblems)
      : undefined;

    const activeLoader = loader;
    const [systemsResult, standaloneResult, cascadeRulesResult] =
      await Promise.allSettled([
        startSystems(page, files, {
          bank: game.sounds,
          onStage: game.stage,
          plays: game.scenes,
          handleFailure: false,
          ...(activeLoader && {
            onProgress: (value) => activeLoader.progress(value),
          }),
          ...((Boolean(activeLoader) ||
            features.borders ||
            features.fullscreen ||
            features.credit ||
            features.info ||
            features.controls ||
            hasStandaloneRounds) && {
            afterDraw: onAfterDraw,
          }),
        }),
        standalonePromise ?? Promise.resolve(undefined),
        cascadeRulesPromise ?? Promise.resolve(undefined),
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
        started.input.setUserInputBlocked(true);
      }
    }
    if (systemsResult.status === "rejected") throw systemsResult.reason;
    if (standaloneResult.status === "rejected") throw standaloneResult.reason;
    if (cascadeRulesResult.status === "rejected")
      throw cascadeRulesResult.reason;
    const validateRound = cascadeRulesResult.value;

    const systems = systemsResult.value;
    if (standaloneResult.value) {
      const { mod, data } = standaloneResult.value;
      standaloneResponder = mod.createStandaloneResponder({
        data,
        expectedGrid: files.facts.grid,
        expectedEvents: files.facts.events,
        storage: () => guardedTabStorage,
        checkRoundName: () => requestedCheckRound,
        takeChosenRound: () => {
          const picked = chosenRound;
          chosenRound = undefined;
          return picked;
        },
      });
    }

    stageBox.current = systems.stage;
    if (features.borders) {
      const { startPageBorders } = await import("./page-borders.ts");
      borders = await startPageBorders({
        page,
        scene: files.scene,
        assets: systems.assets.system,
        signal,
      });
      cleanups.push(() => borders?.stop());
      syncBorderLook();
    }
    const { backgroundRef, protectedRefs } = collectProtectedRefs(files);
    // The shared interface has its own credit, full screen and rules.
    if (
      !features.controls &&
      (features.fullscreen ||
        features.credit ||
        features.info ||
        hasStandaloneRounds)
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
        fallbackTitle: game.title,
        ...(features.info !== undefined &&
          hasStandaloneRounds && { chosenRoundNote: CHOSEN_ROUND_NOTE }),
        initiallyHidden: Boolean(loader),
        stage: systems.stage,
        ...(backgroundRef !== undefined && { backgroundRef }),
        protectedRefs,
        onLayout: () => roundsUi?.layout(),
      });
      cleanups.push(() => chrome?.stop());
    }

    const { stage, assets, audio, clock, input } = systems;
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
        wantsCheck || wantsProbe ? ephemeralMemory : guardedTabStorage,
      report,
      ...(validateRound && { validateRound }),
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
          failStartup(error);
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
        const spoken = model.read("session.language") as string;
        return game.text[spoken || page.documentElement.lang]?.[key] ?? key;
      },
    });

    // With the shared interface no round is over before the next bet may be placed, also
    // when something else than its button asks for the spin.
    const played: typeof engine = features.controls
      ? {
          ...engine,
          start: ({ rules, ...session }) =>
            engine.start({
              ...session,
              rules: {
                ...rules,
                minimumSpinMs: Math.max(rules.minimumSpinMs, ROUND_MS),
              },
            }),
        }
      : engine;

    if (features.controls) {
      const { startPageControls } = await import("./page-controls.ts");
      if (!canvas) throw new Error("The page has no canvas.");
      controls = startPageControls({
        page,
        canvas,
        title: game.title,
        ...(features.info && { info: features.info }),
        ...(hasStandaloneRounds && { note: CHOSEN_ROUND_NOTE }),
        model,
        input,
        network: network.running,
        targets: graph.scope.targets,
        audio,
        sounds: game.sounds,
        ...(files.page?.spinSound !== undefined && {
          spinSound: files.page.spinSound,
        }),
        clock: clock.system,
        storage: createGuardedStorage(() => localStorage),
        locked: wantsCheck || wantsProbe,
        ...(standaloneResponder && {
          startOver: () => played.start(standaloneResponder.startOver()),
        }),
      });
      cleanups.push(() => controls?.stop());
      if (!loader) controls.show();
    }

    if (hasStandaloneRounds) {
      const { startPageRounds } = await import("./page-rounds.ts");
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
          closeInfoDialog: (by) => activeChrome.closeInfo(true, true, by),
        }),
        ...(controls && {
          infoDialog: controls.extras,
          closeInfoDialog: controls.closePanel,
        }),
        disabled: wantsCheck || wantsProbe,
        blocked: Boolean(loader),
        initiallyHidden: Boolean(loader),
      });
      cleanups.push(() => roundsUi?.stop());
    }

    network.start(played);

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
      void (async () => {
        try {
          for (
            let attempt = 0;
            !stopped && attempt < MAX_LOADER_START_TRIES;
            attempt += 1
          ) {
            await waitForFirstDraw(FIRST_DRAW_TIMEOUT_MS);
            if (stopped) return;
            await nextPaint(page, signal);
            if (stopped) return;
            if (!isStageReady()) continue;
            const completed = await activeLoader.finish(() => {
              if (!stopped) {
                chrome?.show();
                controls?.show();
                roundsUi?.show();
              }
            }, isStageReady);
            if (stopped) return;
            if (!completed) {
              // Graphics were lost before fade completed; retry once a live draw returns.
              continue;
            }
            if (!isStageReady()) {
              // Graphics were lost right as fade completed; wait for a live restored draw.
              await waitForFirstDraw(FIRST_DRAW_TIMEOUT_MS);
              if (stopped) return;
            }
            loaderClosed = true;
            chrome?.show();
            controls?.show();
            roundsUi?.show();
            if (!wantsCheck) {
              input.setUserInputBlocked(false);
              roundsUi?.setBlocked(false);
            }
            startOverlays();
            return;
          }
          if (!stopped) {
            throw new Error("The stage did not draw a first picture in time.");
          }
        } catch (error: unknown) {
          if (!stopped) failStartup(error);
        }
      })();
    } else {
      roundsUi?.show();
      startOverlays();
    }

    return {
      model,
      stage: stage.running,
      texts: () => stage.texts(),
      corners: (ref: Parameters<typeof stage.corners>[0]) => stage.corners(ref),
      ...(import.meta.env.DEV
        ? { motionState: (sceneId: string) => stage.motionState?.(sceneId) }
        : {}),
      stop() {
        if (stopped) return;
        stopped = true;
        loader?.close();
        teardownStarted();
      },
    };
  } catch (error) {
    report(error);
    failStartup(error);
    return undefined;
  }
}
