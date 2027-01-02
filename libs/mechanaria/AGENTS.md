# Mechanaria libraries

Mechanaria is the slot game engine. Its design is in the [engine plan](../../docs/plans/mechanaria-engine.md), and the numbers below are that plan's decisions. The [schemas, samples and rules](engine/core/schemas/RULES.md) describe a module and a game.

## Where code goes

| Folder                               | Holds                                                                                            | May import                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `engine/core`                        | The contract, the game document, the runtime, and each system's contract and stand-in            | No other library                                                                           |
| `engine/<side>`                      | The systems of one side                                                                          | The core, and `product:shared` libraries                                                   |
| `engine/game-folder`                 | The Node reader that checks a game's folder for both sides                                       | The core, systems, modules and `product:shared` libraries                                  |
| `modules/<name>/<side>`              | One module                                                                                       | The core, and `product:shared` libraries                                                   |
| `groups/<name>/<side>`               | One library group, as data                                                                       | The core and modules                                                                       |
| `games/<name>`                       | One game, as data                                                                                | The core                                                                                   |
| `apps/mechanaria/<client or server>` | The apps. Each has one file that lists the libraries it registers                                | Everything above, and `product:shared` libraries. Only Node code imports the folder reader |
| `theme`                              | The theme's colors, the colors only Mechanaria uses, and a Storybook of the shared parts in them | `product:shared` libraries                                                                 |
| `studio/editing`                     | The studio's document, commands, undo, selection and problems                                    | The core                                                                                   |
| `studio/preview`                     | What runs the engine in the studio                                                               | The core, `engine/frontend` and editing                                                    |
| `studio/parts`                       | The parts that only the editor has                                                               | The theme and `product:shared` libraries                                                   |
| `studio/views/<name>`                | One view of the studio                                                                           | Editing, parts, the theme and `product:shared` libraries                                   |
| `apps/mechanaria/studio`             | The studio app                                                                                   | What an app may import, the theme and the four studio kinds                                |
| `tools`                              | The shared settings, the boundaries and the layout check                                         | No other library                                                                           |

- A side is `frontend` or `backend`, and neither imports the other. Two halves of one feature are two libraries that meet only in wire messages.
- Only an app's Node code may import `mechanaria-game-folder`. The reader's shared side lets it check files using both sides' readers before either app starts.
- Only `engine/frontend` imports `pixi.js` or `@slotbench/motion/pixi`. No frontend file imports `@emotiona/consumer`, except a test.
- The core uses no browser and no Node API. Its tests may use Node.
- A test ends in `.test.ts`, or `.test.tsx` where there is React, and its helpers in `.test-support.ts`. No other file imports either.
- An app keeps its browser tests in `e2e`, with a `tsconfig.json` that the layout check compares.
- `import()` takes a plain string, so that lint can check it.
- A view never imports another view, the core, the preview or `engine/frontend`. Views meet only through selection and commands, and editing passes on the core's types that they need.
- In the studio app, a file in `src` does not import from `server`. The server may import from `src`.
- In the client app, a file in `src` does not import from `make-game`, which runs in Node with tests that end in `.test.ts`.
- Editing uses no React and no browser API. Only the theme, the studio app, its parts and its views use React, at the versions that Emotiona's Studio uses.
- The studio libraries' names are `mechanaria-studio-<name>`, as in `mechanaria-studio-rail`, and the app's is `mechanaria-studio`.
- A folder's path gives the library's name and tags. [libraries.ts](tools/src/libraries.ts) is the one table of names, tags and imports.

## Making a library

Run the command from the repository root, install, and commit the library with its entry in `pnpm-lock.yaml`:

```sh
node libs/mechanaria/tools/src/new-library.ts module reels frontend
corepack pnpm install
corepack pnpm exec nx run-many --projects=mechanaria-reels-frontend,mechanaria-tools --targets=format,lint,typecheck,test
corepack pnpm exec nx run mechanaria-tools:layout
```

- The command also makes a `group`, a `game`, the `systems` of a side, an `app`, the `theme`, and the studio's `editing`, `preview`, `parts`, `view` and `studio`. Run it without arguments to see each form.
- Do not change the settings files it writes. The layout check compares them. Change them in `tools` for every library at once.
- A library keeps its version in `package.json` and in its `descriptor.json` or `group.json`. Both are the same.
- Add a library to its app's registry file. The workspace file needs no edit.

A new view depends on editing only. Add parts to its `package.json` when it uses them.

Import editor parts by folder, as in `mechanaria-studio-parts/tree`. Import
`mechanaria-studio-parts/styles.css` after the shared UI and theme sheets.
`corepack pnpm exec nx run mechanaria-studio-parts:dev` shows the editor parts in
Mechanaria's theme on port 6018.

In parts, views and the studio app a file can import a style sheet, and a `.test.tsx` test runs in a stand-in for the browser. The app's `server` folder runs in Node, with tests that end in `.test.ts`.

