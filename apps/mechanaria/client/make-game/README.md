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

Unknown fields are refused everywhere. Every place (`x`, `y`, `width`, `height`) is in pixels of that layout's own picture from its top-left corner; whole numbers and decimals are both allowed.

- `version`: must be `1`.
- `title`: non-empty string shown and spoken by the page.
- `symbols`: object with the exact six keys `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, `top`. Each has `{ "picture": "<path>", "scale"?: number }`. `scale` defaults to `1` and must be from `0.5` to `1.5`. Two symbols may not share a picture. Symbol pictures are trimmed and have no proportions to check.
- `landscape` and `portrait`: both required. `landscape.size` must be wider than tall (`width > height`); `portrait.size` must be taller than wide (`height > width`).
- `safeArea` (optional): what must always stay visible; defaults to the whole layout `size`. Must lie inside `size`.
- `background`: path to the layout's background PNG. Need not have transparency.
- `secondBackground` (optional): alternate background PNG for `feature`; must appear in both layouts or in neither. Need not have transparency.
- `reels.opening`: PNG of the layout's proportions, opaque where reels show and transparent elsewhere. Must support transparency.
- `reels.cells`: `{ x, y, width, height }` of all 5 columns and 3 rows together. It is fitted to the strips between the painted dividers so each column's center is the center of its strip, so it may be wider than the opening and reach under the frame; fractions of a pixel are allowed. It must lie inside the layout's `size` (not necessarily inside the opening).
- `reels.board`, `reels.frame`, `reels.shadow` (optional): `{ picture, x, y, width, height }`. `board` need not have transparency; `frame` and `shadow` must support transparency.
- `pieces`: array (may be empty) listed from back to front. Each piece has `{ id, picture, x, y, width, height, stands, shadow? }`, where `stands` is `"behind"` or `"in front"` of the frame's group. Piece `id`s are unique within a layout. A piece present in both layouts must have the same `stands`, and shared pieces must appear in the same back-to-front order.
- `logo` (optional): `{ picture, x, y, width, height }`. Must support transparency.
- `winPose` (optional): `{ insteadOf, picture, x, y, width, height, shadow? }`. Must appear in both layouts or in neither. `insteadOf` must name a piece in the same layout and the same `id` in both layouts.
- `shadow` (optional on `reels`, each piece, and `winPose`): `{ picture, x, y, width, height }`. Must support transparency.

## Rules

- **Paths:** relative to the list's folder using `/`. Absolute paths, drives, `\`, `.`, `..`, empty path segments, and non-`.png` extensions are refused.
- **Places:** `safeArea` and `reels.cells` must lie inside `size`. All other placed boxes may reach past the edge of the picture, but may not lie completely outside `[0, size.width] × [0, size.height]`.
- **Files and PNGs:** every referenced file must exist as a regular file inside the folder after resolving links (symlinks/junctions leading outside the folder are refused). Every PNG header must be valid (signature and `IHDR`). Pictures that need transparency must have an alpha color type (`4` or `6`) or a palette (`3`) with a `tRNS` chunk before `IDAT`.
- **Proportions:** `background`, `secondBackground`, and `opening` must match `size` proportions; every other placed picture (except symbols) must match its box proportions within 1 pixel of the picture. Larger pictures (such as double size) are allowed, and the same picture used in both layouts is checked against each layout's box separately.

## What the maker checks later

- The columns of `reels.cells` match the strips of `reels.opening` within 2 pixels.
- A piece that stands `"behind"` is not completely covered by the frame's picture.
