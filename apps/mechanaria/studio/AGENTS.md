# Mechanaria studio instructions

The [Mechanaria instructions](../../../libs/mechanaria/AGENTS.md) apply here too. The [studio plan](../../../docs/plans/mechanaria-studio.md) holds the design.

Register a view on one line in [views.ts](src/views.ts), at its position in the study. Add one CSS import in [styles.ts](src/styles.ts) and one browser test in `e2e`. The view and its optional tab label receive only the studio object.

## Opening a game

Run these from the repository root. With `--output-style=stream`, Nx shows what they print at once: the address, the file they opened and, for `edit`, the warning not to share it. With `static`, it shows nothing until the command ends, which suits `try-save`: it ends by itself, and its difference then has no prefix on each line.

| Command                                                                      | Opens                                                                            | Port |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---- |
| `corepack pnpm exec nx run mechanaria-studio:dev --output-style=stream`      | A fresh copy in `.copy`, which Git ignores. The next start deletes it            | 5283 |
| `corepack pnpm exec nx run mechanaria-studio:edit --output-style=stream`     | The game's own file. A save shows in `git diff`                                  | 5284 |
| `corepack pnpm exec nx run mechanaria-studio:try-save --output-style=static` | A copy of its own. It saves one changed setting, prints the difference and stops | 5285 |

- **Share only `dev`.** A relay makes each request look as if it came from this machine, so the server cannot tell who sent it. Never share the port of `edit`, and stop `edit` when you are done.
- Share `dev` through a relay that gives the server its own local address as the host and the origin. The server refuses every other name.
- `MECHANARIA_STUDIO_FILE` names another game file, from the repository root. `MECHANARIA_STUDIO_PORT` moves `dev`, `MECHANARIA_STUDIO_EDIT_PORT` moves `edit`, and `MECHANARIA_STUDIO_TRY_PORT` moves `try-save`. Nothing starts when two of the three have the same port. Vite's own `--port` is refused.

## Field shortcuts

Ctrl+Z and Ctrl+Shift+Z, or Cmd on macOS, use the document's history once a field's edit is applied. In an uncontrolled input or textarea, keep its default value at the last applied value so the shell can leave native undo and redo to the field while it holds a draft. A controlled field stops propagation of those keys while it holds a draft. Ctrl+S or Cmd+S applies the focused field through its blur handler, returns focus and the cursor, then saves the document. A rejected value stays in the field with its validation message.

## What a game file may look like

A save never changes a value that nobody edited. The first one may change the layout of other parts, because Prettier accepts a short object on one line and the studio writes it on several. Pocket Lines already has the studio's layout.

So the studio opens a file only if a save of the same game would write the same text, apart from white space. It refuses a number such as `1.0`, `1e+21` or `9007199254740993`, a needless escape in a string, a name like a number that is not in front, a name that appears twice, and bytes that are not UTF-8. When a save would change the text, the message names the line and both forms. When the file is not valid UTF-8 or not JSON, it says only that. Correct the file by hand.

## The server

- `server` is part of Vite's development server and is in no build. The page may not import it.
- All studio server modes refuse Vite's `/__open-in-editor` route.
- It writes one file, which is fixed when it starts. Do not add a request that names a path, a host that it answers to, or a way around the checks in [endpoint.ts](server/endpoint.ts). A test must fail without each check.
- After a change to `server` or `vite.config.mjs`, start `dev` again yourself. Vite's own restart is refused, because it would delete what the copy holds.
- Vite gives out only the folders in `served`, in [settings.ts](server/settings.ts). When the page imports from another folder, add that folder and never the whole repository.
- The page reads and saves through [storage.ts](src/storage.ts).