`editing` has an import path for each folder of its `src`, as in `mechanaria-studio-editing/commands`. A new calculation adds a folder and edits no shared file.

A system has a folder in `engine/core/src/systems` with its contract and its stand-in for tests. The clock is at `systems/clock`, and the others are at `systems/<side>/<name>`. The system itself is in `engine/<side>/src/systems/<name>`. A folder's `index.ts` is its import path, as in `mechanaria-engine-core/systems/clock`. There is no shared entry file to edit.

## The theme

`theme/src/mechanaria.css` sets the shared parts' colors, under the names in `@slotbench/ui/color-names`. A color that only Mechanaria uses goes in `theme/src/product-colors.css`. A product page imports `mechanaria-theme/mechanaria.css` and sets `data-theme="mechanaria"` on `<html>`. `corepack pnpm exec nx run mechanaria-theme:dev` shows the shared library's stories in these colors on port 6017.

## Rules for code

- Modules never call or import each other. Orchestrations and the model connect them (5).
- A wait for a stage clip's mark takes the first mark that comes, from any sequence. So in a step that waits for one, only one sequence with a mark may play, and it has one mark. Wait for it `first-of` it and a time, since a clip that cannot play makes no mark.
- A module reads the model and subscribes to it. Only orchestrations and the engine write to it (25a).
- Settled and shown values are separate fields, and are equal when a round ends (25b).
- `snap()` draws from the model at once and cuts every running trigger short. It works at any moment (25c). For stage clips, a snap is silent: no `clipEnded` or `clipStopped` fires, `playing` clears at once, and idle clips restart. Whoever listens never snaps or jumps inside the announcement, only after it.
- Every trigger names the event that means it finished. `createRunning` announces it when the trigger's function is done (25d).
- The scene owns depth and rest positions. A module moves things relative to rest, and never sets depth (25e).
- A tall picture is as high as its rows together, without the symbols' overhang, or it is drawn smaller than the landed symbol.
- With portrait `rowScale`, give each tall reel picture a portrait variant one cell wide and as high as all the portrait rows together. A landscape picture used in portrait fits inside that reel and may leave a gap. If the tall picture plays a clip, give the portrait variant its own fitted rig.
- A portrait `rowScale` other than `1` requires a picture for every symbol in the game's math, including symbols outside the resting grid, and an opening without a reel mask picture.
- The reel set's `edgeFade` (0 to 0.5 rows, default 0) fades what passes the top and the bottom of a moving reel. The zone is never deeper than the way since the start or to the landing, so symbols at rest are whole, and in the pull-back and after the landing (`ReelFrame.landed`) the reel's own rows are too. Sprites that reach a zone are drawn by a mesh, and clips take the same shader. It needs a picture for every symbol of the math, reels that do not repeat their grid and no reel mask picture. Whatever it draws with is made and uploaded while the game loads, but a symbol's clip, whose drawing the motion player makes at its first play, as without a zone. With a soft edge, a symbol's clip uploads its geometry when it is first drawn moving. Such a game draws its reels as a render group, so that the shader measures in their own coordinates, and the mask of its opening reaches a row past it, so nothing else may rely on that mask to trim it above or below.
- An effect placed at an element is drawn directly in front of that element, behind whatever the scene draws in front of it, and may reach past its rectangle. An effect on the screen is in front of everything.
- The default orchestrations of a module are in its descriptor, and are copied when it is added (25f).
- Backend groups are locked. Their settings are open (25g).
- What crosses between the apps is plain JSON with a schema (25h).
- Show nothing with a meaning in the game that the math did not record (25i).
- Nothing is celebrated that is not won: read `settled.celebrates` before showing any celebration (win sounds, count-up, non-plain boxes, dark sheet, clips, pose, or special-win sign), so a round paying its bet or less is shown plainly.
- With `wins.dim` the stage measures the solid part of each symbol's picture and grows a winner only as far as it has room. A winner that code draws has no picture to measure and keeps its size. The solid parts of two winners stay 1% of a cell's smaller side apart, and at least 1 scene pixel, so that they look apart on a phone too.
- Timed look changes (`stage.setLook` with `ms`) count the new look from the start of the change, reuse loaded pictures without allocating or leaving a second picture behind, and snap silently to the target look on skip, jump, or reload. Soft post-round look and sign way-outs run without blocking and are not cut by the next spin, and rounds without a special win start no look change or sign fade. A figure of several parts, or with packed pictures, changes its look in one picture.
- Wallet calls carry ids that are safe to repeat. Records are only added (25j).
- Trying again belongs in the module that calls out. Its trigger finishes when there is an answer, so an orchestration needs no loop for it.
- A module waits with the clock system, never with a timer of the platform, so that tests control time.
- A module names elements and sounds by its references, never a file or another module's element. A reference that is not set is skipped.
- A module holds a sound as `audio.sound(reference)`, and ends what it started with `stop()` when it is snapped.
- A look that code draws is listed in `drawnByCode` (with `forEachSymbol` naming the reference to the reels, when it stands in only for symbols of the math without a picture in that scene), and a placeholder sound comes from [placeholder-sounds.ts](tools/src/placeholder-sounds.ts).
- Money is a string of digits in whole minor units. `formatMoney` in the core writes it for the player. A setting that holds money has the type `money`.

