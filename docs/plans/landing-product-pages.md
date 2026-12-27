# Slotbench landing page: a page for each product

**Status:** active
**Area:** Shared

Proposed on Dec 26, 2026 from a prototype the owner approved. Merging this plan authorizes Slice 1. Slice 2 is a later improvement and is not authorized.

[Planning index](../plans.md)

**Goal** A visitor to slotbench.com sees a short home page, opens a small page for any of the four products, watches it work in a carousel, and can ask for a place from every page.

## Why

The landing page describes the four products in one long page and shows none of them working. The owner compared three prototypes and chose the quietest: a home page and one page per product.

## Decisions

1. Build direction B: *"Let's do B, I think it's the least obtrusive, even though the others are quite cool."* (user, Dec 26, 2026)
2. The approved look and moves are revision 4, about 0.93 s to open a card, 0.58 s back and 0.52 s between products: *"Absolutely perfect :) Approved for merge and deploy!"* (user, Dec 26, 2026)
3. The owner tried revision 4 at phone size and wants it live quickly: *"I tried it on emulated phone too, it looked good. Let's get this live ASAP"* (user, Dec 26, 2026). So the first release uses the clips they saw, and phone-sized clips come later.

## Slices

### Slice 1: The five pages

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Touches:** `apps/site/**`, `docs/plans/mockups/landing-product-pages/**`

Mockup: [Landing page with a page for each product](mockups/landing-product-pages/1.html). Its pages, styles, script and clips are in [`apps/site/docs/design/product-pages`](../../apps/site/docs/design/product-pages/README.md). Port them; don't redesign them.

**Outcome** slotbench.com serves the approved home page and `/emotiona`, `/scenaria`, `/animatica` and `/mechanaria`, with the carousels and the moves between pages.

**Changes for members** The home page is shorter: each product card opens that product's page, and "Why a bench" and "How it fits" are gone. Each product has a page with a carousel and its own signup form.

One pull request delivers all of it, because the owner approved it as one look. The slice covers:

- **Pages.** `site/` stays published as it is, with no bundling. A script in `apps/site/scripts` writes the five HTML files from one template and one list of products. The files are committed, and a test fails when they are out of date. Links use `/`, `/emotiona` and so on. The host serves `/emotiona` from `emotiona.html` and redirects `/emotiona.html` to it. The mockup's script and links use `.html` names, `./` and relative paths. Change them all: match the four addresses and `/` exactly, bind the way home to the links to `/`, and load files from root addresses such as `/fonts/…`.
- **Old links.** `/#suite` lands on the cards and `/#access` on the signup.
- **Page details.** Each page has its own title, description, canonical address and social tags. Keep the live page's PNG icons. Drop the mockup's `noindex` tag and its "Prototype" wording.
- **Honest status.** Emotiona and Scenaria say "Private early access" and link to `https://emotiona.app` and `https://www.scenaria.app`. Animatica and Mechanaria say "In development", offer only "Tell me when it opens", and have no sign-in link; the Sign in menu lists them as "Not open yet". This holds even if their sign-in pages come online first. The site links to no other product address.
- **Signup.** Keep the live form's behavior and markup on all five pages: the hidden `company` field, the messages, and posting without JavaScript. The mockup's form leaves these out, and its styles leave out the orange error text, which must win over a product's accent color. The mockup's script runs in the page's head, so forms are set up once the page has loaded. The API, database, migrations and Worker settings don't change, so a visitor without JavaScript who signs up on a product page gets the confirmation on the home page.
- **Clips without range requests.** The live host answers a request for part of a file with the whole file. Safari does not play an ordinary video from such a host, and seeking can fail elsewhere. Local servers and the mockup's own server hide this. So the page fetches the clip once and plays it from memory:
  - The HTML has no video address and no native controls, only the poster. Without JavaScript, the poster and the written list of clips are enough.
  - Nothing is fetched until the carousel is on screen, the browser tab is visible and the page's move has ended.
  - The clip is held as `video/mp4` whatever type the host sends, and the video is muted and plays inline.
  - A tab chosen before the clip has arrived updates the caption at once, and the clip starts at that part when it is ready.
  - If the fetch fails or the browser refuses to play, the poster, the captions and a working Play button stay. A clip that has arrived is kept, so the next press plays at once.
  - Leaving the page stops the fetch and frees the memory on `pagehide`, not earlier, or the picture would vanish during the move. A page restored by Back loads its clip again after the move ends.
