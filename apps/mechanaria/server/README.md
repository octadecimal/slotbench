# Mechanaria's server

It plays the game's rounds with play money. To play in a browser, see [the guide](../README.md). It listens on this machine only, and keeps everything in one journal file. Run the commands from the repository root, with Node 24:

```sh
corepack pnpm install
corepack pnpm exec nx run-many --targets=build --projects=emotiona-consumer,shared-scene
node apps/mechanaria/server/src/main.ts --data .preview/mechanaria
node apps/mechanaria/server/src/spin.ts --bet 500
```

The first `node` command starts the server, and the second spins once from another terminal. Stop the server with Ctrl+C.

## Play a game from its folder

After installing dependencies, run from the repository root. Run the last command in a second terminal and open <http://127.0.0.1:5273>.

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

| Option of the server   | Meaning                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--data <folder>`      | Where `journal.ndjson` is. `MECHANARIA_DATA` names it too. The folder belongs to one server. Keep it out of Git, for example in `.preview`                                                         |
| `--game <folder>`      | The game to open. Relative paths start at the working directory. Pocket Lines opens by default                                                                                                     |
| `--rounds <names>`     | Rehearse rounds in the order named, such as `loss,win`. Names are the files in `math/rounds` without `.json`. Local play money only                                                                |
| `--port <number>`      | `MECHANARIA_SERVER_PORT` names it too, for the client as well. 8180 unless given. 0 takes any free one                                                                                             |
| `--host <address>`     | `127.0.0.1` unless given                                                                                                                                                                           |
| `--pause-after <step>` | For trying out a stop. It holds a round after `opened`, `debited`, `picked`, `credited` or `pick-failed` until the server is stopped. Refused on another host than this machine, and in production |

`spin.ts` takes `--url`, `--bet` and `--keep <file>`. The file holds the player's session, so delete it to be a new player.

## Requests

The [wire contract](../../../libs/mechanaria/engine/core/src/wire/messages.ts) has the schemas. Each `POST` takes `application/json` and at most 4096 bytes.

| Path           | Request                                         | Answer                                                             |
| -------------- | ----------------------------------------------- | ------------------------------------------------------------------ |
| `/api/game`    | `GET`                                           | The fingerprint of the game, scene and math identity               |
| `/api/session` | Session start: `{}`, or `{sessionId}` to resume | Session: the id, balance, currency, language, rules and last round |
| `/api/spin`    | Spin request: `{sessionId, requestId, bet}`     | Round answer: `settled`, `refused`, `voided` or `pending`          |

An error is `{error, message}`:

| Status                  | `error`           | When                                                                                         |
| ----------------------- | ----------------- | -------------------------------------------------------------------------------------------- |
| 400, 404, 405, 413, 415 | `bad-request`     | The message, path, method, size or type is wrong, or the request id was used for another bet |
| 404                     | `unknown-session` | Start a new one                                                                              |
| 409                     | `round-open`      | Another round of the session is not closed                                                   |
| 409                     | `different-game`  | The fingerprint in the page's `X-Mechanaria-Game` header differs from the server's           |
| 422                     | `bet-not-allowed` | The bet is not one of the levels                                                             |
| 503                     | `unavailable`     | The server failed or stops. Send the same request again later                                |

Sending a spin again with the same id is always safe. It has the same answer, or `pending` until its round is closed.

## Starting and stopping

- **Before it opens the journal,** the server checks the math package, that it is the one the game pins, the game's backend and its settings, and that every bet level pays whole cents. If anything is wrong, it says what, and makes no folder and no file.
- **Before it listens,** it checks that the journal belongs to the same math, and that rounds and money agree at every record. If they do not, it says where and does not start. Use another `--data` folder for other math.
- **It changes a journal at start in two ways only.** It drops a last line that a stop cut short, which nobody was told of. And it finishes each round that a stop left open, from its last recorded step. It never corrects a record. If the wallet does not answer, it asks again every two seconds, and the sessions of those rounds cannot spin until it does.
- **While the wallet does not answer,** a session start gets `unavailable` after five seconds and is safe to send again. A spin goes on until its round is closed, even when its client has gone.
- **If the journal cannot be written,** every request is answered with `unavailable` until the server is started again.
- **On Ctrl+C** it gives running requests five seconds, and then closes every connection. The next start finishes the rest.

## In a test

```ts
const server = await startServer({ game, math, data: folder, port: 0 });
// server.url
await server.stop();
```

`math` is the package's bytes, or what `readMathPackage` returned with a `pick` of your own to choose the rounds. A test can also give a `wallet` that fails, a `clock` and a `random` source.
