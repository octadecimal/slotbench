import {
  createRunning,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import {
  assets,
  type AssetManifest,
  soundFiles,
  type Assets,
} from "mechanaria-engine-core/systems/frontend/assets";

export interface LoadedAssets extends RunningSystem<Assets> {
  /**
   * Loads every required file of the manifest. Rejects when a required image is missing.
   * The game goes on without a sound, and `failed` says which one.
   */
  readonly load: () => Promise<void>;
  /** Loads one image on demand (used for optional animation-only pictures). */
  readonly loadImage: (id: string) => Promise<Uint8Array<ArrayBuffer>>;
}

export interface CreateAssetsOptions {
  /** Image ids used only by animations; omitted from required startup loading. */
  readonly optionalImages?: ReadonlySet<string>;
}

/** Loads the files of a manifest. `base` is the address of the folder it is in. */
export function createAssets(
  manifest: AssetManifest,
  base: string,
  options?: CreateAssetsOptions,
): LoadedAssets {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const optional = options?.optionalImages;
  const needed = new Set(
    Object.entries(manifest.images)
      .filter(([id]) => !optional?.has(id))
      .flatMap(([, { levels }]) => levels.map(({ file }) => file)),
  );
  const sounds = Object.values(manifest.sounds).flatMap((sound) =>
    soundFiles(sound).flat(),
  );
  const wanted = new Set([...needed, ...sounds]);
  let done = 0;
  let announce: (event: string, data?: { file: string }) => void;

  const loaded = (id: string, file: string | undefined) => {
    const bytes = file === undefined ? undefined : files.get(file);
    if (!bytes) throw new Error(`"${id}" is not loaded.`);
    return bytes;
  };
  const image = (id: string) =>
    loaded(
      id,
      Object.hasOwn(manifest.images, id)
        ? manifest.images[id]?.levels[0]?.file
        : undefined,
    );
  const sound = (id: string) => {
    const found = Object.hasOwn(manifest.sounds, id)
      ? manifest.sounds[id]
      : undefined;
    if (!found) throw new Error(`"${id}" is not loaded.`);
    return soundFiles(found).map((places) =>
      places.map((file) => loaded(id, file)),
    );
  };
  const fetchBytes = async (file: string) => {
    const response = await fetch(new URL(file, base));
    if (!response.ok) throw new Error(`The server says ${response.status}.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    files.set(file, bytes);
    return bytes;
  };
  const loadFile = async (file: string) => {
    try {
      await fetchBytes(file);
    } catch (cause) {
      announce("failed", { file });
      if (needed.has(file)) {
        throw new Error(`Could not load ${file}.`, { cause });
      }
    }
    done += 1;
  };

  return {
    contract: assets,
    system: {
      image,
      sound,
    },
    running: createRunning(assets.descriptor, (tell) => {
      announce = tell;
      return {
        triggers: {},
        reads: {
          progress: () => (wanted.size === 0 ? 1 : done / wanted.size),
        },
      };
    }),
    async load() {
      await Promise.all([...wanted].map(loadFile));
      announce("loaded");
    },
    async loadImage(id) {
      const file = Object.hasOwn(manifest.images, id)
        ? manifest.images[id]?.levels[0]?.file
        : undefined;
      if (file === undefined) {
        throw new Error(`No file for animation picture "${id}".`);
      }
      const existing = files.get(file);
      if (existing) return existing;
      try {
        return await fetchBytes(file);
      } catch (cause) {
        throw new Error(`Could not load ${file}.`, { cause });
      }
    },
  };
}
