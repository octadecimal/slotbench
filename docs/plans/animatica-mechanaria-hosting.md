# Animatica and Mechanaria online

**Status:** proposed
**Area:** Shared
**Affects:** Animatica, Mechanaria

Proposed on Dec 26, 2026 at the owner's request. Merging this plan authorizes its seven slices, which are code only. It authorizes no step on the server, in Cloudflare, in Tailscale or in GitHub's settings. Each of those is a [gate](#gates-the-owners-steps) that the owner approves on its own.

[Planning index](../plans.md) · [Decisions](#decisions) · [For the owner to settle](#for-the-owner-to-settle) · [Design](#design) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Gates](#gates-the-owners-steps) · [Runbook](#runbook) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** The owner opens `animatica.app` and `mechanaria.app` on a computer or a phone and signs in. Animatica shows a plain page until its editor exists. Mechanaria offers its studio to try and Pocket Lines to play. A merge puts a new version online by itself, and Emotiona and Scenaria never notice.

## Why

Both products have a domain and, soon, a sign-in screen, but neither has an address that works. Read in the repository on Dec 26, 2026:

- **Animatica has no app.** Its [editor plan](animatica-studio.md) is on hold, and its empty frame is an unmerged draft. Until the hold ends, only a sign-in and a plain page can go online.
- **Mechanaria's studio needs no server to run the game.** It plays two recorded rounds in the browser. It opens and saves its file through one small [storage interface](../../libs/mechanaria/studio/editing/src/storage), and only the development server answers it. So an online studio needs another storage and nothing else.
- **Mechanaria's demo needs its server,** which keeps every round in one journal file and has no accounts.
- **Scenaria's way of deploying fits both.** CI packs a ZIP and records its origin and digest. A root-owned receiver checks it, switches one link, checks health and goes back by itself. Its scripts name Scenaria, its database and its native packages throughout, so they cannot be used as they are.

A public DNS lookup on Dec 26, 2026 showed that both domains use the same Cloudflare name servers as the other products, and that neither has an address, a mail record or a `www` name yet.

## Decisions

1. Animatica and Mechanaria get deployed, on the same server as Emotiona (user, Dec 26, 2026).
2. The addresses are `animatica.app` and `mechanaria.app`, both in the owner's Cloudflare account. The spelling `machinaria.app` belongs to someone else. Never configure or test it (user and a check, Dec 26, 2026).
3. The sign-in screens are separate work with their own plan and pull requests: "I do not want to add to those slices, this can be done independently", and "page alone for now, no working sign-in yet" (user, Dec 26, 2026). Working sign-in belongs to this plan.
4. Animatica's editor stays on hold while the owner works out how the four products share one game (user, Dec 26, 2026). Nothing here ends or needs the end of that hold.
5. One Slotbench account will serve all products, in a later plan ([monorepo Decision 9](slotbench-monorepo.md#decisions)).

## For the owner to settle

Each has a recommendation, which the rest of this plan assumes.

1. **Who may see what?** *Recommended:* everything is behind the sign-in at both addresses, Pocket Lines too, as Emotiona does. The other choice is a public Pocket Lines. It would need limits on strangers' rounds first, and can be added later.
2. **Which accounts for now?** *Recommended:* a short list of people for each app, kept on the server, with no sign-up page. The owner adds a person with one command. The other choices are Cloudflare's own sign-in page, which would replace the new screens, or waiting for the Slotbench account.
3. **Where do changes made in the online studio go?** *Recommended:* into that person's own browser, with a button to download the game's file. The real game never changes. The other choice is saving on the server, which needs a database, backups and later a move to the Slotbench account.
4. **Does Animatica go online with only a plain page behind its sign-in?** *Recommended:* yes, and first. It proves the whole path with the least at stake. The other choice is to wait for the editor.

## Design

Everything from here on is proposed. Merging the plan approves it.

### What a visitor sees

| Address | Before signing in | After signing in | On a phone |
| --- | --- | --- | --- |
| `animatica.app` | The sign-in screen | A plain page: the name, one sentence that the editor is not here yet, and Sign out | The same |
| `mechanaria.app` | The sign-in screen | A start page: "Open the studio", "Play Pocket Lines", and Sign out | The same. It says that the studio is made for a computer |
| `mechanaria.app/studio/` | Sent to the sign-in | The studio with a copy of Pocket Lines. Save keeps the changes in this browser. Download gives the file. "Start again" brings the original back | It opens and scrolls sideways, as [designed](mechanaria-studio.md). Nothing more is promised |
| `mechanaria.app/play/` | Sent to the sign-in | Pocket Lines with play money | It plays, scaled to fit, best held sideways. This is the part to show on a phone |

- `www.` of both names sends visitors to the bare name, as a permanent redirect that keeps the path. The bare name follows Emotiona. The sign-in cookie then belongs to one name only.
- Signed-out visitors get the sign-in page and its own files. Every other path needs a session.
- `/healthz` answers everyone with the live commit, as Scenaria's does. CI and the receiver need it.

### Accounts and sessions

- **The list.** One file for each app holds usernames and password hashes. It belongs to root, and systemd hands the service a private copy at start. The hash is scrypt from Node itself (N 32768, r 8, p 3), so a release carries no native package. One check took 207 ms on a PC and needs about 32 MB, so only one runs at a time.
- **Adding a person.** `account set <app> <username>` on the server asks for the password twice and never shows it. It wants at least 15 characters, as Scenaria does. A change needs a restart of that one app.
- **The session** is a signed cookie, `__Host-animatica` or `__Host-mechanaria`: secure, not readable by scripts, for 7 days. The signature covers the person's password hash. A new password or a removed person therefore ends their sessions, and a new signing key ends everybody's. Sign out clears the cookie in that browser.
- **Limits.** Six attempts a minute for a name, 30 for a visitor's address, and a short queue for the hash. A write must come from the app's own address.
- **Logs** never hold a password, a cookie or a visitor's address.

**Moving to one Slotbench account later loses no work.** No app stores anything on the server under a person's name. The studio's changes are in the browser and can be downloaded, and play-money rounds belong to a browser tab. The shared server has one place that answers "who is this?". The later plan replaces that one answer, and deletes the lists. Keep this rule until then: **nothing may be stored on the server under one of these accounts.**

### Where the sign-in screens plug in

The [sign-in page work](#decisions) builds a page for each product and nothing behind it. This plan needs three things from it:

1. **One component for each product, which can be imported.** It takes one function, `signIn(username, password)`. The answer is `signed-in`, `wrong`, `too-many` or `no-answer`, and the page shows the matching message from its approved mockup.
2. **Animatica's page must not wait for the held editor.** It can live in `apps/animatica/hosted`, which this plan uses, or in `libs/animatica`.
3. **It stays out of `libs/shared/ui`.** A change there counts as a new Emotiona version, and will soon deploy Scenaria as well.

Slices 3 and 6 wait for those pages. Everything else goes ahead without them.

### Trying the studio online

- **There is no address that writes.** The server only gives out files, so nobody can change a real game, and no size or rate limit is needed.
- **The copy lives in the browser's storage,** with one entry for each person and game. It uses the version check that the development server has, so two open tabs cannot overwrite each other unseen.
- **Largest document: 1 MB.** Pocket Lines has about 5 kB. A browser stores about 5 MB for a site.
- **A new version of the studio may refuse an old copy.** It then says so, and offers the download and a fresh start. It never deletes the copy by itself.
- **To make an online change real,** the owner downloads the file and replaces `game.json` in a checkout, as a normal pull request.
- `dev`, `edit` and `try-save` stay as they are. The rule "never share `edit`" stays too.

### Playing online

- The game's server runs inside Mechanaria's process, behind the session check. It does not open a port of its own.
- **Rounds are kept in a folder named after the math they belong to.** The game's server refuses a journal of other math. Without separate folders, the first change to the math would stop every later release. A rollback also finds its own rounds again.
- **At 32 MB a new journal begins,** and the one before it is kept. Older ones are deleted. It is play money.
- **If the journal cannot be read, only the game is off.** The sign-in and the studio still work, `/healthz` says that play is off, and the deploy job fails so that somebody looks.

### Code

| Folder | Holds | Tag |
| --- | --- | --- |
| `libs/shared/hosted-app/src` | The small server both apps use: accounts, sessions, files, security headers, health, and the listener that systemd passes in | `product:shared` |
| `libs/shared/hosted-app/release` | Packaging, the receiver, and the scripts that CI runs | the same project |
| `libs/shared/hosted-app/server` | The installer, the account and tunnel commands, the systemd units and the guide | the same project |
| `apps/animatica/hosted` | Animatica's server file, about 20 lines, and its plain page | `product:animatica` |
| `apps/mechanaria/hosted` | Mechanaria's server file, with the game's server | `product:mechanaria`, an app of the backend side |
| `apps/mechanaria/welcome` | The start page, joined to the sign-in page | `product:mechanaria`, a new kind in [the table of libraries](../../libs/mechanaria/tools/src/libraries.ts) with React and the theme |

- Two folders for Mechanaria, because its rules keep the browser side and the server side apart.
- `apps/animatica/hosted` is a project of its own, beside the files that the held draft adds. When the editor is ready, it takes the place of the plain page.
- The release scripts are a shortened copy of Scenaria's, without its database and native packages. Scenaria's own files do not change, because any change there deploys it. It can move to the shared copy one day, as its own work.

### On the server

Each app has its own process. They share one Node, one deploy account and one tunnel, because those are the same for both.

| What | Animatica | Mechanaria |
| --- | --- | --- |
| Service and its user | `animatica.service`, `animatica` | `mechanaria.service`, `mechanaria` |
| Address on the server itself | `127.0.0.1:3200` | `127.0.0.1:3201` |
| Releases, the live one and the one before | `/opt/slotbench-apps/animatica` | `/opt/slotbench-apps/mechanaria` |
| Accounts and signing key, root only | `/etc/slotbench-apps/animatica` | `/etc/slotbench-apps/mechanaria` |
| Data | none | `/var/lib/mechanaria`, the play-money rounds |

- **Shared:** `/opt/slotbench-apps/node`, a copy of the Node that Scenaria already has there, checked to be the version that `.nvmrc` names. The deploy account is `slotbench-apps-deploy`. Its only command is `activate animatica` or `activate mechanaria`, and the receiver checks the name itself.
- **The tunnel** is a new one, `slotbench-apps`, in its own service, with its state on port 3202. The existing tunnel configuration serves Emotiona and another app, and changing it restarts all of them. Scenaria has a tunnel of its own for the same reason.
- **One ceiling for everything new.** Both apps and the tunnel run in `slotbench-apps.slice`: at most 512 MB of memory, 64 MB of swap, one processor core, and a low priority. Inside it, each app has at most 256 MB. So the new apps can starve only each other.
- **Closed off as Scenaria's service is:** systemd owns the port, the process has no network of its own and cannot connect out, and the disk is read-only except Mechanaria's data folder.
- **Logs** go to the system journal: `journalctl -u animatica` and `journalctl -u mechanaria`.
- **No backups.** Losing the server loses the account lists, which one command makes again, and play-money rounds. Everything else is in Git or in the person's browser. A backup becomes necessary on the day an app stores somebody's work.
- **Rollback.** A release that does not answer with its own commit within 25 seconds is replaced by the one before, by itself. For a bad release that does answer, revert the change on `main`, or use [the faster way by hand](#go-back-or-take-an-app-offline).

**Memory needs a look first.** The server had 3.2 GB free of 3.8 GB on Dec 19, 2026, before Scenaria's current setup. The ceilings of what runs there already add up to more than the server has. The new apps should really use about 200 MB together, which is an estimate. Gate 1 measures it, and stops if less than 1 GB of memory or 4 GB of disk is free.

### CI

- **Checks need no new job.** `other_projects` covers the shared library and Animatica. `mechanaria` covers Mechanaria.
- **Two small jobs for each app:** `animatica_release` and `mechanaria_release` build, pack and start the release. Then `deploy_animatica` and `deploy_mechanaria` send it. A pull request only packs and starts it.
- **What deploys an app** is a list of paths in `scripts/ci/route-table.mjs`, as for Scenaria. Documents never deploy.

| App | A change here on `main` deploys it |
| --- | --- |
| Animatica | `apps/animatica/hosted/`, the folder of its sign-in page, `libs/shared/hosted-app/src/` |
| Mechanaria | `apps/mechanaria/`, `libs/mechanaria/`, `libs/shared/hosted-app/src/`, `libs/shared/scene/`, `libs/shared/ui/src/`, `libs/shared/emotiona-consumer/src/` |

- **A test compares each list with Nx's own graph,** so that a new dependency cannot be forgotten.
- **Nothing here deploys another product.** No file that these slices change is in Scenaria's list or in [Emotiona's version rule](../../apps/emotiona/release-rule.json). Tests hold both.
- **The other way round, some shared changes deploy more than one product.** `libs/shared/scene` already deploys Scenaria, and will deploy Mechanaria too. `libs/shared/ui/src` already gives Emotiona a version, and will do the same. The run summary names every product that a merge deploys.
- **A CI edit deploys nothing,** as today.
- **Each app has its own switch,** the repository variables `ANIMATICA_DEPLOY_ENABLED` and `MECHANARIA_DEPLOY_ENABLED`. Without it nothing is sent. Once a switch is on, approving a merge also approves that app's deployment, as for Scenaria.

## What can start together

Slices 1, 2 and 5 can start at once. The rest follows:

| Slice | Waits for | About how many changed lines |
| --- | --- | --- |
| 1. The shared server | Nothing | 500 |
| 2. Packing, receiving and installing | Nothing | 750 |
| 3. Animatica's app | 1, and Animatica's sign-in page | 250 |
| 4. CI ships Animatica | 2, 3 | 350 |
| 5. The studio saves in the browser | Its small mockup | 300 |
| 6. Mechanaria's app | 1, 4, 5, and Mechanaria's sign-in page | 450 |
| 7. Pocket Lines online | 6 | 350 |

**Animatica can go online after Slice 4, and Mechanaria after Slice 6.** Slice 7 then arrives by itself.

**Three small mockups** wait for the owner: Animatica's plain page, Mechanaria's start page, and Download and Start again in the studio. One review can cover all three, together with the sign-in pages.

**Overlaps with work under way.** None is a dependency.

- **The held Animatica draft** and Slice 4 both edit `ci.yml`, `route-table.mjs` and their tests. The draft also adds a job for Animatica. Whichever comes second rebases.
- **[Animatica foundation](animatica-foundation.md)** Slice 1 edits a routing test. Its Slices 12 and 13 change what Mechanaria's engine uses. The graph test then asks for `libs/shared/motion/` in Mechanaria's list.
- **[Scenaria's shared interface](scenaria-shared-ui.md)** Slice 1 edits the deploy list in `route-table.mjs`, one place above ours.
- **[Mechanaria studio](mechanaria-studio.md)** Slice 16, which is only proposed, changes the sound views. Slice 5 here changes the studio's top bar and storage.
- **[Guided tours](guided-tours.md) and [layers from the concept](concept-layers.md)** change only Scenaria. They share no file with this plan.

**Merge policies.** Slices 1, 2, 4 and 6 wait for testing because they carry a security risk. Slices 3 and 7 are the last that people see in Animatica and in Mechanaria. Slice 5 has no named risk and nobody can reach it until Slice 6, so it merges on green. Slices 1 and 3 can be tested in one sitting.

## Slices

### Slice 1: The server that both apps share

- **Status:** proposed
- **Merge:** after testing
- **Risk:** security
- **Touches:** `libs/shared/hosted-app/**`, `AGENTS.md`, `pnpm-lock.yaml`

**Outcome** A small server lets a person sign in and out, and gives an app's pages only to people who are signed in.

The slice covers:

- The [accounts and sessions](#accounts-and-sessions) above, with `GET`, `POST` and `DELETE /session`, and one function that answers who a request comes from.
- Two folders of files: one for everybody, one that needs a session. File names are read once at start, so a request can never name another file.
- Security headers that allow only the app's own scripts. File names with a hash are cached for long, and pages never.
- `/healthz` with the commit, and extra fields that an app adds.
- The visitor's address from Cloudflare's header, trusted only from this machine, as Scenaria does.
- The listener from systemd, and a plain port for local use. A local start takes a made-up account, `test` with the password `test`, and refuses to do so in production.
- No packages besides `zod`.

**Verify** Tests cover a right and a wrong password, an unknown name that takes as long, each limit, a changed cookie, one that ran out, a changed password, a removed person, another site's request, a path outside the folder, and every private file without a session. An independent security review passes. The owner signs in and out of a local stand-in page on a computer and a phone.

### Slice 2: Pack, receive and install

- **Status:** proposed
- **Merge:** after testing
- **Risk:** security
- **Touches:** `libs/shared/hosted-app/**`, `deploy/vps/README.md`, `pnpm-lock.yaml`

**Outcome** One command sets the server up for both apps, one removes it again, and a release can be sent, checked and taken back. Nothing runs on the real server yet.

The slice covers:

- Packing: one bundled server file, the pages, the commit and its origin, in a ZIP without links. The packed app is unpacked again and started.
- The receiver, from Scenaria's: exclusive lock, limits on size and names, digest, origin, order, switch, health and return to the release before. It says its own version first, and CI warns when the server's copy is old.
- `install.sh`, which sets up everything in [On the server](#on-the-server) for both apps. It starts nothing, can run again, refuses anything that is not its own, and touches no other app's files. `install.sh --remove` takes away exactly what it made, and keeps Mechanaria's data.
- `account set`, `account list` and `account remove`, `connect` for the tunnel, and `look`, which only reads.
- Unix line ends for every script and unit, also from a Windows checkout.
- The guide in `libs/shared/hosted-app/README.md`, with the [runbook](#runbook) from this plan.
- Rows for these apps in the [shared server's table](../../deploy/vps/README.md#shared-server), and for Scenaria's ports, which are missing there today. The other app on that server keeps its own copy of the table, which the coordinator updates.

**Verify** On CI's disposable machine: install, install again with no change, add a person, send a release, send a broken one and see the old one answer, send an older one and see it refused, take away, and compare the machine with before. An activation for one app leaves the other's process running. Every refusal of the receiver has a test. The new tests need Linux, so they are in a target of their own, and `corepack pnpm check` still works on Windows. An independent security review passes. The owner reads the runbook.

### Slice 3: Animatica's app

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 1, the merged Animatica sign-in page
- **Gates:** the owner approved a small mockup of the plain page behind the sign-in, at 1440 and 390 wide
- **Touches:** `apps/animatica/hosted/**`, `apps/animatica/AGENTS.md`, `pnpm-lock.yaml`

**Outcome** Animatica's sign-in works in a local preview, with the plain page behind it.

The slice covers:

- The server file, and the sign-in page joined to the shared server with its four answers.
- The plain page, in the colors and with the mark that the sign-in page uses.
- Browser tests at both widths.
- The instructions for Animatica: what is online, and that the editor stays on hold.

**Verify** Pairs of captures beside the approved mockups. The browser tests sign in with a wrong and a right password, reload, open a second tab, sign out, and try the private page without a session. The keyboard alone is enough. The owner tries it on a computer and a phone.

### Slice 4: CI ships Animatica

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 2, Slice 3
- **Risk:** security
- **Touches:** `.github/workflows/ci.yml`, `.github/actions/deploy-app/**`, `scripts/ci/**`, `apps/animatica/hosted/**`, `apps/animatica/AGENTS.md`, `libs/shared/hosted-app/**`

**Outcome** A merge that changes Animatica's app packs a release. It is sent only when the switch is on, and the switch is off.

The slice covers:

- The two jobs for Animatica, and one shared action with the deploy steps, which Slice 6 reuses.
- The list of paths, the test that compares it with Nx's graph, and the line in the run summary.
- The deploy job uses the GitHub environment `slotbench-apps`, checks that no newer version is live, and afterwards waits up to 90 seconds for the public address to answer with the commit.
- The packing target in `apps/animatica/hosted/project.json`. That change makes this slice's own merge store the first release.

**Verify** Routing tests: a change to Animatica's app, to the shared server, to a document, to CI, to Scenaria and to Emotiona each deploy what the table says and nothing else. A push of unknown range deploys the app. A pull request never reads the environment. Emotiona's version does not change. The run after the merge shows the deploy job skipped.

### Slice 5: The studio saves in the browser

- **Status:** proposed
- **Merge:** on green
- **Gates:** the owner approved a small mockup of Download, Start again and their messages in the studio's top bar
- **Touches:** `apps/mechanaria/studio/**`, `libs/mechanaria/engine/frontend/**`, `apps/mechanaria/README.md`

**Outcome** The built studio runs from plain files, and keeps changes in the browser. The commands for local work do not change.

The slice covers:

- A second storage behind the same interface, used by the build only, as [Trying the studio online](#trying-the-studio-online) says.
- Download, Start again with a question first, and messages that say "this browser" where the local studio says "file".
- The person's name in the storage entry, which the page gets from the server.
- The game's pictures and sounds load from the page's own folder. Today the studio asks for them at the top of the address, which fails below `/studio/`.
- The drawing library's version that works without evaluated code, which Scenaria already uses, because the security headers forbid that.

**Verify** Browser tests run on the build below `/studio/` with the real security headers: tune, save, reload, undo, two tabs, a copy that is too large, full storage, an unreadable copy, download, and start again. The downloaded file opens with `edit` in a checkout, and its difference shows only the changed setting. The existing studio tests pass unchanged.

### Slice 6: Mechanaria's app

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 4, Slice 5, the merged Mechanaria sign-in page
- **Gates:** the owner approved a small mockup of the start page, at 1440 and 390 wide
- **Risk:** security
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `.github/workflows/ci.yml`, `scripts/ci/**`, `libs/shared/hosted-app/**`, `AGENTS.md`, `pnpm-lock.yaml`

**Outcome** Mechanaria's sign-in works, with the start page and the studio behind it, and CI can ship it. Its switch is off.

The slice covers:

- The server file, the start page, and both new folders in Mechanaria's table of libraries.
- The studio's build below `/studio/`. The start page offers the game only when Slice 7 has brought it.
- The two CI jobs for Mechanaria, its list of paths and their tests, with the shared action.
- The instructions: what deploys it, and that `edit` is still never shared.

**Verify** As for Slices 3 and 4. A change to an engine library deploys Mechanaria and nothing else. A change to the shared scene format names both Mechanaria and Scenaria in the summary. The packed app starts with only its own files. The owner tries the studio on a computer, and the start page on a phone.

### Slice 7: Pocket Lines online

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 6
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/backend/**`

**Outcome** A person who is signed in plays Pocket Lines with play money at `mechanaria.app/play/`, also on a phone.

**Changes for members** The start page gains "Play Pocket Lines".

The slice covers:

- The game's server without its own port, so that Mechanaria's server can pass requests to it. The local command stays as it is.
- The rules for its journal in [Playing online](#playing-online), and the state of the game in `/healthz`.
- The client's build below `/play/`, without the workbench page.
- A session that ends during play: the page says that the server does not answer, and a reload shows the sign-in.

**Verify** Tests: no round without a session, a stop in the middle of a round and its end after the start, new math beside an old journal, a rollback to the old math, a full journal, and an unreadable one with the studio still up. A browser test plays a round with the real security headers. If the switch is on, the merge deploys it, and the owner plays it on a computer and a phone.

## Gates: the owner's steps

None of these is code, and merging a slice never does one. Each needs the owner's own yes. The [runbook](#runbook) has the exact commands. "Can it hurt the others?" means Emotiona, Scenaria and the third app on the server.

| Gate | Where | In plain words | After | Can it hurt the others? | Way back |
| --- | --- | --- | --- | --- | --- |
| 1 | Server | Look, change nothing | Now | No | None needed |
| 2 | Server | Set up both apps, switched off | Slice 2 | Low. It adds accounts and files with new names. Nothing restarts | `install.sh --remove` |
| 3 | Server | Add yourself as a person in each app | Gate 2 | No | `account remove` |
| 4 | Cloudflare, server | Make a tunnel and start its connector | Gate 2 | No. The existing tunnels are not touched | Stop the service, delete the tunnel |
| 5 | Tailscale | Let GitHub's deploy jobs reach the server's SSH port, and nothing else | Gate 2 | Medium. The policy is one file for everything | Put the saved policy back |
| 6 | GitHub | Make the environment, its values and its key | Gates 2 and 5 | No | Delete the environment |
| 7 | Cloudflare | Point `animatica.app` at the tunnel, and redirect `www` | Gate 4, Slice 4 | No. The domain is unused | Delete the records and the rule |
| 8 | GitHub | Switch Animatica's deployment on, and send the first release | Gates 3, 6 and 7 | Low. Memory and processor have a ceiling | Switch off, stop the service |
| 9 | Cloudflare | Point `mechanaria.app` at the tunnel, and redirect `www` | Gate 4, Slice 6 | No. The domain is unused | Delete the records and the rule |
| 10 | GitHub | Switch Mechanaria's deployment on | Gates 3, 6 and 9 | Low, as gate 8 | As gate 8 |

The server is visited once for setup, in gates 2 to 4. A later change to the installer or the receiver needs gate 2 again.

## Runbook

Replace every `<...>` on your own machine, and keep the values out of files, chats and pull requests. `<server>` is the SSH name of the server for an administrator. Use Git Bash, except where a step says otherwise. Slice 2 builds the commands named here and rehearses them on CI's disposable machine. If its result differs from this text, its guide counts.

### Gate 1: Look

It only reads. Run it now, and again before and after gates 2, 4, 8 and 10. Save each answer in a private folder.

```sh
ssh <server> 'bash -s' > "<private folder>/look-<when>.txt" <<'LOOK'
echo "== room"; free -m; df -h / /opt /var; swapon --show; nproc
echo "== versions"; . /etc/os-release; echo "$PRETTY_NAME"; uname -m; python3 --version
/opt/scenaria-dev/node/bin/node --version; /usr/local/bin/cloudflared --version
echo "== names that must be free"
getent passwd animatica mechanaria slotbench-apps-deploy
getent group animatica mechanaria slotbench-apps-deploy
ls -ld /opt/slotbench-apps /etc/slotbench-apps /usr/local/lib/slotbench-apps /var/lib/mechanaria 2>&1
sudo ss -ltnp | grep -E ':(3200|3201|3202)\b'
echo "== who may sign in over SSH"
sudo sshd -T | grep -Ei '^(allowusers|allowgroups|denyusers|authorizedkeysfile|passwordauthentication)'
echo "== the other apps"
for unit in emotiona emotiona-dev scenaria-dev-api scenaria-dev-worker scenaria-tunnel cloudflared folkstead; do
  systemctl show "$unit.service" -p Id -p ActiveState -p MainPID -p NRestarts -p ActiveEnterTimestamp -p MemoryCurrent -p MemoryPeak
done
sudo sha256sum /etc/cloudflared/config.yml /etc/scenaria-edge/config.yml
for url in 8080/api/health 8090/api/health 3190/healthz 3191/ready; do
  printf '%s ' "$url"; curl -sS -m 5 "http://127.0.0.1:$url"; echo
done
LOOK
```

- **Expect:** at least 1 GB of memory "available" and 4 GB of disk free. The names, folders and ports are free. Node is the version in `.nvmrc`. Every other app that should run is active and answers.
- **Stop if** one of these is not so. If `allowusers` or `allowgroups` is listed, adding the deploy account there is a gate of its own.
- **Proof that the others are untouched:** compare two answers. For every other app, `MainPID`, `NRestarts` and `ActiveEnterTimestamp` are the same, both checksums are the same, and the health answers are the same. Hold merges for that time, because a normal deployment of Emotiona or Scenaria changes them too.

### Gate 2: Set up the server

1. Make the deploy key on your computer, without a passphrase:

   ```sh
   ssh-keygen -t ed25519 -N '' -C slotbench-apps-deploy -f "<private folder>/slotbench-apps-deploy"
   ```

2. Keep a second administrator session open. From a checkout with the reviewed commit, copy the files and install:

   ```sh
   d=$(ssh <server> 'mktemp -d') &&
     git archive <reviewed commit> libs/shared/hosted-app | ssh <server> "tar -x -C '$d'" &&
     scp "<private folder>/slotbench-apps-deploy.pub" "<server>:$d/deploy.pub" &&
     ssh -t <server> "cd '$d/libs/shared/hosted-app/server' && sudo ./install.sh '$d/deploy.pub'; rc=\$?; rm -rf '$d'; exit \$rc"
   ```

- **Risk:** low. It adds two service accounts, one deploy account, one `sudo` rule, units and folders, all with new names. It does not edit the SSH server's files, the firewall or another app's files, and starts nothing.
- **Check:** sign in as administrator in a new session. An empty request with the new key must be refused:

  ```sh
  ssh -n -i "<private folder>/slotbench-apps-deploy" -o IdentitiesOnly=yes "slotbench-apps-deploy@<server's Tailscale IP>" activate animatica
  ```

  Expect `invalid activation request`. Then look again (gate 1) and compare.
- **Way back:** the same command with `sudo ./install.sh --remove` in place of `sudo ./install.sh '$d/deploy.pub'`.

### Gate 3: Add a person

```sh
ssh -t <server> 'sudo /usr/local/lib/slotbench-apps/account set animatica <username>'
ssh -t <server> 'sudo /usr/local/lib/slotbench-apps/account set mechanaria <username>'
```

- Each asks for a password twice. Use a new one from your password manager for each app, not `test`, because these addresses are public.
- **Check:** `sudo /usr/local/lib/slotbench-apps/account list animatica` shows the name and nothing else.
- **Way back:** `account remove animatica <username>`.
- After the app is online, a change also needs `sudo systemctl restart animatica.service` or `mechanaria.service`.

### Gate 4: The tunnel

1. On your computer, with `cloudflared` installed. The sign-in asks for a domain. Choose `animatica.app`. If the first command says that a certificate exists already, go on with the second:

   ```sh
   cloudflared tunnel login
   cloudflared tunnel create slotbench-apps
   ```

   The second command prints the tunnel's ID and the path of its credentials file.

2. Send that one file to the server. Never send `cert.pem`:

   ```sh
   scp "<credentials file>" "<server>:slotbench-apps-tunnel.json"
   ssh -t <server> 'sudo /usr/local/lib/slotbench-apps/connect "$HOME/slotbench-apps-tunnel.json" && rm "$HOME/slotbench-apps-tunnel.json"'
   ```

   `connect` stores the file for root only, checks the configuration, and enables and starts `slotbench-apps-tunnel.service`. The configuration sends `animatica.app` to port 3200, `mechanaria.app` to port 3201, and every other name to a 404.

- **Check:** `ssh <server> 'curl -fsS http://127.0.0.1:3202/ready'` answers with status 200. Look again and compare. `cloudflared.service` and `scenaria-tunnel.service` have the same process as before.
- **Way back:** `sudo systemctl disable --now slotbench-apps-tunnel.service`, then `cloudflared tunnel delete slotbench-apps` on your computer.

### Gate 5: Tailscale

1. In the admin console, open **Access controls** and save a copy of the whole policy in your private folder.
2. Add these entries to the parts that exist already. Change nothing else:

   ```jsonc
   "tagOwners": { "tag:slotbench-apps-deploy": ["autogroup:admin"] },
   "grants": [{ "src": ["tag:slotbench-apps-deploy"], "dst": ["<the server's name under hosts>"], "ip": ["tcp:22"] }],
   "tests": [{
     "src": "tag:slotbench-apps-deploy",
     "accept": ["<server's Tailscale IP>:22"],
     "deny": ["<server's Tailscale IP>:3190", "<server's Tailscale IP>:8080"],
   }],
   ```

   Saving fails if a wider rule already lets the tag reach more. Then stop.

3. Read the start of the subject. Change nothing there:

   ```sh
   gh api repos/octadecimal/slotbench/actions/oidc/customization/sub
   ```

4. Under **Settings > Trust credentials**, create a federated identity for GitHub's issuer. Subject: `<sub_claim_prefix>:environment:slotbench-apps`. Custom claim `ref`: `refs/heads/main`. Scope: `auth_keys`, write. Tag: `tag:slotbench-apps-deploy`.
5. Save it, open it again, and check the subject and the claim. The console has dropped a changed subject before.

- **Risk:** medium, because a mistake in the policy can cut off other machines. Keep the console open until the check is done.
- **Check:** `ssh <server> true` still works, and so does a machine that you use every day.
- **Way back:** paste the saved policy, and delete the identity.

### Gate 6: GitHub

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
- **Check:** `gh variable list` and `gh secret list` with `--env slotbench-apps` show four variables and one secret. **Settings > Environments** shows `main` as the only branch. `dev`, `production` and `scenaria-dev` are as before.
- **Way back:** `gh api -X DELETE repos/octadecimal/slotbench/environments/slotbench-apps`.

### Gates 7 and 9: The domain

In the Cloudflare dashboard, for `<name>` = `animatica.app` (gate 7) or `mechanaria.app` (gate 9). Read the name twice. Do not use `cloudflared tunnel route dns`, because its sign-in belongs to one domain and would write the record for the second app into the first.

1. **DNS > Records.** Expect no record for `@` or `www`. If there is one, stop.
2. Add a `CNAME`: name `@`, target `<tunnel ID>.cfargotunnel.com`, **Proxied**.
3. Add a `CNAME`: name `www`, target `<name>`, **Proxied**.
4. **Rules > Redirect Rules**, template **Redirect from WWW to root**. Status 301, and keep the query string.
5. **SSL/TLS > Edge Certificates.** Turn on **Always Use HTTPS**.

- **Check:** until the first release, `https://<name>` shows Cloudflare's own error page, without a certificate warning. A new certificate can take a while. This one answers with 301 and `https://<name>/x?y=1`:

  ```sh
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://www.<name>/x?y=1'
  ```

- **Way back:** delete the two records and the rule. The app is then unreachable, and nothing else changes.

### Gates 8 and 10: Switch it on

1. Look (gate 1), and keep the answer.
2. Set the switch, with `ANIMATICA_DEPLOY_ENABLED` for gate 8 or `MECHANARIA_DEPLOY_ENABLED` for gate 10:

   ```sh
   gh variable set ANIMATICA_DEPLOY_ENABLED --repo octadecimal/slotbench --body true
   ```

3. Run the CI run of the merge of Slice 4, or of Slice 6 for gate 10, once more. Use all jobs, because only failed ones would leave the skipped deployment out:

   ```sh
   gh run rerun <run ID> --repo octadecimal/slotbench
   ```

- **Check:** the deploy job is green, and `https://<name>/healthz` shows that commit. Sign in with a wrong password, then with the right one, on a computer and a phone. Look again and compare. Then read the use of memory:

  ```sh
  ssh <server> 'systemctl show slotbench-apps.slice animatica.service mechanaria.service -p Id -p MemoryCurrent -p MemoryPeak'
  ```

- **Way back:** see below.

### Go back, or take an app offline

These are for Mechanaria. For Animatica, change the name.

- **Send nothing new:** `gh variable delete MECHANARIA_DEPLOY_ENABLED --repo octadecimal/slotbench`
- **Offline now:** `ssh -t <server> 'sudo systemctl stop mechanaria.service mechanaria.socket'`. The start is `sudo systemctl start mechanaria.socket mechanaria.service`.
- **Both offline:** `ssh -t <server> 'sudo systemctl stop slotbench-apps-tunnel.service'`
- **The release before, by hand.** Switch the deployment off first. `<release>` is the other folder in the list:

  ```sh
  ssh -t <server> 'sudo ls -l /opt/slotbench-apps/mechanaria/releases /opt/slotbench-apps/mechanaria/current'
  ssh -t <server> 'sudo flock -n /opt/slotbench-apps/mechanaria/.activate.lock sh -c "cd /opt/slotbench-apps/mechanaria && ln -s releases/<release> next && mv -T next current && systemctl restart mechanaria.service" && curl -fsS http://127.0.0.1:3201/healthz'
  ```

## Considered and set aside

- **Scenaria's release scripts for all three.** They would have to change in Scenaria's folder, which deploys it, and its receiver on the server would have to be replaced. That risks a working product for tidiness.
- **Emotiona's deploy scripts.** They are longer, tied to a program with a database that starts twice, and have a second stage for production. Two new apps with one user do not need it.
- **One process for both apps.** It saves about 60 MB. But every release of one would restart the other.
- **Adding both names to the existing tunnel.** It needs no new service, but a restart that drops Emotiona and the third app for a moment.
- **Static hosting at Cloudflare,** as the landing page has. The owner chose the server, and the game needs one.
- **Cloudflare's own sign-in in front.** No code, but it hides the screens that the owner wants.
- **Copying Scenaria's accounts with its database.** It brings migrations, backups and a second set of accounts to move later.
- **Running the development server online.** It writes files and trusts whoever reaches it.

## Risks

- **The server has too little memory.** Gate 1 measures it first, and the ceiling keeps the damage inside the new apps. If it is not enough, the owner decides about a larger server. This plan buys nothing.
- **The sign-in is new code on a public address.** It is small, has no sign-up, is reviewed on its own, and protects no private data yet. The rule about storing nothing keeps it that way.
- **Someone can lock a name out** by trying six wrong passwords a minute, as at Scenaria. A person who is signed in stays signed in.
- **Changes in the online studio are lost** when the browser's data is cleared. The studio says "this browser", and Download is beside Save.
- **The sign-in pages come late.** Slices 1, 2 and 5 and gates 1 to 6 do not need them.
- **A game change breaks old rounds.** Each math has its own folder, and a broken journal turns off only the game.
