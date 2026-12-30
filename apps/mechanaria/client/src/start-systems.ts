import type {
  SceneSounds,
  SoundBank,
} from "mechanaria-engine-core/systems/frontend/audio";
import { animationOnlyImages } from "mechanaria-engine-frontend/scene";
import { createAssets } from "mechanaria-engine-frontend/systems/assets";
import { createAudio } from "mechanaria-engine-frontend/systems/audio";
import { createClock } from "mechanaria-engine-frontend/systems/clock";
import { createInput } from "mechanaria-engine-frontend/systems/input";
import { createStage } from "mechanaria-engine-frontend/systems/stage";
import type { PageGame } from "./game-files.ts";
import { scenesOf } from "./game-parts.ts";

/** What a page needs of a game besides its files. */
interface Given {
  readonly bank?: SoundBank;
  /** What each scene plays while it is on stage, and its idle clip overrides. */
  readonly plays?: Readonly<
    Record<
      string,
      {
        readonly plays: readonly string[];
        readonly idle?: Readonly<Record<string, string | null>> | undefined;
      }
    >
  >;
  /** Front first. Every scene, unless it is given. */
  readonly onStage?: readonly string[];
  /** Optional loading progress callback (0 to 1). */
  readonly onProgress?: (value: number) => void;
  /** Called after the stage renders a frame. */
  readonly afterDraw?: () => void;
  /** When true, a page loading screen handles progress and failure UI. */
  readonly hasLoader?: boolean;
}

/** Tells the player why there is no game. */
export function showFailure(page: Document, error: unknown) {
  page.querySelector("progress")?.remove();
  page.getElementById("mechanaria-page-boot")?.remove();
  const message = page.createElement("p");
  message.role = "alert";
  message.textContent = `The game cannot start. ${error instanceof Error ? error.message : String(error)}`;
  page.querySelector("canvas")?.after(message);
}

/** Loads the game's files, and starts the systems of the page. */
export async function startSystems(
  page: Document,
  {
    page: pageConfig,
    scene,
    manifest,
    assetsAt,
  }: Pick<PageGame, "page" | "scene" | "manifest" | "assetsAt">,
  {
    bank = {},
    plays = {},
    onStage = [scene.id],
    onProgress,
    afterDraw,
    hasLoader = false,
  }: Given = {},
) {
  const canvas = page.querySelector("canvas");
  const progress = page.querySelector("progress");
  if (!canvas || (!hasLoader && !progress)) {
    throw new Error("The page has no canvas.");
  }
  for (const warning of scene.warnings ?? []) console.warn(warning.message);
  const clock = createClock({ maxFrameRate: pageConfig?.maxFrameRate });
  const assets = createAssets(manifest, assetsAt, {
    optionalImages: animationOnlyImages(scene),
  });
  const stopShowing = clock.system.eachFrame(() => {
    const assetProgress = assets.running.read("progress") as number;
    if (progress) progress.value = assetProgress;
    onProgress?.(0.1 + assetProgress * 0.45);
  });
  try {
    await assets.load();
    stopShowing();
    onProgress?.(0.55);
    const idle = new Map<string, Readonly<Record<string, string | null>>>();
    for (const [id, entry] of Object.entries(plays)) {
      if (entry.idle) idle.set(id, entry.idle);
    }
    const stage = await createStage({
      canvas,
      clock: clock.system,
      assets: assets.system,
      loadImage: assets.loadImage,
      scenes: scenesOf({ scene }),
      onStage,
      ...(idle.size > 0 && { idle }),
      ...(afterDraw && { afterDraw }),
      ...(onProgress && {
        onProgress: (done, total) => {
          onProgress(0.55 + (total > 0 ? done / total : 1) * 0.35);
        },
      }),
      ...(pageConfig?.maxFrameRate !== undefined && {
        maxFrameRate: pageConfig.maxFrameRate,
      }),
      ...(pageConfig?.maxSharpness !== undefined && {
        maxSharpness: pageConfig.maxSharpness,
      }),
    });
    const sceneSounds: SceneSounds = plays;
    const audio = await createAudio({
      bank,
      scenes: sceneSounds,
      page,
      assets: assets.system,
      stage,
      report: (failure) => console.error(failure),
    });
    onProgress?.(0.95);
    const input = createInput({ canvas, stage });
    return { stage, assets, audio, clock, input };
  } catch (error) {
    if (!hasLoader) showFailure(page, error);
    throw error;
  } finally {
    stopShowing();
    progress?.remove();
  }
}
