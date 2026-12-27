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

- **Status:** merged in #649
- **Merge:** on green
- **Depends on:** mechanaria-engine/7, mechanaria-engine/8
- **Touches:** `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `libs/mechanaria/studio/editing/**`, `apps/mechanaria/studio/**`, `scripts/ci/**`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`

The studio's library kinds, its shared types and its app project exist, and lint and the layout check hold the boundaries between them.

Rules:
- Another library imports `editing` by folder, as in `mechanaria-studio-editing/commands`. A new calculation adds a folder.
- A view takes the core's types from `mechanaria-studio-editing/core`, and never imports another view.
- Editing uses no React and no browser API. In the app, `src` does not import from `server`.
- Types are imported with `import type`, never as `import("...").Name`.
- A new view depends on editing only, and adds parts when it uses them.

### Slice 2: Document, commands and selection

- **Status:** merged in #652
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `libs/mechanaria/studio/editing/**`

A game document can be opened, read, changed, undone and saved by code, with a stand-in studio for the views' tests.

Rules:
- A command that brings an error which was not there before changes nothing. Errors are compared by rule, place and words.
- While a pick waits, only an element counts. An element that cannot be taken leaves the pick waiting.
- Only one save or reload runs at a time.
- A save that fails when nothing is left to save shows "saved".
- Once a save finds that the file changed on disk, the studio says so until a load or an accepted save, whatever fails in between.
- Opening a target that no view can show selects it and leaves what is opened.
- A setting is "changed" when the game writes an override for it, also one that equals the standard, also in the row inside a linked group.
- Choosing the target that the library itself sets removes the override. Picking an element that was only found by its name writes it.
- A setting that a group shows under two names is changed and cleared at the entry that the link writes.

### Slice 3: Preview

- **Status:** merged in #654
- **Merge:** on green
- **Depends on:** Slice 1, mechanaria-engine/9, mechanaria-engine/10, mechanaria-engine/11
- **Touches:** `libs/mechanaria/studio/preview/**`, `libs/mechanaria/engine/frontend/src/systems/stage/**`, `apps/mechanaria/client/e2e/**`, `apps/mechanaria/studio/**`, `.github/workflows/ci.yml`, `pnpm-lock.yaml`

The studio's preview runs a game with the real engine, builds it again behind the picture after each change, and shows any step of a recorded round. Only the latest change is ever shown.

Rules:
- The place given to `createPreview` is positioned and has a size.
- Each call of `show` builds the game. Call it only when the game has changed.
- The page that makes a preview stops it, as in the clean-up of a React effect. It gives views only the `Preview`.
- A round looks the same whatever was shown before it, so another round is a new build.

### Slice 3a: Outlines and pointing

- **Status:** merged in #675
- **Merge:** on green
- **Depends on:** Slice 3
- **Touches:** `libs/mechanaria/studio/preview/**`, `libs/mechanaria/engine/frontend/src/systems/stage/**`, `apps/mechanaria/client/e2e/**`, `apps/mechanaria/studio/**`

The running preview draws labeled outlines around the visible stage elements and can select overlapping elements in front-to-back order. The engine's web stage supplies canvas-local corners using the live transforms.

Rules:
- A mark belongs to the canvas that has appeared. The old canvas keeps its marks and picking when a build fails.
- A repeated primary press within four CSS pixels advances through the hit stack and wraps to the front. Lifting a finger preserves the touch cycle. Artwork, glow and shadow inside a prop count as one pick.
- The optional `createStage` `afterDraw` callback refreshes marks and resting hover after a draw. The preview holds only pointer coordinates. Empty labels produce just the outline.
- `PageStage.corners` returns the corners in CSS pixels from the canvas's top left, starting at the element's local top left.

Known limit: `frontAt` assumes the canvas has no CSS `zoom` or scaling transform. The studio preview uses neither. Browser zoom is supported.

### Slice 3b: Preview sound

- **Status:** merged in #689
- **Merge:** on green
- **Depends on:** Slice 3
- **Touches:** `libs/mechanaria/studio/preview/**`, `libs/mechanaria/engine/frontend/src/systems/audio/**`, `apps/mechanaria/client/e2e/**`, `apps/mechanaria/studio/**`

Studio rounds play sound during playback, and the sound bank can audition each available file. The sample declares table music without a file, so the demo marks it unavailable.

Rules:
- Share one context and decoded files across builds, with separate outputs for preview and audition.
- Pause, scrub, tune and stop cut preview voices immediately. A natural round end cuts music and loops; a one-shot may finish.
- Report each missing or undecodable sound once per preview.
- `SoundFiles.seconds` comes from the asset manifest, so lengths are known before the first build. The bank uses the latest game's volume and loop.
- A hidden page suspends the sound; showing it resumes.

### Slice 4: Editor parts

- **Status:** merged in #688
- **Merge:** on green
- **Depends on:** Slice 1, slotbench-shared-ui/1, slotbench-shared-ui/1a
- **Touches:** `libs/mechanaria/studio/parts/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `pnpm-lock.yaml`

The reusable editor parts and stories live in `mechanaria-studio-parts`. The library has a tree that works by keyboard, and uses Mechanaria's theme through the shared stylesheet and its own.

Rules:

- Import each part by folder, and import `mechanaria-studio-parts/styles.css` after the shared and theme styles.
- The tree owns the moving focus. The caller supplies the selection and the expanded nodes, and finds a row by its `data-node-id`.
- The caller places the dock in the shell and supplies its active tab and mode.
- `useReadable` takes any object with `read` and `subscribe`.
- `Section` is folded by itself, or by the caller with `open` and `onOpenChange`. `PropertyRow` shows a refused value's reason with `error`.
- CI's routing test finds the projects that use the theme or the shared library from their package.json files, so a new project joins by itself.

### Slice 5: Open and save the game file

- **Status:** merged in #651
- **Merge:** on green
- **Depends on:** Slice 1
- **Risk:** data, security
- **Touches:** `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The studio's page can read one game file and write it back through Vite's development server, which refuses every other page, path and document. `dev` opens a fresh copy and `edit` opens the real file.

Rules:
- Share only `dev`. `edit` is never shared.
- The page may not import from `server`.
- Vite gives out only the folders in `served`, in `server/settings.ts`. A slice whose page imports from another folder adds it there.
- An answer to the page holds no path of the machine. An error with words for the page is an `Unavailable`. The terminal has the rest.
- A game file must be valid UTF-8, and a save of the same game must write the same text, apart from white space. The studio does not open, give out or save any other. Whatever it saved, it can open again.
- `dev`, `edit` and `try-save` never have the same port, and only their settings move them. Vite's own `--port` is refused.
- The order of names counts as a change, for the backend group and for the whole document.
- The storage rejects when the server gives no answer, and that save may still have been written.

### Slice 6: Shell

- **Status:** merged in #698
- **Merge:** on green
- **Depends on:** Slice 2, Slice 3a, Slice 4, Slice 5, slotbench-shared-ui/2
- **Touches:** `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The studio opens Pocket Lines in the approved frame, with the real preview in the centre. It shows why a file cannot be opened, with the place of each mistake, and counts the errors of a game that opens.

Rules:
- A view is one line at its place in `apps/mechanaria/studio/src/views.ts`, in the study's order: `id`, `place` (rail, centre, inspector or dock), `title`, `Component`, and optionally `Label` and `opens(target, studio)`. `Component` and `Label` get only the studio. Its CSS is one import in `styles.ts`, and it gets one browser test in `e2e`.
- `Label` replaces the title in the tab. It subscribes to what it needs, such as a count that turns red.
- Opening a target brings the first matching view of every place to the front. It shows a hidden dock, and a maximized dock gives way to a view in the centre.
- The two rail views share the rail's height and scroll by themselves. The other places show one view at a time behind tabs, and hidden views stay mounted.
- The page owns the preview and builds only when the game itself changed. Links hides the outlines of the selection, never the one under the pointer while an element is picked.
- `e2e/pages/shell.html` shows made-up views in every place.
- The studio's server refuses Vite's `/__open-in-editor` in every mode.
- Browser tests run with `vite --mode e2e`, beside an open preview.

### Slice 6a: Undo and save in the shell

- **Status:** merged in #705
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `apps/mechanaria/studio/**`

The studio's top bar undoes, redoes and saves the game, says whether it is saved, and explains a file that changed on disk or could not be saved. The page warns before it is left with unsaved changes.

Rules:
- Ctrl+S or Cmd+S first applies the focused field by leaving it, puts focus and cursor back, and then saves. A refused value stays in its field.
- Undo keys belong to a field while it holds a draft: a controlled field stops them, an uncontrolled one keeps its last applied value as its default value. `apps/mechanaria/studio/AGENTS.md` says how.
- Loading the file again discards the changes made before. If the document changes while it loads and differs from the saved text, the loaded file is dropped and the page says so. `DocumentState.reloading` is true meanwhile.
- "Changed on disk" stays known until the file is loaded or saved.
- `storage.test.ts` runs alone after the other browser tests, with a fresh file for each test. Server tests take free ports.

### Slice 7: Rail

- **Status:** merged in #700
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/rail/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The studio rail shows the frontend graph and the live stage order. Selecting a module or element reveals its links, and element picking works from the scene tree. Problem markers distinguish warnings from errors.

Rules:
- Reveal expands the relevant ancestors on selection changes and scrolls within the rail without moving focus. A selected module brings all its elements into view.
- Stage depth changes preserve row identity and user folds. Step 0 is before the first recorded event.
- Folded groups show problems below them. The lasting draws-in-code notice (rule 54) stays in the inspector and Issues.
- Group Open and the game Orchestrations row follow `selection.canOpen`.
- Cancelling a pick with Escape anywhere on the page belongs to the rail.

### Slice 8: Inspector

- **Status:** merged in #702
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/inspector/**`, `libs/mechanaria/studio/editing/src/controls/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The inspector shows modules, groups and elements from the game document. Settings and references are tuned through commands that can be undone, and scene elements link back to the modules that control them.

Rules:
- A panel is one file for each kind of target in `views/inspector`, and one case in `SelectedPanel`. `opensInspector` says which kinds it shows.
- Whether a setting can be edited comes from its address, and whether it was changed from the explicit override.
- Typing is a draft until Enter or leaving the field. Arrow keys and the step buttons apply at once, and a held one is one undo. A refused edit stays in the field with its reason, unless the document changed from outside.
- A money setting shows its amount in the currency of the first recorded round.
- A pick belongs to the reference it started from. Escape in the inspector ends it there, anywhere else the rail ends it.
- `editing/controls` has what controls an element, an element's path and the group that seals a module. `editing/reading` exports `writtenAt`.

### Slice 8a: Remaining panels, and the walk through tuning

- **Status:** merged in #716
- **Merge:** on green
- **Depends on:** Slice 3b, Slice 6a, Slice 7, Slice 8, Slice 9
- **Touches:** `libs/mechanaria/studio/views/inspector/**`, `apps/mechanaria/studio/**`

Everything in the rail and the top bar's links now shows what it is in the inspector: scenes, systems, the math and the linked scenes, all read-only. The six tuning steps run as one browser test.

Rules:
- A browser test that changes the game starts a studio of its own, so it shares no file with the other tests.
- A test that compares how long a round takes moves the page's clock itself.

### Slice 9: Round

- **Status:** merged in #701
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/round/**`, `libs/mechanaria/studio/editing/src/round/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The Round tab shows a recorded round as a timeline of steps, plays and scrubs it, and says for each step what happened, which orchestration answered it and which values the player has not seen yet.

Rules:
- Step 0 is before the first event, and step n is after the first n events. The event at a step is the last one shown there, also when an earlier event claimed it.
- `editing/round` has the steps, `eventWords` for the name of an event, and the model's values. `mechanaria-studio-parts/event-icon` has the icons.
- The preview's own step decides. A drag of the scrubber asks once a frame for the newest step, and is dropped when a round has started to play since.
- Keys that lead beyond an end do nothing, because a jump to the same step would stop a playing round.
- Orchestrations are buttons only where a view can open them.

### Slice 10: Problems

- **Status:** merged in #714
- **Merge:** on green
- **Depends on:** Slice 8
- **Touches:** `libs/mechanaria/studio/views/problems/**`, `libs/mechanaria/studio/views/inspector/**`, `libs/mechanaria/studio/editing/src/problems/**`, `libs/mechanaria/studio/editing/src/sound-uses/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

Everything that is wrong or unfinished in a game is in one list beside the inspector, and each row leads to its place. With nothing selected, the inspector shows the game, its links and its checks.

Rules:
- A problem's places come from `issuesOf` in `editing/problems`, the nearest first. A view opens the first that `canOpen` accepts, so a new view gets its buttons with no change to the list.
- What the rail marks and what the list leads to come from one walk, `problemRows`.
- `soundUses` in `editing/sound-uses` is the only answer to who plays a sound. A sound that comes from a path counts as used when its text is anywhere in that field or list.
- `oncePerReading` in `editing/sound-uses` keeps a result for each reading and game.
- Selecting the same target again tells the listeners, and opening the problems keeps the selection.

### Slice 11: Mode map

- **Status:** merged in #704
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/mode-map/**`, `libs/mechanaria/studio/editing/src/mode-map/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The mode map shows what answers each event of a round in each mode, what is missing, what starts outside the round, and where the preview is.

Rules:
- `editing/mode-map` is the only reader of the core's `modeMap` for views.
- The current event is the one at the preview's step while the round is presented. There is none before a round starts or after it ends.
- Event names and mode names come from `editing/round` (`eventWords`, `modeName`), so they match the Round view.
- The current lifecycle state has `aria-current="true"`. `aria-current="step"` belongs to the round's current mark.

### Slice 12: Groups

- **Status:** merged in #707
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/studio/views/group-face/**`, `libs/mechanaria/studio/editing/src/group-face/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The board shows the whole game as cards with their references, and one group with what goes in on the left, what is inside, and what comes out on the right. Lines join each edge to what is behind it.

Rules:
- `editing/group-face` works out both forms. The view draws only what it gets.
- An orchestration's card lists the calls it makes itself. The core's `blocksOf` also follows other orchestrations and is not used here.
- A box that a line touches carries `data-port`. Cards, ports and the frame are watched for their size.
- Focus goes to the board's heading only after a press on the board that brings up another group. A group that leaves the game is forgotten.

### Slice 13: Orchestration

- **Status:** merged in #713
- **Merge:** on green
- **Depends on:** Slice 7, Slice 8
- **Touches:** `libs/mechanaria/studio/views/orchestration/**`, `libs/mechanaria/studio/parts/**`, `libs/mechanaria/studio/views/inspector/**`, `libs/mechanaria/studio/editing/src/orchestrations/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The studio's dock shows any orchestration as blocks, and the inspector describes the orchestration or the selected action. Everything is read-only.

Rules:

- `readOrchestrations` in `editing/orchestrations` is worked out once for each reading of a game and each session. A block is named by its place in the document.
- A branch of several steps is a `sequence` in the data and a list on screen. Its place still finds its orchestration.
- A problem inside an orchestration leads to the deepest block that holds it, and else to the orchestration.
- The color of a start follows what starts the orchestration, not the group that holds it.

### Slice 14: Sound bank

- **Status:** merged in #719
- **Merge:** on green
- **Depends on:** Slice 3b, Slice 10
- **Touches:** `libs/mechanaria/studio/views/sound-bank/**`, `libs/mechanaria/studio/views/inspector/**`, `apps/mechanaria/studio/**`, `pnpm-lock.yaml`

The studio now lists every sound of the game, plays it, and shows what uses it.

Rules:

- `editing/sound-words` writes a sound's length and kind and the name of a use, for every view that shows them.
- A sound has a play button only when `SoundFiles.seconds` knows its file.
- The bank and the panel open for a `sound` target, so a button to a sound elsewhere needs only `canOpen`.
- The inspector keeps the focus when a control goes away, so a panel needs no focus code of its own.

### Slice 15: The finished Pocket Lines

- **Status:** merged in #728
- **Merge:** on green
- **Depends on:** Slice 8a, Slice 11, Slice 12, Slice 13, Slice 14, mechanaria-engine/14
- **Touches:** `apps/mechanaria/studio/**`, `libs/mechanaria/games/pocket-lines/**`, `apps/mechanaria/README.md`

The studio now opens the same Pocket Lines document that the demo runs, and the sample is gone. A guide explains `dev`, `edit` and where a saved change goes.

Rules:

- The studio's tests may read and copy `game.json`, and never write it. A test that needs `edit` points `MECHANARIA_STUDIO_FILE` at a temporary copy.
- A test that only made-up data can satisfy uses the stand-in studio, not the game.

### Slice 16: Why a sound does not play

- **Status:** proposed
- **Depends on:** Slice 14
- **Touches:** `libs/mechanaria/studio/editing/src/sounds/**`, `libs/mechanaria/studio/preview/**`, `libs/mechanaria/studio/views/sound-bank/**`, `libs/mechanaria/studio/views/inspector/**`, `apps/mechanaria/studio/**`

**Outcome** When a sound's file cannot be loaded or decoded, the sound bank and the sound's panel say so.

Today, pressing Play on such a sound does nothing that can be seen. [#719](https://github.com/octadecimal/slotbench/pull/719) names this as a known gap: "when a sound's file cannot be loaded or decoded, the preview reports nothing, so the button stays "Play" and the row gives no reason." The preview only logs it, once, as Slice 3b decided. A sound with no file at all already has its reason.

The slice covers:

- `SoundFiles` tells its readers which sounds could not be loaded or decoded.
- The row in the bank and the sound's panel show the reason in the place and style of the one for a sound with no file. Play stays, so that the owner can try again after replacing the file.

**Verify** A browser test answers one sound's file with an error and another with bytes that are no sound. Both show the reason after Play, in the bank and in the panel. After the file is good again, Play plays it and the reason is gone. The other sounds still play.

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
