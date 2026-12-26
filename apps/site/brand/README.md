# Brand

Marks for Slotbench, Emotiona, Animatica and Mechanaria. Scenaria's mark lives in
[its app](../../scenaria/studio/brand).

All rights in the names, logos and artwork here are reserved. See
[NOTICE.md](../../../NOTICE.md).

The product marks share a 512-unit tile with a corner radius of 116, layers
that run off the tile and brighten toward the viewer, and one cream disc. The
disc grows and rises through Emotiona, Scenaria, Animatica and Mechanaria, with
a radius of 74, 86, 98 and 110 units in their standard marks. Slotbench, the
parent brand, uses a flat cream glyph on ink.

## Slotbench

One disc split across two reels, a stop apart. The halves form an S.

| File | Use |
| --- | --- |
| `slotbench/mark.svg` | The standard mark: cream on ink. App icons, favicons, avatars. |
| `slotbench/mark-light.svg` | Ink on cream, for light and printed surfaces. |
| `slotbench/mark-light-bleed.svg` | The light mark, square with no rounded corners, for platforms that mask the icon themselves. |
| `slotbench/mark-bleed.svg` | Square with no rounded corners, for platforms that mask the icon themselves. |
| `slotbench/glyph.svg` | The S with no tile. It takes the surrounding text colour. |
| `slotbench/lockup-on-dark.svg`, `lockup-on-light.svg` | Mark and wordmark, for dark and light backgrounds. |
| `slotbench/lockup-light-tile.svg` | The light tile with a dark wordmark. |
| `slotbench/lockup-adaptive.svg` | A lockup whose word follows the viewer's light or dark setting. For READMEs. |
| `slotbench/wordmark-on-dark.svg`, `wordmark-on-light.svg` | The word alone. |
| `slotbench/mark-512.png`, `-192`, `-180`, `-32` | Raster exports. |

## Emotiona

Area shows the skewed bell curve of a slot's payouts, with shading under the
curve and a ground layer. The bead stays out on the long tail where the rare,
big moments are.

| File | Use |
| --- | --- |
| `emotiona/mark.svg` | The standard mark, for 48 pixels and up. |
| `emotiona/mark-small.svg` | A heavier drawing for 32 pixels and under. |
| `emotiona/mark-bleed.svg`, `mark-small-bleed.svg` | Square with no rounded corners, in the standard and small drawings. |
| `emotiona/lockup-on-dark.svg`, `lockup-on-light.svg` | Mark and wordmark. |
| `emotiona/lockup-adaptive.svg` | A lockup whose word follows the viewer's light or dark setting. For READMEs. |
| `emotiona/wordmark-on-dark.svg`, `wordmark-on-light.svg` | The word alone. |
| `emotiona/mark-512.png`, `-192`, `-32` | Raster exports. The 32 pixel one uses the small drawing. |
| `emotiona/mark-bleed-512.png`, `-192`, `mark-small-bleed-32.png` | Square raster exports for app icons. |

## Animatica

Echo shows two runs of bounce arcs, one behind the other, with the disc at the
top of a bounce. Animatica is a tool for creating animations.

| File | Use |
| --- | --- |
| `animatica/mark.svg` | The standard mark, for 48 pixels and up. |
| `animatica/mark-small.svg` | A heavier drawing for 32 pixels and under. |
| `animatica/mark-bleed.svg`, `mark-small-bleed.svg` | Square versions for platforms that mask icons. |
| `animatica/lockup-on-dark.svg`, `lockup-on-light.svg` | Mark and wordmark. |
| `animatica/lockup-adaptive.svg` | A lockup whose word follows the viewer's light or dark setting. |
| `animatica/wordmark-on-dark.svg`, `wordmark-on-light.svg` | The word alone. |
| `animatica/mark-512.png`, `-192`, `-32` | Raster exports. The 32 pixel one uses the small drawing. |
| `animatica/mark-bleed-512.png`, `-192`, `mark-small-bleed-32.png` | Square raster exports for app icons. |

## Mechanaria

Plates shows three plates swinging from one hinge, with the disc behind them.

| File | Use |
| --- | --- |
| `mechanaria/mark.svg` | The standard mark, for 48 pixels and up. |
| `mechanaria/mark-small.svg` | A heavier drawing for 32 pixels and under. |
| `mechanaria/mark-bleed.svg`, `mark-small-bleed.svg` | Square with no rounded corners, in the standard and small drawings. |
| `mechanaria/lockup-on-dark.svg`, `lockup-on-light.svg` | Mark and wordmark. |
| `mechanaria/lockup-adaptive.svg` | A lockup whose word follows the viewer's light or dark setting. For READMEs. |
| `mechanaria/wordmark-on-dark.svg`, `wordmark-on-light.svg` | The word alone. |
| `mechanaria/mark-512.png`, `-192`, `-32` | Raster exports. The 32 pixel one uses the small drawing. |
| `mechanaria/mark-bleed-512.png`, `-192`, `mark-small-bleed-32.png` | Square raster exports for app icons. |

## Colour

| Name | Value | Where |
| --- | --- | --- |
| Cream | `#fff4e6` | The disc in every mark. Slotbench's own colour. |
| Ink | `#27272f` to `#111116` | Slotbench tile, top to bottom. Text ink is `#17171c`. |
| Paper | `#fff8ee` to `#f1e3cf` | Slotbench light tile. |
| Teal | `#68e5ca` | Emotiona. |
| Deep teal | `#1d5759` | Emotiona's shaded area. |
| Emotiona ground | `#172230` to `#0b0f16` | Emotiona tile. |
| Orange | `#ff8a2b` | Scenaria. |
| Rose | `#ff6f9f` | Animatica UI accent. |
| Animatica arcs | `#7a2148`, `#c2336b` | Animatica's back and front arcs. |
| Animatica foreground | `#ff8fb4` to `#ee4580` | Animatica's nearest layer. |
| Animatica ground | `#33152a` to `#170912` | Animatica tile. |
| Violet | `#a594ff` | Mechanaria UI accent. |
| Mechanaria plates | `#3d2f94`, `#5a46c8`, `#b0a1ff` to `#7460ea` | Mechanaria's three plates, back to front. |
| Mechanaria ground | `#241e3b` to `#100d1c` | Mechanaria tile. |

## Type

Wordmarks are set in Outfit Semibold with slightly tightened spacing and
converted to outlines, so the files need no font. Outfit is licensed under the
SIL Open Font License.

## Regenerate exports

Run `uv run apps/site/brand/export.py` from the repository root. It reads the
four SVG masters for each product, uses resvg to render the PNGs and refreshes
the lockups and app copies. FontTools outlines the Animatica wordmark from the
landing page's Outfit Semibold WOFF2 at 68 px with tracking of −15 font units.
The Emotiona and Mechanaria wordmarks retain their existing outlines.

## Clear space and size

Keep clear space of at least a quarter of the tile's width around a mark or
lockup. Do not use a lockup under 20 pixels tall; use the mark alone.
