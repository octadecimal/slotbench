# Making a game from finished pictures

A folder of finished pictures is described by `pictures.json` in that folder. Check a folder before running the maker:

```sh
node apps/mechanaria/client/make-game/check-pictures.ts <folder>
```

## Example

```json
{
  "version": 1,
  "title": "Sample Six",
  "symbols": {
    "low-1": { "picture": "symbols/low-1.png" },
    "low-2": { "picture": "symbols/low-2.png", "scale": 0.9 },
    "low-3": { "picture": "symbols/low-3.png", "scale": 1.1 },
    "high-1": { "picture": "symbols/high-1.png" },
    "high-2": { "picture": "symbols/high-2.png" },
    "top": { "picture": "symbols/top.png", "scale": 1.2 }
  },
  "landscape": {
    "size": { "width": 1152, "height": 672 },
    "safeArea": { "x": 40, "y": 0, "width": 1072, "height": 672 },
    "background": "landscape/plate.png",
    "secondBackground": "landscape/plate-night.png",
    "reels": {
      "opening": "landscape/opening.png",
      "cells": { "x": 300.5, "y": 120, "width": 560, "height": 400 },
      "board": {
        "picture": "landscape/empty-reels.png",
        "x": 292,
        "y": 112,
        "width": 576,
        "height": 416
      },
      "frame": {
        "picture": "landscape/frame.png",
        "x": 0,
        "y": 0,
        "width": 1152,
        "height": 672
      },
      "shadow": {
        "picture": "landscape/lip-shadow.png",
        "x": 0,
        "y": 0,
        "width": 1152,
        "height": 672
      }
    },
    "pieces": [
      {
        "id": "tree",
        "picture": "landscape/tree.png",
        "x": 900,
        "y": 60,
        "width": 240,
        "height": 600,
        "stands": "behind",
        "shadow": {
          "picture": "landscape/tree-shadow.png",
          "x": 910,
          "y": 580,
          "width": 220,
          "height": 80
        }
      },
      {
        "id": "figure",
        "picture": "landscape/figure.png",
        "x": 20,
        "y": 250,
        "width": 220,
        "height": 400,
        "stands": "in front"
      }
    ],
    "logo": {
      "picture": "landscape/logo.png",
      "x": 400,
      "y": 10,
      "width": 350,
      "height": 90
    },
    "winPose": {
      "insteadOf": "figure",
      "picture": "landscape/figure-cheers.png",
      "x": 10,
      "y": 230,
      "width": 240,
      "height": 420,
      "shadow": {
        "picture": "landscape/figure-cheers-shadow.png",
        "x": 20,
        "y": 610,
        "width": 220,
        "height": 40
      }
    }
  },
  "portrait": {
    "size": { "width": 672, "height": 1152 },
    "safeArea": { "x": 0, "y": 40, "width": 672, "height": 1072 },
    "background": "portrait/plate.png",
    "secondBackground": "portrait/plate-night.png",
    "reels": {
      "opening": "portrait/opening.png",
      "cells": { "x": 56, "y": 320, "width": 560, "height": 400 },
      "board": {
        "picture": "portrait/empty-reels.png",
        "x": 48,
        "y": 312,
        "width": 576,
        "height": 416
      },
      "frame": {
        "picture": "portrait/frame.png",
        "x": 0,
        "y": 0,
        "width": 672,
        "height": 1152
      },
      "shadow": {
        "picture": "portrait/lip-shadow.png",
        "x": 0,
        "y": 0,
        "width": 672,
        "height": 1152
      }
    },
    "pieces": [
      {
        "id": "figure",
        "picture": "portrait/figure.png",
        "x": 20,
        "y": 720,
        "width": 180,
        "height": 340,
        "stands": "in front"
      }
    ],
    "logo": {
      "picture": "portrait/logo.png",
      "x": 161,
      "y": 60,
      "width": 350,
      "height": 90
    },
    "winPose": {
      "insteadOf": "figure",
      "picture": "portrait/figure-cheers.png",
      "x": 10,
      "y": 700,
      "width": 200,
      "height": 360
    }
  }
}
```

## Fields

Unknown fields are refused everywhere. Places (`x`, `y`, `width`, `height`) are in pixels of that layout's picture from its top-left corner; whole numbers and decimals are both allowed unless noted.

- `version`: `1`.
- `title`: non-empty string shown and spoken by the page.
- `symbols`: exact keys `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, `top`, each `{ picture, scale? }` with `scale` in `[0.5, 1.5]` (defaults to `1`). Two symbols may not share a picture. Symbol pictures are trimmed and have no proportions to check.
- `landscape`, `portrait`: both required. `size` is whole pixels (`width > height` in landscape, `height > width` in portrait).
- `safeArea` (optional): what must always stay visible; defaults to `size` and must lie inside `size`.
- `background`, `secondBackground` (optional): layout background PNGs matching `size` proportions; `secondBackground` must appear in both layouts or neither. Neither needs transparency.
- `reels.opening`: PNG matching `size` proportions, opaque where reels show and transparent elsewhere.
- `reels.cells`: `{ x, y, width, height }` of all 5 columns and 3 rows together, fitted to the strips between painted dividers so each column's center matches its strip's center (it may be wider than the opening and reach under the frame; fractional pixels are allowed). Must lie inside `size`, not necessarily inside the opening.
- `reels.board`, `reels.frame`, `reels.shadow` (optional): `{ picture, x, y, width, height }`. `board` need not have transparency; `frame` and `shadow` must support transparency.
- `pieces`: array (may be empty) ordered back to front. Each piece has `{ id, picture, x, y, width, height, stands, shadow? }` where `id` uses letters, digits, `_`, and `-` (not starting with `_` or `-`) and is unique within a layout, and `stands` is `"behind"` or `"in front"` of the frame's group. Shared pieces must keep the same `stands` and relative order across layouts.
- `logo` (optional): `{ picture, x, y, width, height }`.
- `winPose` (optional): `{ insteadOf, picture, x, y, width, height, shadow? }`, present in both layouts or neither, with `insteadOf` naming the same piece `id` in both layouts.
- `shadow` (optional on `reels`, each piece, and `winPose`): `{ picture, x, y, width, height }`.

## Files, paths, and places

- **Paths:** relative to the list's folder with `/`, ending in `.png`. Refused: leading `/`, drives (`:`), `\`, `.`, `..`, and empty segments.
- **Places:** all placed boxes except `safeArea` and `reels.cells` may reach past the picture edge, but must overlap `[0, size.width] × [0, size.height]`.
- **Files and PNGs:** every path must resolve to a regular file inside the folder (symlinks/junctions leading outside are refused) with a valid PNG `IHDR`. All pictures except `background`, `secondBackground`, and `reels.board` must support transparency (color type `4` or `6`, or palette `3` with `tRNS` before `IDAT`).
- **Proportions:** every placed picture (except symbols) must match its box (or `size`) proportions within 1 pixel of the picture. Larger pictures and reusing a picture across layouts are allowed.

## What the maker checks later

- The columns of `reels.cells` match the strips of `reels.opening` within 2 pixels.
- A piece that stands `"behind"` is not completely covered by the frame's picture.
