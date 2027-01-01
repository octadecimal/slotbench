# `@slotbench/scene`

Shared scene format, geometry, rest drawing (`drawScene`), reel cells and masks, prop contact pivots, and provisional symbols for Scenaria and Mechanaria.

## Exports

- **Default entry (`@slotbench/scene`)**: TypeScript source under the `@slotbench/source` condition for bundlers, and compiled ESM JavaScript with declaration files in `dist/` for Node.
- **Shared fixtures (`@slotbench/scene/fixtures/*`)**:
  - `pocket-table.json`, `images.json`, and `reference.png` used by both Scenaria and Mechanaria to guard rest drawing parity in CI.
  - `whole-game.json`, `whole-game-images.json`, and `whole-game/*.png` covering two layouts, nine reel windows with an overlay, own-picture shadows, a bare prop, four symbols, a bonus look, and an animation. Regenerate with `node libs/shared/scene/fixtures/generate-whole-game.mjs`.
  - `whole-game-landscape.png`, `whole-game-landscape-bonus.png`, `whole-game-portrait.png`, and `whole-game-portrait-bonus.png` reference pictures drawn by Scenaria's worker compositor (`composite` + `drawScene`). Regenerate with `node libs/shared/scene/fixtures/generate-whole-game-references.mjs`. Smooth comparisons against WebGL allow up to 8/255 per channel (mean <= 1) except at pixels within 1/16 px of a sprite's outer edge due to GPU corner rounding.
- **Test-only baseline (`libs/shared/scene/test-support/frozen-schema.ts`)**: Frozen schema from `8872d06f`, never compiled into `dist/` or bundled. Tests in `apps/scenaria/tests` can import `../../libs/shared/scene/test-support/frozen-schema.ts`.

## Format parts

- **`SymbolId`**: 1–64 characters from `[a-zA-Z0-9_.-]` (Emotiona math symbol rule).
- **`layouts.portrait`**: Optional portrait `Layout` with optional `pictures` (`elementId -> variantId` of that element's `assetId`).
- **`layouts.portrait.rowScale`**: Optional row-height factor from 0.5 to 2, defaulting to 1. In portrait, any other factor stretches or shrinks the opening from its top edge and uses that opening to clip the reels.
- **`grid.symbolScale`**: Optional positive scale applied to stored symbol pictures.
- **`symbols`**: Optional list of stored symbols (`id`, `name`, `assetId`, `variantId`, optional `shadow`, optional `scale`). When present, `grid.symbols` may only reference listed symbols or the three built-in shapes (`sun`, `moon`, `star`).
- **`looks`**: Optional list of alternate looks (`id`, `name`, `pictures`, `portraitPictures`, `tints` for `prop`/`background`/`frame`/`foreground`/`panel`/`overlay`/`reels`, and `symbols` overrides with either a picture or a tint).
- **`animation`**: Optional motion document checksum (`motion`), referenced `pictures`, and `fitted` variant records (form-checked only).
- **Elements**: `overlay` (at most one, in the reels' group before `reels`) and `shadow` / `glow` with their own `assetId`, `variantId`, and optional `castBy` (which may stand anywhere in the tree and name the `prop`, `background`, `frame`, `foreground`, or `panel` that casts them when outside a `prop`; plain `shadow`/`glow` still come as a pair on a `prop` with `effects`).

## Runtime dependencies

Only `zod` (matching Scenaria's and Mechanaria's pinned version).

## Regenerating `fixtures/reference.png`

After an intended change to `fixtures/pocket-table.json` or its artwork in `fixtures/images/`, regenerate `fixtures/reference.png` from `apps/scenaria` with Scenaria's compositor over `@slotbench/scene`'s `drawScene`:

```sh
corepack pnpm exec nx run shared-scene:build
cd apps/scenaria
node --input-type=module -e "
  import { readFileSync } from 'node:fs';
  import { fileURLToPath } from 'node:url';
  import sharp from 'sharp';
  import { BuiltScene, drawScene } from '@slotbench/scene';
  import { composite } from '../../libs/scenaria/scene/index.ts';

  const fixture = (name) => fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/' + name));
  const doc = BuiltScene.parse(JSON.parse(readFileSync(fixture('pocket-table.json'), 'utf8')));
  const files = JSON.parse(readFileSync(fixture('images.json'), 'utf8'));
  const images = new Map();
  for (const [id, file] of Object.entries(files)) {
    const { data } = await sharp(fixture(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    images.set(id, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  const { size } = doc.layouts.landscape;
  const rgba = composite(size, drawScene(doc).sprites, images);
  await sharp(rgba, { raw: { ...size, channels: 4 } }).png({ compressionLevel: 9 }).toFile(fixture('reference.png'));
"
```

Then run both products' reference checks (`corepack pnpm exec nx run scenaria:test` and `corepack pnpm exec nx run mechanaria-client:e2e`) to confirm both match the updated picture.
