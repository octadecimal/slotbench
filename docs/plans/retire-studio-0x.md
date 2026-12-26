# Retire Studio 0.x and modularize Studio 1.x

**Status:** complete
**Area:** Emotiona

Studio 1.x is the only Studio members need. This plan removes the 0.x interface, gives the 1.x source a clear folder structure, loads the heavier stages on demand, splits eight oversized modules, and enforces one-way imports between folders. Apart from the retired 0.x screens, Studio looks and behaves as it does today.

[Planning index](../plans.md) · [Studio shell](studio-shell.md) · [Saved game lifecycle](saved-game-lifecycle.md) · [Custom symbol artwork](custom-symbol-artwork-theme-kit.md) · [Playtest animations](playtest-cascade-animations.md)

**Goal** One Studio, a first load with less than half of today's JavaScript, no hand-written Studio module above 900 lines among the eight named here, and folder dependencies that can't loop.

## Why

All measurements are from `1e001c3`.

- The signed-in page mounts all of 0.x as a hidden child of the 1.x host. Once that mount and the last type-only imports go, 190 source files (about 50,300 lines) are unreachable. Another 37 unit-test files touch them.
- The signed-in page statically loads 2,789 kB of JavaScript (799 kB gzipped) and 479 kB of CSS. An in-memory Vite build with this plan's first four slices applied gives 1,145 kB of JavaScript (335 kB gzipped) and 216 kB of CSS.
- Eight modules hold about 25,300 lines. The largest, `fit-view.tsx`, has 6,808, with one component of about 3,000.
- After 0.x is gone, 16 folders and the root modules still form one import cycle. Ten folders import `studio-preview/` directly, 163 times in all.

## Decisions

