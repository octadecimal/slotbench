# Concept layers

`splitLayers` in [index.ts](index.ts) turns a concept, each layer's coverage and
a method's fills into the layers' pictures, so no method paints over a pixel
the concept shows. It is pure: it calls no provider, stores nothing and leaves
its inputs unchanged. [The plan](../../../docs/plans/concept-layers.md) says who
calls it. Callers never copy it.

The front to back order is Foreground, Frame, symbols, Panel, Background. A
method that separates no Frame or Panel leaves it out.

## Compositing rules

- **Values.** Stored 8-bit sRGB values are blended with straight alpha, with no
  linear-light conversion, as the [worker's composite](../scene/composite.ts)
  does. A pixel is computed in floating point and rounded once, half up.
- **Coverage** of 254 or more counts as 255, after any scaling.
- **Scaling.** A picture of another size is stretched to the concept's size with
  bilinear sampling at pixel centers, in integer weights. It never leaves the
  range of its source, so a resize adds no halo. A four-channel fill is
  weighted by its alpha, so its clear pixels add no color. It is meant for
  enlarging: a much larger picture would alias.
- **Colors.** Every layer behind another takes the method's fill. Outside the reel
  area, a layer that nothing in front covers takes the concept's pixel, and the
  frontmost layer that covers a pixel gets the color that brings the stack back
  to the concept's pixel, clamped to 0 to 255. A layer's clear pixels are zero.
- **Colors in the reel area.** Where the reel mask is above 0, the concept may show
  a painted symbol, so no color is solved from it. This is how the plan's rule
  for a pixel that a layer in front covers partly reads there.
  - A Foreground or Frame pixel with nothing in front and full given coverage
    still takes the concept's pixel, because that pixel is the layer.
  - A softer Foreground or Frame pixel, and the layer the symbols stand on at any
    coverage, never take the concept's pixel at that spot. With nothing in front,
    they take it at the layer's nearest solid pixel that nothing covers, at most
    8 px away. Ties go to the upper pixel, then the left one.
  - Solid pixels that can hold a painted symbol don't count: for the Frame, where
    the mask is full, and for the Panel and Background, where it is above 0.
  - With none in reach, the Frame and Panel take their fill, a Panel without one
    takes the plain panel color, and the Background takes the method's
    background. The Foreground has no fill and takes the color drawn behind it,
    so that edge disappears at rest. Over runtime symbols it still shows, as a
    faint fringe of that color, so a Foreground edge wider than 8 px can look
    dirty while the reels spin.
- **Frame and reel mask.** The Frame keeps its coverage times
  `1 − mask/255`, so it gives way along the mask's soft edge and is clear where
  the mask is full.
- **Panel and reel mask.** The painted panel is laid once, by the mask `m` from 0
  to 1, over the layer behind the symbols: the Panel, or else the Background. Over
  a layer with coverage `p`, the result covers `m + p(1 − m)` and its color is
  `(painted × m + own × p(1 − m))` divided by that coverage.
- **Panel color.** Without `panelFill`, the panel is the median color of the
  concept on the outermost ring of pixels where the mask is full. Only pixels
  that the Foreground covers are skipped, since the mask wins over the Frame.
  Where the Foreground covers the whole ring, the next ring inward counts, and
  so on. If it covers every ring, the outermost one counts anyway. A mask that is
  full nowhere uses the pixels where it is above 0.

## Measures

The layers are drawn without symbols and compared with the concept where the
reel mask is 0.

A soft edge over coverage `a` of 255 and a color `u` behind it can only reach
`round(u × (1 − a/255))` to `round(a + u × (1 − a/255))`. Each channel is judged
alone. Where the concept is more than 1 level outside that range, no color keeps
the 1-level rule. A pixel is one of the `faults` if any channel is off by more
than 1 level without being out of reach like that, and `clamped` if only
channels out of reach are. `over10` is the share of compared pixels that differ
by more than 10 levels in any channel, clamped ones included.

A faint edge over a fill far from the concept is the usual clamped case. Tight
coverage, or a fill that matches the concept near the edge, avoids it.

`transparentBackground` counts Background pixels that a method's see-through
background or background fill left short of opaque. `frameInReelArea` counts
reel area pixels with more Frame coverage than the mask leaves, which is none
where the mask is full.
