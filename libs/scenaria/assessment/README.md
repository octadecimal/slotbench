# Visual assessment

Import from `libs/scenaria/assessment/index.ts`. The functions read straight RGBA
bytes and dimensions from decoded images or operation results. Use validated
geometry from the approval and pass `null` for unavailable images. Findings
use source pixels. Pivots use crop output coordinates, ready for a variant.
No function runs operations, mutates artwork or consumes retries.

1. `assessFrame` checks the crop against the approved opening and returns
   its center in output coordinates. For a native-size extraction, pass
   the registered `concept` to also inspect each rail outside a clear
   opening. A `rail-gap` is an invitation to compare the frame.
2. Call `assessPlate` on the full-size plate. Pass the registered frame
   separately as `frame: { region, opening }` and the other hidden source
   regions as `occluded`, even if the fill looks convincing. Edges across
   the opening's rim count toward the rails. Pairs wholly inside the opening
   have a separate contour count. A match produces a `residual` at the
   opening with `evidence.insideOpening` set to true. Use it only to warn
   about possible painted symbols, since scenery can match too. A
   `smooth-patch` marks a low-detail rectangle surrounded by texture,
   including inside the opening. Use `prioritize` on
   combined findings. Holes and blocked cells come first. An unavailable
   check cannot establish readiness. The worker owns required-role checks,
   locks, cancellation and retry limits.
3. Use `Finding` to validate the finding kind, action and source region.
   The editor's Compare concept and Compare candidate views let the artist
   inspect the assembly and repairs while keeping the saved scene editable.

## Synthetic calibration

Run `node --test tests/assessment.test.ts`. The plate must be fully
opaque. Frame checks skip pixels straddling the
outer rim after resampling. On a scaled axis, partial alpha within three
source or output pixels of the rim (whichever spans more of the image)
can come from interpolation. Review this evidence once for the opening.
Opaque intrusions and alpha farther inside still block each affected
cell. Cells without a complete sample need review.

For each side of a clear opening, count positions along its span where
the entire band has alpha below 128 and the concept differs by at least
40 RGB levels from the pixel just outside the crop (clamped at the canvas
edge). Flag at least half a side with eight or more such positions.
A thin continuous stroke counts as coverage. Background texture can
mimic a missing rail and scattered opaque fragments can hide one.
Low-contrast rails can escape detection. A flat rail flush with the
canvas edge has no exterior sample, so the clamped reference can be the
rail itself. Inspect these edges even when there is no warning.

For opaque plates, use square tiles of one ninety-sixth of the shorter
dimension rounded up, at least four pixels. A tile is smooth when fewer
than 10% of pixels step by 12 RGB levels or more from their left or upper
neighbor. Flag connected smooth tiles filling at least 85% of a box
five or more tiles across in each direction. Require half the box in a
removal region and texture along at least half of each side two tiles
out. This can miss subtle transitions and fills that blend into a sky or
reach the image edge. An intentional panel can also trigger inspection.

Seams require a new contrast step along 15% of a
repair perimeter and residuals require half the original strong edges to
survive. Both need at least four samples and only suggest inspection.
Check the perimeter as well as the interior for copied contours. Compare
the directions of signed RGB steps at the same location using cosine
similarity. Positive gain and constant offsets preserve direction. A step
of at least 20 levels matches when the directions agree within 45 degrees
or either endpoint stays within 16 levels of the original. Weaker steps
need directional agreement both locally and across the region's original
strong edges. For a residual, `evidence.pixels` counts matching pairs
and `edgePixels` counts the original strong pairs.
