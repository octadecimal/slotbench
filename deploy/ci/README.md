# CI deploy

The `deploy_dev` job in [.github/workflows/ci.yml](../../.github/workflows/ci.yml)
activates green `main` releases on [dev.emotiona.app](https://dev.emotiona.app).
It joins the tailnet as an ephemeral node tagged `tag:ci` and streams the
release archive over SSH to the dev forced command.

Production releases go through [Promote](../../.github/workflows/promote.yml).
In GitHub Actions, run **Promote** from `main`. Leave `sha` blank to promote the
release live on dev, or enter the full SHA of a verified dev release. The
workflow checks dev's provenance and deploys the same archive to production,
then verifies the SHA and sign-in page at emotiona.app. The archive and dev
provenance expire after 90 days, which limits builds available for promotion.

To roll production back, run **Promote** from `main` with the full SHA of the
older verified dev release and enable `allow_older`. The archive and provenance
must still be available. Verify the SHA at `https://emotiona.app/api/health`
after the run succeeds.

[Animatica and Mechanaria](../../libs/shared/hosted-app/README.md) use the same
SSH-only `tag:ci` grant with a separate OIDC identity, key and environment.
Their deployment switch is `SLOTBENCH_APPS_DEPLOY_ENABLED`. The setup below
applies to Emotiona.

## Owner setup

Do these once, in this order. Nothing here goes into Git. The tailnet policy
comes first, so the OAuth client never exists while `tag:ci` could reach more
than SSH on the server.

### 1. Narrow the tailnet policy

Before adding anything, make sure no rule would also apply to `tag:ci`:

- **Allow-all rules.** The default policy has a grant with `"src": ["*"]` and
  `"dst": ["*"]`. `*` includes tagged nodes, so `tag:ci` could then reach every
  port on every machine. Narrow its `src` to `autogroup:member` (or to named
  users).
- **Other rules naming tags.** Any rule whose `src` is `autogroup:tagged`, `*`,
  or a group that contains `tag:ci` also applies to CI nodes.
- **SSH rules.** CI uses OpenSSH, not Tailscale SSH. No entry in the `ssh`
  section should list `tag:ci` or `*` as its source.
- **Tailnet Lock.** If Tailnet Lock is on, the OAuth client cannot add nodes;
  tell the coordinator, because the job would need a pre-signed key instead.

### 2. Add the CI rule

Add the following to the tailnet policy file, merging each key into the one
that already exists, and save. The server is named by its tailnet IP through a
`hosts` alias, so the rule cannot match any other machine.

```jsonc
"tagOwners": {
  "tag:ci": ["autogroup:admin"],
},
"hosts": {
  "emotiona-vps": "100.69.210.5",
},
"grants": [
  // GitHub Actions deploys reach only SSH, over TCP, on the Emotiona server.
  { "src": ["tag:ci"], "dst": ["emotiona-vps"], "ip": ["tcp:22"] },
],
"tests": [
  {
    "src": "tag:ci",
    "accept": ["100.69.210.5:22"],
    "deny": ["100.69.210.5:80", "100.69.210.5:443", "100.69.210.5:8080"],
  },
],
```

The `tests` block makes the save fail if `tag:ci` can reach the server's web
ports, which catches an allow-all rule that step 1 missed.

### 3. Tailscale OAuth client

Only after the policy above is saved, open **Settings → Trust credentials**
(OAuth clients) in the Tailscale admin console and create a client for GitHub
Actions:

- **Scope:** `auth_keys` with write access. Grant no other scope.
- **Tags:** `tag:ci` only.

Copy the client ID and secret into the GitHub environment in step 4. The job
uses `tailscale/github-action` v4.4.0, pinned to commit
`064b10558093f38325e838ddea35486bdc6b1d5c`. It creates an ephemeral,
pre-approved node for each run and logs it out when the job ends, so CI nodes
disappear from the machine list by themselves.

### 4. GitHub `production` environment

In the repository's **Settings → Environments**, create `production`:

- **Deployment branches and tags:** "Selected branches and tags", with the
  single rule `main`. Pull request runs then cannot read its secrets.
- **Required reviewers and wait timer:** none. Promote is the only workflow that uses this environment.

Environment secrets:

| Secret                    | Value                                                             |
| ------------------------- | ----------------------------------------------------------------- |
| `TS_OAUTH_CLIENT_ID`      | The OAuth client ID from step 3.                                  |
| `TS_OAUTH_SECRET`         | The OAuth client secret from step 3.                              |
| `EMOTIONA_DEPLOY_SSH_KEY` | The whole private key file `~/.ssh/emotiona_deploy_ed25519`.      |

Set the key from a file so it is never printed or pasted:

```sh
gh secret set EMOTIONA_DEPLOY_SSH_KEY --env production < ~/.ssh/emotiona_deploy_ed25519
```

The key must have no passphrase. Its public fingerprint, from
`ssh-keygen -lf ~/.ssh/emotiona_deploy_ed25519.pub`, is
`SHA256:h3fma2jbyopf62Jw8msEjAOzKXkzUP4o6IL2+bAYZWU`.

Environment variables (not secrets, because neither value is sensitive):

| Variable                      | Value                                                        |
| ----------------------------- | ------------------------------------------------------------ |
| `EMOTIONA_DEPLOY_HOST`        | `100.69.210.5`                                               |
| `EMOTIONA_DEPLOY_KNOWN_HOSTS` | One line: `100.69.210.5 ssh-ed25519 <base64 host key>`       |

Get the known-hosts line from a machine on the tailnet and check its
fingerprint before saving it:

```sh
ssh-keyscan -t ed25519 100.69.210.5 2>/dev/null > emotiona-known-hosts
ssh-keygen -lf emotiona-known-hosts
# Must print: 256 SHA256:inKH0aEzcHCWEF6mM2DBGQVf/9Mxl+MePXpccvpW/8Y 100.69.210.5 (ED25519)
gh variable set EMOTIONA_DEPLOY_KNOWN_HOSTS --env production < emotiona-known-hosts
```

SSH runs with strict host key checking against that line only.

### 5. GitHub `dev` environment

Allow only `main` and leave reviewers and wait timers unset for automatic dev
deploys. Set `TS_OAUTH_CLIENT_ID` and `TS_OAUTH_SECRET` in the environment, and
set `EMOTIONA_DEV_DEPLOY_SSH_KEY` to the dev deploy account's private key.
Set `EMOTIONA_DEV_DEPLOY_HOST` and `EMOTIONA_DEV_DEPLOY_KNOWN_HOSTS` for the VPS,
using the same host and host key verification described above.

### 6. The dev switch

`EMOTIONA_DEV_DEPLOY_ENABLED` is a **repository** variable, not an environment
variable, because the job's `if` is evaluated before the environment loads.
Set it to `true` to enable automatic dev deploys.

## How the job runs

The job runs only on pushes to `main`, after `release` succeeds, when
`EMOTIONA_DEV_DEPLOY_ENABLED` is `true`. Runs share the `emotiona-dev`
concurrency group with `queue: max`, so they wait in order instead of
cancelling each other. [`deploy.sh`](deploy.sh) does the work. The steps are:

1. **Check deploy order** (`deploy.sh current`) decides whether this run may
   deploy. It runs before the job downloads the release or joins the tailnet.
2. **Download the release** and **Join the tailnet**.
3. **Activate the release** (`deploy.sh activate`) checks that the archive's
   `release.txt` is the commit, hashes the archive's `web/sign-in.html`, and
   computes the monotonic ordering key from the full Git checkout
   (`git rev-list --count "$GITHUB_SHA"`, refusing shallow clones).
   It writes the key to a private temporary directory that is deleted on exit,
   applies the ordering rules again, and streams the archive to
   `activate <sha>-<artifact id> order=<n>` with strict host key checking and a
   300-second limit.
4. If the server refuses the release as older than the active one (or as a retry
   of a manually rolled-back commit, exit 66), `deploy.sh` emits a `::warning::`
   and skips cleanly with exit 0 and no `activated=true`, without failing on a
   setup-manifest difference. It fails on any other non-zero activation status,
   naming it: 1 failed its pre-flight check, had a corrupt/invalid
   `active-order`, or failed and rolled back, or had no previous release, 2
   rollback failed, 64 usage, 65 archive rejected, 67 same-order commit
   conflict, 75 lock held, 126 refused, 255 SSH failure. On 0 it requires
   the last line to be
   `activated <sha>-<artifact id> release=<sha> index-sha256=<hex>`, with the
   hash of the archive's `web/sign-in.html`. It writes `activated=true` to the
   step outputs as soon as the last non-blank stdout line is that result line for
   this commit and artifact, whatever ssh returned (the line is only printed
   after the server activated, so an ssh drop with status 255 after it still
   means live), before the setup check and before the index hash comparison.
   Those checks then run and may still fail the step, with the status-specific
   exit for a non-zero ssh status.
5. **Record the activation** runs when `activated` is `true`, even if the
   activate step failed afterwards (`if: !cancelled() && ...`). It does nothing
   but succeed; its name is a contract (see rule B).
6. **Check dev.emotiona.app** (`deploy.sh public`) polls `$PUBLIC_URL`
   (`https://dev.emotiona.app`) from the runner until the site serves this release,
   for up to 90 seconds with a 5-second pause (`PUBLIC_CHECK_TIMEOUT` and
   `PUBLIC_CHECK_INTERVAL` change both; whole seconds without a leading zero).
   Each attempt needs `GET /api/health` to return exactly
   `{"status":"ok","release":"<sha>"}` and a signed-out `GET /` to hash to the
   archive's `web/sign-in.html`, both in the same attempt. Requests send
   `Cache-Control: no-cache`. Time left is read before every request and sleep,
   each request is capped at it, and a success after the deadline counts as a
   failure.

### Ordering rules

A run skips only when a newer main commit's run already has a pending deploy
job, or when the active release is newer than this commit. Otherwise it deploys
its own commit even when main has moved, so a stream of merges cannot starve
deploys. An older release never replaces a newer active one. A skip exits 0,
says why, and writes no `ok=true`. `current` applies rule A, then rule B;
`activate` applies them again just before SSH. The concurrency group runs
deploy jobs one at a time, so the check just before SSH is effectively atomic
with the activation that follows it.

**Rule A: a newer pending deploy.** Among the other recent push runs of this
workflow on `main`, a run counts when its commit is ahead of ours (GitHub
compare API says `ahead`) and its `deploy_dev` job exists and has not completed
(`queued`, `waiting`, `pending`, `requested`, `in_progress`). A newer run that is
still in check or release has no deploy job yet and does not count. That is what
guarantees progress: its deploy job would queue behind ours in the
concurrency group. The skip message is
`Skipping <sha>: run <id> for newer main commit <sha2> has a pending deploy job.`

**Documentation-only newer commits never cause a skip.** For each newer candidate
whose deploy job is pending, the job reads the files changed between our commit
and the candidate (the compare API, `per_page=300`). If every changed path
(renames count both names) is non-runtime, the candidate is ignored and the job
goes on to the next one. Non-runtime is exactly what `documentPaths` in
`scripts/ci/route-table.mjs` lists: `**/*.md`, `docs/plans/mockups/*/*.html`
and images under `docs/` (`png`, `jpg`, `jpeg`, `gif`, `webp`, `avif`, `svg`).
`deploy.sh` keeps the same list in `DOCS_ONLY_GLOBS`, and a test compares the
two lists so they cannot drift. The check fails closed. A real runtime path,
an empty file list, or a list that may be cut short (300 or more files, the most
the API lists) counts as a runtime change, so the normal rule applies. A failed
compare call, a missing or malformed file list, or a glob that cannot be turned
into a pattern is exit 5, never a skip and never a guess.

**What a push runs.** The `hygiene` job works out once which jobs the push needs, and
every job reads that answer, called the route. Re-running failed jobs keeps it, even if
dev has changed since. `scripts/ci/route-table.mjs` lists the jobs and says how a new
product adds its own, and `scripts/ci/route.mjs` asks Nx what the push affects. A push
of documents alone runs only the quick checks. The run summary shows the route with the
reason for each job. `check` passes only if the route is valid, every job it names
succeeded and every other job was skipped.

**The workspace job.** `workspace`, or `workspace_trusted` with the shared cache, checks
Emotiona in up to three parts, each on its own runner. `workspaceParts` in
`scripts/ci/route-table.mjs` decides by a project's folder and whether it has a
`Cargo.toml`, so a new project needs no entry anywhere:

| Part | Projects | Also runs |
| --- | --- | --- |
| `rust-apps` | crates under `apps/`: the API and the chat worker | |
| `rust-libs` | every other crate: contract, core and export | the remote cache and Cargo cache tests |
| `web` | everything else: Studio, the consumer SDK and the chat scripts | the Studio cache tests and the list of browser tests |

Only parts with projects run. If a part doesn't run, the first part that does takes over
the tests in its last column. If Nx can't list the projects, one part named `all` checks
everything. `check` fails unless the parts together check each project and run each of
these tests exactly once, and it confirms every part's own result with GitHub. The Rust
parts of `workspace` and `workspace_trusted` restore one shared build cache, and only a
run that builds both apps saves it, because it then holds every package that any part
needs. The cache starts afresh when the root `Cargo.toml` changes, since that can change
how packages are compiled.

**Pushes that add no version.** This starts when `apps/emotiona/release-rule.json`
exists. Until then every push beyond documents releases. With the file,
[the version rule](../../scripts/release/README.md#version-rule) decides which
pushes get a version:

- A push that counts runs all of Emotiona's jobs, whatever Nx says, and builds and
  deploys a release.
- A push that does not count runs only what it affects, and skips `release` and
  `deploy_dev`, even while dev is behind.
- `check` works the answer out again from Git. It fails if a counted push has no
  release or an uncounted push has one.

An uncounted push cannot pick up a deploy that an earlier push missed. Instead,
`scripts/ci/undeployed.mjs` compares the live release with the newest commit that has a
version. If that commit is not live, the run warns and links the commit's CI run.
Re-run that run to deploy it, or let the next app change carry it along.

After a long series of uncounted pushes, Rule B may find no marker, because it stops
once it has read 100 other runs. The health cross-check then decides whether the live
release is newer. If health cannot be read either, the job goes ahead, and the
server-side ordering guard refuses an older release.

A push that counts can skip the Rust parts of the workspace job when Rust is known to
match the live release. That needs all of these:

- `EMOTIONA_DEV_DEPLOY_ENABLED` is `true`, and `$PUBLIC_URL/api/health` reports a live
  release that is an ancestor of `HEAD`.
- Something differs from that release, and Nx says that it affects no Rust project. A
  path that nothing covers counts as Rust.
- One push run of this workflow on `main` for the live commit passed both `check`
  and `release` in its latest attempt, according to the GitHub API
  (`scripts/ci/passing-run.mjs`). A release activated by hand without such a run
  doesn't count.

If any of them is false or can't be read, the Rust checks run. `deploy_checks` and the
from-source `release` build always run on these pushes.

**Rule B: never replace a newer active release.** The active release is the
`head_sha` of the run whose marker step finished last (by the step's
`completed_at`, not by when the run was created). The marker is a successful
step named `Record the activation` in the job `deploy_dev`, in any attempt of any
run (`jobs?filter=all`, every page of 100 jobs; a run whose pages never end, 100 full pages, is exit 5), including earlier attempts of
the current run. It only runs once `activate` saw the server report the
release. The runs of this workflow on `main` (`actions/workflows/<id>/runs`)
are paged, 100 at a time, until at least 100 other runs were seen or the pages
run out. If 10 full pages were read and fewer than 100 other runs were seen, the
history is incomplete and that is exit 5, not a deploy and not a skip. The search orders them by `updated_at`, keeps the latest
`completed_at` it finds, and stops
as soon as the next run was last updated before that time, because a run cannot
hold a marker that completed after its own last update. A rerun that activated
later wins by time, even when its run is older. If the latest-activated commit
is not also the newest commit among the markers seen, the job prints a warning
and still goes by activation time. With no marker in the runs it read, the job says
so and relies on the health cross-check and the server-side ordering guard below.
That is expected before the first activation, and after 100 or more runs that
activated nothing.

If the active commit is ahead of ours, the job skips with
`Skipping <sha>: the active release <sha2> is newer.` Equal or behind: deploy.
A commit that is diverged from ours, or unknown to the repository (compare
answers 404), is not treated as newer: deploy with a `::warning::`.

Why not the Deployments API? Every `deploy_dev` job, including a skipped one, ends
as a successful GitHub Deployment for `dev`, so it cannot say which
commit is actually live. The marker step can: it exists only when an activation
verified. Activations move forward in commit order because of this very rule, so
the marker with the latest time is the live release.

**Health cross-check.** The job also reads `$PUBLIC_URL/api/health` once (10
second limit, same user agent and no-cache header). If it returns exactly
`{"status":"ok","release":"<sha>"}` and that commit is ahead of ours, the job
skips with the same message. If it cannot be read the job only warns and goes by
GitHub. If it disagrees with the recorded activation the job warns about the
mismatch. A compare failure here is an API failure.

**Server-side ordering guard.** Even if the SSH connection drops after the server
activated a release but before the result line arrives (so no GitHub marker is
written) and `$PUBLIC_URL/api/health` is also unreadable, the server records
`<order> <sha>` in `/opt/emotiona-dev/active-order` after verification and refuses
older releases (or retries of a manually rolled-back commit) with exit 66 and
different commits at the same order with exit 67. `deploy.sh` emits a
`::warning::` and treats exit 66 as a clean skip (exit 0, no `activated=true`),
so an older queued run cannot replace a newer live release and `rerun-main.yml`
does not retry it; exit 67 fails the job loudly. Operators keep an explicit
`force` override on the forced command for manual rollbacks (see
`deploy/vps/README.md`, "Rolling back by hand").

**Unexpected values.** Run, job and step values are checked against allowlists,
and the whole value must match one entry (`queued in_progress` is rejected).
Status: `queued`, `in_progress`, `completed`, `waiting`, `requested`, `pending`.
Conclusion: `success`, `failure`, `cancelled`, `skipped`, `neutral`, `timed_out`,
`action_required`. A completed job has a conclusion; a job that is not completed
has none. A marker step is ignored only when it is provably unfinished: its
status is not `completed`, or it has no status and its job has not completed.
A completed step needs a valid conclusion; only `success` counts. A completed
job or step with a missing conclusion, a job with a status but a conclusion that
does not fit it, or any unknown value is exit 5, as is a failing command in this
path such as `sort`. A finished marker step inside a job that is still running
still counts: that is a normal activation in progress.

**Manual changes are not seen.** An activation or rollback done by hand on the
VPS (see `deploy/vps/README.md`, "Rolling back by hand") is not recorded in
GitHub. The health cross-check catches a live commit that is ahead of ours. After
a manual rollback to an older release, the guard still sees the older marker as
the latest activation and may deploy forward past the rollback. That is
accepted.

### Exit codes

Besides the activation statuses above:

| Code | Meaning                                                                        |
| ---- | ------------------------------------------------------------------------------ |
| 3    | The VPS setup differs from `deploy/vps/` at this commit (see below).           |
| 4    | `$PUBLIC_URL` did not serve this release before the deadline.                  |
| 5    | A GitHub API call failed or returned an odd value while checking deploy order. |

Exit 5 is never a skip and never a deploy: the job stops before SSH.

### The setup check (exit 3)

The helper's first output line is `helper deploy-vps sha256=<hash>`, the hash of
the manifest `install.sh` wrote on the server for `activate-release.sh`,
`deploy-command.sh`, `emotiona.service` and `install.sh`. `deploy.sh` builds the
same manifest from `deploy/vps/` at the deploying commit. The first line must
match exactly, and no further line may start with `helper `. The comparison
happens after activation: a mismatch fails the job with exit 3 and the new
release stays active. The fix is to re-run `deploy/vps/install.sh` from the PR
head just before merging a PR that changes `deploy/vps/`, then re-run the
deploy job. If a change alters the forced-command protocol (such as requiring
`order=<n>`), let the deploy queue drain, install from the PR head, and merge
straight away; a protocol mismatch fails before activation with exit 126 rather
than exit 3, so the release does not activate until the server setup is updated
and the deploy job is re-run. If activation also failed, the setup error is printed as an extra
line and the job exits with the activation status.

### When the public check fails

Exit 4 means the release is live and verified on the server; nothing is rolled
back. The step summary says `Activated <sha>, but public checks failed: <reason>`
and never says "Deployed". The step is expected to fail until the Cloudflare
Tunnel serves the app. Check these in order:

1. The tunnel: `cloudflared` on the VPS and the Cloudflare dashboard (see
   `deploy/vps/README.md`, "Cloudflare Tunnel").
2. Whether the page at `/` and `/api/health` look right from your own browser.
3. If the release itself is bad, revert the commit on `main`; the revert
   deploys. For a faster rollback, activate the previous release by hand as
   `deploy/vps/README.md` describes ("Rolling back by hand"). Re-running the
   previous run's deploy job does not work: rule B refuses to replace a newer
   active release.

The page is set once, as `EMOTIONA_INDEX_PAGE: web/sign-in.html` in the job.
Signed-out visitors get only the sign-in page, so activation serves it at `/`
and reports its hash as `index-sha256`.

## Flaky failures on main

A push to `main` deploys only if the whole `check` job passes, so one flaky
test can leave dev on an older release until the next merge. Two things
limit that:

- **One automatic re-run.** [`rerun-main.yml`](../../.github/workflows/rerun-main.yml)
  runs when a `CI` run for a push to `main` completes with `failure` in its
  first attempt, and re-runs that run's failed jobs once
  (`gh run rerun --failed`). It never re-runs a pull request, schedule or
  manual run, a cancelled run, or any attempt after the first, so a real failure
  fails twice and stays failed. It has `actions: write` and nothing else, and
  uses no secrets and not the `production` environment.
- **Playwright retries once in CI.** `apps/emotiona/studio/playwright.config.ts` sets
  `retries: 1` when `CI` is set. A test that fails and then passes is
  "flaky" and the run still exits 0. A test that fails both attempts fails the
  job.

Flaky tests are still bugs. Playwright's `github` reporter shows each one as a
warning annotation on the run, and `apps/emotiona/studio/e2e/run.ts` adds a "Flaky
browser tests" list to the job summary. Fix the test; the retries only keep a
flake from blocking a release.

A re-run is safe for deploys. The `deploy_dev` job waits for both `check` and
`release` to succeed. It downloads by the artifact ID that the successful
`release` job returned, which can come from the previous attempt. If `release`
runs again, it uploads a new artifact with a new activation ID
`<sha>-<artifact id>`.
Rules A and B above look at every attempt of every run, so a successful attempt 2
counts as the activation, and an older commit that is re-run after newer ones
deployed skips instead of replacing them. If only the `deploy_dev` job is re-run
(for example after a failed public check), it reuses the first attempt's
artifact and activation id, which the server accepts as "already current".

## Tests

```sh
bash deploy/ci/test-deploy.sh production
bash deploy/ci/test-deploy.sh dev
bash deploy/ci/test-promote.sh
```

The tests run `deploy.sh` against stub `gh`, `ssh`, `curl`, and `git` programs (plus a real temporary Git repository for the reachable commit count and shallow-clone check) and need
only bash, coreutils, gzip, git and GNU tar. There is no `jq`: the `gh` stub prints
what each `--jq` filter would print, so the filters themselves are not run by
the tests. They cover rule A (a stream of merges that all deploy, pending deploy
jobs of each status, newer, older and diverged runs, documentation-only
commits and the fail-closed cases, and that the pattern list matches `route-table.mjs`), rule B (newer, older, equal,
diverged, unknown and absent markers, skipped marker steps, a rerun that wins by
time, the early stop by `updated_at`, markers on job page 11, an incomplete run
history, job and step state combinations), the health cross-check, server-side ordering guard handling (reachable commit count, shallow-clone rejection, exit 66 warning-skip without setup exit 3, exit 67 same-order conflict failure, and `fetch-depth: 0` in `ci.yml`), every GitHub API
failure and malformed value (exit 5, never a skip), `activated=true` whenever the verified result line was printed, whatever the ssh status, and never without it, the setup check (missing, wrong, malformed, repeated and
conflicting helper lines), the `public` subcommand (late propagation, mismatches,
failing requests, the deadline in milliseconds), input validation including
`PUBLIC_URL` and leading-zero numbers, key file permissions and removal, a contract test that parses `ci.yml` (the
marker and public check steps, their `if:` and the `activate` id) and one for
`rerun-main.yml` (trigger, one-attempt guard, permissions, no secrets), and that the
key is never printed. CI runs them and `shellcheck deploy/ci/*.sh` in
the `deploy_checks` job.

`actionlint` 1.7.12 does not know the `queue` concurrency key yet, so lint the
workflow with `-ignore 'unexpected key "queue" for "concurrency" section'`.
