# Landing page design reference

[Direction B, revision 4](product-pages/README.md) is the approved design.
It covers the home page, the four product pages, and the moves between them.
The forms in the reference only confirm on screen.

Run `corepack pnpm exec nx run site:compare` from the repository root to serve
the reference and the published pages over HTTP. The check compares all five
pages at 390, 768 and 1440 px and captures the middle of the open, close, next
and previous moves. At 390 px, the card and player pictures use the phone-sized
posters and are excluded from the pixel diff while keeping the rest of the page
exact. The images are written to `apps/site/.preview/landing/`.
