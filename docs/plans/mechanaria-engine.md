# Mechanaria engine

**Status:** complete
**Area:** Mechanaria

Proposed on Dec 25, 2026 from a design discussion with the owner. Merging this plan authorizes Slices 1 to 14, with the merge policies below. Slice 15 is replaced by the [Mechanaria studio](mechanaria-studio.md) plan. None merges before Slice 6 of the [Slotbench monorepo](slotbench-monorepo.md) plan merges, so paths below are the ones after that move. Some may be built ahead of it, as [What can start together](#what-can-start-together) says. No slice authorizes a deployment, a server or repository setting, or a change in Scenaria's repository. Revised on Dec 25, 2026, before any slice started: Decisions 34 and 35, and the library [layout](#layout) that follows from them. Merging the revision approves that layout.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Layout](#layout) · [Demo package](#the-demo-package) · [Proposals](#proposals-the-owner-has-not-confirmed) · [Left for later](#left-for-later-plans) · [Slices](#slices) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** Mechanaria, the slot game engine of the Slotbench family, plays one real round from end to end. A play-money backend picks and settles a round from an Emotiona package. A frontend walks the recorded round with a reel set, a win display and bet controls, all in placeholder art and sound. The game is a hand-written document, and every module describes itself as data, so the editor can later be a layer on top.

**This plan is also the record of the architecture.** Later Mechanaria plans (the studio, more modules, operators) cite the decisions below instead of deciding them again.

## Why

Slotbench has a tool that makes game math (Emotiona) and a tool that makes game art (Scenaria). Nothing yet turns the two into a game someone can play. Mechanaria is that engine. The owner named three priorities for it: parts that can be reused, a model people can hold in their heads, and a visual editor.

The first milestone has no editor. It proves the engine's shape on one small real game first, because the editor can only show what the engine already describes as data.

Read in the code on Dec 25, 2026:

- No Mechanaria code exists. The workspace has no `zod` or `pixi.js` package.
- The package reader exists. `@emotiona/consumer` is private, has no dependencies, and offers `verifyArchive`, `PoolSampler` (exact sampling that matches the Rust side) and a round player. Its README shows server use. Emotiona's Studio imports it in 15 files of its offline verifier, so two products need it.
- An export package is a `.tar` with a manifest, a weighted pool of precomputed rounds, and one complete list of events for each round. A seeded round can hold `round-started`, `spin-started`, `drawn`, `grid-revealed`, `cells-revealed`, `grid-transformed`, `variable-set`, `win-rules-evaluated`, `award-applied`, `feature-entered`, `feature-exited` and `round-completed`. There is no event for a pick bonus.
- A plain Lines game (evaluator 1) records no win evaluation. Its `award-applied` holds a line id and an amount, and nothing says which cells won. A game with win rules (evaluator 4 and later) also records `win-rules-evaluated`, which lists each win with its cells, symbol, line and amount.
- Twelve archives are committed as test data. None is Pocket Lines. They hold small test games, and the largest is 31 KiB. Pocket Lines exists as a Studio starting point. It is a plain Lines game, and its game JSON is committed in `natural-base-lines.json` among the contract fixtures.
- Scenaria lives in its own repository, `octadecimal/scenaria`. At commit `8fa7efc` its scene document has `schemaVersion: 1` and one layout, `landscape`. A scene must hold exactly one background, one frame and one reels element, and at least one prop with artwork, glow and shadow. It has no text element and no notion of several scenes. Its drawing code accepts only three provisional symbols (`sun`, `moon`, `star`). Image bytes are not part of the document.
- Scenaria's renderer (PixiJS 8.24.0) redraws the whole picture on every call from raw image bytes. It is built for editing: cropping, comparing and picking. It keeps no display objects that a module could move.

## Decisions

1. Mechanaria is two apps, a backend and a frontend, and its concepts apply to both. Its layers are systems, modules and orchestrations (user, Dec 25, 2026).
2. Neither an entity-component system nor class inheritance is the organizing idea. A game is a document that lists modules, their settings and orchestrations. A module may use any technique inside (user, Dec 25, 2026).
3. Orchestrations are data, not code. A module has triggers (what it can be told to do), events (what it announces) and an API (direct reads). An orchestration uses actions to call triggers, wait for events, wait for a time and branch (user, Dec 25, 2026).
4. A game model stores the running state (user, Dec 25, 2026).
5. Modules never call each other. Orchestrations and the model connect them (user, Dec 25, 2026).
6. A text form of orchestrations is kept as a later option. It is not built now (user, Dec 25, 2026).
7. Modules can be grouped. A group is sealed: only what it exposes can be reached, and one click exposes a child's trigger, a child's event or a whole child. From outside a group looks like a module. The game is the top group, and groups are library items (user, Dec 25, 2026).
8. The engine walks the recorded round and runs the game's orchestration for each event type. An orchestration may read ahead and may claim the events that follow. A missing orchestration is an editor error. Orchestrations also start from outside the round: a spin press, a group's trigger, a disconnect (user, Dec 25, 2026).
9. There are two graphs, the scene graph and the module graph. Modules reference and control scene elements, and declare what they need. This replaced a list of "roles" between modules and scenes, which the owner rejected because it would grow without limit (user, Dec 25, 2026).
10. Layering and depth differ between games (user, Dec 25, 2026).
11. A "template" is ready-made placeholder content that comes with a module, so something is visible and audible when the module is first added. It does not mean a swappable implementation (user, Dec 25, 2026).
12. Principle: sensible defaults, advanced control where the user wants it, and advanced wiring never required unless needed (user, Dec 25, 2026).
13. Every controlled element is its own reference. Each defaults to the named part under the module's root reference (user, Dec 25, 2026; the owner asked for explicit references together with Decision 12, the combination was stated back and stood).
14. One shared TypeScript core serves both apps: the module contract, the orchestration runtime, the model store and the game document. The backend is TypeScript now. A Rust port may come later, so whatever crosses between the apps is plain JSON with schemas (user, Dec 25, 2026).
15. Mechanaria's studio assembles a game: the module graph, orchestrations and structural scene edits. Scenaria creates and redesigns art (user, Dec 25, 2026).
16. Several scenes can be on screen at once, so that a transition can show both (user, Dec 25, 2026).
17. Scenes belong to the scene graph only. Modules are independent of scenes, and one module may be orchestrated across several. The stage is the ordered list of scenes on screen. Scene order is depth between scenes, and tree order is depth within one (user, Dec 25, 2026).
18. A game holds a link to a pinned version of a library group, with overrides of settings, references and single orchestrations. Updating is deliberate. Detaching makes a private copy. Code modules are pinned by version, and template art is copied into the scene (user, Dec 25, 2026).
19. The backend starts with play money in the shape of real money. It must keep a path to operators' third-party platforms and wallets, which will become a requirement (user, Dec 25, 2026).
20. Actions are structured blocks everywhere in the first version: one way in, one way out. The top-level shape is not authored. It is derived from the engine's lifecycle (loading, idle, waiting, presenting) and the math's modes, and shown as a generated mode map. A graph block may be added later if a real game needs it (user, Dec 25, 2026).
21. Principle: the math drives the game and is the source of truth (user, Dec 25, 2026).
22. Systems expose triggers and events like modules. On the frontend they are stage, assets, audio, input, network and clock. On the backend they are HTTP, storage, random and clock. The engine provides one of each, always present, swapped only for tests and platforms (user, Dec 25, 2026).
23. Every sound is defined once, in a sound bank. A sound is attached by a module reference, an orchestration action, or a scene's "plays while on stage" list. A module's template brings placeholder sounds, which are copied into the bank and wired when the module is added (user, Dec 25, 2026).
24. The first milestone is one real round, end to end, in placeholders, with no editor. Emotiona's Pocket Lines package supplies the rounds. A play-money backend picks and settles a round. The frontend walks the recorded round with a reel set, a win display and bet controls. The game document is hand-written. Modules describe themselves as data, so the editor can later be a layer on top (user, Dec 25, 2026).
25. Ten rules, confirmed together (user, Dec 25, 2026):
    - (a) Modules read and subscribe to the model. Only actions and the engine write to it. Conditions read only the model and what started the orchestration: its event, the events it claimed, and the items of the loops around it. They never ask a module.
    - (b) Settled values and shown values are kept apart and must be equal at the end of a round.
    - (c) Every module can draw itself from the model without animating, and every trigger can be cancelled that way. This serves skip, turbo, reconnecting and scrubbing.
    - (d) Every trigger names the event that means it finished.
    - (e) The scene owns depth and rest position. Modules never set depth.
    - (f) Adding a module creates its default orchestrations.
    - (g) Backend flows ship locked. Their settings are open, and their structure is for engineers.
    - (h) What crosses between the apps is plain JSON with schemas (also Decision 14).
    - (i) Anything shown with game meaning must be recorded by the math.
    - (j) The wallet has debit, credit and rollback with ids that are safe to retry. A round is a stored sequence, and records are append-only.
26. Principle: Scenaria is the visual source of truth, applied where it makes most sense (user, Dec 25, 2026).
27. Scene edits made in Mechanaria's studio are Scenaria edits: Scenaria's commands, project and revision history. The game document links to pinned scenes and holds no copy of the visuals (user, Dec 25, 2026).
28. A scene has one tree and several layouts, one for each screen shape. References hold across layouts. Depth order is shared by all layouts of a scene (user, Dec 25, 2026).
29. Loading: a publish step derives a load plan in tiers from the documents (loading screen, first spin, background by likelihood, on demand), with an override for each scene. The plan is only an optimization. Time to first spin is extremely important and is a measured budget. A path to progressive loading with levels of detail must stay open: modules reference elements and bank sounds, never files, and the asset format reserves quality levels (user, Dec 25, 2026).
30. Text: Scenaria owns how text looks. The game document owns the words, as a text table for each language. The engine formats numbers and money from the session's language and currency (user, Dec 25, 2026).
31. Modules are small and single-purpose, and ship assembled as library groups. The first library has the frontend modules Reels, Symbols, Win highlight, Counter, Button and Label, in the groups Reel set (Reels and Symbols), Win presentation (Win highlight and Counter) and HUD. It has the backend modules Session, Wallet, Round picker and Round store, in the group Play money operator (user, Dec 25, 2026).
32. Orchestrations are shared by default and owned by the game or a group. A mode may add its own before or after the shared one, change settings for that mode, and as a last resort replace one. Answers to one event run in three phases (before, main, after), together within a phase, and the engine waits for all of them before the next event (user, Dec 25, 2026).
33. The editor uses study `studio-shell@1`, layout A "Stacked rail": modules over scenes in one left rail, the preview in the centre, the inspector on the right, and a dock below for the round, the orchestration and the sound bank (user, Dec 25, 2026, in the mockup review).
34. The demo package is Pocket Lines' symbols, reels, lines and awards with one line win rule added. Where Decision 24 says "Pocket Lines package", it means this one (user, Dec 25, 2026, choosing this plan's recommendation over the plain package).
35. A module is its own self-contained Nx library. There is one library for each module and one for each library group. The systems stay together, as one library for each side (user, Dec 25, 2026).

