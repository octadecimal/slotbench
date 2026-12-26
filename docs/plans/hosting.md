# Hosting and deployment

**Status:** complete
**Area:** Emotiona

This plan was proposed on 2026-12-14, after the Emotiona VPS and its Cloudflare Tunnel were provisioned, and expanded on 2026-12-19 with Slices 12 through 18 for the Emotiona dev instance and manual Promote workflow. All 18 slices have merged: emotiona.app and dev.emotiona.app serve the signed-in Studio on the shared VPS with separate R2 backups and non-destructive restore drills, green `main` releases pre-flight and deploy automatically to dev with server-side monotonic ordering, and the manual Promote workflow ships verified dev builds to production without a rebuild.

[Planning index](../plans.md) · [Emotiona Studio](solar-ridge.md)

**Goal** Once CI passes, a merge to `main` deploys to dev.emotiona.app without manual steps, and a failed release rolls itself back. A manual Promote ships the exact build tested on dev to emotiona.app without a rebuild. Signed-in viewers use Studio at emotiona.app, and the root account manages the other accounts.

## Why

The [Emotiona Studio plan](solar-ridge.md#delivery) leaves hosting, authentication and deployment out of scope. The owner wants merges to `main` to deploy automatically, as Folkstead's do, and wants the demo kept behind a login.

The server is already running:

- It is an OVHcloud VPS-1 in US-EAST-VA with 2 vCPUs and 4 GB of RAM, running Ubuntu 26.04 LTS.
- It accepts no inbound public ports. `cloudflared` carries web traffic for emotiona.app, and SSH is reachable only on the tailnet as host `emotiona`.
- A system user `emotiona` owns `/var/lib/emotiona/data`, and `/opt/emotiona` is ready for releases.
- The tunnel returns 503 for emotiona.app until the app listens on `localhost:8080`.

The pipeline adapts Folkstead's `production` and `deploy` jobs. Folkstead builds a release archive from source and smoke-tests the extracted archive. On a push to the default branch, it skips revisions that a newer push has superseded. It then streams the archive over SSH to a forced-command deploy user, activates it, and checks health and the served `index.html`. Two parts differ for Emotiona:

- **Transport.** Folkstead reaches Google Cloud through IAP. Emotiona uses Tailscale.
- **Release contents.** The archive holds one Rust binary and the static Studio build. It needs no Node runtime.

## Decisions

1. Host the demo on one OVHcloud VPS for no more than $20 a month. Route web traffic through Cloudflare Tunnel and administrative SSH through Tailscale, with no inbound public ports. Confirmed 2026-12-14.
2. Serve the bare domain emotiona.app. Confirmed 2026-12-14.
3. Gate the whole site behind Emotiona's own login, with no third-party authentication. Store accounts and hashed passwords in SQLite. The root account `dylanh` creates the other accounts from an admin section. Confirmed 2026-12-14.
4. Once CI passes on `main`, a merge deploys automatically, as in Folkstead. Confirmed 2026-12-14. Replaced by decision 12: a merge now deploys dev, and production changes only through Promote.
5. Clients of the v1 API treat `503 service_busy` as retryable and resend after `Retry-After`. This also binds the Emotiona Studio plan's live client. From slice 1 (#25).
6. The release archive layout and the `release` job's outputs are a contract. The archive is `emotiona-release.tar.gz` with `bin/emotiona-api`, `web/` and `release.txt`, entries owned 0:0 with modes 0750 and 0640 and no links, and the job outputs `artifact-name` and `artifact-id`. From slice 2 (#31).
7. The deploy forced command is CI's only way onto the server. It accepts only `activate <40 lowercase hex>-<digits>` with a monotonic `order=<n>` key or an explicit `force` override (updated from bare `activate <id>` in slice 10, #316), and checks after a deploy read its result line, `activated <id> release=<sha> index-sha256=<hex>`, instead of adding SSH commands. New service variables go in the env file that `deploy/vps/install.sh` writes. From slice 3 (#36) and slice 10 (#316).
8. Production deploy credentials live only in the GitHub `production` environment, which accepts `main` alone, and pull request jobs never reference them. From slice 4 (#41). Amended by decisions 12 and 16: dev's credentials live in their own `dev` environment, which also accepts `main` alone, and Promote is the only job that reads `production`.
9. Signed-out visitors get only the sign-in page and its own files ("Hide the code too", the owner's decision of 2026-12-14). Every `/api` path except health and login needs a session, and a proxy in front of the service must forward the original `Host`. From slice 5 (#38).
10. Re-run `deploy/vps/install.sh` from the pull request head just before merging any pull request that changes `deploy/vps/`. Until the server's manifest matches, deploys fail with exit 3. From slice 8 (#70). Extended to the dev instance's own installer run in slice 13 (#477).
11. A deploy skips only for a newer runtime commit whose deploy job is already pending, or for a newer live release, and documentation-only commits never block one. The live release is defined by the `Record the activation` step, which must keep that name. From slice 8 (#70). Carried over to the dev deploy and Promote in slices 16 to 18 (#484, #489, #504).
12. A merge to `main` deploys dev automatically. A manual Promote ships the exact build already on dev to production, with no rebuild. Confirmed 2026-12-19.
13. The existing OVHcloud VPS `emotiona` becomes the shared host for Emotiona production, Emotiona dev and Folkstead production. Virtue Crew may move there later as a separate phase, so leave room for it. Confirmed 2026-12-19.
14. All web traffic keeps using the existing Cloudflare Tunnel, with no open ports. dev.emotiona.app runs on the same tunnel. Confirmed 2026-12-19.
15. Litestream backs up each app and instance to its own R2 bucket, with a key scoped to that one bucket. Emotiona dev never uses the production bucket. Confirmed 2026-12-19.
16. Emotiona dev runs on the same VPS, isolated with systemd. It has its own service, Unix users, data directory, port, R2 bucket and hostname. It gets a low `CPUWeight`, a `CPUQuota` ceiling of about one core and a `MemoryMax`, so production always wins. Confirmed 2026-12-19.
17. Upgrade the VPS to OVHcloud's 4 vCPU, 8 GB plan only if it really costs about $4.50 a month more. The owner checks the quote in the OVHcloud US Control Panel and performs or approves the upgrade. No slice depends on it: everything fits the current server, and the upgrade stays inside decision 1's $20 cap. Confirmed 2026-12-19.
18. Emotiona and Folkstead each keep their own plan, and the shared-server contract appears in both runbooks. Confirmed 2026-12-19.

## Slices

### Slice 1: Serve Studio and health from the service

- **Status:** merged in #25
- **Depends on:** solar-ridge/2
- **Merge:** on green

`emotiona-api` serves the built Studio from `EMOTIONA_STATIC_DIR`, `GET /api/health` and the v1 API on one origin. It caps concurrent runs and drains in-flight work on SIGTERM. A 500,000-draw run took 9–35 ms on two cores, far inside Cloudflare's 100-second proxy timeout. The [service README](../../apps/emotiona/api/README.md) documents the environment.

Rules:

- Configure the service only through `EMOTIONA_ADDR`, `EMOTIONA_STATIC_DIR`, `EMOTIONA_RELEASE`, `EMOTIONA_MAX_RUNS` and `EMOTIONA_DRAIN_SECONDS`. An invalid value stops it at start.
- `GET /api/health` returns exactly `{"status":"ok","release":"<EMOTIONA_RELEASE>"}` without authentication or simulation work. Release checks compare `release` with the deployed SHA.
- Every `/api` path stays with the API. Hashed `/assets/` files are immutable, a missing asset is a 404, and other GET paths fall back to `index.html` with `no-cache`.
- Concurrent runs default to one less than the CPU count. A full cap answers 503 `service_busy` with `Retry-After`, and clients resend after that wait.
- SIGTERM drains for at most `EMOTIONA_DRAIN_SECONDS` (default 10), then exits 0 when drained or 1 when the bound expired. A process manager's stop timeout must exceed that bound.

### Slice 2: Package and smoke-test a release in CI

- **Status:** merged in #31
- **Depends on:** Slice 1
- **Merge:** on green

The `release` job in CI builds `emotiona-release.tar.gz` from source after `check` passes. It smoke-tests the extracted archive with [`scripts/release/smoke.sh`](../../scripts/release/smoke.sh), and on a push to `main` it uploads the archive for 7 days. The [release README](../../scripts/release/README.md) documents the layout and the scripts.

Rules:

- The archive holds `bin/emotiona-api`, `web/` (the Studio build) and `release.txt`, which is the commit SHA plus one newline. Entries have no `./` prefix and no links. They have numeric owner 0:0, directories and the binary are 0750, and other files are 0640. Activation must give the service user's group read access.
- Build releases with `scripts/release/package.sh` and check them with `scripts/release/smoke.sh <dir> <sha>`. The smoke test binds `127.0.0.1:0` and reads the port from the ready line. It always stops the binary. The plan-request check lives only in `smoke_plan_request`.
- The `release` job uploads only on a push to `main`, as `emotiona-release-<run attempt>`. Deploy jobs read `needs.release.outputs.artifact-id` and `artifact-name`. `check` stays the only required check, and it exposes `docs_only` as a job output.

### Slice 3: Activate releases on the VPS with rollback

- **Status:** merged in #36
- **Depends on:** Slice 1
- **Merge:** on green

`deploy/vps/` installs a sandboxed `emotiona.service` and a deploy user whose only SSH command is `activate <sha>-<artifact id>`. That command validates the archive, swaps `current` atomically, checks health and the served `index.html`, and rolls back on failure. It was verified on the VPS, where it left a release on `localhost:8080` while emotiona.app still returned 503. The [deploy README](../../deploy/vps/README.md) covers installation, exit codes and tests.

Rules:

- The deploy key's only command is `activate <40 lowercase hex>-<digits>` with a gzip tar archive on stdin. Its sudo rule allows only `/usr/local/lib/emotiona/activate-release`, which validates its own argument because sudo-rs cannot match arguments.
- Archives hold only `bin/`, `web/` and `release.txt`, with no links. `release.txt` must be exactly the SHA in the ID plus one newline.
- Activation exits 0 on success, 1 when it rolled back, 2 when the rollback failed too, 64 on bad usage, 65 on a rejected archive and 75 when the lock is held. On success, its last stdout line is `activated <id> release=<sha> index-sha256=<hex>`. A deploy job checks that line against the commit and the archive's `web/index.html`, because the forced command allows no separate checks.
- `install.sh` is idempotent and owns `/etc/emotiona/env`. Add new service variables there, as it already does for `EMOTIONA_DATA_DIR`. Secrets are the exception, because the installer rewrites that file on every run. They go in `/etc/emotiona/secrets.env`, or dev's `/etc/emotiona-dev/secrets.env`, which the installer creates once and never rewrites ([runbook](../../deploy/vps/README.md#secrets-file)). `EMOTIONA_RELEASE` comes from each release's `release.env`.
- The unit's `TimeoutStopSec` (20) stays above `EMOTIONA_DRAIN_SECONDS` (10). The service may write only under `/var/lib/emotiona`.

### Slice 4: Deploy from CI after merges to main

- **Status:** merged in #41
- **Depends on:** Slice 2, Slice 3
- **Merge:** on green

A `deploy` job in CI streams each green `main` release to the VPS forced command and checks its result line. It stays skipped until the repository variable `EMOTIONA_DEPLOY_ENABLED` is `true`, which Slice 8 sets. The [CI deploy README](../../deploy/ci/README.md) holds the owner's Tailscale, tailnet policy and GitHub environment setup. `deploy/ci/test-deploy.sh` exercises the superseded path against a stub `main` ref, every activation status and the result line.

Rules:

- The job runs only on pushes to `main` after `release` succeeds, and only when the repository variable `EMOTIONA_DEPLOY_ENABLED` is `true`. It uses the `production` environment, which accepts `main` alone, and the `emotiona-production` concurrency group with `queue: max`.
- `deploy/ci/deploy.sh` holds the deploy logic, and `check` runs its tests. It skips a revision when `main` has moved, before joining the tailnet and again just before SSH. A failed GitHub API call fails the job and never counts as superseded.
- Only `production` holds the credentials: secrets `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET` and `EMOTIONA_DEPLOY_SSH_KEY`, and variables `EMOTIONA_DEPLOY_HOST` and `EMOTIONA_DEPLOY_KNOWN_HOSTS`. The key is written only to a private temporary directory removed on exit, and SSH checks the host key strictly against that one line.
- CI joins the tailnet as an ephemeral node tagged `tag:ci`. The tailnet policy lets `tag:ci` reach only TCP 22 on the Emotiona server.
- A deploy passes only on exit 0 with a last line `activated <sha>-<artifact id> release=<sha> index-sha256=<hex>` that matches the commit and the hash of the archive's `EMOTIONA_INDEX_PAGE`. That job variable is the one place naming the index page; it becomes `web/sign-in.html` when signed-out visitors get the sign-in page.
- Lint the workflow with `actionlint`, ignoring only its unknown-key error for `queue`, which actionlint 1.7.12 predates.

### Slice 5: Accounts and sign-in

- **Status:** merged in #38
- **Depends on:** Slice 1, solar-ridge/3
- **Merge:** after testing

Emotiona requires a signed-in account. Accounts (argon2id hashes) and sessions (SHA-256 token hashes) live in SQLite in `EMOTIONA_DATA_DIR`. Signed-out visitors get only a separate sign-in page and its own files, and Studio's pages, code and API need a session. The [service README](../../apps/emotiona/api/README.md) documents sign-in, the account commands and the static-file rules.

Rules:

- `EMOTIONA_DATA_DIR` is required, must exist, and must not overlap `EMOTIONA_STATIC_DIR`. Create accounts with `emotiona-api create-root <name>` (it refuses once a root exists) and `create-member <name>`, with the password on stdin.
- Every `/api` path except `GET /api/health` and `POST /api/auth/login` needs a session and answers 401 `unauthenticated` without one. New API routes are covered automatically.
- Requests other than GET, HEAD and OPTIONS to `/api` need `Content-Type: application/json` and an `Origin` whose authority equals `Host`, or they get 403 `forbidden_origin`. A proxy in front must forward the original `Host`.
- The session cookie is `__Host-emotiona_session` with `Path=/`, `HttpOnly`, `Secure` and `SameSite=Strict`. Sessions end after 12 idle hours or 7 days.
- Sign-in failures are limited to 5 per username and 20 per client address in 15 minutes. `CF-Connecting-IP` counts only from a loopback peer. Unknown, wrong and disabled accounts get the same 401 `invalid_credentials`.
- Studio builds two Vite entries with a manifest. Only `sign-in.html` and its manifest import closure are public, and the sign-in entry must not import Studio modules. A signed-out page request gets `sign-in.html` with `no-store`, a Studio asset gets 404, and `/.vite/` is never served.
- Release and deploy checks compare a signed-out `/` with `web/sign-in.html`. `activate-release.sh` reports that hash as `index-sha256`, and the deploy job sets `EMOTIONA_INDEX_PAGE: web/sign-in.html`.
- E2E runs through `apps/studio/e2e/run.ts`, which creates `studio-root`, `studio-member` and `studio-guest` with the password `test`. Specs run signed in through the `setup` project's saved state.

### Slice 6: Admin accounts

- **Status:** merged in #53
- **Depends on:** Slice 5
- **Merge:** after testing

The root account manages accounts from Studio's **Accounts** page: it lists them, adds members with an initial password, disables and enables them, resets passwords and signs them out everywhere. Every account changes its own password from **Your account**. The routes sit under `/api`, so Slice 5's session gate and origin rule cover them. The [service README](../../apps/emotiona/api/README.md#account-management) documents the endpoints.

Rules:

- Admin routes live under `/api/admin`. The guard answers 403 `forbidden` to a session that is not root on any `/api/admin` path, however it is spelled, and each admin handler checks the role again.
- The store refuses every admin change to a root account with `root_protected`, and no code path changes an account's role. Root changes its own password through `POST /api/auth/password`.
- Disabling an account, resetting its password and revoking its sessions delete its sessions in the same transaction. Enabling never revives them. A self change needs the current password, deletes the account's other sessions and keeps the current one.
- Schema version 2 adds `accounts.credential_version`. Disabling, enabling, resetting, revoking and changing a password bump it in the same transaction. A sign-in or self change commits only when the version still equals the one it verified, so a sign-in that raced a change gets 401 `invalid_credentials` and a password change gets 409 `credentials_changed`.
- Wrong current passwords count against the sign-in attempt limit for the username and the address. An invalid new password is refused first and costs no attempt.
- Request bodies are JSON objects of at most 4 KiB with exactly the documented fields, or 400 `invalid_request`. Wrong methods get a JSON 405 `method_not_allowed`, and an invalid or undecodable `{username}` gets a JSON 404 `account_not_found`. Usernames and passwords follow `create-member`'s rules. Responses carry `no-store`, and no log line holds a password, token or body.
- Members never see the **Accounts** header entry. At 420 px and below the header entries show icons only, and the header fits at 320 px.
- E2E `admin.spec.ts` creates its own members with per-project, per-run names and never changes the passwords of the shared `studio-*` accounts.

### Slice 7: Back up the accounts database

- **Status:** merged in #68
- **Depends on:** Slice 5
- **Merge:** on green

`litestream.service` replicates `accounts.sqlite3` continuously to the private Cloudflare R2 bucket `emotiona-backups` as its own user, `emotiona-backup`, with a daily snapshot kept for 30 days. `deploy/vps/install-backup.sh` installs a pinned Litestream, its units and its credentials, and `restore-backup` restores a checked scratch copy and swaps it in under the deploy lock. On the VPS, restores matched their sources row for row, point-in-time restores returned the earlier state, the API kept signing in and writing with Litestream attached, and the R2 token reached only its own bucket. The [backup runbook](../../deploy/vps/BACKUP.md) covers installation, settings, cost and restores.

Rules:

- The R2 credentials live only in `/etc/emotiona/litestream.env` (0600, root). The token is Object Read & Write on `emotiona-backups` alone. Keep it out of Git, GitHub, pull requests and logs, and rotate it by rerunning the installer with `--credentials` and `--endpoint`.
- Litestream runs as `emotiona-backup` with the supplementary group `emotiona`, never as `emotiona`, so the API cannot read its environment. Its metadata lives in `/var/lib/emotiona-backup`. `backup-prepare` sets the database, `-wal` and `-shm` to 0660 as `emotiona` before each start, and `litestream.path` starts the service once the database exists. Keep `emotiona` as the only other member of that group.
- `install-backup.sh` owns `/usr/local/bin/litestream`, `/etc/emotiona/litestream.yml`, `/etc/emotiona/litestream.env`, `backup-prepare`, `restore-backup` and both units, and leaves `install.sh`'s files alone. Upgrade Litestream by changing its pinned version and both SHA-256 values together.
- The service must keep the database in WAL mode in `/var/lib/emotiona/data`. New tables in `accounts.sqlite3` are backed up without changes.
- `monitor-interval` and `sync-interval` are 10 s, so a lost server loses about 20 seconds of changes, and the worst case stays inside R2's free operations. Snapshots run every 24 h and are kept 720 h. Revisit these if usage approaches the free tier or the database nears a few hundred megabytes.
- Restore only with `restore-backup preview` and then `apply <path> <sha256>`. `preview` restores as root into a root-only directory on the data filesystem, and `apply` holds `/run/lock/emotiona-activate.lock`, installs only that file with the previewed SHA-256 by rename, changes owner and mode only inside that root-only directory, stops the app before Litestream, refuses while any unit or open descriptor still holds the database, keeps the replaced files with a journal, and rolls back on failure or interruption. On a fresh server, restore before the app first starts.

### Slice 8: Open emotiona.app

- **Status:** merged in #70
- **Depends on:** Slice 4, Slice 6, solar-ridge/3
- **Merge:** on green

emotiona.app serves the signed-in Studio through the Cloudflare Tunnel, and every green `main` release deploys by itself. The deploy job orders releases by recorded activations, so a stream of merges cannot starve deploys and an older release never replaces a newer live one. After activation, the job checks the public site. The root account `dylanh` exists. A broken release rolled back by itself on production after about 30 s of 502s. The largest allowed run took about 1 s through the tunnel.

Rules:

- A deploy skips only when a newer runtime commit already has a pending deploy job, or when a newer release is live. A newer commit that changes only documentation never causes a skip.
- The live release is the run whose `Record the activation` step finished last. Do not rename that step. Activations done by hand on the VPS are not recorded there.
- Re-run `deploy/vps/install.sh` from the PR head just before merging a PR that changes `deploy/vps/`. Until then, the deploy fails with exit 3 against the installed manifest.
- The deploy job exits 3 for a stale server setup, 4 for a failed public check (the release stays live) and 5 for a GitHub API failure while ordering.
- `deploy/vps/cloudflared.yml` is the tunnel config without credentials. Keep the catch-all 404 last, and never override the Host header.
- A release that fails health causes up to ~30 s of 502s before automatic rollback.

### Slice 9: Health-check a release before it takes traffic

- **Status:** merged in #110
- **Depends on:** Slice 8
- **Merge:** on green

Before it switches `current`, `activate-release` runs the new release as the transient unit `emotiona-preflight.service` on `127.0.0.1:8081`. The unit runs as `emotiona` with `emotiona.service`'s sandboxing, the production env file, and the release's own static dir and SHA. `/api/health` must report the release, and a signed-out `/` must equal its `web/sign-in.html`. The unit is always stopped before anything else happens. A release that fails exits 1 and never takes traffic. In the production rehearsal on 2026-12-15, a release whose binary exits 1 failed in about 2 s with only 200s from emotiona.app, and `current`, `ready-release` and the API process stayed unchanged. #70's rehearsal of the same failure caused about 31 s of 502s. The [deploy README](../../deploy/vps/README.md#activation) describes the steps.

Rules:

- A pre-flight failure leaves `current`, `ready-release` and the live service unchanged. It exits 1, and its last stderr line is `pre-flight of <id> failed: <reason>; nothing changed`, after the run's journal tail. Only a release that passes the pre-flight and then fails after the switch can still cause up to ~30 s of 502s before rollback.
- Startup migrations run against the live database during the pre-flight and may commit even when it fails. Schema changes must stay compatible with release N-1, both for the release still serving and for the rollback target.
- The pre-flight's sandboxing mirrors `emotiona.service` line for line, in order, and a test enforces it. Change both together.
- Keep port 8081 free on the VPS. A listener there, a running `emotiona-preflight` unit or an unknown unit state fails the pre-flight without touching them. Only an `inactive` or `failed` leftover is cleared.
- One deadline (30 s) covers the pre-flight. Cleanup has its own bounded budget and escalates from stop to SIGKILL on its own unit. `RuntimeMaxSec` stays above both, and the whole activation stays within `deploy.sh`'s SSH timeout. A cleanup that cannot confirm the unit stopped fails the activation and never switches.
- The journal tail is selected by a per-run `EMOTIONA_PREFLIGHT_RUN` field. It is printed unfiltered because the API never logs its configuration or secrets, so keep it that way.

### Slice 10: Guard release ordering on the server

- **Status:** merged in #316
- **Depends on:** Slice 8
- **Merge:** on green

`deploy-command` and `activate-release` enforce monotonic release ordering on the VPS using `/opt/emotiona/active-order` (`<order> <sha>`), closing #70's SSH-drop gap when no GitHub marker is written and health is unreadable. `deploy.sh` computes the reachable commit count (`git rev-list --count "$GITHUB_SHA"`) from a full checkout (`fetch-depth: 0` in `.github/workflows/ci.yml`), passes `order=<n>`, and treats server refusal of older or rolled-back releases as a clean skip with a warning. Operators keep explicit `force` and `order=<n> force` overrides for manual rollbacks and floor repairs. The [deploy README](../../deploy/vps/README.md#activation) and [CI deploy README](../../deploy/ci/README.md#ordering-rules) document the protocol and exit codes.

Rules:

- The forced command accepts only `activate <sha>-<artifact id> order=<n>`, `activate <sha>-<artifact id> force`, or `activate <sha>-<artifact id> order=<n> force` (`<n>` is a 1–18 digit positive integer without leading zeros). Anything else exits 126.
- `activate-release` checks `/opt/emotiona/active-order` under the lock before reading stdin or running pre-flight. Without `force`, it exits 66 when `order < active_order` or when `order == active_order` for the recorded SHA while `current` points to a different commit (blocking stale retries after a manual rollback), and exits 67 when `order == active_order` for a different commit SHA.
- `/opt/emotiona/active-order` is written, fsynced, and renamed atomically only after post-switch verification and readiness succeed, so pre-flight failures and rollbacks never advance it. A corrupt file fails closed with exit 1 until repaired with `order=<n> force`; a symlink or non-regular path is refused even with `force`.
- Plain `force` preserves the existing `active-order` floor (blocking stale queued CI runs and retries of a rolled-back commit while letting the next `main` merge deploy past it). Use `order=<n> force` to explicitly set, advance, or repair the floor.
- `deploy.sh` refuses shallow checkouts (`fetch-depth: 0` is required in the `deploy` job), emits a `::warning::` and skips with exit 0 (no `activated=true`, no helper exit 3) on server exit 66, and fails on exit 67.
- Protocol changes to the forced command require draining the deploy queue, running `deploy/vps/install.sh` from the PR head, and merging immediately.

### Slice 11: Drill restores without touching live data

- **Status:** merged in #319
- **Depends on:** Slice 7
- **Merge:** on green

`restore-backup drill` performs a non-destructive restore verification against the live database. Under `/run/lock/emotiona-activate.lock`, it requires `litestream.service` to be active, stops `emotiona.service`, waits for Litestream to flush (default 25 s, configurable with `--flush-seconds`), stops `litestream.path` and `litestream.service`, checks open holders, copies the stopped live database and `-wal` into a root-only drill directory without opening live files in SQLite, restores the latest R2 backup through a named, bounded transient unit (`emotiona-restore-drill.service`, default 120 s timeout), immediately restarts all previously active units, and compares integrity plus a canonical schema and full-row SHA-256. The [backup runbook](../../deploy/vps/BACKUP.md#drill-restores-without-touching-live-data) documents the steps and expected downtime.

Rules:

- `restore-backup drill` holds `/run/lock/emotiona-activate.lock` (exit 75 if held), requires root, `python3`, an active `litestream.service`, and regular non-symlink paths for the data directory, `accounts.sqlite3`, `-wal`, and `-shm`. It sweeps stale `drill-*` directories under the lock without touching `apply`'s stamped directories.
- The drill itself never opens or modifies live files in `/var/lib/emotiona/data`. It copies `accounts.sqlite3` and `-wal` with `dd iflag=nofollow,nonblock` into `/var/lib/emotiona-restore/drill-<stamp>.<rand>/live/`, verifies file metadata stayed unchanged and re-checks holders, and runs WAL replay and hashing only on that root-only copy.
- `litestream restore` runs in the named transient unit `emotiona-restore-drill.service` with `UMask=0077`, `EnvironmentFile=/etc/emotiona/litestream.env`, and `RuntimeMaxSec` (default 120 s). On completion, timeout, error, or signal (`SIGINT`, `SIGTERM`, `SIGHUP`), `drill` stops and confirms that unit is inactive/failed before removing its drill directory, and restarts every previously active unit in start order.
- Canonical comparison checks `PRAGMA integrity_check`, the `accounts` table, `PRAGMA user_version`, `PRAGMA application_id`, all non-`sqlite_` schema objects, and all rows of every non-`sqlite_` table using raw-byte `TEXT` handling (so `TEXT` stays distinct from `BLOB` and invalid UTF-8 never leaks row contents in exceptions). Mismatches fail with exit 1 and report only table names, row counts, and hashes.
- Re-run `deploy/vps/install-backup.sh` on the VPS to install updates to `restore-backup.sh`; `install.sh`'s deploy manifest does not cover backup scripts.

### Dev instance and Promote

Slices 12 to 18 (proposed on 2026-12-19) have all merged. Green `main` releases deploy automatically to dev, and production changes only through the manual Promote workflow.

Decision 10 applies to every pull request that changes `deploy/vps/`: re-run production's `install.sh` from the pull request head just before merging, and also re-run `install.sh --instance dev` before merging a change to any file in dev's manifest. Re-run `install-backup.sh` for backup script changes (which the manifest does not cover), and apply tunnel config changes with the runbook steps.

#### Shared-server contract

Slice 12 owns this contract and copies it into `deploy/vps/README.md`. Folkstead's runbook carries the same contract. A change to it needs a pull request in both repositories.

Loopback ports:

- Emotiona production 8080, and its pre-flight 8081 (as today).
- Emotiona dev 8090, and its pre-flight 8091.
- Folkstead production 3082. It checks readiness on 3082 itself and uses no pre-flight port.
- 3081 stays reserved for Virtue Crew.

Unix users:

- Emotiona production keeps `emotiona`, `emotiona-deploy` and `emotiona-backup`.
- Emotiona dev uses `emotiona-dev`, `emotiona-dev-deploy` and `emotiona-dev-backup`.
- Folkstead uses `folkstead`, `folkstead-deploy` and `folkstead-backup`. Folkstead's plan owns them.

Tunnel hostnames, all on the one existing tunnel:

- `emotiona.app` and `www.emotiona.app` go to 8080.
- `dev.emotiona.app` goes to 8090.
- `folkstead.app` and `www.folkstead.app` go to 3082.
- The catch-all 404 stays last.
- `android.folkstead.app` never gets a tunnel hostname or a DNS record.

R2 buckets, each with a token scoped to that bucket alone: `emotiona-backups` (production), `emotiona-dev-backups` (dev) and `folkstead-backups`.

Resource caps, set in each unit:

- Emotiona production: `CPUWeight=100` (explicit) and `MemoryMax=1G`.
- Emotiona dev: `CPUWeight=20`, `CPUQuota=100%`, `MemoryMax=768M` and `MemorySwapMax=128M`.
- Folkstead production: `CPUWeight=100` and `MemoryMax=512M`.
- Each Litestream service: `MemoryMax=256M`.

Rules:

- The Emotiona repository owns `/etc/cloudflared/config.yml`. `deploy/vps/cloudflared.yml` is its canonical copy and lists every app's hostnames. Folkstead adds or changes its ingress through a small pull request to this repository, which its runbook links.
- To apply a tunnel change, back up the installed file, run `cloudflared tunnel ingress validate` on the new one, install it and restart `cloudflared`. There is no hot reload, so every restart briefly drops the tunnel for every app on the server, Emotiona and Folkstead alike. Apply changes at a quiet time, and tell the other app's owner first.
- The owner adds each hostname's Cloudflare DNS route.
- The server has one 2 GB `/swapfile` with `vm.swappiness=10`. Whichever slice runs first, in either repository, creates it idempotently. Both runbooks check that it is there.
- Each app's CI joins the tailnet with its own deploy user and forced command. The tailnet policy still lets `tag:ci` reach only TCP 22 on the server.

#### Memory budget

On 2026-12-19 the server used about 610 MB, with 3.2 GB available. `emotiona.service` peaked at 71 MB and Litestream at 53 MB, and CPU pressure was low (PSI `some avg300` 0.05).

The caps are ceilings, not reservations. Production 1 GB, dev 768 MB, Folkstead 512 MB, three Litestream services at 256 MB each and about 600 MB for the system add up to about 3.6 GB, nearly all of the server's 3.8 GB. Each deploy briefly runs a second copy of the app as its pre-flight. A dev deploy and a manual Promote can still overlap and briefly add another 1 GB and 768 MB of ceiling, about 5.4 GB in all. That is more than the server has, and it is acceptable only because real use is about 1.1 GB and the swap file is the cushion. Dev's `MemorySwapMax` keeps dev from filling that swap. If real use grows toward the ceilings, lower dev's cap first, then consider the VPS upgrade in decision 17.

### Slice 12: Shared-server baseline

- **Status:** merged in #470
- **Merge:** after testing

`install.sh` establishes shared swap and applies swappiness immediately. The production unit and its pre-flight share explicit resource controls. The [VPS runbook](../../deploy/vps/README.md#shared-server) documents the shared-server contract and memory budget.

Rules:

- The shared host uses one active `/swapfile` of at least 2 GiB and `vm.swappiness=10`. Either app installer can establish it and preserves an existing conforming swapfile. Emotiona's installer stops on conflicting swap setups.
- Keep production and its pre-flight at `CPUWeight=100` and `MemoryMax=1G`. Each Litestream service has `MemoryMax=256M`.
- Emotiona owns the shared tunnel configuration in `deploy/vps/cloudflared.yml`. App ingress changes go through this repository and use explicit IPv4 loopback targets. Back up and validate the configuration before a coordinated restart, which briefly drops traffic to every app on the host.

### Slice 13: Run a dev instance on the server

- **Status:** merged in #477
- **Merge:** after testing
- **Depends on:** Slice 12

`install.sh --instance dev` installs an isolated dev service and deploy account on the shared VPS. Dev uses the same forced-command protocol and activation checks as production. The [VPS runbook](../../deploy/vps/README.md#dev-instance) covers installation and the owner rehearsal.

Rules:

- Installed helpers resolve their own location with `readlink -f`. Use `/usr/local/lib/emotiona` for production and `/usr/local/lib/emotiona-dev` for dev. Any other directory exits 64 before the lock or stdin. Each instance has its own deploy user and fixed paths for its environment, data, release tree, ordering floor and lock.
- The dev service and its transient pre-flight listen on IPv4 loopback ports 8090 and 8091. Both use the same sandboxing and caps in the same order, including `CPUWeight=20`, `CPUQuota=100%`, `MemoryMax=768M` and `MemorySwapMax=128M`.
- Dev's manifest lists `activate-release.sh`, `deploy-command.sh`, `emotiona-dev.service` and `install.sh` in that order. Extend decision 10 by running `install.sh --instance dev` from the PR head before merging changes to any of these files, alongside the production installer run.
- Both installer runs use the explicit `swapon --show=NAME,TYPE` column list to recognize a conforming active `/swapfile` on reruns.
- Use test data and the password `test` for dev accounts. Create the dev root as `emotiona-dev` using its own data directory.

### Slice 14: Back up dev to its own bucket

- **Status:** merged in #483
- **Merge:** after testing

Rules:

- Install dev backup with `install-backup.sh --instance dev` and a credentials file for a token scoped to `emotiona-dev-backups`. The installer rejects a dev configuration that names the production bucket. Production's token stays scoped to `emotiona-backups`.
- Dev has its own Litestream user, units, configuration and state. It uses 60-second monitor and sync intervals, seven-day snapshot retention and a 256 MiB memory cap.
- The restore helper selects the instance from its installation directory. Dev uses its own restore directory, drill unit and activation lock. The installer defaults to production.

### Slice 15: Route dev.emotiona.app

- **Status:** merged in #475
- **Merge:** after testing
- **Depends on:** Slice 12

The shared tunnel routes dev.emotiona.app to the dev service and keeps production on its own port.

Rules:

- Route emotiona.app and www.emotiona.app to `http://127.0.0.1:8080`, and dev.emotiona.app to `http://127.0.0.1:8090`.
- Keep the catch-all 404 last; there is no www.dev hostname. Apply changes using the coordinated tunnel runbook.

### Slice 16: Deploy main to dev

- **Status:** merged in #484
- **Merge:** after testing
- **Depends on:** Slice 13, Slice 15

Main releases can deploy independently to dev and production. The dev job uses its own queue and activation history and runs when the repository variable `EMOTIONA_DEV_DEPLOY_ENABLED` is true. Main release artifacts and the provenance for verified dev activations are retained for 90 days so Promote can identify and verify the exact build.

### Slice 17: Promote a dev build to production

- **Status:** merged in #489
- **Merge:** after testing
- **Depends on:** Slice 16

The manual Promote workflow reuses the release artifact from a verified dev activation. It checks provenance and archive contents before sending the release to production and confirms the public SHA and sign-in page afterward. Production's ordering guard rejects older releases unless the owner supplies an explicit SHA with `allow_older`.

**Verify** After merging, Promote the SHA already on production. The server re-checks the same activation ID without restarting and the public check passes. Then set `EMOTIONA_DEPLOY_ENABLED` to `false`, merge a runtime change and wait for dev to verify it. Promote that release and confirm production reports the new SHA and serves its sign-in page. Set the variable back to `true`. Both runs must pass before Slice 18.

### Slice 18: Stop deploying main to production

- **Status:** merged in #504
- **Merge:** after testing
- **Depends on:** Slice 17

Pushes to main deploy only dev. CI compares docs-only pushes against dev's live release. Production moves through the manual Promote workflow, which can also roll back to an explicit verified SHA with `allow_older` while its artifacts are retained.

Merge after the production queue drains and the latest main release is live on both dev and production. After merge, delete the `EMOTIONA_DEPLOY_ENABLED` repository variable. The production ordering floor carries over.

**Verify** After merging, confirm a main push deploys dev while production stays on its current release. Confirm the next Promote moves production to the verified dev release.

## Considered and set aside

- **Cloud Run, Firebase Hosting and Cloudflare Workers.** Request timeouts, cookie limits or the lack of a safe home for SQLite rule them out, as the hosting research found. A small VPS also fits decision 1's budget.
- **Tailscale SSH for deploys.** Its check mode requires browser reauthentication, which blocks unattended deploys. The server uses OpenSSH, reachable only on the tailnet.
- **Pulling releases on the server.** Having the server poll GitHub for releases would need a GitHub token on the server and would leave CI blind to failures. Pushing from CI reports the outcome on the merge's run, as Folkstead's deploys do.
- **Approving each production deploy in its run (decision 12, 2026-12-19).** Required reviewers on `production` would pause every `main` run. Only the newest run could usefully ship, and every merge would need testing again before approval.
- **Promoting by version tag (decision 12, 2026-12-19).** A tag would trigger a new build, so production would not run the bytes that were tested on dev.
- **A second server for dev (decision 16, 2026-12-19).** The current server has room for dev with systemd caps, and one server stays inside decision 1's budget.
- **Storing dev builds as release assets (decision 9, 2026-12-19).** The repository is public, so a release asset would publish the Studio code to anyone, which breaks "Hide the code too".

## Risks

- **Two cores, long runs.** A heavy run can starve requests or exceed Cloudflare's proxy timeout. Slice 1 caps concurrent runs and measures the largest run. Slice 8 retests through the tunnel.
- **Two slices edit the CI workflow.** Slices 2 and 4 here and ci-performance/3 all change `.github/workflows/ci.yml`. Each keeps the required `check` name, and the later pull request adapts to the earlier one.
- **The CI path into the tailnet.** A leaked CI credential could reach the server. The tag policy limits it to SSH on one host, and the forced command limits that to activating a release whose SHA matches. Production's credentials live only in the `production` environment, and dev's, from Slice 16, only in the `dev` environment. Each instance has its own deploy key and forced command.
- **A shared two-core server.** Emotiona production, Emotiona dev and Folkstead share 2 vCPUs. Dev's `CPUWeight=20` and one-core `CPUQuota` keep a heavy dev run from starving production, but production can still slow down while dev runs at its ceiling. A long run on dev can also hit dev's memory cap and restart dev.
- **Memory ceilings above the RAM.** The caps add up to more than the server has during a deploy's pre-flight. Real use is about 1.1 GB, and the 2 GB swap file absorbs a spike. Watch `free -m` and the units' `MemoryPeak` after each new app moves in.
- **One tunnel config for two repositories.** `/etc/cloudflared/config.yml` serves every app, and a restart drops all of them for a moment. A bad edit from either repository could take down both sites. Validate before every install, keep a backup and restart at a quiet time.
- **Production data isolation.** Dev runs beside production without touching production's paths or data. Each change to `deploy/vps/` re-runs production's installer first (decision 10), and tests check that the dev helper never touches a production path. Dev never receives a copy of production data.
- **Release artifacts are downloadable.** On a public repository any signed-in GitHub user can download a run's artifacts, including the Studio code in the release archive. Slice 16 extended artifact retention from 7 to 90 days so Promote can reuse verified dev builds. If that exposure starts to matter, the fix is to keep archives on the server instead.
- **No alerting on production.** Nothing pages the owner when emotiona.app is down between deploys. This was already true and is out of scope here. A small uptime check could be a later slice.
