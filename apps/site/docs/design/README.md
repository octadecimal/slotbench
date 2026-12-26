# Landing page design reference

`landing-mockup.html` is revision 3 of the design and the reference for the
page in `site/`. The coordinator specified revision 3 on the owner's delegation.
The owner confirms it when testing the pull request.

It is a self-contained mockup: open it in a browser to view it. Its form only
confirms on screen and sends nothing.

`corepack pnpm exec nx run site:compare` checks the built page against it.

## What changed in revision 3

- The footer names Dylan Heyes as the copyright holder.

- Animatica joins the suite as the motion tool in development. Its dimmed tile
  waits above Scenaria on the right reel, and its card sits between Scenaria and
  Mechanaria. The cards form a two-by-two grid from 640 px and stack below it.
- The Emotiona and Mechanaria tiles use the new marks. Animatica's card uses a
  rose ground and bounce arcs, and Mechanaria's card uses fanned plates. Each
  card reserves space below the copy and status for its artwork.
- The workflow adds motion before the engine. At 600–999 px the idea spans the
  first row and the four product steps sit two by two, then all five sit in one
  row from 1000 px.
- The reference carries forward the live page's software-suite wording,
  metadata, navigation and headings.

## What changed in revision 2

Revision 2 adds Mechanaria, the game engine in development:

- The opening sentence names it, and its mark waits, dimmed, one stop above the
  Slotbench tile on the middle reel. The caption says "The engine is next up."
- It has a third card, marked "In development" and with no link, in place of the
  dashed "Next on the bench" line. The cards sit three across from 960 pixels.
  From 640 to 959 pixels it fills the row below the other two, and under that
  all three stack.
- The section's kicker, heading and sentence cover two studios and one engine.
- From 960 pixels the cards are taller and the Emotiona card's artwork shorter,
  so the artwork clears the text.
- Step 4 names it and has a violet dashed border.

It also raises the contrast of faint text to meet WCAG AA. Both values are in
`site/styles.css`:

| Where | Revision 1 | Revision 2 |
| --- | --- | --- |
| `--faint` in `.sb` | `rgba(255,244,230,.42)` | `rgba(255,244,230,.55)` |
| `.paper .kicker` | `rgba(23,23,28,.5)` | `rgba(23,23,28,.64)` |
