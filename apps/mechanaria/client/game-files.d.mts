import type { Plugin } from "vite";

export const inventoryFile: string;

export interface GameFilesHtmlTag {
  readonly tag: string;
  readonly attrs?: Readonly<Record<string, string | boolean>>;
  readonly children?: string;
  readonly injectTo?: string;
}

export interface GameFilesPlugin extends Plugin {
  transformIndexHtml(
    html: string,
    context: { readonly path: string },
  ):
    | {
        readonly html: string;
        readonly tags: readonly GameFilesHtmlTag[];
      }
    | readonly GameFilesHtmlTag[]
    | undefined;
  generateBundle(this: {
    emitFile(asset: {
      readonly type: "asset";
      readonly fileName: string;
      readonly source: Uint8Array | string;
    }): void;
  }): void;
}

export function gameFiles(options: {
  readonly folder?: string;
  readonly preview?: boolean;
  readonly standalone?: boolean;
}): Promise<GameFilesPlugin>;
