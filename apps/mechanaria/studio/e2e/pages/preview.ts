// The preview by itself, with Pocket Lines. The test drives it from outside.
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame, type Game } from "mechanaria-engine-core/document";
import type { SampleRound } from "mechanaria-studio-editing/rounds";
import { createPreview, type PagePreview } from "mechanaria-studio-preview";
import pocketLines from "mechanaria-pocket-lines/game.json" with { type: "json" };
import { manifest, motions, rounds, scenes } from "../../src/pocket-lines.ts";
import { registry } from "../../src/registry.ts";
import { tryOutlines } from "./try-outlines.ts";
import { trySound } from "./try-sound.ts";

/** A picture of the canvas, small enough to compare and to tell from an empty one. */
export interface Picture {
  readonly hash: number;
  /** How many of its pixels are not see-through, from 0 to 1. */
  readonly covered: number;
}

/** One frame of the page. */
export interface Frame {
  readonly building: boolean;
  /** How many canvases can be seen that have a picture on them. */
  readonly pictures: number;
}

declare global {
  interface Window {
    preview: PagePreview;
    /** Makes another one in the same place. */
    openPreview: (
      editScene?: (scene: (typeof scenes)["pocket-table"]) => void,
    ) => PagePreview;
    game: Game;
    /** Nothing in it draws, so the only drawing is that of the scene. */
    bareGame: Game;
    rounds: Record<string, SampleRound>;
    /** The game with another word for the bet, which is drawn. */
    gameWith: (word: string) => Game;
    /** The canvas as it was at each moment that one was shown. */
    appeared: Picture[];
    /** The canvas as it is drawn after what was just asked for. */
    pictureNow: () => Promise<Picture>;
    /** The same, for a moment in which it has just been drawn. */
    pictureShown: () => Picture;
    canvases: () => HTMLCanvasElement[];
    /** Undoes what a test has broken. */
    mend: () => void;
    until: (isSo: () => boolean) => Promise<void>;
    /**
     * Looks at each frame that the browser is about to show, until the returned function
     * is called. That one gives what it saw.
     */
    watchFrames: () => () => Frame[];
  }
}

const place = document.querySelector<HTMLElement>("#place");
if (!place) throw new Error("The page has no place for a preview.");

// The sample's reels roll in silence. A test of a looping sound asks for one with
// `?loop`, and serves its file.
const withLoop = new URLSearchParams(location.search).has("loop");
window.openPreview = (editScene) => {
  const documents = structuredClone(scenes);
  editScene?.(documents["pocket-table"]);
  return createPreview({
    place,
    libraries: registry,
    scenes: documents,
    motions,
    manifest: withLoop
      ? {
          ...manifest,
          sounds: {
            ...manifest.sounds,
            "test-loop": {
              levels: [{ file: "sounds/test-loop.wav" }],
              seconds: 0.06,
            },
          },
        }
      : manifest,
    // Vite serves the game's assets folder at the root.
    assetsAt: new URL("/", location.href).href,
  });
};
window.preview = window.openPreview();
const reels = pocketLines.frontend.children.reelSet;
const silent = mustPass("The game", checkGame(pocketLines));
window.game = withLoop
  ? mustPass(
      "The game with a loop",
      checkGame({
        ...pocketLines,
        sounds: {
          ...pocketLines.sounds,
          "test-loop": {
            title: "Test reel loop",
            kind: "effect",
            loops: true,
            volume: 0.6,
            placeholder: true,
          },
        },
        frontend: {
          ...pocketLines.frontend,
          children: {
            ...pocketLines.frontend.children,
            reelSet: {
              ...reels,
              references: {
                ...reels.references,
                "reels.spinLoop": { sound: "test-loop" },
              },
            },
          },
        },
      }),
    )
  : silent;
window.bareGame = {
  ...window.game,
  frontend: {
    ...window.game.frontend,
    children: {},
    // These reference child groups (`hud`, `reelSet`) that `bareGame` removes.
    orchestrations: Object.fromEntries(
      Object.entries(window.game.frontend.orchestrations).filter(
        ([id]) =>
          id !== "takeLastBet" && id !== "winSparkle" && id !== "landSymbols",
      ),
    ),
  },
};
window.rounds = Object.fromEntries(rounds.map((round) => [round.id, round]));
window.gameWith = (word) => {
  const { text } = window.game;
  return { ...window.game, text: { en: { ...text["en"], bet: word } } };
};
window.canvases = () => [...place.querySelectorAll("canvas")];

const isShown = (canvas: HTMLCanvasElement) =>
  getComputedStyle(canvas).visibility === "visible";

/** Only before the browser has shown the canvas, because it empties it then. */
function pictureOf(canvas: HTMLCanvasElement): Picture {
  const { width, height } = canvas;
  const copy = new OffscreenCanvas(width, height).getContext("2d", {
    willReadFrequently: true,
  });
  if (!copy) throw new Error("There is no 2D canvas.");
  copy.drawImage(canvas, 0, 0);
  const pixels = new Uint32Array(
    copy.getImageData(0, 0, width, height).data.buffer,
  );
  let hash = 0;
  let covered = 0;
  for (const pixel of pixels) {
    hash = (Math.imul(hash, 31) + pixel) | 0;
    if (pixel >>> 24 > 0) covered += 1;
  }
  return { hash, covered: covered / pixels.length };
}

window.pictureNow = async () => {
  // The stage draws in a microtask that it has asked for by now.
  await Promise.resolve();
  return window.pictureShown();
};
window.pictureShown = () => {
  const shown = window.canvases().filter(isShown);
  const [canvas] = shown;
  if (!canvas || shown.length > 1) throw new Error("There is not one picture.");
  return pictureOf(canvas);
};

/** Those that had a picture when they appeared. */
const drawn = new WeakSet<HTMLCanvasElement>();
const hasPicture = (canvas: HTMLCanvasElement) => {
  const { width, height } = canvas.getBoundingClientRect();
  const isSeen = canvas.checkVisibility({
    opacityProperty: true,
    visibilityProperty: true,
  });
  if (!isSeen || width === 0 || height === 0 || !drawn.has(canvas))
    return false;
  // Only for one that was drawn. On any other, this would make the context itself.
  return canvas.getContext("webgl2")?.isContextLost() === false;
};
window.watchFrames = () => {
  const frames: Frame[] = [];
  let asked = requestAnimationFrame(function look() {
    asked = requestAnimationFrame(look);
    frames.push({
      building: window.preview.read().picture === "building",
      pictures: window.canvases().filter(hasPicture).length,
    });
  });
  return () => {
    cancelAnimationFrame(asked);
    return frames;
  };
};

window.appeared = [];
new MutationObserver((changes) => {
  for (const { target } of changes) {
    if (target instanceof HTMLCanvasElement && isShown(target)) {
      const picture = pictureOf(target);
      window.appeared.push(picture);
      if (picture.covered > 0.9) drawn.add(target);
    }
  }
}).observe(place, { attributes: true, subtree: true });

window.until = (isSo) =>
  new Promise((resolve) => {
    if (isSo()) {
      resolve();
      return;
    }
    const stop = window.preview.subscribe(() => {
      if (!isSo()) return;
      stop();
      resolve();
    });
  });
document.title = "Ready";
const demo = new URLSearchParams(location.search);
if (demo.has("outlines") || demo.has("sound")) {
  const round = window.rounds["win"];
  if (!round) throw new Error("The win round is missing.");
  if (demo.has("sound"))
    trySound(window.preview, window.game, round, window.gameWith);
  else tryOutlines(window.preview, window.game, round, window.gameWith);
}
