# /// script
# requires-python = ">=3.12"
# dependencies = ["fonttools[woff]==4.69.1", "resvg-py==0.6.0"]
# ///
"""Regenerate product lockups, raster exports and the copies used by the apps."""

from math import ceil
from pathlib import Path
import re
from shutil import copyfile

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from resvg_py import svg_to_bytes


BRAND = Path(__file__).resolve().parent
ROOT = BRAND.parents[2]
SVG = '<svg xmlns="http://www.w3.org/2000/svg"'
COLOURS = {"on-dark": "#fff4e6", "on-light": "#17171c"}


def number(value):
    return f"{value:.1f}".removesuffix(".0") if abs(value) >= 0.05 else "0"


def animatica_wordmarks():
    font = TTFont(BRAND.parent / "site/fonts/outfit-latin-600-normal.woff2")
    glyphs = font.getGlyphSet()
    cmap = font.getBestCmap()
    bounds = BoundsPen(glyphs)
    outline = SVGPathPen(glyphs, ntos=number)
    # The existing wordmarks use 68 px type and -15 font units of tracking.
    scale = 68 / font["head"].unitsPerEm
    x = 0
    for letter in "Animatica":
        glyph = glyphs[cmap[ord(letter)]]
        for pen in (bounds, outline):
            glyph.draw(TransformPen(pen, (scale, 0, 0, -scale, x, 0)))
        x += (glyph.width - 15) * scale
    left, top, right, bottom = bounds.bounds
    width = ceil(right - left + 8)
    height = ceil(bottom - top + 8)
    box = f"{number(left - 4)} {number(top - 4)} {width} {height}"
    for theme, colour in COLOURS.items():
        word = f'<path d="{outline.getCommands()}" fill="{colour}"/>'
        (BRAND / "animatica" / f"wordmark-{theme}.svg").write_text(
            f'{SVG} viewBox="{box}" width="{width}" height="{height}">'
            f'<title>Animatica</title>{word}</svg>\n', encoding="utf-8", newline="\n"
        )
    return number(128 - left), ceil(136 + right - left)


def lockups(directory, mark, placement):
    # Only the surrounding SVG viewport and ID namespace change in a lockup.
    inner = re.sub(r"^(<svg[^>]*><title>[^<]*</title>)", "", mark.strip())
    inner = re.sub(r'(id="|url\(#)([\w-]+)', r"\1m-\2", inner)
    tile = '<svg x="8" y="8" width="96" height="96" viewBox="0 0 512 512">' + inner
    for theme, colour in {**COLOURS, "adaptive": None}.items():
        destination = directory / f"lockup-{theme}.svg"
        if placement is None:
            original = destination.read_text(encoding="utf-8")
            result, count = re.subn(r'<svg x="8".*?</svg>', lambda _: tile, original, flags=re.DOTALL)
            if count != 1:
                raise ValueError(f"Expected one embedded mark in {destination}, found {count}.")
        else:
            x, width = placement
            outline = (directory / "wordmark-on-light.svg").read_text(encoding="utf-8")
            path = re.search(r'<path d="([^"]+)"', outline)[1]
            style = ""
            fill = f'fill="{colour}"'
            if theme == "adaptive":
                style = '<style>#word{fill:#17171c}@media (prefers-color-scheme:dark){#word{fill:#fff4e6}}</style>'
                fill = 'id="word"'
            result = (
                f'{SVG} viewBox="0 0 {width} 112" width="{width}" height="112">'
                f'<title>Animatica</title>{style}{tile}'
                f'<path {fill} d="{path}" transform="translate({x} 80.3)"/></svg>\n'
            )
        destination.write_text(result, encoding="utf-8", newline="\n")


def main():
    slotbench = BRAND / "slotbench"
    light = (slotbench / "mark-light.svg").read_text(encoding="utf-8")
    tile_clip = '<clipPath id="tile"><rect width="512" height="512" rx="116"/></clipPath>'
    (slotbench / "mark-light-bleed.svg").write_text(
        light.replace(tile_clip, "").replace('<g clip-path="url(#tile)">', "<g>"),
        encoding="utf-8", newline="\n"
    )

    animatica = animatica_wordmarks()
    for product in ("emotiona", "animatica", "mechanaria"):
        directory = BRAND / product
        lockups(directory, (directory / "mark.svg").read_text(encoding="utf-8"),
                animatica if product == "animatica" else None)
        for source, export, sizes in (
            ("mark", "mark", (192, 512)),
            ("mark-small", "mark", (32,)),
            ("mark-bleed", "mark-bleed", (192, 512)),
            ("mark-small-bleed", "mark-small-bleed", (32,)),
        ):
            for size in sizes:
                png = svg_to_bytes(svg_path=str(directory / f"{source}.svg"), width=size,
                                   height=size, skip_system_fonts=True)
                (directory / f"{export}-{size}.png").write_bytes(png)
        copyfile(directory / "mark.svg", BRAND.parent / f"site/assets/{product}-mark.svg")

    emotiona = BRAND / "emotiona"
    docs = ROOT / "docs/emotiona/brand"
    studio = ROOT / "apps/emotiona/studio"
    copyfile(emotiona / "mark-small.svg", studio / "src/emotiona.svg")
    copyfile(emotiona / "mark.svg", docs / "app-icon.svg")
    copyfile(emotiona / "lockup-adaptive.svg", docs / "wordmark.svg")
    for size in (32, 192, 512):
        copyfile(emotiona / f"mark-{size}.png", docs / f"app-icon-{size}.png")
    for source, filename in (
        ("mark-192", "emotiona-192"),
        ("mark-512", "emotiona-512"),
        ("mark-bleed-192", "emotiona-touch-192"),
        ("mark-bleed-512", "emotiona-maskable-512"),
    ):
        copyfile(emotiona / f"{source}.png", studio / f"public/{filename}.png")
    copyfile(BRAND / "mechanaria/mark-small.svg", ROOT / "apps/mechanaria/studio/src/mark.svg")


if __name__ == "__main__":
    main()