## Design

Everything from here to the slices is proposed. Merging the plan approves it.

### Words

- **Game document:** what the game is. It is the file people edit. **Game model:** what is happening now, at run time.
- **Descriptor:** the data a module publishes about itself: settings, triggers, events, reads, references, model fields and default orchestrations.
- **Recorded round:** one round's list of events from the math package, exactly as the math wrote it.
- **Reference:** a named link from a module to one scene element or one sound.
- **Snap:** draw from the model at once, with no animation (Decision 25c).
- **Client** and **server:** this plan's names for the frontend app and the backend app.

### What the milestone needs first

The monorepo plan lists the family's order: finish Emotiona's work, the monorepo, a shared interface library with Storybook, Scenaria's move, one accounts service, then Mechanaria. The owner has now asked for Mechanaria's first plan.

- **Needed:** the monorepo through its Slice 6. That gives the `apps/<product>` and `libs/<product>` layout, the base TypeScript settings, CI that runs only what a change affects, and the product boundary test. Slices 7 and 8 of that plan are not needed.
- **Not needed:** the shared interface library, because the client is one canvas and the milestone has no editor. Scenaria's move, because the milestone reads a fixture scene. The accounts service, because play-money sessions are anonymous.

### Layout

Decision 35 gives each module its own library. The owner then asked whether a module's folder should hold a frontend and a backend folder inside, because that is easier to reason about and less scattered. Decision 35 is settled. The folders below are proposed from the owner's question.

| Path | Nx project | Holds |
| --- | --- | --- |
| `libs/shared/emotiona-consumer` | `emotiona-consumer` | The package reader, moved from `libs/emotiona/consumer` in Slice 1 |
| `libs/mechanaria/engine/core` | `mechanaria-engine-core` | Module contract, game document, model store, orchestration runtime, round walk and wire messages. Also each system's contract: its descriptor, the interface a module sees and a stand-in for tests. It uses no browser or Node API, so both apps run it |
| `libs/mechanaria/engine/frontend` | `mechanaria-engine-frontend` | The frontend systems, the scene reader and the stage |
| `libs/mechanaria/engine/backend` | `mechanaria-engine-backend` | The backend systems |
| `libs/mechanaria/modules/<name>/<side>` | `mechanaria-<name>-<side>` | One module. The side is `frontend` or `backend` |
| `libs/mechanaria/groups/<name>/<side>` | `mechanaria-<name>-<side>` | One library group as data, with tests that run it with its modules |
| `libs/mechanaria/games/pocket-lines` | `mechanaria-pocket-lines` | The demo game as data: its game document, math package, math facts, fixture scene, placeholder art and sound bank |
| `libs/mechanaria/tools` | `mechanaria-tools` | The shared lint, TypeScript and test settings, the command that makes a library, and the layout test. It is a workspace package, so the packages its settings name resolve, and a change to it re-runs every Mechanaria library and nothing of Emotiona's |
| `apps/mechanaria/client` | `mechanaria-client` | The frontend app: a page that runs a game, and a workbench page |
| `apps/mechanaria/server` | `mechanaria-server` | The backend app: one Node process |