## Speed

- Every game and demo runs as fast as the screen unless `page.json` sets `maxFrameRate` (30–240). Movement goes by time so 60, 120, and 144 Hz show the same picture at the same time.
- A hidden page or idle game draws nothing. Sharpness is capped at 1.5 scene points and 1.75M pixels on coarse-pointer devices (2.5 and 5M elsewhere), overridable per device class via `page.json` `maxSharpness` (1–3), and steps down when continuous movement stays under 54 fps for one second.
- While something moves (as known from the clock and players, not the stage's own draw requests), a picture is due at each frame of the screen or the game's limit; undrawn due frames count as missed. Discrete updates make one picture due at the change and are not continuous movement.
- Run the two-part speed check (`node apps/mechanaria/client/make-game/speed-check.ts <game-folder>`) outside CI, and include its numbers in any pull request that adds something that moves. `?fps` shows live and lowest 0.5 s draw rates; `?check` plays recorded check rounds only when the answering side advertises them on `/api/game` (local preview with `--check`).

## Picture cost

- **Layer budget:** total drawn coverage stays at or below 4× the canvas area at rest and 6× at any moment in both landscape and portrait (including win peaks, special wins, and timed look transitions in and out). Intermediate surfaces (filters and image masks) count twice; plain shape masks do not. Empty margins count toward coverage, so trim transparent borders and skip empty stand-in sprites (`opaquePixels === 0`).
- **Preload and zero-upload rounds:** while loading (and again on `webglcontextrestored`), upload every picture for both layouts and looks, cropped reel masks, motion glows/particle shapes/sheets/filters, win-box stamps/running-lights/sheens, and digit atlases, pin them (`autoGarbageCollect = false`), and render one unseen offscreen big win into a scratch render texture so every WebGL shader program is compiled and linked before the first spin. The unseen warmup must never draw to the visible canvas, play sound, or touch balance, round, or clock. Making things ready must never keep a game from starting: any optional preload step that fails or times out warns once and falls back to first-use preparation, while required startup failures still report as fatal errors. Once playing, rounds create and upload no textures, canvases, or shaders, except discrete words that change (such as balance or bet, once per change).
- **Ready digits:** counting amounts use `attachText({ digits: true })` (pre-baked digit and currency atlas) so count-up steps never redraw text onto a canvas.
- **No live blur or overscaling:** soft shadows, glows, and blurs are pre-baked during load or build, never run live in a win (the only live filters allowed are motion's pre-created sheen/outline filters and multi-part alpha rigs, bounded to their piece). No picture may exceed 2.5× its largest displayed scene size; `make-game` shrinks oversized inputs and trims empty borders, and the stage crops soft reel masks to their non-empty opening.
- **Smoothing and canvas MSAA:** never set `imageSmoothingQuality = "high"` during live drawing (only while baking stored pictures). The WebGL stage starts with `antialias: false` because artwork, stamps, and digits carry their own anti-aliased edges.
- **Checks:** `make-game` runs `checkBudget` on every made folder, `apps/mechanaria/client/make-game/check-budget.test.ts` checks every game in `libs/mechanaria/games` plus the seven broken-game proofs, and `apps/mechanaria/client/e2e/picture-budget.test.ts` verifies 20-round zero-upload/shader audits, context restore, unseen warmup, clip prebuild, digit parity, and high-smoothing detection.

## Page around a game and standalone builds

- A game folder may include an optional `page.json` (not part of the game's fingerprint) enabling `loading`, `borders`, `fullscreen`, `credit`, `info`, `recordedRounds`, `controls` (the shared interface over the game, which then has no buttons or displays of its own), `spinSound` (the sound that its Spin plays) and `noIndex`. Unenabled parts are neither rendered nor loaded, and each part lives in its own lazy chunk tracked in `apps/mechanaria/client/client-size.json`.
- Overlays over the game canvas (`#ds-fs`, `#ds-info-btn`, `#ds-info-pop`, `.sb-credit`, `#ds-rounds`) use plain dark grounds and never apply `backdrop-filter` or `-webkit-backdrop-filter`. Texts from `page.json` are always rendered as plain text (never HTML) and links are fixed in code.
- Blurred borders (`#ds-bg`) are pre-baked once per viewport size, layout, and look at density at most 1.5 onto a reused offscreen canvas and swapped via opacity layers so look changes never blur or allocate during rounds.
- `node apps/mechanaria/client/build-game.mjs --standalone` (or `MECHANARIA_STANDALONE=1`) builds a server-free play-money folder with WebP images, `noindex` by default (`noIndex: false` opts out), no `workbench.html`, and `game/standalone.json` validated with the server's own math and whole-minor-unit checks (`prepareStandaloneData`). Server builds never contain rounds, and recorded-round buttons appear only on standalone pages.
