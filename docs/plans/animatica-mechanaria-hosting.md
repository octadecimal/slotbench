# Animatica and Mechanaria online

**Status:** active
**Area:** Shared
**Affects:** Animatica, Mechanaria

**Now: only the login pages.** Both apps go on the server and deploy as Scenaria does. Each shows [its login page](#decisions), which signs nobody in. That is [Slice 2](#slice-2-both-login-pages-online). Everything behind a login stays on hold: Slices 1, 3, 4 and 5 wait until the owner ends that hold. The owner's words, on Dec 26, 2026: "Shared sign-in isn't a priority right now. I want want non-functional login pages for now. Eventually, shared logins for all 4 products is definitely on the list, though!", then "yes, put the two login pages online asap", then "Animatica and Mechanaria will be hosted on the same OVHcloud VPS that Emotiona and Scenaria are. The setup, deploys, etc, should all be more or less identical."

Proposed on Dec 26, 2026 at the owner's request. The owner approved the design and [the mockups](mockups/animatica-mechanaria-hosting/NOTES.md) on the same day, before the hold, and both stay approved. The five slices are code only. The plan authorizes no step on the server, in Cloudflare, in Tailscale or in GitHub's settings. Each of those is a [gate](#gates-the-owners-steps) that the owner approves on its own.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Slices](#slices) · [Gates](#gates-the-owners-steps) · [Runbook](#runbook) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** The owner opens `mechanaria.app` and `animatica.app` on a computer or a phone and signs in. Mechanaria offers its studio to try and Pocket Lines to play. Animatica shows a plain page until its editor exists. A merge puts a new version online by itself, and Emotiona and Scenaria never notice.

## Why

- **Mechanaria's studio needs no server to run the game.** It plays recorded rounds in the browser, and opens and saves its file through one small [storage interface](../../libs/mechanaria/studio/editing/src/storage). An online studio needs another storage and little else.
- **Pocket Lines needs its server,** which keeps rounds in one journal file and has no accounts.
- **Animatica has no app yet.** Its [editor plan](animatica-studio.md) is on hold.
- **Scenaria's way of deploying fits both.** CI packs a ZIP. A receiver on the server checks it, switches one link, checks health and goes back by itself. Its scripts name Scenaria and its database throughout, so this plan makes a shorter copy.

## Decisions

1. Animatica and Mechanaria get deployed, on the same server as Emotiona (user, Dec 26, 2026).
2. The addresses are `animatica.app` and `mechanaria.app`, both in the owner's Cloudflare account. The spelling `machinaria.app` belongs to someone else. Never configure or test it (user and a check, Dec 26, 2026).
3. The sign-in screens are separate work with their own plan and pull requests: "page alone for now, no working sign-in yet" (user, Dec 26, 2026). Working sign-in belongs to this plan.
4. Animatica's editor stays on hold (user, Dec 26, 2026). Nothing here ends or needs the end of that hold.
5. One Slotbench account will serve all products, in a later plan ([monorepo Decision 9](slotbench-monorepo.md#decisions)).

Decisions 6 to 10 were recommendations. The owner accepted them all with "as recommended, merge" (user, Dec 26, 2026).

6. Everything is behind the sign-in, Pocket Lines too. A public Pocket Lines would need limits on strangers' rounds first, and can come later.
7. For now, people sign in with the new screens and a short list of people on the server. There is no sign-up.
8. Changes made in the online studio stay in the browser, with a button to download the game's file. Saving on the server would need a database, backups and a later move to the Slotbench account.
9. Animatica goes online with a plain page behind its sign-in. Mechanaria does not wait for it.
10. Play money starts again with each release.

Decisions 11 to 13 came with [the approved mockups](mockups/animatica-mechanaria-hosting/NOTES.md): "approved as recommended" (user, Dec 26, 2026).

11. Download still gives the file when the browser cannot save, and says that nothing was saved.
12. The mark and the name at the top left of the online studio lead back to the start page.
13. For now, a downloaded file cannot be opened again in the online studio.
14. The login pages go online now. Slices 1, 3, 4 and 5 are on hold, not cancelled (user, Dec 26, 2026, quoted at the top). When the hold ends, first check Decision 7 against the owner's wish for one login for all four products. That login may replace the short list of people, and with it part of Slice 1.

## The login pages online

This is what Slice 2 builds. It is a narrower version of the approved [design](#design). Where the two differ, this part counts for Slice 2.

- **The pages** come from `apps/login-pages`, which has its own pull request. Its build writes `dist/animatica/` and `dist/mechanaria/`. Each has `index.html` and a favicon, and all other files below `assets/` with a hash in the name.
- **The server,** `libs/shared/hosted-app/src`, is one TypeScript file without packages. Node runs it directly. It reads the folder once at start and serves only those files, with GET and HEAD. `/healthz` answers `{"sha":"<commit>"}`. Any other path gets 404 and any other method 405. There is no account, session, cookie, database or writing, and nothing is prepared for them.
- **The policy** is `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; form-action 'none'; connect-src 'none'; base-uri 'none'; frame-ancestors 'none'`. Other headers: `nosniff`, `no-referrer`, a closed `Permissions-Policy`, `X-Robots-Tag: noindex, nofollow`, and `Strict-Transport-Security` for a year without subdomains or preload. Files below `assets/` may be kept for a year, everything else gets `no-store`.
- **On the server** it follows [the table](#on-the-server), without accounts and signing keys. The installer starts nothing. The units wait quietly for a release.
- **CI** has one job, `hosted_release`, that tests the scripts, packs both apps and runs the pages' browser tests. One job, `deploy_hosted`, sends each app after `check` passes on `main`. Each app has its own queue. One switch, the repository variable `SLOTBENCH_APPS_DEPLOY_ENABLED`, turns both on.
- **What deploys them:** a change in `apps/login-pages/` or `libs/shared/hosted-app/src/` that is not a document. Both apps go out together, because they share both folders.

**The same as Scenaria:** the ZIP with its commit and origin, one receiver behind one SSH command, order and digest checks, one link to switch, a health check, going back by itself, a port that systemd owns, a closed-off service, and a tunnel of its own.

**Different, and why:**

| Difference | Reason |
| --- | --- |
| One deploy user, receiver and tunnel for two apps | Half as many server steps. The receiver knows only the two names |
| No database, migration check or native packages | There is nothing to store |
| The installer also installs Node, the units and the tunnel's configuration | Scenaria's are separate steps by hand |
| The deploy job joins the tailnet with `tag:ci`, as Emotiona's does | That tag reaches only the server's SSH port, so the network policy needs no change |

## Design

The owner approved this design by merging the plan. Except for what [the login pages](#the-login-pages-online) use, it waits with the hold.

### What a visitor sees

| Address | Before signing in | After signing in | On a phone |
| --- | --- | --- | --- |
| `mechanaria.app` | The sign-in screen | "Open the studio", "Play Pocket Lines" and Sign out | The same. It says that the studio is made for a computer |
| `mechanaria.app/studio/` | Sent to the sign-in | The studio with a copy of Pocket Lines | It opens and scrolls sideways, as [designed](mechanaria-studio.md) |
| `mechanaria.app/play/` | Sent to the sign-in | Pocket Lines with play money | It plays, best held sideways |
| `animatica.app` | The sign-in screen | The name, one sentence that the editor is not here yet, and Sign out | The same |

- **The first page is one public page.** It asks the server who is signed in, and shows the sign-in or what follows it. It holds nothing private. `/studio/` and `/play/` need a session, page and files alike.
- `/studio` and `/play` lead to the address with the slash. Without it, the page would look for its pictures in the wrong folder.
- `www.` leads to the bare name and keeps the path.
- `/healthz` answers everyone with `{"sha":"<commit>"}`, as Scenaria's does. The receiver and CI both check for that commit.

### Accounts and sessions

- **The list** is one file for each app, `accounts`, with one line for each person:

  ```text
  <username>:scrypt:32768:8:3:<salt>:<hash>
  ```

  A username is 1 to 32 characters from `a-z`, `0-9` and `-`. The salt has 16 bytes and the hash 32, both in base64url without padding. A line that does not fit stops the start.
- **Two systemd credentials** hand the service private copies at start: `accounts`, and `session-key` with 32 random bytes. The service reads them from `$CREDENTIALS_DIRECTORY`. The files are in `/etc/slotbench-apps/<app>/` under the same names, and only root reads them.
- **The hash** is scrypt from Node: N 32768, r 8, p 3, and `maxmem` 64 MiB. Node refuses these numbers with its usual limit of 32 MiB. One check takes about 0.2 s and 32 MB. One runs at a time, four wait, and the next gets 429.
- **The cookie** is `__Host-animatica` or `__Host-mechanaria`, with `Secure`, `HttpOnly`, `SameSite=Strict` and `Path=/`. It holds the username and the end, 7 days later, with an HMAC signature. The password hash goes into the signature and never into the cookie. So setting a password again, or removing a person, ends all sessions of that person.
- **A write** needs `Content-Type: application/json` and an `Origin` that is exactly the app's own. Without an `Origin` it is refused.
- **Limits:** 6 attempts a minute for a name, 30 for a visitor's address, where an IPv6 address counts by its /64. The tables hold a fixed number of entries, so guessing cannot fill the memory.
- **Caching:** files with a hash in their name get `private, max-age=31536000, immutable` behind the sign-in, and `public` only in the public folder. Everything else gets `no-store`. Cloudflare then never keeps a private file.
- **Logs** never hold a password, a cookie or a visitor's address.

**Moving to one Slotbench account later loses no work.** The shared server has one function that answers "who is this?", and the later plan replaces it. Keep this rule until then: **no app stores anything on the server under one of these accounts.**

### Where the sign-in screens plug in

The [sign-in page work](#decisions) builds a page for each product and nothing behind it. It has confirmed the three things that this plan needs:

1. One component for each product that can be imported. It takes `signIn(username, password)`, which answers `signed-in`, `wrong`, `too-many` or `no-answer`.
2. Animatica's page is in `apps/animatica/hosted`, outside the held editor. Mechanaria's fits [its table of libraries](../../libs/mechanaria/tools/src/libraries.ts), in the studio app or as one of its views.
3. Both stay out of `libs/shared/ui`, where a change counts as a new Emotiona version.

### The studio online

- **No address writes.** Save keeps the document in the browser's storage, with one entry for each game. The version check that the local studio has keeps two tabs from overwriting each other unseen. The limit is 1 MB. Pocket Lines has about 5 kB.
- **Download** saves first and then gives the saved file. When the browser cannot save, it gives the game as it is on the page and says that nothing was saved.
- **Start again** asks first. It then deletes the browser's copy, so that a later release brings its own newer original.
- **The copy belongs to the browser, not to the account.** The next person who signs in on the same browser sees it, and signing out keeps it.
- **A browser that allows no storage** says so when the studio opens, not only at the first save.
- **A new version may refuse an old copy.** The page that says so offers Download and Start again too, and never deletes the copy itself.
- **To make a change real,** the owner replaces `game.json` in a checkout and runs `corepack pnpm exec prettier --write game.json` in its folder. The difference then shows only the change.
- `dev`, `edit` and `try-save` do not change. `edit` is still never shared.

### Playing online

- The game's server runs inside Mechanaria's process, behind the session check, without a port of its own.
- **Every start begins a new, empty journal,** in a folder that systemd makes at start and removes at stop. Nothing replaces it while the game runs, because that would break its books. It cannot belong to other math, and no old file can stop a release.
- The price: a release or restart forgets play money and a round under way. The game then gets a new session by itself, which the client already does.
- At its memory limit the process is restarted by systemd, with a fresh journal. If the journal cannot be written, a restart by hand does the same. The local game keeps its journal as today.

### Code

| Folder | Holds |
| --- | --- |
| `libs/shared/hosted-app/src` | The small server: accounts, sessions, files, headers, health. Tag `product:shared` |
| `libs/shared/hosted-app/release` | Packing, sending, and the deploy action that both apps use |
| `libs/shared/hosted-app/server` | What goes on the server: the installer, the receiver, the account command and the units |
| `apps/mechanaria/server` | One more start file, which joins the shared server and the game's server |
| `apps/mechanaria/studio` | One more page, built on its own, with the sign-in and the start page |
| `apps/animatica/hosted` | Animatica's sign-in page, start file and plain page. It stays apart from the held editor's files |

Mechanaria needs no new kind of library. Its server app may not import its studio or client, so the packing target names their builds in `dependsOn`. An `implicitDependencies` entry would make a circle, because the client already names the server there. Packing uses the Vite that the workspace has, so no new package comes in.

### On the server

| What | Animatica | Mechanaria |
| --- | --- | --- |
| Service | `animatica.service` | `mechanaria.service` |
| Address on the server itself | `127.0.0.1:3200` | `127.0.0.1:3201` |
| Releases, the live one and the one before | `/opt/slotbench-apps/animatica` | `/opt/slotbench-apps/mechanaria` |
| Accounts and signing key, root only | `/etc/slotbench-apps/animatica` | `/etc/slotbench-apps/mechanaria` |
| Limits | 256 MB, no swap, one core, low priority | The same |

- **Users:** systemd gives each service a user of its own while it runs. The only new account is `slotbench-apps-deploy`. Its one command starts the receiver, and its `sudo` rule allows no arguments. The first line of the request names the app, and the receiver knows only these two.
- **Closed off as Scenaria's service is:** systemd owns the port, the process has no network and cannot connect out, and the disk is read-only. Mechanaria's journal holds a Unix socket as its lock, so its unit must allow that kind.
- **The tunnel** is a new one, `slotbench-apps`, in its own service with 128 MB of its own, no swap, and its state on port 3202. A change to the existing tunnel would restart Emotiona's.
- **No swap** is `MemorySwapMax=0` in all three units. At 256 MB Mechanaria then restarts cleanly, and none of them takes swap that Emotiona counts on.
- **Node** is in `/opt/slotbench-apps/node`. The installer copies it from `/opt/scenaria-dev/node`, or in CI from a folder that it is given. It stops when the version is not the one in `.nvmrc`.
- **Logs:** `journalctl -u mechanaria` and `journalctl -u animatica`.
- **No backups.** Nothing on the server is anybody's work. A backup becomes necessary on the day that changes.
- **Going back:** a release that does not answer with its commit within 25 seconds is replaced by the one before. A bad release that does answer is reverted on `main`. Until then the app can be [taken offline](#take-an-app-offline-or-remove-everything).

**A look at the server passed on Dec 26, 2026.** It must show at least 1 GB of memory and 4 GB of disk free, the names, folders and ports above unused, the right Node, and every other app healthy. Gate 1 checks this again.

### CI

This is for the apps behind the login. The present jobs are in [the login pages online](#the-login-pages-online).

- **`hosted_release`** tests the receiver, the installer and the account command on a disposable Linux machine, when `libs/shared/hosted-app` changes. It never deploys.
- **`mechanaria_release` and `animatica_release`** pack the app, start the packed app, and run its browser tests against it, in pull requests too. `other_projects` cannot do this, because it has no browser.
- **`deploy_mechanaria` and `deploy_animatica`** send the release after `check` passes on `main`. Each has its own queue, `mechanaria` or `animatica`.
- **A list of paths decides** what packs and deploys an app, as for Scenaria. Documents and CI edits deploy nothing. A push with an unknown range deploys, to be safe.

| App | A change here on `main` deploys it |
| --- | --- |
| Mechanaria | `apps/mechanaria/`, `libs/mechanaria/`, `libs/shared/scene/`, and `src/` and `package.json` in `libs/shared/hosted-app`, `libs/shared/ui` and `libs/shared/emotiona-consumer` |
| Animatica | `apps/animatica/hosted/`, and `src/` and `package.json` in `libs/shared/hosted-app` |

- **A test compares each list with Nx's graph,** so that a new dependency cannot be forgotten.
- **Emotiona and Scenaria:** no file in these slices is in Scenaria's list or in [Emotiona's version rule](../../apps/emotiona/release-rule.json). A later change to `libs/shared/scene` will deploy Mechanaria beside Scenaria, and one to `libs/shared/ui/src` will do so beside Emotiona. The run summary names every product that a merge deploys.
- **Each app has a switch,** the repository variable `MECHANARIA_DEPLOY_ENABLED` or `ANIMATICA_DEPLOY_ENABLED`. Without it nothing is sent. With it, approving a merge also approves the deployment.

## Slices

| Slice | Waits for | Code lines, without tests |
| --- | --- | --- |
| 1. Accounts and sessions | 2 | 350 |
| 2. Both login pages online | The merged login pages, for its merge only | 600, more than half of it adapted from Scenaria |
| 3. The studio saves in the browser | Nothing | 250 |
| 4. Mechanaria online | 1, 3 | 400 |
| 5. Animatica online | 1 | 150 |

Slice 2 goes first and alone. When the hold ends, Slices 1 and 3 can start at once. Slices 4 and 5 can go in either order. Slices 3, 4 and 5 each follow an [approved mockup](mockups/animatica-mechanaria-hosting/NOTES.md).

**Overlaps, none of them a dependency.** The held Animatica draft and [Scenaria's shared interface](scenaria-shared-ui.md) Slice 1 also edit `route-table.mjs`. [Mechanaria studio](mechanaria-studio.md) Slice 16 changes other parts of the studio. When Mechanaria starts to use `libs/shared/motion`, from [Animatica foundation](animatica-foundation.md) Slice 12, the graph test asks for it in the list.

### Slice 1: Accounts and sessions

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 2
- **Gates:** the owner ends the hold of Dec 26, 2026
- **Risk:** security
- **Touches:** `libs/shared/hosted-app/**`, `.github/workflows/ci.yml`, `scripts/ci/**`

**Outcome** A small server lets a person sign in and out, and gives private files only to people who are signed in.

The slice covers:

- [Accounts and sessions](#accounts-and-sessions) as above. `GET /session` answers `{"username":"<name>"}` or `{"username":null}`. `POST` signs in with 200, 401 or 429, and `DELETE` signs out.
- A public and a private folder. File names are read once at start, so a request can never name another file.
- The `account <app> <username>` command, an empty list and a session key for each app on the server. The command asks for a password twice, wants at least 15 characters, writes the line above, and restarts that app if it runs.
- The security headers that Scenaria has: scripts only from the app itself, and pictures also from `data:` and `blob:`, because Vite puts small pictures into the code.
- The visitor's address from Cloudflare's header, trusted only from this machine.
- A local start with the account `test` and the password `test`. It listens only on this machine, uses a plain cookie without `Secure`, and refuses to run in production.

**Verify** Tests cover each status, an unknown name that takes as long, the hash with its real numbers, a full queue, full tables, a changed and an old cookie, a changed password, a removed person, a missing and a wrong `Origin`, a path outside the folder, every private file without a session, and the cache header of every kind of file. An independent security review passes. The owner signs in and out of a stand-in page on a computer and a phone.

### Slice 2: Both login pages online

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Risk:** security
- **Touches:** `libs/shared/hosted-app/**`, `.github/workflows/ci.yml`, `scripts/ci/**`, `AGENTS.md`, `deploy/vps/README.md`, `deploy/ci/README.md`, `pnpm-lock.yaml`

**Outcome** A merge can put both login pages on the server, as [described above](#the-login-pages-online). Until the owner approves the [steps](#gates-the-owners-steps) and deployment is switched on, nothing is sent.

The work can start before the login pages in `apps/login-pages` are merged. Its own merge waits for them.

The slice covers:

- The server for plain files, with a local start for previews.
- Packing one app: the server file, the pages, the commit and the origin.
- The receiver, from Scenaria's: lock, limits, digest, origin, order, switch, health and return. The first line of a request also names the app.
- `install.sh <public key> [<Node folder>]`, which runs once. It copies Node, checks its version, installs the deploy user, the receiver, the units and the tunnel's configuration, refuses names that exist, and starts nothing.
- Sending a release, skipping an older commit, the two CI jobs, the list of paths and their tests.
- Unix line ends for scripts and units, also from a Windows checkout, set in this folder.
- The guide with the exact commands of the runbook, and rows for these apps in the [shared server's table](../../deploy/vps/README.md#shared-server).

**Verify** In `hosted_release`, on a disposable machine: refuse a wrong Node, install, send a release under the real units, send a broken one and see the old one answer, send an older one and see it refused, activate one app while the other keeps its process, then remove everything with the guide's own lines and compare with before. Every refusal has a test. Browser tests of both pages pass with the real headers. Routing tests show that documents, CI edits, Scenaria, Emotiona and the engine deploy neither app. `corepack pnpm check` still works on Windows. Two independent security reviews pass. "All threads may merge on green." (user, Dec 25, 2026) covers the merge. It does not cover the steps below.

### Slice 3: The studio saves in the browser

- **Status:** proposed
- **Merge:** after testing
- **Gates:** the owner ends the hold of Dec 26, 2026
- **Touches:** `apps/mechanaria/studio/**`, `libs/mechanaria/studio/editing/**`, `libs/mechanaria/engine/frontend/**`, `apps/mechanaria/README.md`

Mockup: [3.html](mockups/animatica-mechanaria-hosting/3.html), with its [notes](mockups/animatica-mechanaria-hosting/NOTES.md). The top bar with Download and Start again, their messages, and the page for a copy that cannot open.

**Outcome** The built studio runs from plain files and keeps changes in the browser. The commands for local work do not change.

The slice covers:

- [The studio online](#the-studio-online) as above: a second storage behind the same interface, which only the build uses.
- Messages that say "this browser" where the local studio says "file". Editing puts "The file changed on disk" before some messages today. The storage gives that text instead.
- Pictures and sounds from the page's own folder. Today `open.ts` asks for them at the top of the address.
- What the mockup needs from the page and the editing library, listed under "What a builder must know" in its notes.
- PixiJS without evaluated code, with the import and the type declaration that Scenaria uses, in the engine's frontend.

**Verify** Browser tests run on the build below `/studio/` with the real security headers: save, reload, undo, two tabs, a copy that is too large, full storage, a copy that cannot open, download and start again. A downloaded file, after Prettier, differs from the original only in the changed setting. The studio's present tests pass.

### Slice 4: Mechanaria online

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 3
- **Gates:** the owner ends the hold of Dec 26, 2026
- **Risk:** security
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/backend/**`, `libs/mechanaria/AGENTS.md`, `libs/shared/hosted-app/**`, `.github/workflows/ci.yml`, `scripts/ci/**`, `AGENTS.md`, `pnpm-lock.yaml`

Mockup: [4.html](mockups/animatica-mechanaria-hosting/4.html), with its [notes](mockups/animatica-mechanaria-hosting/NOTES.md). The start page, in all its states.

**Outcome** A signed-in person opens the studio and plays Pocket Lines, and a merge can ship both.

The slice covers:

- The start file, the public page with the sign-in and the start page, and the builds below `/studio/` and `/play/`. The workbench page stays out.
- The way back: the mark and the name in the online studio lead to the start page. The local studio keeps them as they are.
- The game's server as a part that takes requests from another server. The local command stays as it is.
- A new journal at each start, as [Playing online](#playing-online) says.
- The two CI jobs, Mechanaria's row of paths and their tests.

**Verify** Browser tests on the packed app: a wrong and a right password, reload, sign out, the studio, and a round with the real security headers. No private file and no round without a session. A restart during a round leads to a new session. A start with other math works. The release job also starts the packed app under its real unit, which shows that the journal's lock works there. Routing tests show that a change to the engine deploys Mechanaria alone, and that documents, CI edits, Scenaria and Emotiona do not. The owner tries the studio on a computer and plays on a phone.

### Slice 5: Animatica online

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 1
- **Gates:** the owner ends the hold of Dec 26, 2026
- **Risk:** security
- **Touches:** `apps/animatica/hosted/**`, `apps/animatica/AGENTS.md`, `libs/shared/hosted-app/**`, `.github/workflows/ci.yml`, `scripts/ci/**`, `pnpm-lock.yaml`

Mockup: [5.html](mockups/animatica-mechanaria-hosting/5.html), with its [notes](mockups/animatica-mechanaria-hosting/NOTES.md). The plain page, in all its states.

**Outcome** Animatica's sign-in works, with the plain page behind it, and a merge can ship it.

The slice covers the start file, the public page, the two CI jobs, Animatica's row of paths, and its instructions: what is online, and that the editor stays on hold.

**Verify** As for Slice 4, without studio and game. Captures match the mockups at both widths. A change to Animatica's app deploys nothing else. The owner tries it on a computer and a phone.

## Gates: the owner's steps

None of these is code. Merging a slice does none of them while deployment is switched off. Each needs the owner's own yes, and one yes can cover all of them. "The others" are Emotiona, Scenaria and the third app on the server.

| Gate | In plain words | After | Can it hurt the others? | Way back |
| --- | --- | --- | --- | --- |
| 1. Server | Set up both apps, switched off | Slice 2 reviewed | Low. New names only, nothing restarts | The removal lines |
| 2. Tunnel | Make a new Cloudflare tunnel and start it | Gate 1 for the start | No. The existing tunnels stay as they are | Stop it and delete it |
| 3. Tailscale | Let the new deploy job join as `tag:ci`, which reaches only the server's SSH port | Nothing | No. The network policy does not change | Delete the identity |
| 4. GitHub | Make the environment, its values and its key | Gates 1 and 3 | No | Delete the environment |
| 5. Deployment | Switch it on and send the first release of both | Gates 1 and 4, Slice 2 | Low. Memory and processor have a limit | Switch off, stop both |
| 6. Domains | Point both domains at the tunnel | Gates 2 and 5 | No. Both domains have no records today | Delete the records |

Accounts come later, with Slice 1. The owner allowed the Cloudflare part of gates 2 and 6 on Dec 26, 2026: "Let [the hosting build] do it. And see if it wants to do that now to get ahead". The tunnel's key goes to the server only with gate 1.

## Runbook

Replace every `<...>` on your own machine, and keep the values out of files, chats and pull requests. `<server>` is the server's SSH name for an administrator. Use Git Bash. If the guide from Slice 2 differs from this text, the guide counts.

**Proof that the others are untouched.** Run this before and after gates 1, 2 and 5. `MainPID` and `NRestarts` must be the same both times. Hold merges meanwhile, because a normal deployment changes them too.

```sh
ssh <server> 'free -m; df -h /opt; systemctl show emotiona emotiona-dev scenaria-dev-api scenaria-dev-worker scenaria-tunnel cloudflared folkstead -p Id -p ActiveState -p MainPID -p NRestarts'
```

### Gate 1: The server

1. Make the deploy key on your computer. If the file exists, stop. Do not overwrite it:

   ```sh
   ssh-keygen -t ed25519 -N '' -C slotbench-apps-deploy -f "<private folder>/slotbench-apps-deploy"
   ```

2. Keep a second administrator session open. From a checkout, copy the reviewed files and install:

   ```sh
   d=$(ssh <server> 'mktemp -d') &&
     git archive <reviewed commit> .nvmrc libs/shared/hosted-app/server | ssh <server> "tar -x -C '$d'" &&
     scp "<private folder>/slotbench-apps-deploy.pub" "<server>:$d/deploy.pub" &&
     ssh -t <server> "cd '$d/libs/shared/hosted-app/server' && sudo bash ./install.sh '$d/deploy.pub'; rc=\$?; rm -rf '$d'; exit \$rc"
   ```

- **Check:** a new administrator session still opens. The first command must show passwords off and no `AllowUsers` or `AllowGroups`. The second must show one command without arguments. The third must answer `invalid activation request`:

  ```sh
  ssh -t <server> "sudo sshd -T -C user=slotbench-apps-deploy,host=localhost,addr=<server's Tailscale IP> | grep -Ei '^(allow|deny|authorizedkeysfile|passwordauth|kbdinteractive)'"
  ssh -t <server> 'sudo -l -U slotbench-apps-deploy'
  ssh -n -i "<private folder>/slotbench-apps-deploy" -o IdentitiesOnly=yes "slotbench-apps-deploy@<server's Tailscale IP>" activate
  ```

- **Way back:** [the removal lines](#take-an-app-offline-or-remove-everything).

### Gate 2: The tunnel

1. On your computer. The sign-in asks for a domain, and either one will do. If it says that a certificate exists already, go on:

   ```sh
   cloudflared tunnel login
   cloudflared tunnel create slotbench-apps
   ```

   The second command prints the tunnel's ID and the path of its credentials file.

2. Send only that file, never `cert.pem`. It goes straight to a file that only root reads:

   ```sh
   ssh <server> 'sudo install -m 0600 /dev/stdin /etc/slotbench-apps/tunnel.json' < "<credentials file>" &&
     ssh <server> "sudo sed -i 's/TUNNEL_ID/<tunnel ID>/' /etc/slotbench-apps/tunnel.yml && sudo systemctl enable --now slotbench-apps-tunnel.service"
   ```

- **Check:** `ssh <server> 'curl -fsS http://127.0.0.1:3202/ready'` answers with status 200.
- **Way back:** `sudo systemctl disable --now slotbench-apps-tunnel.service` on the server, then `cloudflared tunnel delete slotbench-apps` on your computer.

### Gate 3: Tailscale

The access policy stays as it is. `tag:ci` already [reaches only the server's SSH port](../../deploy/ci/README.md#2-add-the-ci-rule), and this job has its own SSH key and user.

1. Read `sub_claim_prefix`, and change nothing there:

   ```sh
   gh api repos/octadecimal/slotbench/actions/oidc/customization/sub
   ```

2. In the admin console, open **Access controls** and look only: `tag:ci` appears in one grant, to the server on `tcp:22`, and no wider rule covers it. If that is not so, stop.
3. Under **Settings > Trust credentials**, create a federated identity for GitHub's issuer. Subject: `<sub_claim_prefix>:environment:slotbench-apps`. Custom claim `ref`: `refs/heads/main`. Scope: `auth_keys`, write. Tag: `tag:ci`.
4. Save it, open it again, and check the subject and the claim. The console has dropped a changed subject before.

- **Way back:** delete the identity.

### Gate 4: GitHub

```sh
repo=octadecimal/slotbench
gh api -X PUT repos/$repo/environments/slotbench-apps -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"
gh api -X POST repos/$repo/environments/slotbench-apps/deployment-branch-policies -f name=main -f type=branch
gh variable set TS_OIDC_CLIENT_ID --repo $repo --env slotbench-apps --body "<the identity's client ID>"
gh variable set TS_OIDC_AUDIENCE --repo $repo --env slotbench-apps --body "<the identity's audience>"
gh variable set DEPLOY_HOST --repo $repo --env slotbench-apps --body "<server's Tailscale IP>"
gh variable set DEPLOY_KNOWN_HOSTS --repo $repo --env slotbench-apps --body "<server's Tailscale IP> ssh-ed25519 <the server's public host key>"
gh secret set DEPLOY_SSH_KEY --repo $repo --env slotbench-apps < "<private folder>/slotbench-apps-deploy"
```

- The host key is the one that Scenaria's environment has: `gh variable get SCENARIA_DEV_DEPLOY_KNOWN_HOSTS --repo octadecimal/slotbench --env scenaria-dev`.
- **Check:** `gh variable list` and `gh secret list` with `--env slotbench-apps` show four variables and one secret. **Settings > Environments** shows `main` as the only branch, and the other environments are as before.
- **Way back:** `gh api -X DELETE repos/octadecimal/slotbench/environments/slotbench-apps`.

### Gate 5: Switch deployment on

```sh
gh variable set SLOTBENCH_APPS_DEPLOY_ENABLED --repo octadecimal/slotbench --body true
```

Then merge Slice 2. That run sends the first release. If it was merged before, run all jobs of its `main` run again, with `gh run rerun <run ID>`.

- **Check:** both deploy jobs are green, and both apps answer with the commit on the server:

  ```sh
  ssh <server> 'curl -fsS http://127.0.0.1:3200/healthz; curl -fsS http://127.0.0.1:3201/healthz'
  ```

- **Way back:** [take the apps offline](#take-an-app-offline-or-remove-everything).

### Gate 6: The domains

Do this for `mechanaria.app` and then for `animatica.app`, here called `<name>`. Read the name twice. Do not use `cloudflared tunnel route dns`. Its sign-in belongs to one domain, and could write one app's record into the other's domain. Steps 1 and 2 can come early. The records come last, so that nobody sees an error page.

1. In the Cloudflare dashboard, **Rules > Redirect Rules**, template **Redirect from WWW to root**, status 301, keep the query string.
2. **SSL/TLS > Edge Certificates**: turn on **Always Use HTTPS**.
3. **DNS > Records**: expect no record for `@` or `www`. If there is one, stop.
4. Add two `CNAME` records, both **Proxied**: `@` to `<tunnel ID>.cfargotunnel.com`, and `www` to `<name>`.

- **Check:** the page opens on a computer and a phone. `https://<name>/healthz` shows the commit. Each of the last two answers with 301 and `https://<name>/x?y=1`. A new certificate can take a while:

  ```sh
  curl -fsS 'https://<name>/healthz'
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://www.<name>/x?y=1'
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://<name>/x?y=1'
  ```

- **Then read the memory in use:**

  ```sh
  ssh <server> 'systemctl show mechanaria animatica slotbench-apps-tunnel -p Id -p MemoryCurrent -p MemoryPeak'
  ```

- **Way back:** delete the two records and the rule. **Always Use HTTPS** can stay on.

### Take an app offline, or remove everything

- **Send nothing new:** `gh variable delete SLOTBENCH_APPS_DEPLOY_ENABLED --repo octadecimal/slotbench`
- **One app offline:** `ssh -t <server> 'sudo systemctl stop mechanaria.socket mechanaria.service'`. The way back is `start` with the same names.
- **Both offline:** `ssh -t <server> 'sudo systemctl stop slotbench-apps-tunnel.service'`
- **Remove everything.** Delete the switch and the domains' records first. Then, on the server:

  ```sh
  sudo systemctl disable --now slotbench-apps-tunnel.service mechanaria.socket mechanaria.service animatica.socket animatica.service
  sudo rm -f /etc/sudoers.d/slotbench-apps-deploy /etc/systemd/system/{slotbench-apps-tunnel.service,mechanaria.socket,mechanaria.service,animatica.socket,animatica.service}
  sudo systemctl daemon-reload
  sudo userdel slotbench-apps-deploy
  sudo rm -rf /opt/slotbench-apps /etc/slotbench-apps /usr/local/lib/slotbench-apps
  ```

  Afterwards undo gates 2, 3 and 4.

## Considered and set aside

- **Scenaria's release scripts for all three.** Any change in Scenaria's folder deploys it, and its receiver on the server would have to be replaced.
- **Cloudflare Access,** Cloudflare's own sign-in in front of both domains. It would save about 250 lines, their security review and the account command. Nobody would see the new screens, people would sign in on Cloudflare's page with a code from an email, and it needs one more gate and an exception for the health check.
- **One process for both apps.** Every release of one would restart the other.
- **Adding both names to the existing tunnel.** The restart would drop Emotiona and the third app for a moment.
- **Scenaria's accounts with their database.** They bring migrations, backups and a second set of accounts to move later.
- **Running the development server online.** It writes files and trusts whoever reaches it.
- **Keeping play-money rounds across releases.** It needs a folder for each math, a size limit and rules for a damaged file, for money that is not real.

## Risks

- **The sign-in of Slice 1 is new code on a public address.** It is small, has no sign-up, gets its own review, and protects no private data yet.
- **Someone can lock a name out** by trying six wrong passwords a minute, as at Scenaria. A person who is signed in stays signed in.
- **The server gets short of memory.** The limits add up to 640 MB, and real use should be about 150 MB, which is an estimate. Gate 1 looks again. This plan buys nothing.
- **Changes in the online studio are lost** when the browser's data is cleared. The studio says "this browser", and Download is beside Save.
- **A login page that signs nobody in can confuse a visitor.** It says "Sign-in isn't open yet.", keeps nothing that is typed, and asks search engines not to list it.