- **The rule.** Each side folder is its own Nx library. A module or group folder is never one library that holds both sides, so client code can never import server code.
- **Two halves are two modules.** A frontend half and a backend half may share a name and a folder. They never call each other, so Decision 5 holds across sides. They meet only through wire messages and, where they have one, a `shared` library of plain data in the same folder. The game document keeps its two graphs.
- **One child for now.** No module in this milestone has two sides. Reels, Symbols, Win highlight, Counter, Button and Label have only `frontend`. Session, Wallet, Round picker and Round store have only `backend`. Reel set, Win presentation and HUD are frontend groups, and Play money operator is a backend group. No `shared` library is made. The level is kept so that a path always says which side its code runs on, and a second half can be added later without moving the first.
- **Systems stay together,** one library for each side (Decision 35). They can be split later without touching a module, because a module sees only their contracts in the core. Inside one of these libraries, nothing walls one system off from another. Each engine library gives every system its own import path, through one wildcard pattern in its package file, written by the slice that creates the library. A slice that adds a system adds a folder and edits no shared entry file.
- **Inside a module library:** its descriptor as plain JSON, its code, its tests against the stand-in systems, and its template content. That content is placeholder sounds for now, and the place for placeholder scene pieces stays reserved.
- **Versions.** Each module and group library has its own name and version, in its package file and in its descriptor or group data. All start at `0.1.0`. A link in a game document or in a group names a library and one exact version (Decision 18), and loading fails when the registered library differs (Slice 6). Nothing raises a version in this milestone, so for now a pin proves only that the document and the code name the same library.
- **Registering.** Each app has one registry file that lists the module and group libraries of its side. The engine resolves a document's links against it, and the workbench lists it. So no module imports another, and no engine library imports a module. A slice that adds a library adds its line there.
- The systems and modules live in libraries, not in the apps, so the studio can later run the same engine inside its preview. The name `studio` is kept for that editor. All code follows the workspace's strict TypeScript settings. Outside input is checked at each trust boundary: HTTP requests, the game document, the scene, the package and the journal. New packages are `zod` 4.6.7 and `pixi.js` 8.24.0, the versions Scenaria pins, so its contract and drawing code can be shared later without an upgrade. `@nx/eslint-plugin`, at the workspace's Nx version and for development only, is needed by Slices 1 and 2. They are built one after the other, and the first one adds it. The client uses no interface framework.

**Boundaries.** Every library carries `product:mechanaria`, one side tag and one type tag. Nx's module boundary lint rule checks each import against this table. It replaces the custom import check this plan first had. Every library also uses the tools in its settings files, and the tools import no library.

| Library | Tags | May import |
| --- | --- | --- |
| Engine core | `type:core`, `side:shared` | No other library |
| Engine side library | `type:systems`, its side | The core |
| Module | `type:module`, its side | The core, and a `product:shared` library such as the package reader |
| Group | `type:group`, its side | The core and modules |
| Game | `type:game`, `side:shared` | The core |
| App | `type:app`, its side | Every library above it in this table, and `product:shared` libraries |
| Tools | `type:tools`, `side:shared` | No other library |

- A frontend library never imports a backend one, or the reverse. Either may import a `side:shared` one. A module imports no module, no group and no engine side library. It reaches systems only through their contracts in the core (Decision 5). Only the engine frontend library may import `pixi.js`.
- **Two things tags cannot say.** The reader must not reach players, so a lint setting bans it from frontend files, except test files. A module's `shared` library should be imported by its own two halves only, and the plan that adds the first one adds that check.
- **The layout test** reads Nx's project graph. It fails when a library's name or tags disagree with its folder, when the name or version in its package file disagrees with its descriptor or group data, or when it does not use the shared settings. Without it, a library with a missing tag would escape the table. The `mechanaria` job runs it every time.
- **Making a library.** Seven slices add about twenty small libraries, some of them at the same time. Slice 2 adds one command that writes a library's files from its type, name and side. It is a plain script. An Nx generator would bring another package for a handful of short files. Slice 2 also adds the pnpm entries `apps/mechanaria/*`, `libs/mechanaria/engine/*`, `libs/mechanaria/modules/*/*`, `libs/mechanaria/groups/*/*`, `libs/mechanaria/games/*` and `libs/mechanaria/tools`. Nx finds each project by its `project.json` at any depth. Later slices do not edit the workspace file, but each new library adds its own entry to `pnpm-lock.yaml`.

### The reader and the product boundary

The monorepo plan lets a product use its own libraries and shared ones, never another product's. Mechanaria's server must verify and sample Emotiona packages, and the reader is an Emotiona library.

- **Slice 1 moves the reader to `libs/shared/emotiona-consumer`** and tags it `product:shared`. Two products now use it, and the monorepo plan puts such code in `libs/shared`. The npm name `@emotiona/consumer` and the Nx project name stay, so imports by package name do not change. Two Studio browser specs and Studio's project file name the folder, and they follow it.
- **Versions.** The move counts once as an Emotiona version, because it deletes files under `libs/emotiona`. Slice 1 extends `apps/emotiona/release-rule.json` to the new folder, as the monorepo plan's risks require, so a later change to the reader still counts. No other slice here creates an Emotiona version.
- **CI.** A change to the reader runs Emotiona's checks and Mechanaria's. A change under `apps/mechanaria` or `libs/mechanaria` runs only the `mechanaria` job.
- **Only the server reads packages.** The core takes "math facts" as plain data: math identity, symbols, grid size, modes and the event kinds that occur. The client receives one recorded round at a time over the wire. The Round picker derives the math facts, and a committed copy in the game's library serves the frontend's game check, which cannot import the picker.

### The demo package

Decision 34 settles which package the demo uses. This is why.

- **Plain Pocket Lines falls short.** As Studio exports it, Pocket Lines is a plain Lines game. As "Why" notes, its rounds do not record which cells won. The client could mark them only by working the wins out again from the game definition, which Decisions 21 and 25i rule out.
- **The package.** Pocket Lines' symbols, reels, lines and awards with one line win rule added, which makes it an evaluator 4 game. Its rounds record `win-rules-evaluated`. It requires no extra capability, and every later game with features records wins the same way. Slice 4 proves that it pays exactly what plain Pocket Lines pays for every stop combination. Nothing Emotiona ships changes.
- **Not taken.** The plain package, with only the paid line drawn from line shapes sent as math facts. It works, but the Win presentation would then rest on a record no later game uses. Changing what the plain Lines evaluator records would change a shipped product and is outside this plan.

### Scenes and rendering

Decision 26 makes Scenaria's scene document the one home of how the game looks at rest. Motion and timing are Mechanaria's.

- **A fixture scene.** The milestone reads one scene, hand-written in Scenaria's format as it stood at commit `8fa7efc`. The Scenaria app is not in the loop. The game document links to it by scene id and revision id and holds no copy (Decision 27).
- **A narrow reader.** `mechanaria-engine-frontend` reads exactly `schemaVersion: 1` and refuses anything else. It is not a second scene format. Copying Scenaria's contract into this repository would give the format two homes while Scenaria is still being built.
- **Checked by hand, once.** The builder of Slice 8 validates the fixture with Scenaria's own schema at that commit and renders a reference picture with Scenaria's renderer. Both steps are written down beside the fixture. Nothing checks this again automatically until Scenaria moves in.
- **The cost later.** When Scenaria moves into this repository, its scene contract becomes a shared library and the narrow reader is deleted. The code that turns a document into sprites at rest should become shared then too, so two renderers cannot disagree.
- **Mechanaria's own stage.** The stage system builds a tree of PixiJS display objects from the document and keeps it, so modules can move things relative to rest. Scenaria's renderer cannot do this, as "Why" notes. What Decision 26 requires is that, at rest, Mechanaria shows the same picture as Scenaria for the same document. Slice 8 tests that against the reference picture.
- **Three looks drawn by code.** Scenaria's format has no symbol art and no text element today. So in this milestone the symbols, the text and the outline around winning cells are drawn by code. Each module lists such looks in its descriptor, and the game check reports them as warnings. They end when Scenaria's own plans add symbol art and a text element.
- **Nothing is added to Scenaria's format here.** Sounds that play while a scene is on stage, and the starting stage order, live in the game document, keyed by scene.
- **Assets.** An asset manifest maps each image and sound id to a file. Every record has a list of quality levels with one entry (Decision 29). Modules name elements and bank sounds, never files.

