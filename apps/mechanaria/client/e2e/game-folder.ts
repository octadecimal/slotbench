import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { motionChecksum, readMotion } from "mechanaria-engine-frontend/motion";

const games = new URL("../../../../libs/mechanaria/games/", import.meta.url);

/** A copy of one of the repository's games, for a test to change. */
export async function copyGame(temp: string, source = "pocket-lines") {
  const folder = join(temp, source);
  await mkdir(folder);
  await Promise.all(
    ["game.json", "assets", "scene", "math"].map((name) =>
      cp(new URL(`${source}/${name}`, games), join(folder, name), {
        recursive: true,
      }),
    ),
  );
  return folder;
}

/**
 * Gives a test's own copy of a game short reel stops so tests that check win
 * presentation, chrome, or recovery do not wait for a full weighted spin.
 */
export async function shortStops(folder: string) {
  const path = join(folder, "game.json");
  const doc = JSON.parse(await readFile(path, "utf8")) as {
    frontend?: {
      children?: {
        reelSet?: { settings?: Record<string, unknown> };
      };
    };
  };
  const reelSet = doc.frontend?.children?.reelSet;
  if (!reelSet) return;
  reelSet.settings = {
    ...reelSet.settings,
    stagger: 80,
    pullDistance: 0,
    pullMs: 0,
    startStagger: 0,
    minSpinMs: 0,
    springMs: 0,
    blurSpeed: 0,
    tensionCount: 0,
  };
  await writeFile(path, JSON.stringify(doc, null, 2));
}

/**
 * Takes the made movement of the tall pictures out of a copy of Opening Six, with what the
 * scene records of it. Its open reels then climb, as those of a game without one.
 */
export async function withoutTallMovement(folder: string) {
  const sceneFile = join(folder, "scene/scene.json");
  const scene = JSON.parse(await readFile(sceneFile, "utf8")) as {
    animation: {
      motion: string;
      fitted: { target: { id?: string } }[];
    };
  };
  const nameOf = (checksum: string) =>
    join(folder, `scene/motion-${checksum.slice(0, 8)}.json`);
  const before = nameOf(scene.animation.motion);
  const motion = readMotion(JSON.parse(await readFile(before, "utf8")));
  const kept = <One extends { target?: { id?: string } }>(list: One[]) =>
    list.filter(({ target }) => !target?.id?.startsWith("tall-"));
  const plain = readMotion({
    ...motion,
    rigs: kept(motion.rigs),
    clips: motion.clips.filter(
      (clip) => !("target" in clip && clip.target?.id?.startsWith("tall-")),
    ),
  });
  scene.animation.fitted = kept(scene.animation.fitted);
  scene.animation.motion = await motionChecksum(plain);
  await rm(before);
  await writeFile(nameOf(scene.animation.motion), JSON.stringify(plain));
  await writeFile(sceneFile, JSON.stringify(scene));
}

/**
 * Gives a test's own copy of a game the gold boxes, on a quiet return too, for the tests
 * that are about them.
 */
export async function boxesLook(folder: string) {
  const path = join(folder, "game.json");
  const doc = JSON.parse(await readFile(path, "utf8")) as {
    frontend: {
      children: { winPresentation: { settings?: Record<string, unknown> } };
    };
  };
  const win = doc.frontend.children.winPresentation;
  win.settings = {
    ...win.settings,
    "highlight.style": "boxes",
    "highlight.quiet": "box",
  };
  await writeFile(path, JSON.stringify(doc, null, 2));
}

/** The page has its session. */
export function session(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/session" && response.ok(),
  );
}

interface OwnControls {
  readonly frontend: {
    readonly children: Record<
      string,
      { references?: Record<string, unknown> } | undefined
    >;
  };
  readonly backend: {
    readonly children: {
      readonly operator: { readonly settings: Record<string, unknown> };
    };
  };
}

/**
 * Turns a test's own copy of Opening Six into a game for the shared interface: its buttons
 * and displays are gone, its page asks for the interface, and its rules allow Auto.
 */
export async function withSharedInterface(
  folder: string,
  operator: Readonly<Record<string, string | boolean>> = {},
) {
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as OwnControls;
  const { children } = game.frontend;
  // The group of the HUD stays, with its bet and its orchestrations, but no element.
  delete children["hud"]?.references;
  for (const name of ["balance", "bet", "win"]) delete children[name];
  delete children["winPresentation"]?.references?.["counter.root"];
  Object.assign(game.backend.children.operator.settings, {
    autoplay: true,
    quickStop: false,
    ...operator,
  });
  await writeFile(path, JSON.stringify(game, null, 2));
  await writeFile(
    join(folder, "page.json"),
    JSON.stringify({
      schemaVersion: 1,
      controls: true,
      info: { title: "Opening Six", points: ["An open reel stands for all."] },
    }),
  );
}