1. **Full retirement (owner, Dec 19, 2026):** Remove every 0.x screen, route, the legacy conversion UI, the 0.x tour, and 0.x-only unit and browser tests. There is no backwards-compatibility requirement.
2. **Delivery (owner, Dec 19, 2026):** No brainstorming round. The plan gets an adversary review, then each slice merges on green.
3. **Rust boundary (owner, Dec 19, 2026):** Rust and API code stay out of scope unless a 0.x-only path is plainly dead and cleanly isolated. Document the boundary.
4. **Rename window (owner, Dec 19, 2026):** This is the time to rename `studio-preview/`. The plan chooses the scope.
5. **Lazy loading (owner, Dec 19, 2026):** Load Playtest, Optimize, Generate, Analyze, Export, Admin Ops, Accounts and `/verify` on demand behind clean Suspense boundaries, and prove the reduction with `vite build`.
6. **Pure extraction (owner, Dec 19, 2026):** Splitting the eight modules changes structure only. Behavior and React 19 render scoping stay the same.
7. **Verification (owner, Dec 19, 2026):** Every slice passes `corepack pnpm check` and the relevant Playwright specs.
8. **One-way layers (owner, Dec 19, 2026):** Break the folder cycle, type-only imports included, and enforce one-way layers with ESLint. Add no Nx projects or packages and change no behavior.
9. Load deferred stages, tours and account pages through `onDemand()` and render them in `LazyBoundary`. Their styles load after the shell in visit order. Include states such as `:disabled` in stage selectors when an equally specific rule could override the shell. ([#507](https://github.com/octadecimal/emotiona/pull/507))
10. Maintain folder boundaries, root modules and public entry isolation in `apps/studio/module-layers.mjs`. Give nested folders names distinct from top-level folders so relative import checks can identify their owners. This replaces the temporary lists from [#488](https://github.com/octadecimal/emotiona/pull/488). ([#515](https://github.com/octadecimal/emotiona/pull/515))

## Proposed design

These are the plan's choices, not owner decisions.

### Old links and games without a Studio draft

`/studio/0` and `/workspace` already open 1.x Welcome, and keep doing so. Only `/games/<id>` without a `studio-draft` or `studio-share` parameter still reaches 0.x. The auth gate rewrites that URL to `/studio/1?studio-draft=<id>` before it renders the host, so the existing draft loader handles every case:

| The link points to | The member sees |
| --- | --- |
| Their own game with a Studio draft | The draft opens |
| Their own archived game | The existing recovery card on Welcome |
| Their own game with no Studio draft | Welcome with this alert: "This game has no Studio draft, so it can't be opened. Its saved data is kept. You can rename, archive or delete it under Saved games." |
| Anyone else's game, or a deleted one | The existing "unavailable for the current account" alert |

A member can no longer read another member's public 0.x results in Studio. Revision links that use `studio-share` are unaffected. Nothing in this plan deletes or migrates stored data, and old drafts and results stay readable through the API.

### Folder layers

Every folder may import from lower layers only. Folders in the same layer don't import each other. Slice 3 moves files into this structure once, so later slices never move them again. Slice 13 enforces it.

| Layer | Folders and root modules | Holds |
| --- | --- | --- |
| 1 | `round-contract/`, `grid-motion/`, `brand.tsx`, `emotiona.svg`, `styles.css` | Round contracts, exact fractions, shared motion, brand |
| 2 | `preferences/` | Preference store, formatting, sound, motion |
| 3 | `showcase/`, `release-history/` | Public showcase and landscape, release notices |
| 4 | `auth/` | Session client, authenticated requests, sign-in page |
| 5 | `model/`, `accounts/` | Draft state, decoders, target math and starters, with no components; account pages |
| 6 | `games/`, `runs/`, `round-player/` | Saved-game client, generated-run evidence, round playback |
| 7 | `stage-kit/` | Inspector slots, glyphs, icons, mode switchers, tour signals |
| 8 | `fit/` | Optimize session, settings, candidates and service |
| 9 | `editor/`, `targets/`, `optimize/`, `generation/`, `analysis/`, `export/`, `playtest/`, `library/` | One folder per stage, plus the personal library |
| 10 | `tour/` | Tour catalog, steps and controller |
| 11 | `studio/` | Auth gate, host, shell, stage registry, saved history |
| Entry | `main.tsx`, `sign-in-main.tsx`, `verify-main.tsx` | Page entries |

`verifier/` stands apart and may import only `brand.tsx` and `grid-motion/`. `sign-in-main.tsx` may import only `auth/` and `styles.css`. `verify-main.tsx` may import only `verifier/` and `styles.css`.

Applied to today's import graph without 0.x, this map leaves 12 of about 1,030 cross-folder import statements pointing the wrong way. The slices remove them as they touch the files:

- Slice 2 removes one, the type import from `service-transport.ts` to `targets/service.ts`.
- Slice 3 removes three by importing from the defining file: `preferences/format.ts`, `parameter-sweep.tsx` and `generate.tsx`.
- Slice 4 removes two, from the tour signals to the Analyze and Export views.
- Slice 13 inverts the last six.

### Names that stay

The rename covers folders, files and exported identifiers. It keeps these strings:

- `studio-preview-*` CSS classes. There are 78, used throughout the styles and tests, and renaming them would hide real changes.
- The `?studio-preview=` URL key and the `emotionaStudioPreviewDraft` history key, so bookmarks and Back keep working.
- `emotiona:studio-preview:*` storage keys, so members keep their last game, stage and selection.

### Session expiry and release updates

Only 0.x registers the sign-in overlay that keeps work in memory. Studio 1.x already saves existing games shortly after each edit, warns before leaving with unsaved work, and goes to `/sign-in?expired=1`. Removing the overlay changes nothing for 1.x members. The release notice still appears as safe to apply only on Welcome, with no draft open and no draft loading, account page or changelog in view.

### Extraction rules

Slices 5 to 12 share these rules:

- Keep the original file as the entry. It keeps its path and exports, so importers and lazy boundaries don't change. New files go in a sibling folder named after it, and only the entry imports them from outside. New files never import their entry, so the split adds no import loop.
- Keep every created or remaining source file at or below 900 lines. The sizes in the slices are estimates.
- Move code unchanged where possible. State stays in the component that owns it. A hook extracted from a component runs at the same position, with its effects in the same order.
- An extracted JSX section takes props and holds no state or effects that weren't already in it. Don't add or remove `memo`, `useMemo`, `useCallback`, keys, class names, test hooks or DOM nodes.

Prove zero drift in each pull request:

1. Existing tests pass with changes only to import and mock paths.
2. `git diff --color-moved=dimmed-zebra --color-moved-ws=allow-indentation-change` against the base leaves only imports, exports, signatures and prop passing as unmoved lines. List anything else in the pull request.
3. The HTML of the module's existing test states is the same on base and head. In each checkout, temporarily make `src/test-setup.ts` write `document.body.innerHTML` to a file named after the test before `cleanup` runs. Run the module's test file, replace React's generated IDs with a placeholder, and diff the two folders.
4. The built CSS is the same on base and head. Run `vite build --outDir` to a temporary folder in each checkout and compare the hashes of `assets/*.css`.
5. Rendering is the same. Run the slice's named interaction on base and head under React Profiler. The number of commits matches, and each component that existed before renders the same number of times. Focus, caret position and unapplied input survive the interaction. Dependency arrays don't change in the diff, so effects rerun as before.

The scripts for these checks are throwaway and aren't committed. Put the results in the pull request.

### Browser specs on one machine

The slices are built on one Windows machine. Run only one slice's browser specs at a time. When a slice lists more than four specs, run the first four locally and leave the rest to CI, which runs every spec.

### API routes Studio no longer calls

Retiring 0.x removes the Studio caller of `/api/v1/*`, `/api/v2/*` and `/api/v3/*`, and of the `/api/games` operations for original drafts, runs, swaps and public results. They stay: they are documented and tested, the results they serve still exist, and they share storage and handlers with operations that 1.x uses. Removing them would be a separate plan.

## Slices

Slices 1 to 3 run in order. After Slice 3, Slices 4 to 11 can run in parallel because each owns different files. Slice 12 waits for Slice 4 because both change `shell.tsx`. Slice 13 also starts after Slice 4 and can land before the extractions finish. It changes a few imports in files that Slices 6, 7, 11 and 12 split, so whichever merges second rebases.

### Slice 1: Retire the 0.x entry points

- **Status:** merged in #464
- **Merge:** on green

No route or control reaches 0.x: the signed-in page no longer mounts it, an old `/games/<id>` link opens in Studio 1.x, and a game without a Studio draft says so while keeping its other actions. Stored data is unchanged, and the unmounted 0.x source stays until Slice 2.

Rules:

- The auth gate alone moves every valid `/games/<id>` URL to `/studio/1` and keeps its parameters. It adds `studio-draft=<id>` only when neither `studio-draft` nor `studio-share` has a value.
- A linked game that a retry can't open, because access is denied or it has no Studio draft, loses `studio-draft` from the URL. Other failures keep it.
- Opening a link to a game without a Studio draft only reads it.
- `studioDraftUrl`, `useStudioPreviewActivity` with its default context value, and the `linkedGame` copy in `games/use-saved-games.ts` serve only unmounted 0.x code.

### Slice 2: Delete 0.x code

- **Status:** merged in #478
- **Merge:** on green
- **Depends on:** Slice 1

The repository holds no 0.x Studio source, tests, fixtures or dependencies. `games/client.ts` keeps only identity, list, create, lifecycle, `detail` and versioned-draft calls, game ID and title validation lives in `games/ids.ts`, and the coverage 1.x had borrowed from 0.x tests now sits in 1.x tests. The API routes that lost their Studio caller stay.

Rules:

- `ajv`, `@tanstack/react-router` and `@hookstate/core` are no longer installed, and the verifier's blocked-package lists still name them.
- Every private marker in `auth.spec.ts` must appear in at least one private chunk, so it can't go stale.
- `service-transport.test.ts` is what holds `sendStudioRequest` to reporting a 401 to the sign-in gate.
- `games.detail` decodes only the game's entry: access, owner, title, revisions, `archivedAt` and `hasStudioDraft`. It ignores the `working`, `lastOpenedAt` and `readerRunId` fields the server still sends. Drafts go through `games.versioned`.

### Slice 3: Move Studio into its layered folders

- **Status:** merged in #488
- **Merge:** on green
- **Depends on:** Slice 2

Studio's source sits in the folders of [Folder layers](#folder-layers), with tests beside their sources: `studio-preview/`, `tour-v1/` and `playback/` are gone. Only paths and the `StudioPreview` identifiers changed, so the built CSS is identical and each JavaScript chunk keeps its size.

Rules:

- Import a name from the file that defines it. The host no longer re-exports the saved-game ID (`stage-kit/saved-game-id.tsx`), and `model/lines-allocation.ts` no longer re-exports `AllocationFraction` (`round-contract/allocation-fraction.ts`).
- The renamed identifiers are `StudioHost`, `StudioViewerProvider`, `useStudioViewer` and `studioRegistry`. `createPreviewPersistence` keeps its name.
- A new private folder joins the blocked lists in `eslint.config.mjs` and the `src/` pattern in `verify-build.test.ts`, and, when it holds Studio-only code, the `showcase/` list and the pattern in `auth.spec.ts`.
- `preferences/index.ts` still re-exports `stage-kit/preferences-menu` until Slice 13.

### Slice 4: Load stages and account pages on demand

- **Status:** merged in #507
- **Merge:** on green
- **Depends on:** Slice 3

Opening Studio downloads Welcome, the shell, Game and Targets; Optimize, Generate, Analyze, Export, Playtest, the tour player and both account pages load separately. The first load went from 1,939,902 to 1,132,734 bytes of JavaScript and from 363,882 to 209,161 bytes of CSS. A view that can't load keeps the open game and Save in place and offers **Try again** and **Reload**.

Rules:

- Views outside the first load go through `onDemand()` in `studio/on-demand.ts` and render in `LazyBoundary`. `verify-build.test.ts` fails if a direct import brings one back or the first load exceeds its budget.
- Code in the first load reads the Analyze and Export view from `model/analyze-view.ts` and `model/export-view.ts`, and tour names from `tour/menu.ts`.
- Stage, tour and account styles load after the shell's, in visit order. A rule that depends on load order needs a more specific selector.
- `studio-loading.spec.ts` runs against the built files that the API serves, not the Vite development server.

### Slice 5: Split the Lines draft model

- **Status:** merged in #509
- **Merge:** on green
- **Depends on:** Slice 3

The Lines draft model is split into seven focused modules behind the existing entry point. The explicit facade preserves the public value and type exports and every existing caller path.

Rules:

- The public entry point stays at `model/lines-draft.ts`. Only that entry imports the split modules from outside their folder.
- Keep module-load constants in `types.ts` with type-only imports. The override decoder creates its section allowlist after the model has initialized.
- Preserve validation order so the same error appears first.

### Slice 6: Split the Optimize view

- **Status:** merged in #498
- **Merge:** on green
- **Depends on:** Slice 3

`optimize/fit-view.tsx` went from 6,813 lines to 606. Its panels, helpers, three hooks and five screen sections now sit in `optimize/fit-view/`, with no file above 855 lines. Optimize looks and behaves as before: the rendered HTML, the built CSS and the render counts all match.

Rules:

- `fit-view.tsx` stays the only entry. Files in `optimize/fit-view/` never import it, and nothing else imports them.
- Playback state, its timer and its four effects live in `use-evolution-playback.ts`. Call it before `useRunView`, with the effect that switches the inspector between them, so the effects keep their order.
- `use-run-view.ts` holds derived run data and `use-scope-actions.ts` holds the scope and setting handlers. Neither keeps state.
- The command strip, leaderboard and rail components take props and hold no state or effects. Session state stays in `fit/fit-session.ts`.

### Slice 7: Split the feature editor

- **Status:** merged in #506
- **Merge:** on green
- **Depends on:** Slice 3

The 710-line feature editor entry delegates to eight modules under `editor/feature-editor/`, each below 900 lines. Components moved whole, preserving their state, hooks, and render behavior.

Rules:

- Import `FeatureEditor`, `WagerModesPanel` and `WagerModesPanelProps` through `editor/feature-editor.tsx`. The sibling modules are private to the feature editor.

### Slice 8: Split Discovery

- **Status:** merged in #499
- **Merge:** on green
- **Depends on:** Slice 3

`generation/discovery.tsx` now holds `Discovery` and re-exports its former names, with the command strip, pool, bucket inspector, seed matrix, telemetry card, shortfall views, helpers and playback hook in `generation/discovery/`. Only file boundaries changed: markup, built CSS and render counts are the same.

Rules:

- Outside the folder, import from `generation/discovery.tsx`. Files in `generation/discovery/` never import it.
- `use-discovery-playback.ts` owns the timeline and frame playback state, its effects in their original order, and the command strip's playback controls. Bucket selection, the vessel page and the scrub reset count stay in `Discovery`.
- Helpers that more than one of these files uses live in `format.ts`.

### Slice 9: Split Generate

- **Status:** merged in #497
- **Merge:** on green
- **Depends on:** Slice 3

`generation/generate.tsx` went from 2,406 lines to 841, holding `retainedOutcomesFloor`, `GenerateWorkspace` and `Generate`. The presets, recovery model, rail forms, run console and `LiveJob` moved unchanged into `generation/generate/`.

Rules:

- `generation/generate.tsx` is the entry and keeps the `Generate` and `retainedOutcomesFloor` exports. Only it imports from `generation/generate/`, and those files never import it.
- `GenerateWorkspace` owns the preset, budget draft and rail mode, and passes them down as props.
- Live run state stays in `generation/live-run.ts` and `runs/live-state.ts`.

### Slice 10: Split the Analyze breakdowns

- **Status:** merged in #508
- **Merge:** on green
- **Depends on:** Slice 3

The 238-line `analysis/breakdown-view.tsx` entry keeps `BreakdownView` and the original exports. Its seven sibling modules hold grouping, shared parts, Symbols, Features, comparison and diversity, the recorded-event inspector, and the breakdown inspector, with matching HTML, CSS, and render counts.

Rules:

- Import the breakdown view, inspector, and their types through the original entry path.
- Keep selection state in its existing owner and recorded-event navigation in the event inspector.

### Slice 11: Split saved games and history

- **Status:** merged in #500
- **Merge:** on green
- **Depends on:** Slice 3

`studio/saved-history.tsx` is now a 56-line entry that holds `createPreviewPersistence`. The saved-game list, dialogs, history menu, revision comparison and save logic sit in six files in `studio/saved-history/`. Behavior, rendering and the built CSS are unchanged.

Rules:

- `useDraftSaves` (`use-draft-saves.ts`) owns saving an open game: the 750 ms autosave, operation IDs reused on retry, and the conflict and recovery states. Every save path for an open game goes through it.
- Any new prompt that must hold autosave back joins the autosave effect's checks and its dependency array, as the archive prompt and delete dialog do.
- The saved-game list on Welcome (`saved-chooser.tsx`) and the history menu keep separate retry IDs. Both use the dialogs in `dialogs.tsx`.

### Slice 12: Split the shell

- **Status:** merged in #516
- **Merge:** on green
- **Depends on:** Slice 4

Split the Studio shell into header, draft menu and status, phone panels, panel and Playtest hooks, and lazy view helpers. The 696-line shell entry still owns the visited-stage and covered-Playtest Activities.

Rules:

- Import the shell and its existing draft helpers from the original entry path.
- Preserve the lazy view boundaries and the order of the sticky chrome, Playtest scroll and responsive focus effects when changing navigation.

### Slice 13: Enforce one-way folder layers

- **Status:** merged in #515
- **Merge:** on green
- **Depends on:** Slice 4

Studio now uses one layer table for ESLint, the source dependency graph, and the public bundle isolation checks. The six upward or sibling imports were removed by moving their shared code down, and the graph checks lazy imports as well as static imports and types.

Rules:

- Assign new Studio folders and root modules in [the layer table](../../apps/emotiona/studio/module-layers.mjs). Cross-folder dependencies point down, and public entries and shared public modules follow their narrower allowances.
- Keep names of nested Studio folders distinct from the top-level names so ESLint can recognize cross-folder imports.

## Considered and set aside

- **Splitting Studio into Nx projects:** Deferred, pending the owner's choice. Today the folders form one cycle, so project boundaries couldn't be drawn. Pull-request checks run every target in sequence without a remote cache, so smaller projects wouldn't be skipped. Studio's checks also aren't the bottleneck: in the CI run for #459, the workspace job took 278 seconds and the four parallel browser shards took 248 to 401. It becomes worthwhile once Slice 13 has broken the cycle, pull requests run only affected projects with a shared cache, and the workspace job is the slowest part of CI. The layer table would be the starting point.
- **Keeping a read-only 0.x reader:** It would keep most of the decoders and views that this plan removes. Stored data stays available through the API.
- **Combining Slices 1 and 2:** One pull request would mix a visible change with about 50,000 deleted lines.
- **Moving files only in Slice 13:** Every file in `studio-preview/` would move twice, once for the rename and once for the layers.
- **Renaming CSS classes, URL keys and storage keys:** It would break bookmarks and saved positions, or need a migration, with no benefit to members.
- **Bringing the in-memory sign-in overlay to 1.x:** Useful, but a new feature. Expiry works as it does today.
- **Reloading automatically when a chunk fails:** It could discard unsaved work and loop if the chunk is really missing.
- **Adding an import-cycle plugin:** The existing lint rule and TypeScript's own parser cover the layers without another dependency.

## Risks

- **Lost coverage hidden in 0.x tests:** Some 1.x behavior is tested only through `<Studio>`, mainly release updates. Slice 2 ports it first and accounts for every deleted test.
- **Links to other members' public 0.x games stop working:** The member sees the unavailable alert. This follows from full retirement. Mention it in the Slice 1 pull request.
- **Conflicts with proposed work:** [Artwork Slice 8](custom-symbol-artwork-theme-kit.md) and [Playtest Slice 4](playtest-cascade-animations.md) name files in `export/`, `verifier/` and `playtest/`. Those folders keep their names, but imports change in Slice 3. Merge them before Slice 3 or rebase them after it. Pause other Studio branches while Slice 3 is open.
- **Lazy styles in a different order:** Slice 4 compares two visit orders. Later changes are covered by keeping each stage's classes in its own stylesheet.
- **Subtle drift in large extractions:** Slices 6, 11 and 12 move hooks and effects, not only files. Separate commits, the HTML and render comparisons, and unchanged tests make a difference visible.
- **The budget fails on legitimate growth:** It leaves about 9% for JavaScript and 11% for CSS. Raise it deliberately in the pull request that needs it.
