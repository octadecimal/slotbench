# Mechanaria studio

**Status:** active
**Area:** Mechanaria

Proposed on Dec 25, 2026 from a design discussion with the owner. Merging this plan authorizes its slices, with the merge policies below. It replaces [Slice 15](mechanaria-engine.md#slice-15-studio-shell) of the engine plan. No slice authorizes a deployment, a server or repository setting, or a change in Scenaria's repository.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Differences from the study](#differences-from-the-approved-study) · [Proposals](#proposals-the-owner-has-not-confirmed) · [What can start together](#what-can-start-together) · [Slices](#slices) · [The full editor](#the-path-to-the-full-editor) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** The owner opens Pocket Lines in Mechanaria's studio, sees the real game run, and tunes it. Settings and references change in the preview at once, with undo, and are saved to the game's file. A recorded round can be scrubbed step by step. The rest of the game can be read: its problems, mode map, groups, orchestrations and sounds.

## Why

The engine can run a game that is a hand-written document. Changing a number in it today means editing JSON and starting the game again. The [engine plan](mechanaria-engine.md) kept the editor for later, and its owner approved a study of how the editor should look.

Read in the engine's draft pull requests, and measured, on Dec 25, 2026:

- **The engine already describes what an editor needs as data.** Every module publishes its settings, references, triggers and events. The core checks a game and gives its mode map without running it.
- **A changed game is shown by building it again.** Nothing in a running game can be swapped. In a trial with the Pocket Lines scene, 40 rebuilds took about 45 ms each on a PC with a graphics card, and about half a second each when drawn in software. Every old graphics context was released. The trial had the stage only, with no modules and no sound.
- **The engine can show any step of a round, also backwards.** It starts at the round's beginning, goes to the step in no time and draws once.
- **The game file must stay as it was written.** Reading it with the engine's schema fills in every default. A file saved from that result would list many values nobody chose.

## Decisions

The engine plan's 35 decisions hold here. This plan calls them "engine Decision 7" and so on.

1. The first milestone is "open, run and tune", with a path to a fully featured editor (user, Dec 25, 2026).
2. Basic interface parts come from the shared interface library, which has [its own plan](slotbench-shared-ui.md). The studio's non-visual foundation is built alongside it. Editor-only parts, such as the tree, the dock, splitters, property rows and the block view, live in a Mechanaria studio library made the same way: a plain CSS file for each part, `ui-*` class names, CSS variables and typed React wrappers. Shell screens wait for the shared library's first slice (user, Dec 25, 2026).
3. The whole game is readable in the first milestone. Opening, running and tuning come first, and each view that only reads is its own slice (user, Dec 25, 2026).
4. The code is divided as follows (user, Dec 25, 2026):
    - `apps/mechanaria/studio` is the app: the shell, the save endpoint and the list of views.
    - `libs/mechanaria/studio/editing` has the document, commands, undo, selection and problems. It uses no React and no browser API.
    - `libs/mechanaria/studio/preview` runs the engine, plays sample rounds, draws outlines and handles picking. It is the only studio library that may import the engine's frontend library.
    - `libs/mechanaria/studio/parts` has the editor-only parts, with stories.
    - `libs/mechanaria/studio/views/<name>` has one library for each view: rail, inspector, round, problems, mode-map, group-face, orchestration and sound-bank.
    - A view imports editing, parts and the shared interface library, and never another view. Views meet only through selection and commands. Lint enforces it.

## Design

Everything from here to the slices is proposed. Merging the plan approves it.

### Words

- **The core:** the engine's library that needs no browser, `mechanaria-engine-core`.
- **Link:** the place where a game uses a library group or module. It holds only what this game sets differently.
- **Override:** one such value: a setting or a reference on a link.
- **Command:** one change to the game document, written as data.
- **Step:** how many events of a recorded round have been shown. Step 0 is before the first.
- **The tuning slices:** 1 to 9, with 3a, 3b, 6a and 8a. With them the studio opens, runs, tunes, saves and scrubs. Slices 10 to 14 add the views that only read.

### How it fits together

1. The app reads the game file and passes it to **editing**, which checks it and works out the module tree and the problems.
2. The app gives the game to the **preview**, which builds it with the real engine.
3. A view reads from editing and calls it. Changing a setting in the inspector runs a command.
4. Editing applies the command and tells everyone who listens. The app passes the new game to the preview, which builds it again and returns to the same step.
5. Save writes the file.

One object, the **studio**, holds all of this. Every view gets it as its only input. So a view can be built and tested against a stand-in studio, before the real preview exists.

### Libraries and boundaries

Slice 1 adds these kinds to Mechanaria's one table of libraries. The names are `mechanaria-studio-<name>`, as in `mechanaria-studio-rail`, and `mechanaria-studio` for the app.

| Library | Tags | May import |
| --- | --- | --- |
| Editing | `type:editing`, `side:shared` | The core |
| Preview | `type:preview`, `side:frontend` | The core, the engine's frontend library, editing |
| Parts | `type:parts`, `side:frontend` | Shared libraries, the theme |
| View | `type:view`, `side:frontend` | Editing, parts, shared libraries, the theme |
| Studio app | `type:studio`, `side:frontend` | Everything a Mechanaria app may import, the four above and the theme |

- A view does not import the core (Decision 4). Editing passes on the core's types and helpers that a view needs, such as a setting, a block or the way to write money.
- No screen names a module. What a view shows about one comes from its descriptor (engine Decision 12).
- In `editing`, each folder has its own import path. A slice that needs a new calculation adds a folder and edits no shared file.
- A part or view keeps its CSS in one `styles.css`, which the app imports in order, as the shared library's [style rules](slotbench-shared-ui.md#styles) ask.
- The editor-only parts of Decision 2 go in `parts`, each with the slice that first needs it: the tree, the inspector's rows and the dock in Slice 4, and the block rows in Slice 13. A piece that Decision 2 does not name, such as a card of the board, stays in its view until a second view needs it.

### The shared interfaces

This section is for builders. Slice 1 writes these types in `editing`, and Slices 2 to 5 build against them side by side. A slice that must change one does so in its own pull request, says so, and updates this section.

```ts
// Everything here is readonly. The words "as in" give examples.

interface Readable<Value> {
  read(): Value; // the same object until something changes
  subscribe(listener: () => void): () => void;
}

interface Studio {
  document: StudioDocument;
  selection: Selection;
  scenes: Readable<Record<string, StudioScene>>; // by scene id
  rounds: SampleRound[];
  sounds: SoundFiles;
  preview: Preview;
}

// ---- Commands and the document (Slice 2) ----
interface Address {
  link: string; // the link's place in the document, as in frontend/children/reelSet
  name: string; // the name that the link writes, as in speed or reels.root
}
type Command =
  | { command: "set-setting"; at: Address; value: string | number | boolean; position?: Position }
  | { command: "clear-setting"; at: Address }
  | { command: "set-reference"; at: Address; target: ReferenceTarget; position?: Position }
  | { command: "clear-reference"; at: Address };
interface Position { // only undo gives it, to put a removed entry back where it was
  before?: string; // the entry it stood in front of; missing when it was the last
  listBefore?: string; // the same for settings or references itself, when that was removed too
}

interface StudioDocument extends Readable<DocumentState> {
  run(command: Command, gesture?: string): Problem[]; // empty when it was done
  undo(): void;
  redo(): void;
  save(): Promise<void>; // the result is in the state
  reload(): Promise<void>; // drops unsaved changes and the undo list
}
interface DocumentState {
  game: Game; // read with the core's schema, defaults filled in
  reading: Reading;
  file: "saved" | "unsaved" | "saving" | "changed-on-disk" | "failed";
  reloading?: true; // a load is pending; keep any unsaved edits made while it waits
  message?: string; // why saving or reloading failed
  canUndo: boolean;
  canRedo: boolean;
}

// What the document means. Worked out again after each change.
interface Reading {
  top: ModuleNode; // the game's frontend graph
  systems: SystemDescriptor[];
  fields: Fields; // every model field, the engine's too
  // For the folders in editing that work out more, such as the mode map.
  graph: ResolvedGroup;
  world: World;
  math: MathFacts;
  errors: Problem[]; // from the core's gameCheck
  warnings: Problem[];
}
interface ModuleNode {
  path: string; // unique, the core's Place.path
  kind: "game" | "group" | "module";
  title: string;
  about?: string;
  library?: { name: string; version: string };
  inside: boolean; // inside a linked library group
  face: Face;
  drawnByCode: ModuleDescriptor["drawnByCode"];
  settings: SettingRow[];
  references: ReferenceRow[];
  orchestrations: { at: string; title: string }[];
  children: ModuleNode[];
}
interface SettingRow {
  name: string;
  setting: Setting; // type, title, unit, limits
  value: string | number | boolean;
  standard: string | number | boolean; // what it would be without this game's override
  changed: boolean; // this game writes an override, also one equal to the standard
  at?: Address; // missing when this game cannot set it here
}
interface ReferenceRow {
  name: string;
  reference: Reference;
  target?: ReferenceTarget;
  from: "game" | "library" | "name" | "unset"; // who set it, or found by its name
  at: Address;
}

// ---- Selection (Slice 2) ----
type ElementLink = { scene: string; element: string };
type Target =
  | { kind: "game" | "math" | "scenes" | "mode-map" | "problems" }
  | { kind: "module"; path: string }
  | { kind: "system"; name: string }
  | { kind: "scene"; scene: string }
  | ({ kind: "element" } & ElementLink)
  | { kind: "sound"; sound: string }
  | { kind: "orchestration" | "block"; at: string };

interface Selection extends Readable<{
  selected: Target;
  opened?: Target; // the last one opened, for the view that shows its kind
  pick?: Pick;
}> {
  select(target: Target): void; // while a pick waits, only an element counts, and it answers the pick
  open(target: Target): void; // selects it, and brings its view to the front. With no view for it, only selects
  canOpen(target: Target): boolean; // false while no view shows it
  startPick(pick: Pick): void;
  cancelPick(): void;
}
interface Pick { at: Address; title: string }

// ---- Preview and rounds (Slice 3), marks and pointing (3a), sounds (3b) ----
interface Preview extends Readable<PreviewState> {
  show(game: Game): void; // the first call loads, a later one applies a change
  showRound(round: SampleRound, step?: number): void; // at step 0 when none is given
  // Nothing is built until both have been called once.
  jumpTo(step: number): void;
  play(): void; // from this step, or from the start when the round is over
  pause(): void;
  mark(marks: Mark[]): void; // replaces the marks before
  onElement(listener: (did: "over" | "press", element?: ElementLink) => void): () => void;
}
interface PreviewState {
  picture: "none" | "current" | "building" | "old"; // old: the last change could not be built
  failure?: string; // why, also with none, when the first build failed
  round?: string; // the id of the round it shows
  lifecycle: Lifecycle;
  playing: boolean;
  step: number; // where it really is, which can be past the step asked for
  steps: number;
  values: Record<string, { settled: Json; shown: Json }>; // as in win: { settled, shown }
  onStage: string[]; // scene ids, front first
}
interface Mark {
  element: ElementLink;
  look: "root" | "chosen" | "part" | "selected" | "over";
  label?: string;
}
interface SampleRound {
  id: string;
  title: string;
  session: Pick<Session, "balance" | "currency" | "language" | "rules">;
  answer: Extract<RoundAnswer, { outcome: "settled" }>;
}
interface SoundFiles extends Readable<{ playing?: string }> {
  seconds(sound: string): number | undefined; // undefined when it has no file
  play(sound: string): void;
  stop(): void;
}

// ---- Scenes (Slice 3 fills it, read-only for now) ----
interface StudioScene {
  id: string;
  revision: string;
  grid: { columns: number; rows: number };
  elements: StudioElement[]; // front first
}
interface StudioElement { id: string; name: string; kind: string; children: StudioElement[] }

// ---- Storage (Slice 5) ----
interface Storage {
  open(): Promise<{ document: Json; version: string }>; // version: a hash of the file as read
  save(document: Json, version: string): Promise<
    | { saved: true; version: string }
    | { saved: false; why: "changed-on-disk" | "refused"; message: string }
  >;
}
```

`Game`, `Problem`, `Setting`, `Reference`, `ReferenceTarget`, `Face`, `ResolvedGroup`, `MathFacts`, `Session`, `RoundAnswer`, `Lifecycle`, `Json`, `Fields`, `World` and the descriptors are the core's own types.

The function `openStudio` in `editing` takes the storage, the scenes, the rounds, the sounds, the preview, the math facts, the core's `World` (what the libraries and systems publish) and `canOpen`. It resolves with a `Studio`, or with the reasons when the file cannot be read or does not pass `checkGame`. A game with any other error opens and lists it.

### Commands and undo

- **Commands are data with a schema.** Running one gives its opposite, and undo runs that opposite. So a later command, such as adding a module, gets undo in the same way.
- **Commands change the file's own JSON, not the version with defaults.** After each one the core reads the result with `checkGame`, and checks it against the libraries and scenes with `gameCheck`. A command that brings an error which was not there before changes nothing, and the caller gets the reasons. That covers an unknown name, a wrong value and a missing element. Errors that were there already block nothing.
- **Only what differs is kept.** Setting a value back to its standard removes the override. The standard is what the link would give without the override. That can come from inside the library group, not only from the module's descriptor. A list of overrides that becomes empty is removed.
- **Undo gives back the same file, in the same order,** by the `position` that is stored with it.
- **One gesture is one undo.** Changes with the same `gesture` text, such as holding an arrow key in a number field, are undone together.
- **References.** Picking an element sets an override. Choosing the target that the library itself sets removes a reference's override instead. "Clear" removes it. A part then finds its element by name again, and a root becomes unset, which is a warning. This milestone never writes the element that was found by name into the file. The engine plan leaves that step to the slice that adds modules.
- **What can be set where** (engine Decisions 7 and 18). A setting of a linked group is set on the group, if the group exposes it. Inside the group it is read-only. A reference inside a linked group can be set, because the link can override it.

### The preview

- **It builds the game again after each change.** Each build gets a new canvas element behind the old one, because a canvas can have only one stage. It has its full size but is not visible. Once it has really drawn the same step, it is shown, and the old build is stopped and its canvas removed.
- **Only the latest change is built.** While one build runs, newer changes wait, and only the last of them is built next. So holding a key stays smooth on a slow machine.
- **A build that fails keeps the old picture** and says why.
- **What is kept between builds:** the bytes of images and sounds, the decoded sounds and one audio output. Everything else is new, because the engine ends a graph and its systems together.
- **It cannot be played by hand.** There is no server behind it, so pressing its spin button selects the button. It uses the core's stand-ins for the input and network systems. This also keeps the game from taking the Space key away from the studio.
- **Sound** is heard only while a round plays. Scrubbing and tuning are silent, music too. The sound bank plays through a volume of its own, so neither silences the other.
- **Pressing the preview** selects the element in front under the pointer. The artwork, glow and shadow inside a prop count as the prop. Pressing the same place again selects the next element behind it. This matters for Pocket Lines, where a clear element lies over the reels.
- **A change while a round plays** stops it at that step.

Slices 3a and 3b add the following capabilities to `libs/mechanaria/engine/frontend` for the preview. Slice 3 adds the stage's `draw()`, which draws at once and says why when that fails, so the preview can check a new picture in the same step that shows it.

| Addition | Why |
| --- | --- |
| The stage gives an element's four corners on the canvas, or nothing while it is hidden or off stage | The stage can say whether a point is on an element, but not where to draw an outline around one that is nested, moved or turned |
| `createStage` accepts an optional `afterDraw` callback | The preview refreshes its outlines and what is under the resting pointer when the stage draws, including after a resize or restored graphics context |
| `createAudio` can take an output that the caller owns: an audio node to play into, and decoded sounds, which a new exported function makes. It then waits for no press, and never starts, pauses or closes the audio context | It makes its own context today, on the first press after each start. Each change in the studio would silence the preview until the next press, decode every sound again and report each missing file again. With its own node, the preview turns the volume to zero while no round plays |

### Opening and saving

- **The file is the document.** The studio opens the game document in the game's own library. A saved change shows in Git as a change to that file.
- **Save is a button and Ctrl+S.** The studio does not save by itself. The file belongs to the repository, so it should change when the owner decides, not at each try. The page asks before it closes with unsaved changes.
- **Two commands.** `dev` makes a fresh copy of the game file in an ignored folder each time it starts, and opens the copy. `edit` opens the real file. Previews that are shared over the tailnet always use `dev`. The sharing relay makes every request look local, so the server cannot tell one from the other, and the safe command has to be the usual one. `edit` has a port of its own, so a relay left over from `dev` never reaches it.
- **The endpoint** is part of Vite's development server and is in no build. It listens on `127.0.0.1` only. It knows one file, set when it starts, and takes no path from a request. It starts only if that file, with links followed, is inside the repository and is a game. It accepts only JSON that names its own page as the origin. It writes only a document that passes `checkGame` and has the same backend group as the file, to a temporary file that then replaces the real one.
- **Someone else changed the file.** The studio keeps a hash of the file as it was read. If the file no longer matches, nothing is written. The studio says so and offers to load the file again, which drops the unsaved changes. If loading fails, they stay.
- **One save at a time.** An edit made while a save runs stays "unsaved", and undoing back to what was saved says "Saved" again.
- **Small diffs.** The file is written in the repository's Prettier format, with the line endings it had. A test checks that writing an unchanged game file gives the same bytes.
- **A game with problems can be saved,** such as one with an unset reference. A document that the core cannot read cannot.

### The game's backend group

The studio shows the frontend graph only. The core checks one side at a time, and a browser may not import what the backend's libraries publish. The backend part of the file is kept as it is. The rail does not mention it, as in the study.

### Which game it opens before the demo is finished

The engine's Slice 14 writes the final Pocket Lines document, and it needs the play-money server first. The studio does not need that server. So Slice 3 adds a sample document and sample math facts to the app, `apps/mechanaria/studio/sample`, made from the engine's own Pocket Lines sample with the real math identity. The scene, its images, the sounds and the two recorded rounds already come from the game's library. Slice 15 switches to the final document and deletes the sample.

## Differences from the approved study

The approved study is layout A of `studio-shell@1`. Its size, spacing, colors and wording are the specification. Its game is made up. Merging this plan approves the differences below. Any other visible difference goes to the owner with the slice that makes it.

**Added, because the study has none:**

- Undo and redo as two small icon buttons and a Save button in the top bar, left of the problem count. Ctrl+Z, Ctrl+Shift+Z and Ctrl+S do the same. While a text field has an edit that is not applied yet, undo belongs to that field.
- The chip "Draft · saved" says "Saved" or "Unsaved changes".
- A bar under the top bar when the file changed on disk or could not be saved, and a note on the preview when a change could not be built.
- A warning icon on a module's row in the rail when it has a problem.
- An outline under the pointer while an element is being picked.

**Left out until they work.** They are hidden and not shown disabled, because a control that never works teaches nothing:

- Everything that adds or edits structure: Add, the library dialog, Create empty, Detach, Update and "newer version available", the eyes that expose something, Add action, action editing and drag handles.
- Graph and Text views of an orchestration. With one view left, the switch goes too.
- Portrait.
- Panels that can be resized by dragging. The study draws fixed sizes, so the splitter of Decision 2 waits.
- Changes to sounds and scenes: Add sound, Replace file, Volume, a scene's list of sounds, Placement, Depth, Open and Redesign in Scenaria, and using another math version. What these controls set is still shown as text where the document has it.
- Figures the studio cannot know: how many rounds have an event, the names and versions of the math and the scene, and Scenaria's history. It shows the math identity and the scene's revision.
- The study's prototype bar, its "sim" tags and the sentences that explain the study itself, such as "No inspector was hand-built for it".

**Changed:**

- The scenes panel says "How it looks. Read-only here for now."
- The banner in an opened library group no longer mentions Detach.
- Shared parts differ by a pixel or two, as the shared library's plan [lists and settles](slotbench-shared-ui.md#parts). The inspector's fields stay 28px high.
- Below 1180px the studio scrolls sideways, as the study does. It is a desktop tool, and no phone layout is designed. Phone checks cover only that it opens and scrolls.

## Proposals the owner has not confirmed

Merging this plan approves these. Say so if one should change.

| Question | Proposal |
| --- | --- |
| How do changes work? | Every change is a [command](#commands-and-undo) with a stored opposite, so everything has undo from the start |
| How does the preview run? | On the same page, behind a [small interface](#the-shared-interfaces), building the game again after each change. It can move into a frame of its own later without a change to any view |
| Which game does it edit? | The [file in the game's library](#opening-and-saving), through an endpoint that exists only in local development. An account can be a second kind of storage later |
| Save button or automatic saving? | A Save button. Automatic saving would write each try into the repository's file |
| What plays in the preview? | The game's two recorded sample rounds, not the play-money server. Rounds arrive as data, so a server can supply them later |
| What can be tuned? | Settings and references of the libraries that the game links to. Nothing inside a library changes. Each override can be reverted |
| How are scenes handled? | Read-only, through an interface of their own. Scenaria's commands join there later (engine Decision 27) |
| Where does the inspector get its fields? | Only from descriptors. No screen names a module |
| May slices be built before the engine merges? | Yes, for Slices 1, 2, 3, 3a, 3b and 5, which draw no studio screens. They may start as draft pull requests on top of the engine's, and merge after them. The engine's build works this way today. If a review changes an engine contract, the draft follows. This saves the wait, and the risk is some rework |

The [differences from the study](#differences-from-the-approved-study), the [backend group](#the-games-backend-group) and the behavior of the [preview](#the-preview) are proposals too.

## What can start together

| When these have merged | These can start |
| --- | --- |
| Engine Slices 7 and 8 | Slice 1 |
| Slice 1 | Slices 2 and 5. Slice 3, with engine Slices 9, 10 and 11. Slice 4, with shared library Slices 1 and 1a |
| Slice 3 | Slices 3a and 3b |
| Slices 2, 3a, 4 and 5, and shared library Slice 2 | Slice 6 |
| Slice 6 | Slices 6a, 7, 8, 9, 11 and 12 |
| Slice 8 | Slice 10. Slice 13, with Slice 7 |
| Slices 3b and 10 | Slice 14 |
| Slices 3b, 6a, 7, 8 and 9 | Slice 8a, with the owner's walk through tuning |
| Everything, and engine Slice 14 | Slice 15 |

- Slices 2, 3, 4 and 5 are really separate. They share only the types of Slice 1, and each works in its own folders.
- Slices 6a, 7, 8, 9, 11 and 12 are separate because each view needs only the studio object. The inspector does not wait for the rail: pressing an element in the preview shows it, with buttons for the modules that control it.
- **Order of worth.** Build Slices 6a, 7, 8 and 9 before 11 and 12 when workers are few. They complete the part that tunes.
- No reading view waits for the owner's walk in Slice 8a.

| Shared file | Who edits it |
| --- | --- |
| Mechanaria's library table, lint, test settings, workspace entries and `libs/mechanaria/AGENTS.md` | Slice 1. Slice 4 adds what parts and views need for the theme and Storybook |
| The shared interface types | Slice 1. Then only as [stated above](#the-shared-interfaces) |
| The stand-in studio for tests | Slice 2 |
| `apps/mechanaria/studio`: registry, sample and the preview's browser test | Slice 3. Slices 3a and 3b add a test each |
| The same app: server folder and the `dev` and `edit` commands | Slice 5 |
| The same app: the shell, the wiring and the list of views | Slice 6, and Slice 6a for the top bar. A later slice adds one line for its view, one for its CSS and one browser test |
| The inspector's panels, one file for each kind of target | Slice 8. Slices 8a, 10, 13 and 14 add theirs |
| `libs/mechanaria/studio/parts` | Slice 4. Slice 13 adds the block rows in files of their own |
| `libs/mechanaria/engine/frontend` | Slices 3 and 3a the stage, Slice 3b the audio |
| `pnpm-lock.yaml` and the app's `package.json` | Every slice that adds a library. The later one rebases |

Slices without a `Risk` line were judged to carry none of the named risks. Slice 1 changes the settings of every Mechanaria library, and its tests cover each rule it adds. Slices 3a and 3b add to two engine systems, and a caller that does not use the additions sees no change. The view slices add screens that write only through commands. Slice 5 writes to the repository's files, so it carries `data` and `security`.

A change under `apps/mechanaria` or `libs/mechanaria` runs only the `mechanaria` job, which already runs the browser tests of every affected app there. No slice here edits a CI route or adds an Emotiona version. Slice 1 edits one of CI's routing tests, and Slice 3 the `mechanaria` job itself, so their pull requests run every job.

## Slices

### Slice 1: Studio libraries and shared interfaces

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** mechanaria-engine/7, mechanaria-engine/8
- **Touches:** `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `libs/mechanaria/studio/editing/**`, `apps/mechanaria/studio/**`, `scripts/ci/**`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`

**Outcome** The studio's libraries can be made, tested and built side by side against one agreed set of types.

The slice covers:

- The five [kinds of library](#libraries-and-boundaries) in `tools/src/libraries.ts`, with their tags, import rules and package names. The command that makes a library makes these too, and the layout test checks them. The rules for the theme come with Slice 4, because the shared library's Slice 1a makes that kind.
- Settings for the kinds that use React: JSX, the browser-like test environment and `.test.tsx` files. React and the test packages have the versions Emotiona's Studio uses. No other Mechanaria library gets React. The app's `server` folder gets Node settings and tests, as its `e2e` folder has.
- The workspace entries `libs/mechanaria/studio/*` and `libs/mechanaria/studio/views/*`.
- The `editing` library with the [types](#the-shared-interfaces) and the schema for commands. Nothing works yet.
- The app's project with a blank page and one browser test, so that Slices 3 and 5 add folders and do not each create it. It has the `dev`, `build` and `e2e` targets of the client.
- The table and rules in `libs/mechanaria/AGENTS.md`.
- CI's routing test, which expects that only Emotiona's Studio uses React. The shared library's Slice 1 updates the same test, and the later of the two rebases.

**Verify** With temporary libraries, one allowed import passes lint and one forbidden import fails for each row of the table, without the theme. The forbidden ones include a view that imports another view, the core, the preview or the engine's frontend library, parts that import editing, and editing that uses a browser API. The layout test fails a studio library with a wrong tag, name or setting. A `.test.tsx` file runs. The existing Mechanaria libraries pass unchanged. The page opens in CI's browser. The schema accepts each kind of command and refuses an unknown one.

### Slice 2: Document, commands and selection

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `libs/mechanaria/studio/editing/**`

**Outcome** A game document can be read, changed, undone and saved by code, with no screen.

The slice covers:

- `openStudio`, the [document](#commands-and-undo) with its four commands, undo, redo, gestures and the saved state.
- The reading: the module tree and the model fields from the core's `resolveGraph`, with every setting and reference and where each value comes from, and the core's `gameCheck` for the frontend. Also the core's way to write money, passed on for views.
- Selection, opening and picking. A pick that is answered runs `set-reference` and selects what was selected before it.
- A function that turns the selection into marks for the preview: a module's root and re-pointed parts with labels, its other parts without, a group's roots with the names of its modules, and a selected element.
- A stand-in studio in a folder of its own: a small made-up game with two modules in a linked group, one module beside it, one scene, three sounds and one round. Its preview, storage and sounds only record what was asked. Every view's tests use it.

**Verify** Tests run each command, its undo and its redo, and compare the JSON text with the original, order included. They cover a setting that the library group sets inside, a value put back to its standard, the last override of a link in the engine's Pocket Lines sample, a number outside its limits, an element that is not in the scene, an unknown name, a reference of the wrong kind, three changes in one gesture, and a good change to a game that already has an error elsewhere. Clearing a root adds a warning at its place, and undo removes it. Clearing a part finds it by name again. A setting inside a linked group has no address. Saving a changed document gives the storage the original JSON plus that change, with no defaults filled in. A save that finds the file changed leaves the document and undo as they were, and so does a reload that fails. An edit during a save stays unsaved. The library has no import of React or a browser type.

### Slice 3: Preview

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 1, mechanaria-engine/9, mechanaria-engine/10, mechanaria-engine/11
- **Touches:** `libs/mechanaria/studio/preview/**`, `libs/mechanaria/engine/frontend/src/systems/stage/**`, `apps/mechanaria/client/e2e/**`, `apps/mechanaria/studio/**`, `.github/workflows/ci.yml`, `pnpm-lock.yaml`

**Outcome** The real engine runs a game inside a page area, shows a change within a moment, and can be stopped at any step.

The slice covers:

- The [preview](#the-preview) with its new canvas for each build and its queue of one. The caller gives it the page element to fill, the registry, the scene documents, the asset manifest and the address of the assets. Marks and pointing do nothing until Slice 3a. The core's silent stand-in is the audio system until Slice 3b.
- Rounds. `showRound` starts the engine's session with the round's values and shows it at a step. `jumpTo` uses the engine's own jump. `step` is read from the engine's cursor, because a step inside events that an orchestration claims goes on to the end of them. Pause jumps to the step it is at.
- Values: every engine field that has a settled and a shown form, which are the bet, the balance and the win.
- The scenes as plain data, read with the engine's scene reader.
- In the app: the registry of the module and group libraries, the [sample game](#which-game-it-opens-before-the-demo-is-finished), the sample rounds with a made-up session, and a browser test page that uses the preview alone.

**Verify** The browser test shows the sample game at each step of both rounds, forwards and backwards, and at the end the shown values equal the settled ones. Ten changes sent at once cause at most two builds, and the last one is on screen. After 40 changes in a row no graphics context has been lost, and the pictures at one step before and after are the same. No picture is empty at the moment it is shown. A game that cannot be built leaves the old picture and gives the reason, and a first one leaves none and gives the reason. Space reaches the page and not the game. The pull request records the time from a change to its picture, on a PC with a graphics card and in software. If the median with a graphics card is above 150 ms, it says what takes the time.

### Slice 3a: Outlines and pointing

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 3
- **Touches:** `libs/mechanaria/studio/preview/**`, `libs/mechanaria/engine/frontend/src/systems/stage/**`, `apps/mechanaria/client/e2e/**`, `apps/mechanaria/studio/**`

**Outcome** An element of the running game can be outlined and pointed at.

The slice covers:

- The stage's [addition](#the-preview), with its test beside the client's other stage tests.
- Marks, drawn over the canvas as in the study: dashed for a root, solid for a chosen part, thinner for parts, each with its label. They follow an element that moves.
- Pressing and pointing, through the stage's `frontAt`.

**Verify** The outline of a nested, moved and turned element matches its place. An element that is hidden or off stage has none. Marks stay in place after a change and a resize. Pressing over the reels selects the element in front, and pressing again the one behind it. The client's own tests pass unchanged.

### Slice 3b: Preview sound

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 3
- **Touches:** `libs/mechanaria/studio/preview/**`, `libs/mechanaria/engine/frontend/src/systems/audio/**`, `apps/mechanaria/client/e2e/**`, `apps/mechanaria/studio/**`

**Outcome** A round is heard while it plays, and any sound of the game can be played by itself.

The slice covers:

- The audio system's [addition](#the-preview), with its test beside the client's other audio tests.
- One audio context for the page, started by the first press on Play or on a sound. It feeds two volumes, one for the preview and one for the sound bank.
- The sound files with their length and playback.

**Verify** A round plays with sound after ten changes and without a new press. Pausing in the middle of a sound, scrubbing and tuning are silent, and nothing held back is heard at the next Play. A sound of the bank plays while the preview is silent, and stopping it does not touch the preview. A missing file is reported once, however many changes follow. The client's own tests pass unchanged. The pull request repeats Slice 3's times with sound.

### Slice 4: Editor parts

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 1, slotbench-shared-ui/1, slotbench-shared-ui/1a
- **Touches:** `libs/mechanaria/studio/parts/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/4.html). Layout A, the rail's rows, the inspector's rows and the dock's frame in entries Shell, References and Sealed group.

**Outcome** The parts that several studio views share exist with stories, in Mechanaria's colors.

The slice covers:

- Icons, as the study draws them.
- Tree and its rows: expand and collapse, selected, linked, dimmed and picking states, a tag or count at the end, and the arrow keys.
- Section with an optional fold, property row (label, control, unit, changed mark, revert button), key and value row, reference button, face row (a trigger, event or read), check row (icon, bold title, text and buttons, which the shared one-line `StatusRow` is not), note, banner and orchestration button.
- The dock's frame: tabs above a 300px panel that can be hidden (37px) or fill the centre.
- Thin scroll bars, and `useReadable`, the one hook that lets a React view follow a `Readable`. It states the shape it needs itself, because parts do not import editing.
- A Storybook set up like the theme library's. In Mechanaria's tools, parts may have one, and parts, views and the app may import the theme, each with its test.

The block rows join this library with Slice 13. The study's panels have fixed sizes, so no splitter is built yet. It joins when a panel must be resized.

**Verify** Each part in its story has the study's sizes, spacing and colors, compared as computed styles, in every state the study shows. The pull request lists the results. The tree works by keyboard alone and tells a screen reader its level and state. The library passes its own rule that no color is written outside the theme.

### Slice 5: Open and save the game file

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 1
- **Risk:** data, security
- **Touches:** `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

**Outcome** The studio's page can read one game file and write it back safely.

The slice covers:

- The [endpoint](#opening-and-saving) as a plugin for Vite's development server: `GET` gives the document and the file's hash, `PUT` takes a document and the hash it is based on.
- The storage that the page uses to call it.
- The commands `dev` (a fresh copy in an ignored folder, port 5283) and `edit` (the real file, port 5284). Each prints the file it opened. The file is a setting.
- Until Slice 3 has merged, tests use the engine's Pocket Lines sample.
- A command that opens the copy, changes one setting, saves, and prints the difference. The owner uses it for the test below.
- The rule about sharing only `dev`, in the app's `AGENTS.md`.

**Verify** Tests against a running development server refuse, without touching the file: another page's origin or none, a body that is not declared as JSON, one that is not a game, one with another backend group, an old hash, and a request that tries to name a path. The server does not start for a file outside the repository, a link to one, or a file that is not a game. Of two saves sent at once with the same hash, one writes and the other is refused. A server stopped in the middle of a save leaves the old or the new file, never half of one. Writing an unchanged file gives the same bytes, with either kind of line ending. A changed setting changes only its own line. `dev` never changes the original. The server listens on no address but `127.0.0.1`. A built page holds none of the server's code. The owner runs the command and sees one changed line in the copy and no change in Git. This slice may share its pull request with Slice 6, and then the owner tests both once.

### Slice 6: Shell

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 2, Slice 3a, Slice 4, Slice 5, slotbench-shared-ui/2
- **Touches:** `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/6.html). Layout A, entry Shell: the frame, the top bar, the Preview tab and the empty panels.

**Outcome** The studio opens the sample game in the approved frame, with the real game running in the centre.

The slice covers:

- The frame of layout A: a 48px top bar, a 276px rail, the centre, a 320px inspector and the 300px dock. The minimum width is 1180px.
- The top bar: brand, the game's title, the math and scene links and the error count.
- The list of views: for each its place (rail, centre, inspector or dock), its title, an optional count and which targets it opens. A tab whose view does not exist yet is not shown.
- The wiring: storage, editing, preview, selection and marks. A changed document goes to the preview, a pressed element to the selection, and the selection's marks to the preview. The preview starts with the first sample round at step 0.
- The Preview tab with the step chip, the Links switch, which turns outlines on and off, and the note when a change could not be built.
- What the page shows while it opens, and when the file cannot be opened, with each reason and its place.

**Verify** A browser test opens the sample, presses an element, sees it outlined, hides the outlines, and hides and expands the dock. A file with two mistakes shows both reasons. A game with an error in one link opens and shows the count. With a view that is added only for the test, a change appears in the preview. The pull request pairs the screen with the study at 1440px and 1180px. The preview is reachable over the tailnet and opened with `dev`.

### Slice 6a: Undo and save in the shell

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `apps/mechanaria/studio/**`

Mockup: [Studio shell](mockups/mechanaria-studio/6a.html). Layout A, the top bar in entry Shell, with the [added controls](#differences-from-the-approved-study).

**Outcome** A change can be undone and saved from the top bar and the keyboard.

The slice covers:

- Undo, redo, Save and the saved chip, with their shortcuts.
- The bar when the file changed on disk or could not be saved, with the offer to load it again.
- The question before leaving with unsaved changes.

**Verify** With a view that is added only for the test, a browser test makes a change, undoes it with the button and the keys, makes it again, saves, and finds it after a reload. The shortcuts leave a text field that is being edited alone. Changing the file outside, then saving, shows the bar and changes nothing. The pull request pairs the top bar with the study.

### Slice 7: Rail

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/rail/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/7.html). Layout A, the left rail in entries Shell, References and Sealed group.

**Outcome** Both graphs of the game are in the left rail, and selecting in one shows its links in the other (engine Decisions 9 and 17).

The slice covers:

- Modules: the game, its groups with their version, the modules and orchestrations inside each, and the systems. A row has a warning icon when something at or inside it has a problem.
- Scenes: those on stage in the preview's order, front to back, those off stage if there are any, and each scene's elements as a tree.
- Links. For a selected module, its elements are marked with their part names and brought into view. For a selected element, the modules that control it are marked.
- Picking: the bar that says what is being picked, with Cancel and Escape, and the element rows as choices.
- Open on a group's row and the row for the game's orchestrations, each shown only when a view can open it.

**Verify** Tests with the stand-in studio cover each kind of row, both directions of links, picking from the tree, Escape, and moving through both trees by keyboard. A browser test selects Reels in Pocket Lines, and its reel area is marked in the tree and outlined in the preview. The pull request pairs the rail with the study in the three entries.

### Slice 8: Inspector

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/inspector/**`, `libs/mechanaria/studio/editing/src/controls/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/8.html). Layout A, the Inspector tab in entries References and Sealed group: a module, a group and an element.

**Outcome** Settings and references can be tuned with undo.

The slice covers:

- Panels for a module, a group and an element. Each kind of target is one file. A kind with no panel yet shows its name.
- A control for each type of setting: number with unit and limits, money, switch, choice, text, a word of the text table and a model field. The last two are choices from what the game has. Each shows whether it differs and can be reverted. A number applies on Enter, on leaving the field and at each arrow step.
- References with the root first and the parts folded, how each was found, and the buttons to pick another element, go back to finding it by name, or clear a root. Sounds are chosen from the bank.
- What a linked group exposes and what this game overrides, in one list. Inside a linked group, settings are read-only with the study's "read-only, linked" chip.
- Which modules control an element, worked out in `editing/controls`.
- The 28px field height from the shared library's variable.

**Verify** Tests with the stand-in studio cover every type of setting, a refused value with its reason beside the field, revert, one undo for a held arrow key, and a pick answered from outside the inspector. A test adds a module with a made-up descriptor and its panel appears with no new code. A browser test presses an element of Pocket Lines, goes to the module that controls it, picks another element for it, and sees the outline move. The pull request pairs the panels with the study in both entries.

### Slice 8a: Remaining panels, and the walk through tuning

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 3b, Slice 6a, Slice 7, Slice 8, Slice 9
- **Touches:** `libs/mechanaria/studio/views/inspector/**`, `apps/mechanaria/studio/**`

Mockup: [Studio shell](mockups/mechanaria-studio/8a.html). Layout A, the Inspector tab in entries Shell and Sound bank: a system, a scene, the math and the scenes.

**Outcome** Everything in the rail shows what it is, and the owner has tuned a game from end to end.

The slice covers read-only panels for a scene, a system, the math and the scenes. It is small on purpose, because it waits for the owner. The panel for the whole game comes with Slice 10.

**Verify** Tests cover each panel, and the pull request pairs them with the study. The owner tests all of tuning in a local preview:

1. Open the studio. Pocket Lines shows in the approved frame.
2. Select Reel set and set Spin speed to 5. Press Play round: the reels crawl. Undo, play again: they spin as before.
3. Select the win counter inside Win presentation. Pick the balance readout for its root in the preview. The outline moves there. Undo brings it back.
4. Clear that root. Its row in the rail gets a warning, and the panel says "Not set". Undo removes both.
5. Choose the winning round and drag through it. Settled and shown values stand side by side and are equal at the end.
6. Set Spin speed again and save. Reload the page: the change is still there. With `edit` on the owner's machine, `git diff` shows only the changed values.

### Slice 9: Round

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/round/**`, `libs/mechanaria/studio/editing/src/round/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/9.html). Layout A, the Round tab of the dock in entry Scrub a round, and Play round in the top bar.

**Outcome** A recorded round can be played, stepped and scrubbed, with what is true beside what the player has seen (engine Decision 25b).

The slice covers:

- `editing/round`, which turns a recorded round into steps with the core's helpers: amounts in the session's money, and which orchestrations answer or claim each event.
- The choice of round, previous and next, the scrubber, a start mark for step 0, and then one mark for each event with its icon and short name. An event of an unknown kind gets a plain icon and its own name.
- The bands that name the mode of each event, from the round's own `modePath`.
- Steps that hold together. When an orchestration claims events, asking for one of them goes to the end of the claimed ones, and the scrubber moves there too.
- The step's details in words: the event, what it recorded, and which orchestrations answer it. Each opens when a view can show it.
- Settled and shown values, in the session's currency, amber while they differ.
- Play round and Pause in the top bar. Play is off while the game has errors, and says so.

**Verify** Tests cover both sample rounds, each step by button, key and drag, a made-up round with claimed events, and Play with and without errors. Dragging quickly across the round ends at the last position. A browser test plays the winning round to its end, where every shown value equals its settled one. The pull request pairs the dock with the study.

### Slice 10: Problems

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 8
- **Touches:** `libs/mechanaria/studio/views/problems/**`, `libs/mechanaria/studio/views/inspector/**`, `libs/mechanaria/studio/editing/src/problems/**`, `libs/mechanaria/studio/editing/src/sound-uses/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/10.html). Layout A, the Issues tab in entry Mode map, and the whole game's panel in entry Shell.

**Outcome** Everything that is wrong or unfinished in the game is in one list, and each row leads to its place.

The slice covers:

- The Issues tab with its count, red when there are errors. The error count in the top bar opens it.
- One row for each problem of the core's check, errors first, in the study's form: icon, bold title, text and a button that shows the place. Several parts under one unset root are one row. Kinds that the study does not draw use the same row.
- Unused sounds. The core's check does not look for them. `editing/sound-uses` works out who plays each sound: a module's reference, an orchestration or a scene. Slice 14 uses it too.
- The way from a problem's place in the document to a target, in `editing/problems`.
- The inspector's panel for the whole game, which shows when nothing is selected: what the document holds, its links and the Checks section. An empty list says "Nothing to fix."

**Verify** Tests cover each rule of the core's check with its row and its target, a place inside a library group, and a problem whose place no view can show, which has no button. Pocket Lines shows its known warnings and no error. Clearing a root raises the count by one, and undo lowers it. The pull request pairs the tab with the study.

### Slice 11: Mode map

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/mode-map/**`, `libs/mechanaria/studio/editing/src/mode-map/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/11.html). Layout A, the Mode map tab in entry Mode map, without its Create and library buttons.

**Outcome** The owner reads on one page when the game does what (engine Decision 20).

The slice covers:

- The map from the core's `modeMap`: the four states of the lifecycle, each mode with its events and what answers each, and what starts outside the round.
- "Answered with nothing" as its own quiet row, and a missing answer as an error. An event that several orchestrations answer lists them by phase.
- The current state, mode and event marked from the preview's step.
- Each orchestration as a button that opens it when a view can.

**Verify** Tests cover an answered, an ignored, a missing and a claimed event, two modes, and an event with answers in all three phases. Pocket Lines shows one mode with its seven kinds of event. The pull request pairs the map with the study.

### Slice 12: Groups

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/group-face/**`, `libs/mechanaria/studio/editing/src/group-face/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/12.html). Layout A, the Board tab in entry Sealed group, and the same tab for the whole game.

**Outcome** A group can be opened to see what it shows outside and what is inside it (engine Decision 7).

The slice covers:

- A group as the study draws it: triggers and whole modules on the left edge, events on the right, settings it exposes, the modules and orchestrations inside, and lines from each edge to what is behind it.
- The game as the top group: a card for each group and module with its references.
- Read-only everywhere, with the shortened banner. An orchestration that this game replaces is marked.
- The path at the top, back to the game.

**Verify** Tests cover a trigger that the group exposes from a child, one that its own orchestration answers, a child exposed whole, a setting, and a group inside a group. All three Pocket Lines groups open from the rail once Slice 7 has merged. Lines stay attached while the view scrolls. The pull request pairs both forms with the study.

### Slice 13: Orchestration

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 7, Slice 8
- **Touches:** `libs/mechanaria/studio/views/orchestration/**`, `libs/mechanaria/studio/parts/**`, `libs/mechanaria/studio/views/inspector/**`, `libs/mechanaria/studio/editing/src/orchestrations/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/13.html). Layout A, the Orchestration tab in entry Orchestration, Blocks view only, with the selected action in the inspector.

**Outcome** Any orchestration can be read as blocks (engine Decision 3).

The slice covers:

- All ten kinds of block, as editor parts with stories, nested as in the study, in words made from the data: which trigger is called with what, and whether it waits. The study does not draw the block that runs another orchestration. It uses the row of a call and opens what it names.
- What starts it, its phase, the events it claims, the modes it belongs to and the group it is in.
- An orchestration that answers with nothing.
- Read-only panels in the inspector for an orchestration and for a selected block.

It starts after the rail, which is how a group's orchestration is reached, and after the inspector, whose panels it adds to.

**Verify** Tests show every kind of block, every kind of start, values that are fixed and that come from a path, and blocks nested four deep. Every orchestration in Pocket Lines opens from the rail. The pull request pairs the tab with the study.

### Slice 14: Sound bank

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 3b, Slice 10
- **Touches:** `libs/mechanaria/studio/views/sound-bank/**`, `libs/mechanaria/studio/views/inspector/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Mockup: [Studio shell](mockups/mechanaria-studio/14.html). Layout A, the Sound bank tab in entry Sound bank, with the sound's panel in the inspector.

**Outcome** Every sound of the game can be found, heard and traced to what plays it (engine Decision 23).

The slice covers:

- The table: name, kind, length, who uses it (from Slice 10's `editing/sound-uses`), a placeholder chip and a play button that becomes stop. One sound plays at a time.
- A sound without a file, which says so and has no play button.
- The sound's panel in the inspector, with its volume as text and everything that uses it.

**Verify** Tests cover a sound used in all three ways, one that nobody uses, one without a file, one that loops until it is stopped, and playing a second one, which ends the first. A browser test plays a Pocket Lines sound. The pull request pairs the tab with the study.

### Slice 15: The finished Pocket Lines

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 8a, Slice 11, Slice 12, Slice 13, Slice 14, mechanaria-engine/14
- **Touches:** `apps/mechanaria/studio/**`, `libs/mechanaria/games/pocket-lines/**`, `apps/mechanaria/README.md`

**Outcome** The studio opens the same file that the demo game runs, and the first milestone is complete.

The slice covers:

- `dev` and `edit` with the game's own document and math facts. The sample folder is deleted.
- The game file in the form that the studio writes, if it is not already, in a commit of its own that changes only spacing.
- A test that a file saved by the studio still passes the client's and the server's checks.
- A short guide to starting the studio.

**Verify** All browser tests pass on the finished game. A changed setting that is saved with `edit` shows in the demo client after a reload. The owner tests the whole milestone in a local preview:

1. Repeat the six steps of [Slice 8a](#slice-8a-remaining-panels-and-the-walk-through-tuning) on the finished game.
2. Clear a root. The Issues count rises, and the row leads to the module. Undo lowers it.
3. Read the mode map and open an orchestration from it.
4. Open Win presentation and see what it shows outside.
5. Play a sound in the sound bank.

## The path to the full editor

Each later step joins at a place this milestone already has. This is a record and decides nothing.

| Later step | Joins at |
| --- | --- |
| Editing scenes with Scenaria's commands (engine Decision 27) | The scenes, which gain commands of their own. How the studio reaches Scenaria is still open |
| Accounts and shared games | A second storage. How people sign in is still open |
| Adding, removing and grouping modules, with placeholder art, sounds and default orchestrations | New commands. Resolved references are then stored by element id |
| Starting a game from a math package | New commands on an empty document |
| Editing orchestrations, their text form and the per-mode tools of engine Decision 32 | New commands, and further views of the same blocks |
| Detaching a library group, updating a link, or editing a library's own file | New commands, and storage that holds more than one file |
| The backend graph | A way to read what backend libraries publish without importing them |
| A preview in its own frame, or finer updates than building again | Behind the preview interface |
| More rounds, or live ones from the play-money server | A longer or live list of rounds |

## Considered and set aside

- **Assembling games in the first milestone.** Decision 1. It needs placeholder art, and so Scenaria's commands.
- **Waiting for Scenaria's move, the whole shared library or accounts.** None of them is needed to open, run and tune.
- **Basic parts made in the studio and shared later, or this plan creating the shared library.** Decision 2.
- **Only the core, or the core and the problems list.** Decision 3.
- **One library for all views, or everything in the app.** Decision 4.
- **Undo by keeping copies of the whole document.** It is less code. But a command is also what a later history, a shared session or a chat assistant would need, and it says in words what changed.
- **Changing the running game without building it again.** Each module would have to accept new settings at any moment. Building again takes about 45 ms for the stage.
- **The play-money server behind the preview.** The studio would wait for the engine's Slice 13, and a server round cannot be chosen or repeated.

## Risks

- **Building again is slow with modules and sounds.** The trial measured the stage alone. Slices 3 and 3b measure the whole. Only the latest change is built, so input stays smooth even then.
- **The studio's types are fixed before a view uses them.** Slice 2's stand-in is the first user, and the preview is the second. A view slice may correct a type and says so.
- **The views disagree with the study on real data.** Pocket Lines has fewer modules, one scene and one mode. Each view slice compares its screen with the study, and stories and tests use fuller made-up data.
- **Slice 15 waits for the engine's server.** The studio is already usable on the sample game, so only the last check waits.
