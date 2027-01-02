# Making a game from finished pictures

A folder of finished pictures is described by `pictures.json` in that folder. Build `@slotbench/scene` once on a fresh checkout, then check a folder before running the maker:

```sh
corepack pnpm exec nx run shared-scene:build
node apps/mechanaria/client/make-game/check-pictures.ts <folder>
node apps/mechanaria/client/make-game/make-game.ts <pictures-folder> <game-folder>
```

The maker checks the opening against the frame, fits the reels and controls in
both layouts, and writes the scene, game document, assets and Sample Six math.
It runs the client's game check on the staged folder before replacing the target.
Use an empty folder outside Git. Rerunning the command replaces the output
listed in that folder's `made.json`. The Sample Six folder in this checkout is
the one in-repository destination. Its existing math and library files stay in
place.

To regenerate Sample Six from the repository root:

```sh
node apps/mechanaria/client/make-game/sample-pictures.ts libs/mechanaria/games/sample-six/pictures
node apps/mechanaria/client/make-game/make-game.ts libs/mechanaria/games/sample-six/pictures libs/mechanaria/games/sample-six
node apps/mechanaria/client/make-game/capture.ts libs/mechanaria/games/sample-six <captures-folder>
```

## Example

The [Sample Six picture list](../../../../libs/mechanaria/games/sample-six/pictures/pictures.json) is a complete working example.

If a run leaves a lock, remove it only after confirming the maker has stopped.
After a crash the old game can be in the hidden `.make-game-…/old` folder next
to the destination. A failed restoration reports the backup path.

## Fields

Unknown fields are refused everywhere. Places (`x`, `y`, `width`, `height`) are in pixels of that layout's picture from its top-left corner; whole numbers and decimals are both allowed unless noted. File names mean nothing; only the fields say what a picture is for.

- `version`: `1`.
- `title`: non-empty string (at least one non-space character) shown and spoken by the page.
- `figure` (optional): piece `id` that breathes, jumps, and sways in wins when no `winPose` is given; must appear in both layouts (and match `winPose.insteadOf` if `winPose` is also set). Without `figure` and without `winPose`, there is no figure.
- `wins` (optional): `{ style?, quiet?, mediumLimit?, bigLimit?, strength?, boxKind?, boxColor?, dim?, dimColor?, grow?, easeMs?, particle? }` overriding the win style (`"symbols"`, the default, or `"boxes"`), win-size thresholds (`mediumLimit: 3`, `bigLimit: 8`, with `bigLimit > mediumLimit > 0`), movement strength (`strength` in `[0, 1]`, default `1`), box kind/color, and an optional custom particle PNG (`particle`). `quiet` says what a round that pays at most its bet shows: `"amount"`, the amount alone, or `"box"`, the plain box on the winning cells. Left out, it is the amount, and the box in a round whose symbols fall, because a player has to see what leaves. `"amount"` is refused for math whose symbols fall. The other four are only for the style `"symbols"`: winners grow and breathe, and every losing symbol keeps its size and goes toward another color. `dim` (0.2 to 0.7, default 0.45) says how far it goes, `dimColor` (`#rrggbb`, default `#000000`) toward which color, best one of the scene, `grow` (0 to 0.2, default 0.13) how much larger a winner becomes, and `easeMs` (100 to 400, default 180) the time in which both come. A list cannot ask for the dark sheet; a `game.json` still can, with `highlight.dim` 0.
- `symbols`: exact keys `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, `top`, each `{ picture, scale?, material? }`. `material` says what the symbol is made of, `"light"`, `"hanging"`, `"heavy"` or `"ringing"`, and it then falls and knocks as that. `scale` (in `[0.5, 1.5]`, defaults to `1`) scales a symbol relative to fitting into 90% of its strip's width and 84% of its row's height, centered. Two symbols may not share a picture. Symbol pictures are trimmed and have no proportions to check; the maker draws the symbols' own shadows.
- `landscape`, `portrait`: both required. `size` is whole pixels (`width > height` in landscape, `height > width` in portrait).
- `safeArea` (optional): what must always stay visible; defaults to `size`, must lie inside `size`, and fractions are rounded inward by the maker.
- `background`, `secondBackground` (optional, shown in the special moment): layout background PNGs matching `size` proportions; `secondBackground` must appear in both layouts or neither. Neither needs transparency.
- `reels.opening`: PNG matching `size` proportions, opaque where reels show and transparent elsewhere; follows the painted curves and is never a rectangle.
- `reels.cells`: `{ x, y, width, height }` of all 5 columns and 3 rows together, fitted to the strips between painted dividers so each column's center matches its strip's center (it may be wider than the opening and reach under the frame; fractional pixels are allowed). Must lie inside `size`, not necessarily inside the opening. Both layouts' `cells` must share one scale from landscape to portrait within 4 px in width and 5% of a portrait row in height.
- `reels.board`, `reels.frame`, `reels.shadow` (optional): `{ picture, x, y, width, height }`. `board` is the empty reels behind the symbols (need not have transparency); `frame` has its opening cut out and carries the painted dividers; `reels.shadow` is the soft shadow the frame throws on the reels; `frame` and `shadow` must support transparency.
- `pieces`: array (may be empty) ordered back to front. Each piece has `{ id, picture, x, y, width, height, stands, shadow? }` where `id` uses letters, digits, `_`, and `-` (not starting with `_` or `-`) and is unique within a layout, and `stands` is `"behind"` or `"in front"` of the frame's group. A piece in one layout only is hidden in the other; shared pieces must keep the same `stands` and relative order across layouts.
- `reels.frame.secondPicture` and `pieces[].secondPicture` (optional) name alternate PNGs for the special win. Export at the original image's pixel size and keep every open pixel in the frame's cutout. Both pictures share the same placement and count when fitting the controls.
- `logo` (optional): `{ picture, x, y, width, height }`.
- `winPose` (optional): `{ insteadOf, picture, x, y, width, height, shadow? }`, replaces its piece on a win, present in both layouts or neither, with `insteadOf` naming the same piece `id` in both layouts.
- `shadow` (optional on `reels`, each piece, and `winPose`): `{ picture, x, y, width, height }`; a piece's or pose's shadow stands directly behind its own picture and is hidden with it.

## Files, paths, and places

Existing lists keep the same scene and assets. The game document switches to the second look during the special win whenever the scene has one. A second background by itself leaves the frame and pieces as painted. With no alternate pictures, the second look tints the background and board.

The list's own mistakes are checked first (`pictures.json` must be UTF-8 without a byte order mark); files are checked once the list is right.

- **Paths:** relative to the list's folder with `/`, ending in `.png`. Refused: leading `/`, drives (`:`), `\`, `.`, `..`, and empty segments.
- **Places:** all placed boxes except `safeArea` and `reels.cells` may reach past the picture edge, but must overlap `[0, size.width] × [0, size.height]`.
- **Files and PNGs:** every path must match exact upper/lower case on disk for every folder and file, and resolve to a regular file inside the folder (symlinks/junctions leading outside are refused) with a valid PNG `IHDR` (valid checksum and color type). All pictures except `background`, `secondBackground`, and `reels.board` must support transparency (color type `4` or `6`, or palette `3` with `tRNS` before `IDAT`).
- **Proportions:** every placed picture (except symbols) must match its box (or `size`) proportions within 1 pixel of the picture. Larger pictures and reusing a picture across layouts are allowed.

## What the maker checks later

- The columns of `reels.cells` match the strips of `reels.opening` within 2 pixels.
- A piece that stands `"behind"` is not completely covered by the frame's picture.
- The opening lies inside the safe area.
