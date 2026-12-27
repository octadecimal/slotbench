# VPS deploy

These files install and run Emotiona releases on the VPS.
CI builds `emotiona-release.tar.gz` and sends it over SSH to the activation script.
The tunnel that carries `emotiona.app` to the API is described under [Cloudflare Tunnel](#cloudflare-tunnel).

## Files

| File                       | Installed as                                | Purpose                                                          |
| -------------------------- | ------------------------------------------- | ---------------------------------------------------------------- |
| `install.sh`               | run from a copy of this folder              | Sets up shared swap, users, directories, sshd and sudo rules, and the unit. |
| `activate-release.sh`      | `/usr/local/lib/emotiona/activate-release`  | Validates, installs, starts, and checks one release.             |
| `deploy-command.sh`        | `/usr/local/lib/emotiona/deploy-command`    | SSH forced command for `emotiona-deploy`.                        |
| `emotiona.service`         | `/etc/systemd/system/emotiona.service`      | Hardened systemd unit for `emotiona-api`.                        |
| `emotiona-dev.service`     | `/etc/systemd/system/emotiona-dev.service`  | Dev unit with its own user, paths and resource caps.             |
| `cloudflared.yml`          | `/etc/cloudflared/config.yml`               | Credential-free Cloudflare Tunnel config for every hostname.    |
| (created by `install.sh`)  | `/etc/emotiona/secrets.env`                 | Secrets, created once and never rewritten. See [Secrets file](#secrets-file). |
| (written by `install.sh`)  | `/usr/local/lib/emotiona/installed.sha256`  | Manifest of the four installed files that CI compares against.   |
| `test-activate-release.sh` | not installed                               | Tests production and dev activation with a stub service.        |
| `test-dev-instance.sh`      | not installed                               | Tests installed helper isolation and unit parity.               |

## Install

Copy this folder to the server and run the installer as root with the deploy public key.
The key file must hold one `ssh-ed25519 <base64> [comment]` line.

```sh
# Run from a checkout of the commit to install (the PR head).
# The remote work directory is created with mktemp and is the only path removed.
d=$(ssh emotiona 'mktemp -d') && git archive HEAD deploy/vps | ssh emotiona "tar -x -C '$d'" &&
  scp /path/to/deploy-key.pub "emotiona:$d/deploy.pub" &&
  ssh emotiona "cd '$d/deploy/vps' && sudo ./install.sh '$d/deploy.pub'; rc=\$?; rm -rf '$d'; exit \$rc"
```

Each item prints `unchanged` or `updated`, so the installer can run again safely.
The [secrets file](#secrets-file) prints `created`, `unchanged` or `repaired`.
It enables the service but never starts it, because activation does that.
If the unit changed while the service runs, restart the service to apply it.

### Dev instance

Use the dev deploy public key for `install.sh --instance dev`. If sshd uses
`AllowUsers` or `AllowGroups`, the allowlist must include `emotiona-dev-deploy`
or its group. The installer creates the account and writes its own sshd
`Match` drop-in and sudo rule. Use test data only in dev. Never copy
production accounts or games to its data directory.

Run this from the PR head. For the first install, check the dev key fingerprint
before uploading its public half.

```sh
ssh-keygen -lf ~/.ssh/emotiona_dev_deploy_ed25519.pub
d=$(ssh emotiona 'mktemp -d') && git archive HEAD deploy/vps | ssh emotiona "tar -x -C '$d'" &&
  scp ~/.ssh/emotiona_dev_deploy_ed25519.pub "emotiona:$d/dev-deploy.pub" &&
  ssh emotiona "cd '$d/deploy/vps' && sudo ./install.sh --instance dev '$d/dev-deploy.pub'; rc=\$?; rm -rf '$d'; exit \$rc"
```

Activate a known-good `main` archive with the dev deploy key. Use the successful
CI run ID for a build with an unexpired release artifact.

```bash
set -euo pipefail
read -r -p 'Successful main CI run ID: ' run_id
repo=octadecimal/slotbench
release=$(gh run view "$run_id" -R "$repo" --json headSha --jq .headSha)
artifact=$(gh api "repos/$repo/actions/runs/$run_id/artifacts" \
  --jq '[.artifacts[] | select(.expired == false and (.name | startswith("emotiona-release-")))] | max_by(.id)')
artifact_name=$(jq -er .name <<<"$artifact")
artifact_id=$(jq -er .id <<<"$artifact")
git fetch origin main
git merge-base --is-ancestor "$release" origin/main
order=$(git rev-list --count "$release")
archive_dir=$(mktemp -d)
gh run download "$run_id" -R "$repo" --name "$artifact_name" --dir "$archive_dir"
ssh -i ~/.ssh/emotiona_dev_deploy_ed25519 -o IdentitiesOnly=yes emotiona-dev-deploy@emotiona \
  "activate $release-$artifact_id order=$order" < "$archive_dir/emotiona-release.tar.gz"
ssh emotiona 'curl -fsS http://127.0.0.1:8090/api/health; printf "\n"'
```

The dev health response reports the activated commit. Pre-flight runs on
`127.0.0.1:8091` and activation stops it before switching traffic. Create the
dev root account once through an admin SSH session. Use `test` for dev accounts.

```sh
printf '%s\n' test | ssh emotiona \
  'sudo -n -u emotiona-dev env EMOTIONA_DATA_DIR=/var/lib/emotiona-dev/data /opt/emotiona-dev/current/bin/emotiona-api create-root test'
```

Record production's health and ordering floor before running either installer,
then compare them after the dev rehearsal.

```sh
ssh emotiona 'curl -fsS http://127.0.0.1:8080/api/health && printf "\n" && sudo cat /opt/emotiona/active-order'
ssh emotiona 'systemctl show emotiona-dev.service -p CPUWeight -p CPUQuotaPerSecUSec -p MemoryMax -p MemorySwapMax'
```

The production output must match the baseline. Dev reports CPU weight 20, a
quota of one second per second, 805306368 bytes of memory and 134217728 bytes
of swap.

### Before enabling release updates

Install the updated `activate-release.sh` with the installer above **before** enabling the changelog on the VPS.
The helper lives outside the archive, so shipping a new binary alone cannot update it.
If the release is already running, repeat activation with the same ID and archive to run verification and publish readiness.
Never create the marker by hand.

Configure the reverse proxy and CDN to bypass caching for `/api/changelog` on every status.
Forward cookies and preserve `Vary: Cookie` and `Cache-Control: private, no-store`.
Revalidate signed-in HTML on every navigation, including deep links, and never store the signed-out page.
Keep the one-year immutable cache for hashed assets under `/assets/`.

## Secrets file

The installer rewrites `/etc/emotiona/env` on every run, so secrets have a file of their own: `/etc/emotiona/secrets.env`.
Dev has `/etc/emotiona-dev/secrets.env`, with a different secret.
Each service reads only its own file. Never copy one to the other.

| Setting | What it is | If it is lost or changed |
| --- | --- | --- |
| `EMOTIONA_KEY_ENCRYPTION_SECRET` | Encrypts members' OpenRouter keys. 32 random bytes, written as 64 lowercase hex digits. | The stored keys can't be read, so each member connects OpenRouter again. Nothing else is affected. |

- **Private.** The file belongs to root with mode 0600. The installer never prints what it holds.
- **Created once.** When the file is missing, the installer creates it with a new random secret. It never changes an existing file's content.
- **Repaired.** A wrong owner or mode is put right, and the output says what it was. If other accounts could have read the file, a note says so. Then [replace the secret](#add-or-replace-the-secret).
- **Refused.** The installer stops if the path is a link, a directory or anything else that is not a regular file.
- **Not backed up,** on purpose. See [Accounts database backup](BACKUP.md#what-is-not-backed-up).
- **Optional.** Without the file, or without the secret in it, connecting OpenRouter is off and everything else works.

The service and the pre-flight read the file when they start, before `env` and `release.env`, so a line in it cannot change a setting from those files.
A new or edited file takes effect at the next activation, or after `sudo systemctl restart emotiona.service`.

**Editing.** Add other secrets by hand as root. Only these lines are allowed:

- `NAME=value`, with letters, digits and underscores in the name, and no space or quote in the value. A space beside the `=` is not allowed either.
- a comment that starts with `#`
- an empty line

The whole file is plain ASCII, with no backslash and no Windows line ends.
systemd reads more than this, but it can take the following lines, the secret included, into a value with an open quote.
It also writes some lines it can't use to the journal in full, and a failed pre-flight prints that journal in CI, which is public.
So the pre-flight refuses any other file. It names the first wrong line, does not show the text, and changes nothing.

The installer notes the first wrong line too, without changing the file. A restart by hand does not check it.
To remove Windows line ends, run `sudo sed -i 's/\r$//' /etc/emotiona/secrets.env`.

### Check the secrets file

This shows no secret. Expect `600 root:root` and a count of 1 for each file.

```sh
ssh emotiona 'sudo stat -c "%a %U:%G %n" /etc/emotiona/secrets.env /etc/emotiona-dev/secrets.env
  sudo grep -cE "^EMOTIONA_KEY_ENCRYPTION_SECRET=[0-9a-f]{64}$" /etc/emotiona/secrets.env /etc/emotiona-dev/secrets.env'
```

### Add or replace the secret

First correct any line the installer notes as not allowed.
Then do this if it notes that the file has no usable secret, or when the secret may have been seen.
It removes the old line, if there is one, and adds a new secret without showing it. Other lines stay.
For dev, use `/etc/emotiona-dev/secrets.env` and `emotiona-dev.service`.

```sh
ssh emotiona 'f=/etc/emotiona/secrets.env
  sudo sed -i "/^[[:space:]]*EMOTIONA_KEY_ENCRYPTION_SECRET[[:space:]]*=/d" "$f" &&
  { printf "\nEMOTIONA_KEY_ENCRYPTION_SECRET="; od -An -v -N32 -tx1 /dev/urandom | tr -d " \n"; echo; } | sudo tee -a "$f" >/dev/null &&
  sudo systemctl restart emotiona.service'
```

If someone may have both the old secret and a copy of the database, members should also revoke their keys at OpenRouter.

## Activation

`activate-release <sha>-<artifact id> (order=<n> [force] | force)` reads the gzip tar archive on stdin.
Its first stdout line is always `helper deploy-vps sha256=<64 hex>`.
The hash is the SHA-256 of `/usr/local/lib/emotiona/installed.sha256`, the manifest `install.sh` writes last (see "Updating the server setup").
Without a manifest the line reads `helper deploy-vps sha256=missing`.
It is printed before the arguments are checked and before the lock, so CI can tell which setup the server runs.

1. It takes a lock, so only one activation runs at a time.
   It checks the server-side ordering guard in `/opt/emotiona/active-order` (`<order> <sha>`).
   Unless `force` was passed, it refuses with exit 66 when `order` is less than the recorded active order, or when `order` equals the recorded active order for the same commit but `current` no longer points to that commit (for example after a manual rollback).
   It refuses with exit 67 when `order` equals the recorded active order for a different commit SHA.
   In both cases the running service, `current`, `ready-release`, and `active-order` stay untouched.
   Same commit at the same order while `current` is still on that commit is allowed (for CI deploy reruns).
   A corrupt `active-order` file fails closed with exit 1 unless `force` is passed; pass `order=<n> force` to repair it (plain `force` bypasses the check for that run without rewriting the file).
   A symlink or non-regular file at `active-order` is always refused with exit 1, even with `force`.
   After the archive is read it ignores SIGHUP and SIGPIPE, and once the swap is about to happen it ignores SIGINT and SIGTERM too.
   A dropped SSH connection or a cancelled job therefore cannot leave an unverified release current.
2. It rejects archives over 256 MiB, then validates and extracts them with one Python `tarfile` parser.
   Only regular files and directories under `bin`, `web`, and `release.txt` are allowed.
   Absolute paths, `..`, links, duplicates, and a `release.txt` that is not exactly the sha plus one newline are rejected.
3. It sets root ownership with group `emotiona`, modes 0750 for directories and the binary, 0640 for files, and writes `release.env`.
4. It runs a pre-flight, so a release that cannot start never takes traffic.
   The new binary starts as the transient unit `emotiona-preflight` on `127.0.0.1:8081`, bound to loopback only.
   The unit has the same user, group, sandboxing, environment files, and data directory as `emotiona.service`, apart from the address, the static directory, and the release SHA.
   That includes the [secrets file](#secrets-file) when it exists. One that is not a regular file, or has a [line that is not allowed](#secrets-file), fails the pre-flight before the unit starts.
   One deadline of 30 seconds starts before `systemd-run`.
   Every pre-flight `systemctl`, `systemd-run`, and `curl` call is capped at what is left of it, and the health wait and the signed-out page fetch share it.
   Within that deadline `/api/health` on the side port must report the new SHA, and a signed-out `/` must match the release's `web/sign-in.html` byte for byte.
   A health poll counts only when `curl` exits 0 and the body is exactly the expected JSON, so a reply that is cut short never passes.
   Both SHA-256 digests must be computed and be 64 hex digits, or the check fails; this holds for the check after the switch too.
   A release that exits during the pre-flight fails at once instead of waiting for the deadline.
   The side port is checked with `ss`; a listener on it, or an `ss` that cannot answer, fails the pre-flight.
   A leftover `emotiona-preflight` unit is acted on only when `systemctl is-active` prints exactly `inactive` or `failed`, and then it is stopped and reset.
   Any other answer (`active`, `activating`, `reloading`, `deactivating`, nothing, or anything unknown) fails the pre-flight and stops nothing.
   A failed `systemd-run`, for example because the unit name is taken, never stops that unit.
   Only a unit that `systemd-run` started is stopped by the script, with one exception: if `systemd-run` itself times out, the unit is treated as started unless `is-active` says `inactive`, because systemd may have created it just before.
   The stop is confirmed: `is-active` must print `inactive` or `failed` (an unloaded unit prints `inactive`).
   If it does not, the script escalates on its own unit, `stop`, then `systemctl kill --signal=SIGKILL`, then `stop` again, checking after each.
   If the unit still cannot be confirmed stopped, it logs `pre-flight cleanup failed: emotiona-preflight.service is still running` and exits 1 without switching.
   The unit is stopped and confirmed before the next step on success and on failure, and on SIGINT or SIGTERM, so the side process no longer holds the database when the switch happens.
   The cleanup has its own fixed budget of 55 seconds: stop 25, kill 5, final stop 5, three checks of 5 each, and 5 for the journal.
   As a safety net for a script that is killed too hard to stop the unit, systemd ends the unit itself after `RuntimeMaxSec`.
   The script computes it as the pre-flight timeout plus the 55 second cleanup budget plus 60 seconds of margin, so 145 seconds by default.
   That exceeds everything the pre-flight can legitimately run, and stays well within the 300 second SSH limit of `deploy.sh`.
   If the pre-flight fails after the unit was started, it runs `journalctl --sync` and prints the last 20 journal lines of this run (`journalctl EMOTIONA_PREFLIGHT_RUN=<nonce> -n 20 --no-pager -o cat`), between `--- pre-flight log (last 20 lines) ---` and `--- end of pre-flight log ---`.
   Every line of the unit carries the random `EMOTIONA_PREFLIGHT_RUN` field, set with `LogExtraFields` at the start, so lines from an earlier run never show.
   The field is used instead of the invocation id because a crashed unit is unloaded at once (`--collect`) and no longer has one.
   If no run id can be generated, the pre-flight fails before it starts anything.
   When `systemd-run` fails without having started the unit, no log is printed, because the journal would belong to someone else.
   The API does not log its configuration or secrets, which is why the journal tail is printed unfiltered.
   Then it logs `pre-flight of <id> failed: <reason>; nothing changed` as the last line, removes the staged release, and exits 1.
   Here "nothing changed" means `current`, `ready-release`, and the live service are as they were.
   Startup migrations may already have committed to the live database, so the N-1 rule below applies even to a failed pre-flight.
5. It moves the release to `/opt/emotiona/releases/<id>`, clears the previous readiness marker before switching releases and swaps `/opt/emotiona/current` atomically.
6. It restarts the service and waits up to 30 seconds in total for `/api/health` to report the new SHA.
   Then it requires a signed-out `/` to match the release's `web/sign-in.html` byte for byte.
   The archive must therefore contain `web/sign-in.html` as well as `web/index.html`.
7. While still holding the lock, it atomically publishes `/opt/emotiona/ready-release` with the verified `<sha>-<artifact id>` and a newline, and then atomically writes, fsyncs, and renames `/opt/emotiona/active-order` with `<order> <sha>` when `order=<n>` was supplied.
   The service group can read `ready-release` outside the web tree.
   When `force` is used without `order=`, the existing `active-order` floor is preserved so stale queued CI runs (including retries of a rolled-back commit) cannot overwrite a manual rollback; `order=<n> force` explicitly sets or repairs the floor to `<n>` (use it when moving forward manually or repairing a corrupt file).
8. On failure, including a failure to publish `ready-release` or `active-order`, it clears `ready-release`, points `current` back at the previous release, restarts, and checks that release before restoring its readiness.
   `active-order` stays unchanged on any pre-flight failure or rollback.
   With no previous release it stops the service and removes `current`.
9. On success it keeps the five newest releases, never removing the current or previous one.

A release that fails its pre-flight never takes traffic, and the previous release keeps serving.
Only a release that passes the pre-flight and then fails after the switch can still cause up to ~30 s of 502s before automatic rollback.
That step restarts the single service in place; on production (2026-12-15) a failing release gave about 31 s of Cloudflare 502s, then recovered on its own.

Port 8081 on `127.0.0.1` must stay free on the VPS.
If something else listens there, the pre-flight fails with `side port 127.0.0.1:8081 is already in use` and leaves `current`, `ready-release`, and the live service alone.
The activation never stops or touches whatever holds the port.

Startup migrations run against the live database during the pre-flight, while the previous release keeps serving.
Schema changes must therefore stay compatible with release N-1: the running release must keep working on a migrated database, and so must the rollback target.
A release that fails the pre-flight after its migrations ran leaves the migrated database behind, and the previous release keeps serving it.

Re-activating the current ID clears readiness and repeats the checks without a pre-flight or a restart.
If verification or publication fails, the feed stays unavailable until a successful activation.
An older archive can still pass the health and page checks. Without the private snapshot and a supporting API it offers no update.

| Exit code | Meaning                                                                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0         | Activated, or the current release re-checked fine.                                                                                                  |
| 1         | Failed pre-flight or corrupt/invalid `active-order` (`current`, `ready-release`, `active-order`, and the live service unchanged), or failed after the switch and rolled back, or no previous release. |
| 2         | Activation failed and the rollback failed too.                                                                                                      |
| 64        | Bad usage or argument.                                                                                                                              |
| 65        | Archive rejected; nothing changed.                                                                                                                  |
| 66        | Refused by the server-side ordering guard (release older than active, or retry of a manually rolled-back commit); nothing changed.                  |
| 67        | Refused by the server-side ordering guard (different commit SHA at the same order); nothing changed.                                                |
| 75        | Another activation holds the lock.                                                                                                                  |
| 126       | Forced command refused the SSH command.                                                                                                             |

## Forced command

The `emotiona-deploy` key can only run `deploy-command`.
It accepts only:

- `activate <40 lowercase hex>-<1 to 20 digit artifact id> order=<1 to 18 digit positive integer>` (CI deploys)
- `activate <40 lowercase hex>-<1 to 20 digit artifact id> force` (operator override, preserving the existing ordering floor)
- `activate <40 lowercase hex>-<1 to 20 digit artifact id> order=<1 to 18 digit positive integer> force` (operator override, setting the ordering floor)

and runs `sudo -n /usr/local/lib/emotiona/activate-release <args...>` with stdin passed through.
The dev key accepts the same syntax and invokes only
`/usr/local/lib/emotiona-dev/activate-release`.
Each helper resolves its own directory with `readlink -f` and exits 64 outside
the two installed directories. The directory selects the fixed instance paths.
Anything else is refused with exit 126.
The first line of stdout is the helper line, `helper deploy-vps sha256=<64 hex or missing>`.
The last line of stdout on success is:

```text
activated <id> release=<sha> index-sha256=<hex>
```

`index-sha256` is the SHA-256 of the signed-out `/`, which equals the release's `web/sign-in.html` (not `web/index.html`).
The forced command accepts nothing else, so CI (hosting/4) cannot run its own health or page checks over SSH.
Instead it parses the last stdout line of the activation, checks `release` equals the commit sha, and compares `index-sha256` with the SHA-256 of the archive's own `web/sign-in.html`.
The activation has already checked `/api/health` and the signed-out `/` on the server, and rolled back if either failed, so a non-zero exit or a mismatch means the deploy failed.

## Updating the server setup

**Re-run install.sh from the PR head just before merging a PR that changes deploy/vps/.**
For any change to a file in the dev manifest, also re-run
`install.sh --instance dev` from the PR head. See [Dev instance](#dev-instance).

The deploy job compares the server's setup hash with `deploy/vps/` at the deploying commit and fails with exit 3 until the server runs that setup.
This agrees with "Before enabling release updates" above: that section names the first install, and this rule applies to every later change.

### What is compared

`install.sh` writes a root-owned 0644 manifest, `/usr/local/lib/emotiona/installed.sha256`, as its last step.
Its content is exactly the output of this command, run in the source directory:

```sh
sha256sum activate-release.sh deploy-command.sh emotiona.service install.sh
```

So the manifest covers `activate-release.sh`, `deploy-command.sh`, `emotiona.service`, and `install.sh`, in that order, without paths.
The separate dev manifest at `/usr/local/lib/emotiona-dev/installed.sha256`
uses the same order with `emotiona-dev.service` as the unit.
The helper's first line carries the SHA-256 of the manifest file.
`deploy.sh` builds the same manifest from the checkout and compares the two hashes.
`.gitattributes` keeps every file in `deploy/vps/` on LF line endings, so a Windows checkout hashes the same as Linux.
Do not edit the manifest by hand; run `install.sh` again instead.
`install.sh` refuses to touch a destination that is a symlink or not a regular file (a directory, fifo or device), before it reads or replaces it, and stops at the first failing step; the manifest is only written once every step before it succeeded.

### When the comparison happens

The comparison happens after activation.
A mismatch, or a missing manifest, fails the job with exit 3, but the new release stays active: the helper still activates and verifies on its own, so the release is either live and healthy or rolled back.
To fix it, re-run `install.sh` from the PR head, then re-run the failed deploy job.
For changes that keep the forced-command syntax compatible, installing a newer setup early is safe: the helper's first line is backward compatible because an older `deploy.sh` reads only the last line.
When a change alters the forced-command protocol (such as requiring `order=<n>`), let the `emotiona-production` deploy queue drain first, run `install.sh` from the PR head, and merge the PR straight away: older commits' `deploy.sh` cannot talk to the new forced command (exit 126), and the new `deploy.sh` cannot talk to the old forced command (exit 126, so the release does not activate until `install.sh` is updated and the deploy job is re-run).

### Install again

Reuse the deploy key already on the server, so nobody needs the public key file.
Everything goes into a fresh directory that `mktemp -d` creates on the server, so no fixed path can hold a stale installer, and only that directory is removed.
`git archive` streams the files, so there is no `scp` and no line-ending conversion from a Windows checkout.
Run it from a checkout of the PR head.

```sh
d=$(ssh emotiona 'mktemp -d') && git archive HEAD deploy/vps | ssh emotiona "tar -x -C '$d'" &&
  ssh emotiona "sudo sed -n 's/^restrict,command=\"[^\"]*\" //p' /var/lib/emotiona-deploy/.ssh/authorized_keys > '$d/deploy.pub' && cd '$d/deploy/vps' && sudo ./install.sh '$d/deploy.pub'; rc=\$?; rm -rf '$d'; exit \$rc"
```

Then check the result.
The two hashes must be equal. `-t` makes Git Bash on Windows print the same lines as Linux:

```sh
ssh emotiona 'sha256sum /usr/local/lib/emotiona/installed.sha256'
(cd deploy/vps && sha256sum -t activate-release.sh deploy-command.sh emotiona.service install.sh) | sha256sum
```

## Rolling back by hand

CI rolls back by itself when the server's checks fail.
If a release is live and verified on the server but is bad, the usual fix is to revert the commit on `main`, which deploys the revert.
Re-running the previous run's deploy job does not work: the ordering rule refuses to replace a newer active release with an older one.

To go back faster, activate the previous release yourself through the forced command with the explicit `force` override, using the deploy key and the previous run's archive.
Download the `release` artifact of the previous successful run, unpack nothing, then stream the archive:

```sh
dir=$(mktemp -d)
gh run download <previous run id> --name <release artifact name> --dir "$dir"
ssh -i ~/.ssh/emotiona_deploy_ed25519 -o IdentitiesOnly=yes emotiona-deploy@<server address> \
  "activate <previous commit sha>-<artifact id> force" < "$dir/emotiona-release.tar.gz"
```

Using plain `force` preserves `/opt/emotiona/active-order` at the higher floor so stale queued CI runs (including automatic retries of the rolled-back bad commit) cannot overwrite the rollback, while the next merge or revert on `main` has a higher reachable commit count and deploys forward past it.
Pass `order=<n> force` when moving forward manually, or when you explicitly need to lower or repair `/opt/emotiona/active-order`.

The artifact id is the number of the previous run's artifact (`gh api repos/<owner>/<repo>/actions/runs/<run id>/artifacts`).
The helper runs the same checks as in CI and keeps the current release as its fallback.
Activation done this way is not recorded in GitHub, so the next merge may deploy forward past it.
See the CI README (`deploy/ci/README.md`) for what the ordering rule can and cannot see.

## Shared server

The table reserves loopback listeners and resources on the shared VPS. [Animatica and Mechanaria](../../libs/shared/hosted-app/README.md) use a separate tunnel, `slotbench-apps`, with readiness at `127.0.0.1:3202`. Keep their routes out of the existing tunnel. Changes to this contract need a pull request in both repositories.

| Instance | App / pre-flight ports | Unix users | Tunnel hostnames and target | R2 bucket |
| --- | --- | --- | --- | --- |
| Emotiona production | 8080 / 8081 | `emotiona`, `emotiona-deploy`, `emotiona-backup` | `emotiona.app`, `www.emotiona.app` → `http://127.0.0.1:8080` | `emotiona-backups` |
| Emotiona dev | 8090 / 8091 | `emotiona-dev`, `emotiona-dev-deploy`, `emotiona-dev-backup` | `dev.emotiona.app` → `http://127.0.0.1:8090` | `emotiona-dev-backups` |
| Animatica | 3200 | Dynamic user, `slotbench-apps-deploy` | `animatica.app`, `www.animatica.app` → `http://127.0.0.1:3200` | None |
| Mechanaria | 3201 | Dynamic user, `slotbench-apps-deploy` | `mechanaria.app`, `www.mechanaria.app` → `http://127.0.0.1:3201` | None |
| Folkstead production | 3082 for both app and readiness | `folkstead`, `folkstead-deploy`, `folkstead-backup` | `folkstead.app`, `www.folkstead.app` → `http://127.0.0.1:3082` | `folkstead-backups` |

Use explicit IPv4 loopback targets. Folkstead's unit allows IPv4, and `localhost` can resolve to `::1`. Port 3081 stays reserved for Virtue Crew. Keep `android.folkstead.app` out of the tunnel and DNS. The owner adds Cloudflare DNS routes. Scope each R2 token to its instance's bucket.

Folkstead's own installer creates its users and units. Add or change Folkstead's ingress through a pull request to `deploy/vps/cloudflared.yml` in this repository, the canonical copy of `/etc/cloudflared/config.yml`. Each instance's CI uses its own deploy user and forced command. Tailnet policy limits `tag:ci` to TCP 22 on the server. If sshd uses `AllowUsers` or `AllowGroups`, include every deploy user or its group as applicable.

### Resource caps and memory budget

| Unit | CPU weight | CPU quota | Memory limit | Swap limit |
| --- | --- | --- | --- | --- |
| Emotiona production and its pre-flight | 100 | | 1 GiB | |
| Emotiona dev and its pre-flight | 20 | 100% (one core) | 768 MiB | 128 MiB |
| Folkstead production | 100 | | 512 MiB | |
| Animatica and Mechanaria, each | 20 | 100% (one core) | 256 MiB | 0 |
| `slotbench-apps-tunnel` | | | 128 MiB | 0 |
| Each Litestream service | | | 256 MiB | |

The following baseline predates the new apps and their tunnel, which add 640 MiB to the ceilings. On 2026-12-19 the VPS used about 610 MB and had 3.2 GB available. Emotiona and Litestream peaked at 71 MB and 53 MB respectively, and CPU pressure was low (PSI `some avg300` 0.05). The memory limits are ceilings. Together with about 600 MB for the system they total about 3.6 GB on the 3.8 GB host. Overlapping production and dev pre-flights could briefly raise that ceiling to about 5.4 GB. The baseline projects about 1.1 GB of actual use and relies on swap for headroom. `MemorySwapMax=128M` limits dev's share. If usage rises toward the ceilings, lower dev's cap first. The optional 4 vCPU, 8 GB VPS upgrade belongs to the owner and requires no changes to these files.

### Swap

Whichever app's installer runs first sets up the shared 2 GiB `/swapfile` with mode 0600 and `vm.swappiness=10`. Emotiona's installer preserves an existing active `/swapfile` of at least 2 GiB and stops if it detects an incompatible swap setup. Check the running configuration with:

```sh
swapon --show
sysctl vm.swappiness
```

Expect one swap file at `/swapfile` (2G on a fresh install) and `vm.swappiness = 10`.

## Cloudflare Tunnel

`cloudflared.yml` is the tunnel config, installed as `/etc/cloudflared/config.yml`.
It holds no credentials; the tunnel credentials file stays in `/etc/cloudflared` on the server and never goes into Git.
The service unit runs `cloudflared --no-autoupdate --config /etc/cloudflared/config.yml tunnel run`.

Apply changes at a quiet time and notify the other app owners first. Restarting `cloudflared` briefly drops the tunnel for every app on the server.

Copy the proposed file to the VPS, back up the installed config, validate the proposed file, then install it and restart `cloudflared`:

```sh
d=$(ssh emotiona 'mktemp -d') && scp deploy/vps/cloudflared.yml "emotiona:$d/config.yml" &&
  ssh emotiona "sudo cp --preserve=mode,ownership /etc/cloudflared/config.yml /etc/cloudflared/config.yml.\$(date -u +%Y%m%dT%H%M%SZ).bak &&
    sudo cloudflared tunnel --config '$d/config.yml' ingress validate &&
    sudo install -m 0644 -o root -g root '$d/config.yml' /etc/cloudflared/config.yml &&
    sudo systemctl restart cloudflared; rc=\$?; rm -rf '$d'; exit \$rc"
```

Keep the catch-all `http_status:404` rule last, so any other host name gets a 404.
Do not set `originRequest.httpHostHeader`.
The API compares `Origin` with the original `Host`, and cloudflared forwards that header unchanged.

## Tests

```sh
deploy/vps/test-activate-release.sh
bash deploy/vps/test-dev-instance.sh
```

The tests need bash, python3, curl, flock, ss, and GNU tar.
They run without root or systemd, using a stub `systemctl`, a stub `systemd-run`, and a stub HTTP server.
CI also runs `shellcheck deploy/vps/*.sh`.

## Out of scope

Host hardening (firewall, sshd settings beyond the drop-in, unattended upgrades) stays outside Git.
