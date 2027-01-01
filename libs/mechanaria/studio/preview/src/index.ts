import {
  check,
  mustPass,
  type Registry,
} from "mechanaria-engine-core/contract";
import {
  assetManifestSchema,
  type Assets,
} from "mechanaria-engine-core/systems/frontend/assets";
import { readMotionClips } from "mechanaria-engine-frontend/motion";
import {
  readScene,
  type Scene,
  type SceneElement,
} from "mechanaria-engine-frontend/scene";
import { createAssets } from "mechanaria-engine-frontend/systems/assets";
import type { StudioElement } from "mechanaria-studio-editing/scenes";
import type { SoundFiles } from "mechanaria-studio-editing/sounds";
import type { Studio } from "mechanaria-studio-editing/studio";
import { marksIn } from "./marks.ts";
import { buildsIn } from "./open-build.ts";
import { pointingIn } from "./pointing.ts";
import {
  runPreview,
  type PagePreview as RunningPreview,
} from "./run-preview.ts";
import { previewSound } from "./sound.ts";

export interface PagePreview extends RunningPreview {
  readonly sounds: SoundFiles;
}

/** Scene documents as Scenaria writes them, by the id that the game uses. */
export type SceneDocuments = Readonly<Record<string, unknown>>;

export interface PreviewOptions {
  /** The preview fills it, so it has to be positioned and have a size. */
  readonly place: HTMLElement;
  /** Every library that a game may link to. */
  readonly libraries: Registry;
  readonly scenes: SceneDocuments;
  /** Optional raw motion documents by scene id, matching `scenes`. */
  readonly motions?: SceneDocuments;
  /** The game's asset manifest. */
  readonly manifest: unknown;
  /** The address of the folder that the manifest's files are in. */
  readonly assetsAt: string;
}

/**
 * Runs games with the real engine in a place of the page. Views get it as a `Preview`.
 * Only the page that made it stops it.
 */
export function createPreview(options: PreviewOptions): PagePreview {
  const { place, libraries, assetsAt } = options;
  const manifest = mustPass(
    "The asset manifest",
    check(assetManifestSchema, options.manifest),
  );
  let files: Promise<Assets> | undefined;
  const fetchAssets = async () => {
    const assets = createAssets(manifest, assetsAt);
    await assets.load();
    return assets.system;
  };
  const load = () => {
    files ??= fetchAssets().catch((error: unknown) => {
      // So that the next build tries again.
      files = undefined;
      throw error;
    });
    return files;
  };
  const scenes = read(options.scenes);
  const marks = marksIn(place);
  const pointing = pointingIn(scenes);
  const sound = previewSound(place.ownerDocument, manifest.sounds, load);
  const preview = runPreview(
    buildsIn({
      place,
      libraries,
      scenes,
      ...(options.motions && { motions: options.motions }),
      load,
      audio: sound.build,
      onAppear(canvas, stage) {
        const unmark = marks.show(stage);
        const pointer = pointing.show(canvas, stage);
        return {
          refresh() {
            marks.refresh();
            pointer.refresh();
          },
          stop() {
            pointer.stop();
            unmark();
          },
        };
      },
    }),
  );
  return {
    ...preview,
    sounds: sound.bank,
    show(game) {
      sound.show(game);
      preview.show(game);
    },
    play() {
      sound.unlock();
      preview.play();
    },
    mark: marks.mark,
    onElement: pointing.onElement,
    stop() {
      pointing.stop();
      marks.stop();
      preview.stop();
      sound.stop();
    },
  };
}

/** The scenes as views show them. They do not change yet. */
export function readScenes(
  documents: SceneDocuments,
  motions?: SceneDocuments,
): Studio["scenes"] {
  const scenes = Object.fromEntries(
    Object.entries(read(documents)).map(
      ([
        id,
        {
          revision,
          grid,
          symbols,
          portraitRowsScaled,
          looks,
          warnings,
          elements,
        },
      ]) => {
        const clips =
          motions && Object.hasOwn(motions, id)
            ? readMotionClips(motions[id])
            : undefined;
        return [
          id,
          {
            id,
            revision,
            grid: { columns: grid.columns, rows: grid.rows },
            symbols: [...symbols.keys()],
            ...(portraitRowsScaled && { portraitRowsScaled }),
            ...(looks && { looks: [...looks.keys()] }),
            ...(clips && { clips }),
            ...(warnings && { warnings }),
            elements: elements.map(asElement),
          },
        ];
      },
    ),
  );
  return { read: () => scenes, subscribe: () => () => {} };
}

function read(documents: SceneDocuments): Readonly<Record<string, Scene>> {
  return Object.fromEntries(
    Object.entries(documents).map(([id, json]) => [id, readScene(json)]),
  );
}

const asElement = ({
  id,
  name,
  kind,
  children,
}: SceneElement): StudioElement => ({
  id,
  name,
  kind,
  children: children.map(asElement),
});