### Documents and schemas

- **The source** is TypeScript, as Zod schemas in `mechanaria-engine-core`. Each schema is also committed as a JSON Schema file, and a test fails when a committed file is out of date.
- **Samples are part of the contract.** Valid and invalid sample documents sit beside the schemas, each invalid one with its reason. Rules that a JSON Schema cannot express are numbered in a short document and each has a sample. A Rust port must pass the same samples.
- **The game document** is one JSON file with a version number. It holds the links (the math identity and the pinned scenes), a frontend graph and a backend graph, the sound bank, the per-scene attachments, the text table and the model fields the game declares. Each app reads the file and uses its own graph.
- **A graph** is a top group. Its children are modules, or links to a library group at a pinned version with overrides of settings, references and single orchestrations (Decision 18).
- **An orchestration** names what starts it, its phase (before, main or after) and its blocks, or says "answer with nothing". The blocks are: call a trigger, wait for an event, wait for a time, set a model field, run a named orchestration, sequence, together, if, for each, and first-of, which cancels the branches that lose.
- **A descriptor** is plain JSON, kept in its module's library apart from the code. A test serializes every descriptor and reads it back unchanged. The studio's inspectors, pickers and mode map (Decision 33) will be generated from this data.
- **Wire messages** are a session start, a spin request, a round answer and errors. Money is a string of digits in whole minor units, with a currency code. Slice 3 also names the model fields the engine itself declares, such as the lifecycle, the rules, the bet, the balance and the win.

### One round, money and storage

1. The client starts a session, or resumes one by sending the session id it kept. The server answers with the session id, the balance, the currency, the language, the rules (bet levels, minimum spin time, and whether autoplay and turbo are allowed) and the last round with its request id, if there is one.
2. The player presses spin. The client sends the bet and a new request id. Sending the same id again returns the same round.
3. The server opens a round, debits the wallet, picks a round from the package, credits the win, closes the round and answers with the recorded events, the bet and the new balance.
4. The client writes the answer into the model as settled values and walks the events. Each event runs the orchestrations that answer it, and the shown values catch up.
5. At the end, shown equals settled (Decision 25b), and the client returns to idle.

