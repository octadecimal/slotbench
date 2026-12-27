# Slotbench landing page: a page for each product

**Status:** active
**Area:** Shared

Proposed on Dec 26, 2026 from a prototype the owner approved. Merging this plan authorized Slice 1. The owner authorized Slice 2 on Dec 27, 2026.

[Planning index](../plans.md)

**Goal** A visitor to slotbench.com sees a short home page, opens a small page for any of the four products, watches it work in a carousel, and can ask for a place from every page.

## Why

The landing page describes the four products in one long page and shows none of them working. The owner compared three prototypes and chose the quietest: a home page and one page per product.

## Decisions

1. Build direction B: *"Let's do B, I think it's the least obtrusive, even though the others are quite cool."* (user, Dec 26, 2026)
2. The approved look and moves are revision 4, about 0.93 s to open a card, 0.58 s back and 0.52 s between products: *"Absolutely perfect :) Approved for merge and deploy!"* (user, Dec 26, 2026)
3. The owner tried revision 4 at phone size and wants it live quickly: *"I tried it on emulated phone too, it looked good. Let's get this live ASAP"* (user, Dec 26, 2026). So the first release uses the clips they saw, and phone-sized clips come later.
4. Slice 2 may be built and merged on green, without waiting for the owner to look first: *"Yes, please make sure everything keeps going. Everything is approved to be merged on green. If a question pops up, have you or it come up with the best answer, do not wait for me."* (user, Dec 27, 2026). If the phone clips don't clearly look better on a phone, the pull request stays a draft with the pictures.

## Slices

### Slice 1: The five pages

- **Status:** merged in #757
- **Merge:** on green
- **Touches:** `apps/site/**`, `docs/plans/mockups/landing-product-pages/**`

The landing site serves a short home page and one page each for Emotiona, Scenaria, Animatica and Mechanaria, generated from one template. Each product page plays its approved clip from memory, and the approved moves join the pages. `site:compare` checks all five pages against the [design reference](../../apps/site/docs/design/product-pages/README.md).

Rules:

- Regenerate the committed HTML after changing the shared template or product list.
- Use the clean addresses, such as `/emotiona`, and load files from root addresses.
- Fetch a clip only when the carousel is on screen, the browser tab is visible and the page's move has ended. Play it from memory, because the live host does not answer range requests.

### Slice 2: Phone-sized clips and a recording script

- **Status:** authorized on Dec 27, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `apps/site/**`

Picked for a build by the user on Dec 27, 2026.

**Outcome** The carousel text is readable on a phone, and the clips can be made again when a product's carousel changes.

A script records each product's public sign-in page, without signing in, at a wide and a phone size. The page serves the phone set to narrow screens. The first release's clips are recordings of the wide carousels, whose text is small at 390 px. The build keeps pictures of the first release beside the phone set for the owner.

## Considered and set aside

- **One page with four full-screen stops, and one pinned scene that changes.** The owner found both more obtrusive.
- **Answering range requests in the Worker.** It would need the Worker to run for the clips, which changes its settings. Playing from memory needs no server change.
- **Three slices.** The page, player and moves share the same files and ship together, so splitting them would add waiting and no safety.

## Risks

- **Real devices are untested.** Playwright's WebKit is not Safari on an iPhone. The report after the deploy says so and asks the owner to open the page on their phone.
- **A move blocks clicks while it runs.** It stays under one second, and the tests cover interrupted moves.
- **The recordings can fall behind the products.** Emotiona's sign-in graphic changed just before this plan. Before the pull request, the builder looks once at each clip beside its public sign-in page and reports any visible difference. No test contacts those sites. Slice 2 makes new recordings easy.
