# Playing Pocket Lines

The demo game with play money, on your own machine. Run the commands from the repository root with Node 24. They are the same in PowerShell and in a Linux shell.

Once, and again after an update:

```sh
corepack pnpm install
corepack pnpm exec nx run-many --targets=build --projects=emotiona-consumer,shared-scene
```

Then start the server, and the page in a second terminal:

```sh
node apps/mechanaria/server/src/main.ts --data .preview/mechanaria
corepack pnpm exec nx run mechanaria-client:dev
```

Open <http://127.0.0.1:5273>.

| To              | Press                                               |
| --------------- | --------------------------------------------------- |
| Spin            | The round button on the right, or Space             |
| See the end now | The same again while a round is shown               |
| Change the bet  | The arrows beside it                                |
| Come back       | Reload the page. It shows the end of the last round |
| Start all over  | Open the page in a new tab                          |
| Stop            | Ctrl+C in both terminals                            |

You can stop the server in the middle of a round. The page says that it does not answer, and goes on when it is back.

Every round and every amount is in `.preview/mechanaria/journal.ndjson`, one record on each line. Git ignores that folder. Delete it while the server is stopped to forget everybody.

Two copies of this can run side by side. Give each its own `--data` folder, and set `MECHANARIA_SERVER_PORT` (8180) and `MECHANARIA_CLIENT_PORT` (5273) in both of its terminals.

The [server's guide](server/README.md) has its options and its requests. The game itself is [one document](../../libs/mechanaria/games/pocket-lines/game.json).

## Play a game from its folder

After installing dependencies, run the three commands from the repository root. Start the last command in a second terminal. Replace `My game` with the folder you want to play and open <http://127.0.0.1:5273>.

PowerShell

```powershell
corepack pnpm exec nx run-many --targets=build --projects=emotiona-consumer,shared-scene
node apps/mechanaria/server/src/main.ts --game "$env:USERPROFILE/games/My game" --data .preview/mechanaria-folder
& { $env:MECHANARIA_GAME = "$env:USERPROFILE/games/My game"; corepack pnpm exec nx run mechanaria-client:dev }
```

Linux shell

```sh
corepack pnpm exec nx run-many --targets=build --projects=emotiona-consumer,shared-scene
node apps/mechanaria/server/src/main.ts --game "$HOME/games/My game" --data .preview/mechanaria-folder
MECHANARIA_GAME="$HOME/games/My game" corepack pnpm exec nx run mechanaria-client:dev
```

Use the same game folder in both commands. The journal can be reused for games with the same math. Restart both commands after editing the game files.

For a standalone page build, set `MECHANARIA_GAME` and `MECHANARIA_OUT`, then run `corepack pnpm exec nx run mechanaria-client:build-game`. The output belongs in a new or previously generated directory outside Git. Set `MECHANARIA_OUT` to the absolute output path when running `corepack pnpm --dir apps/mechanaria/client exec vite preview`. Keep the matching game server running.

# Changing Pocket Lines in the studio

The studio shows the game running, lets you change its settings and which element or sound a module uses, and saves them to that same document. It needs no server. After `corepack pnpm install`, run one of these from the repository root:

| To                              | Run                                                                      | It opens                                             |
| ------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| Try things out                  | `corepack pnpm exec nx run mechanaria-studio:dev --output-style=stream`  | A fresh copy of the game, at <http://127.0.0.1:5283> |
| Change the game in this project | `corepack pnpm exec nx run mechanaria-studio:edit --output-style=stream` | The game's own document, at <http://127.0.0.1:5284>  |

- **`dev` never changes the game.** Save writes the copy, in `apps/mechanaria/studio/.copy`, which Git ignores. The next start of `dev` replaces it, so what you saved there is gone. Only `dev` may be shared with another machine.
- **`edit` writes the game.** A saved change is in `libs/mechanaria/games/pocket-lines/game.json`, and `git diff` shows it. The demo above shows it once both of its commands have been started again. Never share `edit`.
- **Saving is up to you.** Change a value and the preview follows at once. Undo and redo are beside Save in the top bar. Nothing is written until you press Save, or Ctrl+S.
- **Stop** it with Ctrl+C.

The [studio's instructions](studio/AGENTS.md) have its ports and settings.

Check a finished game's pictures list with `corepack pnpm exec nx run shared-scene:build` followed by `node apps/mechanaria/client/make-game/check-pictures.ts <folder>`. See [the list's form](client/make-game/README.md) for the fields and rules.