- **Sessions.** The session id is a long random value, sent in each message and kept by the client in the tab's session storage. No cookie is used, so the client can later sit inside the studio's preview or an operator's page.
- **Resuming.** The client keeps a spin's request id until the round's answer arrives. After a reload or a lost connection it always begins with a session start. If the last round carries the kept request id, the spin reached the server, and the client snaps to that round's end. If it does not, the spin never happened, and the client returns to idle. A round the server has not closed yet is answered as pending, and the client asks again. The server settles alone: a round closes after its credit, whether or not the client showed it.
- **Amounts.** Events cross the wire exactly as recorded, in millionths of the wager. One function in the core turns a recorded amount into minor units: the amount times the bet, divided by the wager. Both apps use it, and the model holds minor units only. The server refuses, at start, any bet level that leaves a fraction for any amount in any event of any round.
- **Round steps.** A round goes opened, debited, picked, credited, closed. It closes in one of three ways. *Settled* is the full path, and a win of zero is still credited, so every settled round has the same steps. *Refused* means the wallet refused the debit: the round closes with no pick. *Voided* means the pick failed after a debit: the server records the step `pick-failed`, rolls the debit back, and closes the round with no credit. The step comes before the rollback, so that a restart between the two never picks again for a bet that was given back ([Slice 12](#slice-12-backend-systems-wallet-and-round-store)). The opened record holds the session, the request id, the bet and a round id. The ids of the debit, the credit and the rollback are derived from the round id, so a repeat always reuses them.
- **Timeouts and recovery.** A debit whose result is unknown is sent again with the same id. So is a credit, until it succeeds. A credit is never rolled back, because the round is already picked. At start the server finds every round that is not closed and continues it from its last recorded step. If the wallet cannot be reached, the server still starts, keeps trying, and refuses that session's spins until its round closes.
- **Storage** is one append-only journal file: a JSON record on each line, written to disk before the server answers. Sessions and balances are rebuilt from it at start. This matches Decision 25j and makes recovery testable: stop the process at any step, restart, and compare. A memory store serves tests. The journal suits one local process only. A database behind the same storage system comes with the first operator plan.

### Running it

- **Locally,** the server listens on `127.0.0.1:8180` and the client's dev server on `127.0.0.1:5273`. Both ports are settings, so a worktree can choose its own. The page calls the server only through relative `/api` paths, which the dev server forwards. Preview data is play money in a journal under an ignored folder.
- **In CI,** one `mechanaria` job runs format, lint, types, unit tests and builds for the affected Mechanaria projects, and the client's browser tests in its own Chromium. `check` requires it when the route names it.
- **First spin.** Slice 14 measures the time from opening the page to the spin button being ready, and the number and size of the files fetched before that. It records the figures as evidence. It sets no limit yet: the owner chooses the budget once the first figure exists.

### Proposals the owner has not confirmed

These were laid out in the design discussion and drew no objection. They are not decisions. Merging this plan approves them as written here.

| Proposal | This plan | Where |
| --- | --- | --- |
| What "the math is truth" covers: the math for outcomes, amounts, modes, events, symbols and grid sizes. The backend for which round was picked and the balance. The game document for look, order and timing | Adopts | Slices 7 and 13 |
| The game document is checked against the math package, and a released game pins the package's math identity | Adopts | Slice 7 |
| Adding a math package scaffolds the game | Defers to the studio plan | |
| A new feature type needs new Emotiona events first | Adopts as a rule. The milestone uses only the events of a Lines game with one win rule | Slice 3 |
| Wallet calls may be refused or time out. Money is whole minor units with a currency. A round goes opened, debited, picked, credited, closed, and is picked only after a successful debit. Recovery resumes from any step | Adopts | Slices 12 and 13 |
| An operator is one sealed backend group behind fixed faces (wallet, session launch, rules). Play money is the first | Adopts | Slice 13 |
| Three truths: Emotiona for what happens, Scenaria for how it looks at rest, Mechanaria for behavior, motion, timing and money | Adopts | Design |
| The scene format belongs to Scenaria, and what Mechanaria needs is added there first. Non-visual attachments live in the game document, keyed by scene | Adopts | Slices 2 and 8 |
| Modules bring no look of their own, and a look drawn by code is a flagged exception. Symbol ids come from the math and their look from Scenaria | Adopts the rule and the flag, with the three exceptions above | Slices 7, 9, 10 and 11 |
| The milestone may use a fixture scene in Scenaria's format | Adopts | Slice 8 |
| A reference is stored by element id once resolved. Matching by name only fills an empty reference | Adopts. Storing the id is the editor's step, so here an empty reference is filled at load | Slice 6 |
| Exposing a child's trigger on a group also exposes the event that finishes it | Adopts | Slice 6 |
| "Answer this event with nothing" is a deliberate, visible state. A missing orchestration stays an error | Adopts | Slices 2 and 7 |
| An unset reference warns, and the module skips that part. It blocks publishing | Adopts the warning and the skip. Publishing does not exist yet | Slice 7 |
| What the editor needs from the engine: it runs inside the editor, only the game document is edited, inspectors and pickers are generated, and snap gives round scrubbing | Adopts as limits on the engine. A changed document is applied by building the engine again and snapping to the same step. Finer live updates belong to the studio plan | Slices 2, 7 and 8 |
| Session start sends the rules into the frontend's model | Adopts. Autoplay and turbo are carried but have no controls yet | Slices 3 and 14 |

### Left for later plans

Builders do not drift into these.

- **The studio:** the [Mechanaria studio](mechanaria-studio.md) plan covers opening, running and tuning a game. Still left are the other editing screens, scaffolding from a math package, adding a module with its template and default orchestrations, storing references by id, detaching a group, and the text form of orchestrations (Decision 6).
- **Scenaria's side:** several scenes for one game, more layouts, a text element and symbol art. They belong to Scenaria's plans, in its repository until it moves.
- **More library:** any module, group or event beyond Decision 31 and a Lines game with one win rule. No free spins, no features, no second mode. Also a module with two halves, a `shared` library, and library versions that rise: when one must, ranges, old versions kept, and updating a link.
- **The per-mode tools of Decision 32:** adding before or after for one mode, settings for one mode, and replacing. Pocket Lines has one mode. The three phases and shared ownership are built.
- **Operators:** third-party wallets, launch tokens, jurisdiction rules, real money and a database.
- **Loading:** the publish step, load tiers, a loading scene and levels of detail (Decision 29). The milestone loads what its one scene needs and shows a plain progress bar.
- **Languages and layouts:** more than one text table, which the format allows, and portrait and other screen shapes (Decision 28). The milestone scales the one landscape layout to fit.
- **Transitions between scenes,** though the stage holds a list from the start. **Autoplay and turbo controls, accounts, and deployment.**

### What can start together

Slices 1 and 2 merge once the monorepo's Slice 6 has merged. Both edit the CI and workspace files, as their `Touches` show, so a build takes them one after the other. Either order works. After Slice 2, Slices 4, 5 and 8 go ahead separately, because the contract comes with samples. Slice 3 follows Slice 4, so that its sample rounds are real ones. Slice 12 follows Slice 3, and Slice 6 follows Slice 5. Slices 9, 10 and 11 run side by side once Slices 3, 6 and 8 have merged. Slice 7 needs Slices 3 and 6. Slice 13 needs Slices 1, 4, 6 and 12. Slice 14 joins everything.

**Building ahead.** On Dec 25, 2026 the owner chose not to wait for the monorepo before building. Slice 2, and the slices after it that only add new Mechanaria folders, may be built before the monorepo's Slice 6 merges. Each is a draft pull request, stacked in the order above, with its own review and CI. None merges into `main` before the monorepo's Slice 6 has merged. Each then merges in order under its own merge policy, rebased onto the monorepo's work, and Slice 2 fits its CI job to that plan's routes. Slice 1 does not start early, because it moves an Emotiona library and needs the product boundary test. Slices 13 and 14 wait for it.

Slices 9, 10 and 11 do not wait for Slice 7. They need the event shapes, the sample rounds and the engine's model fields, which all come with Slice 3. Their tests set those fields by hand and send events one at a time. The walk itself is first joined to real modules in Slice 14. The library layout changes no order. A module or group imports only the core, so it builds and tests without an engine side library. Module slices still wait for the slice that wrote the contracts and stand-ins they use: Slice 8 for the stage, Slice 12 for storage.

| Shared surface | Owned by |
| --- | --- |
| CI job and route for Mechanaria | Slice 2. Slice 8 adds browser test steps inside that job only. Slice 13 adds the routing test for the reader |
| Schemas, samples and the numbered rules | Slices 2 and 3. Until Slice 14 merges, a slice that finds one wrong fixes the schema and its samples in its own pull request and says so. After that, only samples and optional fields are added |
| The demo's game document | Slice 14. Slice 2 keeps a draft among its samples. Module slices use small test documents of their own |
| Descriptors of the first library | Slice 2 drafts them as samples. Slices 9 to 13 each own the real ones, inside their module libraries |
| The fixture scene and its art | Slice 8, with every element the three groups need |
| The workbench page and each app's registry | Slice 8 for the client, Slice 12 for the server. A later slice only adds its libraries to a registry |
| Tags, the boundary table, the tools, the library command and the layout test | Slice 2, which tests every rule. A later slice that finds one wrong fixes it in its own pull request and says so |
| System contracts and stand-ins in the core | Slice 2 writes the clock's. The slice that builds a system writes the rest, in the core's folder for its side. Each has its own import path, so no slice edits a shared entry file |
| `apps/emotiona/release-rule.json` | Slice 1 here and Slice 5 of [Emotiona AI chat](emotiona-ai-chat.md) both edit it |

Slices without a `Risk` line were judged to carry none of the named risks. Slice 3 defines a protocol, but nothing built depends on it when it merges, its samples are real rounds, and the table above lets a later slice correct it before the milestone. Slice 8 changes steps inside Mechanaria's own CI job and no route. The rest add new code that nothing else depends on yet, in libraries bound by rules that Slice 2 sets and tests.

## Slices

### Slice 1: Share the package reader

- **Status:** merged in #647
- **Merge:** on green
- **Depends on:** slotbench-monorepo/6
- **Risk:** shared protocol
- **Touches:** `libs/emotiona/consumer/**`, `libs/shared/emotiona-consumer/**`, `apps/emotiona/release-rule.json`, `apps/emotiona/runtime-packages.json`, `apps/emotiona/studio/package.json`, `apps/emotiona/studio/project.json`, `apps/emotiona/studio/vite.config.ts`, `apps/emotiona/studio/e2e/**`, `**/eslint.config.mjs`, `scripts/ci/**`, `scripts/release/**`, `.github/workflows/ci.yml`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `package.json`

The package reader is a shared library that Emotiona and Mechanaria may both use, and Emotiona's built files are unchanged. One lint rule now reports an import from another product where it is written, in every project outside Mechanaria.

Rules:

- The reader is in `libs/shared/emotiona-consumer`. Import it as `@emotiona/consumer`.
- A change to the reader that can ship is an Emotiona version. Another shared library that ships in Studio adds its folder to `apps/emotiona/release-rule.json`.
- A new project outside Mechanaria that uses ESLint adds `productBoundaries("<product>")` from `@slotbench/lint/product-boundaries` to its settings, `@slotbench/lint` to its development packages, and `{workspaceRoot}/libs/shared/lint/**/*` to its lint inputs. A shared library passes `"shared"`.
- The `other_projects` job checks shared libraries. It is part of every run that runs everything.

### Slice 2: Workspace, module contract and game document

- **Status:** merged in #615
- **Merge:** after testing
- **Depends on:** slotbench-monorepo/6
- **Risk:** shared protocol
- **Touches:** `libs/mechanaria/engine/core/**`, `libs/mechanaria/games/pocket-lines/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `libs/mechanaria/CLAUDE.md`, `.github/workflows/ci.yml`, `scripts/ci/**`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`

Mechanaria has its workspace, its module contract and its game document. Modules, systems and groups are described as data and offer one running interface. Each library's place, name, tags and imports come from one table that lint and CI enforce.

Rules:

- Make every library with `node libs/mechanaria/tools/src/new-library.ts`, then install and commit its lockfile entry. Never edit the settings files it writes. Change them in `libs/mechanaria/tools`.
- A library's Nx project, npm package and descriptor or group share one name. Its version is the same in `package.json` and in its data.
- A system's contract and stand-in go in `engine/core/src/systems/<side>/<name>/index.ts`, and the system itself in `engine/<side>/src/systems/<name>/index.ts`. That folder is its import path. There is no shared entry file.
- Samples go in `engine/core/schemas/samples`, under `valid/<side>` or `invalid/<schema>`. An invalid one names its rule, its place and why. A new numbered rule needs a sample.
- Write the JSON Schemas again with `corepack pnpm exec vitest run --update` in `libs/mechanaria/engine/core`, and commit them.
- Build a running module with `createRunning`. It announces the finishing events, and a snap cuts them short.
- Wait with the clock system, so that tests control time.
- Trying again belongs in the module that calls out. The wallet's `debit` and `credit` both try again until the wallet answers, so a debit is `done` or `refused`, and no orchestration needs a loop for it (Slice 12). Finishing what a restart interrupted is an orchestration at start, which Slice 13 adds.
- A condition reads the model and what started the orchestration, and never asks a module. `run` passes `event` on, but not `claimed` or items, and the check holds the caller to what the other one reads.
- `into` keeps an event in a `data` field. No field is named `event` or `claimed`, or starts with either.
- Check a game before resolving its links. Only the check stops a library group that links to itself. It also reports what is wrong inside a linked library, but leaves the references that the library sets to the graph.
- A setting that holds money has the type `money`, and its value is a string of digits.
- Compare JSON values with `sameJson` from the contract.
- `import()` takes a plain string. Shipped files never import a `.test` or `.test-support` file.
- When Studio's Vite version changes, change it in the root `package.json` and `pnpm-workspace.yaml` too.
- Tests may use Node in every library. The core's shipped code may use neither Node nor the browser.

### Slice 3: Wire contract

- **Status:** merged in #624
- **Merge:** on green
- **Depends on:** Slice 2, Slice 4
- **Touches:** `libs/mechanaria/engine/core/**`

The messages, the recorded round, money conversion, the engine's model fields and the math facts are defined in the core.

Rules:

- Convert a recorded amount only with `toMinorUnits` or `eventsInMinorUnits`, and convert a round's events before they enter the model.
- Check what arrives with the `check…` functions, which also apply rules 19 to 23.
- Read the engine's fields from `mechanaria-engine-core/engine`. Do not declare them again.
- A refused or voided round is a round answer, not an error.
- Count only candidates whose `disposition` is `accepted`.

### Slice 4: Pocket Lines package

- **Status:** merged in #621
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `libs/emotiona/export/tests/**`, `libs/mechanaria/games/pocket-lines/**`

The Pocket Lines math package is committed and pinned, with one losing and one two-line winning round as samples.

Rules:

- Rebuild the package only with the command in `libs/mechanaria/games/pocket-lines/math/README.md`, and update the Rust SHA-256 pin and every `mathHash` pin together.
- Mark and count only wins with `disposition` `accepted`. An `award-applied` names its win by `id`.

### Slice 5: Model store and action blocks

- **Status:** merged in #623
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `libs/mechanaria/engine/core/**`

The model store holds typed fields that only the engine and orchestrations can write. The runner carries out every block of the game document, and a cancel at any moment leaves the modules drawing what the model holds.

Rules:

- Give a module `model.reader`, never the model. The engine writes with `model.write`, which tells subscribers before it returns, unless another change is still being told.
- Make one runner for each model with `createRunner`, and start orchestrations by name with `runner.start(name, scope, { event, claimed })`. Handle its `done`, which rejects on a failure.
- A scope lists what one group's orchestrations can reach: each target with its offer and its `Running`, and the group's orchestrations with overrides in place.
- To go through blocks in another way, go through `stepsOf` and do each step differently. Do not write a second interpreter.
- An async trigger must check for a snap after each wait and each announcement, before it moves anything.
- The other rules for values, waits, failures and cancels are in `engine/core/src/orchestration/README.md`.

### Slice 6: Groups, library links and event answers

- **Status:** merged in #626
- **Merge:** on green
- **Depends on:** Slice 5
- **Touches:** `libs/mechanaria/engine/core/**`

A game document becomes one running graph. Groups are sealed, links and references are followed, and every event starts what answers it, phase by phase. One `stop` ends everything.

Rules:

- Build a graph with `buildGraph` from `mechanaria-engine-core/graph`, and handle both results. Give it systems that no other graph uses. The rules for links, groups, answers and stopping are in `engine/core/src/graph/README.md`.
- Answer a recorded event with `graph.start(graph.answersTo(event, following).phases)`, and handle its `done`. Go on after `claimed` more events.
- To jump, go through `stepsOfAnswers(phases, graph.model)`. For a call that has `inside`, go through `inside.steps()` too, because a group's own trigger may set fields. Then call `graph.snap()`.
- For a check that runs nothing, use `resolveGraph`. It has the problems, the warnings and every module with its descriptor.
- Never snap a module directly. `graph.snap()` waits for a module that a run still uses.
- A module treats a missing reference as a part to skip. The builder has already reported it.

### Slice 7: Round walk, game check and mode map

- **Status:** merged in #629
- **Merge:** on green
- **Depends on:** Slice 3, Slice 6
- **Touches:** `libs/mechanaria/engine/core/**`

A recorded round now walks to its end, can be shown at any step, and always ends with the settled values on screen. A game is checked against its math and scenes before it runs, and its behavior is available as a mode map.

Rules:

- Only the engine writes `lifecycle`, `round.*`, `settled.*`, `shown.*`, `session.*` and `rules.*`. An app calls the engine, and a module reads the model.
- The bet leaves `shown.balance` when the round starts. Each win arrives once its event has been shown. It is never more than the settled balance.
- The engine keeps the shortest spin time, counted from `wait()`, and only for the round of that spin.
- `lifecycle` goes from `presenting` to `idle` or `waiting`. A round that interrupts another stays in `presenting`. When it is `idle`, everything that belongs to it is in the model.
- A jump calls no trigger. So a field that must be right after a jump is set by a `set` block, and not by `into`.
- A jump snaps the systems too. A system's snap undoes only what its own triggers did.
- A claim is not an answer. A kind that is claimed only sometimes also needs an answer, or "answer with nothing".
- Whoever loads a game runs `gameCheck` for its own side, and does not run a game that has errors.

### Slice 8: Stage, scene and client shell

- **Status:** merged in #617
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `libs/mechanaria/engine/frontend/**`, `libs/mechanaria/engine/core/src/systems/frontend/**`, `libs/mechanaria/games/pocket-lines/**`, `apps/mechanaria/client/**`, `.github/workflows/ci.yml`, `pnpm-lock.yaml`

Mechanaria has a stage that draws Scenaria scenes and lets named elements move, fade and hide from rest. Modules use it, and the assets, through contracts with stand-ins in the core. The client shows the demo's scene, and its workbench is made from descriptors alone.

Rules:

- A module gets an element with `context.system(stage).element(context.references["root"])`. It is undefined when the reference is not set.
- `move(x, y)`, `fade(opacity)` and `show(visible)` act at once, from rest. For a motion, call them from `clock.eachFrame`.
- Boxes are in the element's own coordinates. `rest` is its size at rest, and `grid.cells[reel][row]` is a cell of the reel area as seen from any element.
- Symbols attach to `element.reel(column)`, and Reels moves the same part. What an element itself holds is in front of its reels.
- `attachText` fits text into the rest box and makes it smaller when needed. `attachDrawing().draw(shapes)` replaces the whole drawing. Nothing sets depth.
- Test with `createStandInStage(clock, scenes)`. Poses are in `part.pose`, and `attached(part)` lists text and drawings.
- A snap of a system undoes only what its own triggers changed. Snaps may come in any order.
- After `remove()`, `write` and `draw` throw. Another `remove()` does nothing. The stand-in does the same.
- `grid` follows the reel area when a scene moves, turns or scales it.
- When `createStage` rejects, it has let go of everything it took.
- The clock waits as long as it is asked to, also longer than one timer of a browser can.
- The page stops its systems with `stop()` on the stage and on the clock. Modules do not see it. A new frontend system that holds something gets one too.
- Every image and sound file is listed in the game's `assets/manifest.json`. A sound also has its length in seconds.
- A new frontend system is added in `apps/mechanaria/client/src/start-systems.ts`, and a new library in `registry.ts`. The workbench then runs it. A group also needs each system it names on the page.
- To look at one library, add `?only=` and its name to the workbench's address.
- Browser tests go in `apps/mechanaria/client/e2e`, and run with `corepack pnpm exec nx run mechanaria-client:e2e`.

### Slice 9: Reel set

- **Status:** merged in #633
- **Merge:** on green
- **Depends on:** Slice 3, Slice 6, Slice 8
- **Touches:** `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/reel-set/**`, `apps/mechanaria/client/**`, `pnpm-lock.yaml`

The first library group runs: the reels spin, stop in turn on the recorded grid, and can be cut short at any moment. Symbols and Reels meet only on the stage's reels and in the model.

Rules:

- Set `shown.grid` before `stop` is called. It is a list for each reel, from the top, and an empty list means that no grid is known yet.
- `shown.grid` must have the size of the scene's reel area, or the write fails and the round is shown at its end.
- Symbols draws once more above the grid, by the height of the opening. Whatever moves a reel keeps it between 0 and that height below rest.
- To look at a library in the workbench, follow **Run it** in the list, or add `?only=` and its name to the address. A browser test does the same.
- `reelStopped` comes after the bounce, when that reel is at rest. `isSpinning` is false only when all reels are.
- A library's descriptor and its sample in the core stay equal, by a test in the library.

### Slice 10: Win presentation and sound

- **Status:** merged in #635
- **Merge:** on green
- **Depends on:** Slice 3, Slice 6, Slice 8
- **Touches:** `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/groups/win-presentation/**`, `libs/mechanaria/engine/frontend/src/systems/audio/**`, `libs/mechanaria/engine/core/src/systems/frontend/**`, `apps/mechanaria/client/**`, `pnpm-lock.yaml`

The Win presentation group marks the accepted wins of a round and counts up to what it paid. The audio system plays the sound bank for modules, orchestrations and scenes, and the core writes money for the player.

Rules:

- Write money for the player with `formatMoney(amount, { currency, language })`. It gives an empty text until the session has both.
- Give `Intl` a session's language as `languagesForIntl(language)`, also for plain numbers. The wire accepts tags that `Intl` throws for.
- A module gets a sound with `context.system(audio).sound(context.references["name"])`, which is undefined when the reference is not set. It has `play()` and `stop()`, and `stop()` ends only what that one started. Call it in `snap()`.
- A sound that loops plays until `stop()`. Playing it again meanwhile changes nothing.
- Test with `createStandInAudio(clock, bank)`. `playing()` lists what can be heard, `started()` all that has started, and `allow(false)` acts as a page before its first press.
- A page gives `createAudio` the bank, what each scene plays, the assets and the stage, and calls its `stop()`.
- Add a placeholder sound to `tools/src/placeholder-sounds.ts`, run it, and list the sound in the demo's manifest. Its id is the name of its file.

### Slice 11: HUD

- **Status:** merged in #636
- **Merge:** on green
- **Depends on:** Slice 3, Slice 6, Slice 8
- **Touches:** `libs/mechanaria/modules/button/**`, `libs/mechanaria/modules/label/**`, `libs/mechanaria/groups/hud/**`, `libs/mechanaria/engine/frontend/src/systems/input/**`, `libs/mechanaria/engine/core/src/systems/frontend/**`, `apps/mechanaria/client/**`, `pnpm-lock.yaml`

The HUD works from the model alone: buttons announce presses, orchestrations change the chosen bet or ask for a round, and labels write what the model shows. The spin button and Space run the same orchestration, which asks for a round or skips the one that is shown.

Rules:

- A module hears presses with `input.watch(element, …)`, and says with `set` whether it is on and what it is called. It never listens to the page.
- Whether a press counts is decided when a key goes down, and when a pointer is let go. A module asks the model again when it is pressed.
- The chosen bet is the field `chosen.bet`. Only the HUD's `takeBet` writes it.
- A press while the lifecycle is `presenting` means skip. The input system announces `skipPressed`, and the app passes it to `engine.skip()`.
- `network.requestRound` has to call `engine.wait()` before it returns, so that a quick second press asks for nothing.
- The app calls `stop()` on the page's input system when it closes a game.
- A missing word shows its key and is reported once. A game's text table needs `spin`, `lessBet` and `moreBet`.

### Slice 12: Backend systems, wallet and round store

- **Status:** merged in #627
- **Merge:** after testing
- **Depends on:** Slice 3
- **Risk:** data
- **Touches:** `libs/mechanaria/engine/backend/**`, `libs/mechanaria/engine/core/src/systems/backend/**`, `libs/mechanaria/modules/wallet/**`, `libs/mechanaria/modules/round-store/**`, `apps/mechanaria/server/**`, `pnpm-lock.yaml`

The backend has storage, random and a clock, a play-money wallet and a round store, all rebuilt from one append-only journal that survives a kill at any record.

Rules:

- Name a session in a record, and to the wallet and the round store, by `sha256:` and the SHA-256 of its id. Never pass the id itself.
- Take a transaction id only from what the round store answers. It gives the credit's id once the pick is recorded, and the rollback's once the failed pick is.
- Record `pick-failed` before the rollback.
- A module reads its records with `recordsOf` and its own schema, which holds its name and `version`. It adds a record first and changes its state after.
- Keep what a module makes of its records in `onePerStorage`, so that every graph over one storage shares it.
- Decide and append in one turn of a `createQueue`, whenever a decision depends on earlier records.
- After storage fails, nothing can be recorded until a restart. Answer `unavailable`.
- A stand-in that could cost money or secrecy has an import path that ends in `/stand-in`. Only tests import it.

### Slice 13: Play money operator and server

- **Status:** merged in #655
- **Merge:** on green
- **Depends on:** Slice 1, Slice 4, Slice 6, Slice 12
- **Risk:** concurrency
- **Touches:** `libs/mechanaria/modules/session/**`, `libs/mechanaria/modules/round-picker/**`, `libs/mechanaria/groups/play-money-operator/**`, `libs/mechanaria/engine/backend/src/systems/http/**`, `libs/mechanaria/engine/core/src/systems/backend/**`, `libs/mechanaria/games/pocket-lines/**`, `apps/mechanaria/server/**`, `scripts/ci/**`, `pnpm-lock.yaml`

Mechanaria has a local server that plays real Pocket Lines rounds with play money, and closes every round that a stop interrupted with the right balance.

Rules:

- Each request has a graph of its own. What requests share is kept once for each storage.
- A library that uses the package reader builds it first, with `dependsOn: ["^build"]` on lint, types and tests.
- Only the player gets the session id. Everything else gets its hash.

### Slice 14: One round, end to end

- **Status:** merged in #660
- **Merge:** on green
- **Depends on:** Slice 7, Slice 9, Slice 10, Slice 11, Slice 13
- **Touches:** `apps/mechanaria/client/**`, `apps/mechanaria/server/**`, `apps/mechanaria/README.md`, `libs/mechanaria/engine/frontend/src/systems/network/**`, `libs/mechanaria/engine/core/src/systems/frontend/**`, `libs/mechanaria/games/pocket-lines/**`, `pnpm-lock.yaml`, `docs/plans/evidence/mechanaria-engine/**`

Pocket Lines can be played in a browser against the local server, one round after the other, with the balance as the server has it. Reloads, lost connections and restarts end at the same round and the same money.

Rules:

- The game document is `libs/mechanaria/games/pocket-lines/game.json`, for both sides.
- `openGame(page, document)` in `apps/mechanaria/client/src/open-game.ts` starts a game, and its `stop()` ends everything.
- Send a spin again only with its own request id. Only the network does that.
- What the player must be told and the canvas cannot show goes on the page's status line, with words from the document's text table, and only while it is true.
- A browser test of the client that depends on time uses `page.clock` and `holdTime` from `e2e/time.ts`. It never checks a count that goes on growing.
- A browser test that needs the server uses `e2e/server.ts`, and stays in `round.test.ts`, because they share a port.

### Slice 15: Studio shell

- **Status:** superseded by [Mechanaria studio](mechanaria-studio.md)
- **Merge:** after testing
- **Depends on:** Slice 14

Mockup: [Mechanaria studio shell](mockups/mechanaria-engine/15.html). Study `studio-shell@1`, layout A "Stacked rail", all eight entries of its guided path.

**Outcome** Mechanaria's editor opens a game in the approved shell (Decision 33).

The [Mechanaria studio](mechanaria-studio.md) plan replaces this slice and builds the shell in slices of its own. It takes its interface parts from the shared interface library. Two questions that this slice waited for are not decided there and are left to a later studio plan: how the studio reaches Scenaria's editing commands, and how people sign in.

The text below stays as the record of the approved study. The slices above check their data against it. Only layout A is approved. The file also holds layouts B and C, which were not chosen. The study uses a made-up game, and loading, languages and portrait were not designed in it.

- **The file** is `docs/plans/mockups/mechanaria-engine/15.html`, the approved revision, unchanged. It is one self-contained page.
- **To check it is the approved file,** run `git hash-object docs/plans/mockups/mechanaria-engine/15.html`. It prints the blob id `ae7546ec73fffefcc3bd32eb2b17f4fe0a6d902d` on any machine. The stored file has LF line endings, 168,816 bytes and SHA-256 `7397536ba85948a5a74ad013bb6097ec7361a2ee7d1070806fab8939a3a75226`, which `git show HEAD:docs/plans/mockups/mechanaria-engine/15.html | sha256sum` prints. A Windows checkout may convert the line endings, and then a plain hash of the working file differs.
- **To read it,** open it in a browser and pick layout A at the top. Then follow the eight entries of the guided path: Shell, References, Sealed group, Mode map, Add a module, Orchestration, Scrub a round and Sound bank. These are not the steps of the round scrubber inside the page, which has its own count.

What the study shows, and what must feed it:

- The two graphs in one left rail, modules over scenes, with the links between them shown by highlights and tags (Decisions 9 and 17).
- An inspector generated from a module's descriptor: its references with defaults folded away, its sounds and its settings (Decisions 12 and 13, Slice 2).
- A sealed group and its public face (Decision 7, Slice 6).
- The generated mode map, with a missing orchestration as an error (Decisions 8 and 20, Slice 7).
- One orchestration as blocks (Decision 20), and as text (Decision 6).
- A recorded round to scrub, with settled and shown values side by side (Decision 25b, Slice 7).
- The sound bank and a scene's "plays while on stage" list (Decision 23).

**Verify** Set by the slices of the studio plan.

## Considered and set aside

- **An entity-component system or class inheritance as the organizing idea.** Decision 2.
- **One library for each side, one library for each system, or side-first folders with the modules beneath.** Decision 35 chose a library for each module and one for each side's systems. Side-first folders would split a two-sided module across the tree. A custom import check was dropped, because tags and Nx's lint rule do its work.
- **Orchestrations written as code, free wiring between any actions, or a hand-drawn state graph at the top.** Data and structured blocks keep skip, a text form and a readable editor possible (Decisions 3 and 20).
- **A list of roles between modules and scenes, lookup by name or tag with no references, modules that live inside scenes, or groups that carry artwork or scenes.** Decisions 9, 13 and 17. Swappable implementations behind one face on the frontend are parked, not adopted.
- **Open groups, one orchestration for a whole round that pulls from the model, library groups that are only copied, or links that carry settings only.** Decisions 7, 8 and 18.
- **A Rust backend now, a plain round server with no engine concepts, an operator-ready backend from the start, or a preview server with no records.** Decisions 14 and 19.
- **Mechanaria never editing scenes, one combined studio inside Scenaria, a scene for each orientation, or layout by rules.** Decisions 15, 27 and 28.
- **Sounds defined inside scenes or locked inside modules. Words stored in the scene, or text baked into art as the general rule. Hand-made load groups, loading everything first, or progressive loading in the first version.** Decisions 23, 29 and 30.
- **Large modules with many settings. Replacing a whole orchestration as the only per-mode tool, or patching single blocks for a mode.** Decisions 31 and 32.
- **The editor first, or a frontend with no backend, as the first milestone.** Decision 24.
- **Importing Emotiona's reader with an exception to the boundary rule, or writing a second reader.** The first weakens a rule that CI is about to enforce. The second copies careful verification code.
- **Waiting for Scenaria's move, copying its contract and renderer here, or drawing through its renderer.** The first blocks the milestone on unplanned work. The second gives the scene format two homes. The third keeps nothing a module could move.
- **Exporting the Pocket Lines package by hand from Studio, or using the plain package.** Nobody could rebuild the same bytes, and [the demo package](#the-demo-package) says why the plain one falls short.
- **A database for the first backend.** A journal file is enough to prove the record shapes and recovery.
- **A separate plan for the editor mockup.** One slice here keeps the study beside the contracts it constrains.

## Risks

- **Scenaria's scene format changes before it moves in.** The reader accepts one schema version and names the commit it was checked against. The swap to a shared contract is one later slice. Looks drawn by code could also become a habit, so each is listed in a descriptor and reported by the game check, and each names the Scenaria addition that ends it.
- **The contract is fixed before an editor or a real round uses it.** Slice 2 checks it against the approved study, Slice 3's samples are real rounds, and the workbench is generated from descriptors from the start. Until the milestone a slice may correct the contract, and the document has a version number for what is still missed.
- **Moving the reader disturbs Emotiona's release.** Slice 1 changes paths and no behavior, proves the Studio build is identical, and can be reverted.
- **Many small libraries.** About twenty libraries take their settings from one place, and the layout test fails one that differs. If Nx's lint rule cannot follow an import as this workspace resolves it, Slice 2 enforces the same table in the layout test, over the project graph, and says so. Slice 1 then adds no lint rule.
- **Shared files are busy.** Slices 1 and 2 both edit the CI and workspace files, so they are built one after the other. Slices 8 to 13 each add libraries, so each changes `pnpm-lock.yaml` and a registry file, as Slice 14 does for the client, and the later one rebases. Slice 1 shares the release rule with Emotiona AI chat. Check for open pull requests before starting either.
- **Browser tests need WebGL in CI.** Slice 8 finds out first. If the CI browser cannot draw, the picture test runs locally and its result goes in the pull request.
- **Time to first spin is measured late.** The first figure comes with Slice 14. Until then no slice may add a file to the first load without listing it in the asset manifest.