- **Playing.** The clip plays only while the carousel is on screen and the browser tab is visible, and a visitor's pause holds. The mockup doesn't watch for a hidden tab, so add that. With reduced motion the clip never starts by itself and isn't fetched until a tab or Play is used. The home page fetches no clip.
- **Moves.** Copy the mockup's animation as it is. It is an enhancement: a browser without it, or with reduced motion, loads the next page normally. Going back shows the accent outline at full strength, which is part of the approved design.
- **Budget.** Before any clip, the home page transfers at most 400 KB and a product page at most 250 KB, uncompressed. A clip is at most 1.8 MB. A product page loads only its own landscape.
- **Design reference.** The new mockup replaces `landing-mockup.html` in `apps/site/docs/design`, and `site:compare` checks all five pages against it at 1440, 768 and 390 px. It serves the mockup over HTTP, because its fonts don't load from local files, and waits for the posters. Keep the published scripts type-checked: `tsconfig.node.json` names `site/main.js`. Update the README, `AGENTS.md` where it describes one page, and the design README. The slice's summary later removes only the entry page in `docs/plans/mockups`; the design reference stays.

**Verify** These run before merge, in the site's CI job unless noted. Don't edit `.github/`, because that runs every product's checks:

- The signup journey works on every page, including without JavaScript, against the local database only.
- Titles, canonical addresses, old links, status wording and every link target are as above. Nothing links to an address outside the two sign-in pages.
- With a test server that ignores range requests and answers `200`, the clip is fetched once, plays, and every tab jumps to its part. If the job's Chromium can't decode the clips, run this test in the Chrome that the runner already has. Once, locally in WebKit, show that a plain `<video src>` from the same server fails.
- The clip is not requested on the home page, or with reduced motion before a click. It pauses when scrolled away and when the tab is hidden, and no animation frame loop runs while it is paused.
- The opening move's own animations end in under one second. Read that from the animations, not from a clock, which is unreliable in CI. Cards open by mouse and by keyboard. A double click, Back part-way, and Back then Forward leave the right page with no leftover animation names. Without view transitions the same links work.
- The page weights stay within the budget.
- The pages load, navigate and accept a signup in Firefox and WebKit through Playwright, and WebKit plays a clip where its build can. This runs locally, and the pull request gives the result.
- No page scrolls sideways at 320, 390, 768 and 1440 px, and keyboard focus is visible.
- `site:compare` passes locally, and the pull request shows pairs of the mockup and the real pages at 390, 768 and 1440 px. It also shows frames from the middle of each move.

**Merge** The owner has approved this exact look for merge and deploy, so the pull request merges once its checks and an independent review are clear and the pairs show no visible difference. If something visible differs, or a choice was made that the owner has not seen, ask them about that point first, with a picture. Keep a local and a private preview running while CI runs.

**Deploy** The agent that merges the change deploys it, as [the site's instructions](../../apps/site/AGENTS.md) say. First record the live version and confirm the `cf` command that returns to it, before using it. Then check all five live pages at 390 and 1440 px, including that a clip plays and its tabs jump, in Chromium and WebKit. Never submit the live form. If something is wrong, return to the previous version first and then fix it. Changes to Cloudflare settings, DNS, the Worker's name or domain, or the database are not authorized.

### Slice 2: Phone-sized clips and a recording script

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 1

**Outcome** The carousel text is readable on a phone, and the clips can be made again when a product's carousel changes.

A script records each product's public sign-in page, without signing in, at a wide and a phone size. The page serves the phone set to narrow screens. The first release's clips are recordings of the wide carousels, whose text is small at 390 px. The owner looks at the phone set before it merges, because it is new to them.

## Considered and set aside

- **One page with four full-screen stops, and one pinned scene that changes.** The owner found both more obtrusive.
- **Answering range requests in the Worker.** It would need the Worker to run for the clips, which changes its settings. Playing from memory needs no server change.
- **Three slices.** The page, player and moves share the same files and ship together, so splitting them would add waiting and no safety.

## Risks

- **Real devices are untested.** Playwright's WebKit is not Safari on an iPhone. The report after the deploy says so and asks the owner to open the page on their phone.
- **A move blocks clicks while it runs.** It stays under one second, and the tests cover interrupted moves.
- **The recordings can fall behind the products.** Emotiona's sign-in graphic changed just before this plan. Before the pull request, the builder looks once at each clip beside its public sign-in page and reports any visible difference. No test contacts those sites. Slice 2 makes new recordings easy.
