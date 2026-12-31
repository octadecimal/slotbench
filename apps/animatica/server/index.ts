import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { relative } from "node:path";
import type { Plugin } from "vite";
import { endpoint } from "./endpoint.ts";
import { freshCopy } from "./fresh-copy.ts";
import {
  createPictureMakerService,
  type PictureMakerServiceOptions,
} from "./picture-maker.ts";
import { openSceneFolder } from "./scene-folder.ts";
import { configuredPictureMaker, type CommandPort } from "./settings.ts";

export interface SceneFolderPluginOptions {
  /** The repository root that the game folder must stay inside. */
  readonly repository: string;
  readonly gameFolder: string;
  /** Opens a fresh copy in a folder under here instead of the real folder. */
  readonly copies?: string | undefined;
  /** The sole port that this server command may listen on. */
  readonly listensOn: CommandPort;
  /** Optional explicit picture maker origin override (validated as loopback). */
  readonly pictureMakerOrigin?: string | undefined;
  /** Optional tuning for picture maker tests (polling interval, sizes, timeouts). */
  readonly pictureMakerOptions?:
    Omit<PictureMakerServiceOptions, "store" | "origin"> | undefined;
}

/** Serves one game folder's SceneStore to Animatica while Vite runs in dev/edit mode. */
export function sceneFolderPlugin({
  repository,
  gameFolder,
  copies,
  listensOn,
  pictureMakerOrigin,
  pictureMakerOptions,
}: SceneFolderPluginOptions): Plugin {
  return {
    name: "animatica:scene-folder",
    // A production build has no local server.
    apply: "serve",
    // Refuse cross-origin reads of Vite assets and internal sockets.
    config: () => ({ server: { cors: false } }),
    async configureServer({ config, middlewares, httpServer }) {
      middlewares.use("/__open-in-editor", (_request, response) => {
        response.writeHead(404).end();
      });
      if (config.server.host !== "127.0.0.1") {
        throw new Error(
          "Animatica writes files. It listens on 127.0.0.1 only.",
        );
      }
      const { port, strictPort } = config.server;
      if (port !== listensOn.port || !strictPort) {
        throw new Error(
          `This command listens on port ${listensOn.port.toString()} only, so Vite's own options cannot move it. Set ${listensOn.setting} instead.`,
        );
      }
      const makerOrigin =
        pictureMakerOrigin !== undefined
          ? configuredPictureMaker(pictureMakerOrigin)
          : configuredPictureMaker();
      const root = await realpath(repository);
      const shown = (path: string) => relative(root, path);
      const original = await openSceneFolder(repository, gameFolder);
      let store = original;
      if (copies === undefined) {
        config.logger.warn(
          `Opened the game's own folder: ${shown(store.path)}\nSaving changes it. Do not share this server. Share the one that "dev" starts.`,
        );
      } else {
        store = await withPort(port, async () => {
          const copy = await freshCopy(
            repository,
            original.path,
            copies,
            String(port),
          );
          return openSceneFolder(root, copy);
        });
        config.logger.info(
          `Opened a fresh copy: ${shown(store.path)}\nSaving does not change ${shown(original.path)}`,
        );
      }
      const pictureMaker = createPictureMakerService({
        store,
        origin: makerOrigin,
        ...pictureMakerOptions,
      });
      httpServer?.once("close", () => {
        pictureMaker.dispose();
      });
      middlewares.use(
        endpoint(
          store,
          (error) => {
            config.logger.error(error.message, { error });
          },
          pictureMaker,
        ),
      );
    },
  };
}

/**
 * Holds the port while making the fresh copy so a second start on the same port
 * fails instead of deleting the running server's copy.
 */
async function withPort<Result>(
  port: number,
  work: () => Promise<Result>,
): Promise<Result> {
  const holder = createServer((socket) => {
    socket.destroy();
  });
  holder.listen(port, "127.0.0.1");
  await once(holder, "listening");
  try {
    return await work();
  } finally {
    holder.close();
    await once(holder, "close");
  }
}
