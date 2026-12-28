# Scenaria release and activation

One instance uses the GitHub environment `scenaria-dev` and the VPS prefix
`scenaria-dev`. The [switch runbook](switch-to-slotbench.md) records how its deployments
moved here from the old repository on Dec 26, 2026. SSH goes to the existing host's Tailscale IP. Browser DNS,
the edge redirect to the canonical origin and tunnel configuration are
separate. There is no promotion job or public deploy port. The archive
includes the worker. Its [private activation](../dev/README.md#opt-in-one-private-development-account)
is independent of automatic API deployment. Keep automatic deployment
disabled during migrations and coordinated worker changes.

## What ships

The `scenaria` job of the [CI workflow](../../../../.github/workflows/ci.yml) runs
the full check, and `scenaria_recovery` the packaged recovery rehearsal. Both run
when a change affects Scenaria or can change any check. After the browser suite,
the same runner packages its existing `dist`, `package.json` and an isolated Linux
x64 production install from `pnpm-lock.yaml`. [production_install.py](production_install.py)
makes it without links, install scripts or executables. Packaging then runs the
receiver's extraction code, exercises Argon2 and sharp, opens a synthetic database
and verifies the packaged editor and health response. Pull requests rehearse this
too. They never upload a release or enter the deploy job.

**Only a change to Scenaria ships.** On `main`, the job packages and stores a
release only if the push changes a file in `apps/scenaria`, `libs/scenaria`,
`libs/shared/image-host`, `libs/shared/scene`, `libs/shared/ui/src` or `libs/shared/ui/package.json` that is not a document, or if CI cannot tell what the push
changed. A CI edit runs the checks and ships nothing, and a package change that
touches only the lockfile ships with the next change to Scenaria.

The compiled code is below `dist/node/apps/scenaria` and `dist/node/libs/scenaria`.
The service files start `dist/node/apps/hosted/dev/server.js` and
`dist/node/apps/worker/server.js`, as they did for releases from the old repository.
Packaging adds a small file at each of these paths that only imports the new one, so
one service file starts both kinds of release. The smoke test starts both.

The ZIP contains `REVISION` and `PROVENANCE.json` with the commit, repository,
full-history reachable commit count, workflow run and packaging attempt, and
Node version. Only a successful `scenaria` job on `main` can provide its numeric artifact
ID, archive SHA-256, attempt and order. `deploy_scenaria` also requires the
workflow's `check`, a successful recovery, the repository enable switch and the
protected environment. [superseded.sh](superseded.sh) then reads the live commit
from `/healthz` and skips a commit that is older, before the job joins the network.
The newest commit on `main` may belong to another product, so it does not decide.
The job downloads that one artifact by ID, verifies its digest and streams it over pinned OpenSSH.
The host verifies the digest again and checks provenance before switching.
The authenticated deploy identity is trusted to submit the checked build
and its migration fingerprint. The digest detects corruption.

CI migrates a fresh synthetic SQLite database through the compiled API.
`MIGRATIONS.sha256` covers the ordered IDs and exact SQL from
`schema_migrations` and the resulting `sqlite_schema`. This includes all
imports of `libs/scenaria/migrations`, data-only migrations and bootstrap tables
created by persistence. The extracted package must independently reproduce
that fingerprint through API startup before upload.

## One-time provisioning

1. Use an Ubuntu x64 host with Python 3.10+, OpenSSH, systemd and sudo.
   Provision the [dev runtime](../dev/) separately. Keep the pinned Node
   v24.19.0 at `/opt/scenaria-dev/node/bin/node`, immutable to both the
   deploy and API accounts. Keep secrets in `/etc/scenaria-dev/api.env`
   and synthetic state in `/var/lib/scenaria-dev`. Check that loopback TCP
   3190 is free and the reviewed socket and API unit are installed and
   reloaded. The socket is required by the service. Activation starts it.
   For a new installation, create the empty state directory first. Provision
   accounts after the initial healthy activation and before opening ingress.
   Never run the general hosted firewall template on this shared VPS.
2. Generate a distinct, dedicated restricted Ed25519 key pair for
   `scenaria-dev-deploy` in a trusted admin session. Never reuse an earlier
   deploy account's key pair. Keep the private key out of the repository
   and off the VPS. Copy the public key and reviewed `install.sh`,
   `activate.py` and `forced-command.sh` to a root-owned staging directory
   on the host, preserving LF endings. As root there, run
   `bash install.sh key.pub` once. The installer refuses preexisting deploy
   identities, helper directories, sudo policy, release trees and current
   links. An existing `/opt/scenaria-dev` must be a root-owned directory
   with mode 0755. Inspect partial installs manually.
3. The installer never touches `/etc/ssh/sshd_config` or
   `/etc/ssh/sshd_config.d/*`. Inspect and compare the effective SSH server
   settings for `scenaria-dev-deploy` and any earlier deploy account with
   `sshd -T -C user=<account>,host=<host>,addr=<tailscale-ip>`, checking
   `Match` blocks, `AllowUsers`, `AuthorizedKeysFile` and login methods.
   Confirm `sshd` uses the root-managed authorized keys in
   `/usr/local/lib/scenaria-dev/.ssh` for `scenaria-dev-deploy`, permits
   only the dedicated key with the installed source restriction, `restrict`
   and forced command, and disables password, keyboard-interactive and
   other login methods for this account. Before changing SSH server files,
   save the current configuration, keep a separate administrator SSH
   session open, validate with `sshd -t`, reload `sshd` and verify both the
   new forced command and an existing administrator login; restore the
   saved files if either fails. Verify `sudo -l -U scenaria-dev-deploy`
   allows only the installed no-argument receiver. The sole accepted SSH
   command is `activate`. Keep regular OpenSSH reachable on the VPS
   Tailscale IP. Do not expose another listener. Verify the host Ed25519
   key over a trusted admin connection, independently of CI. Inspect and
   update root helpers and systemd units separately whenever their contract
   changes. They never update themselves from the archive.
4. Keep GitHub's `scenaria-dev` environment restricted to the `main` branch,
   with no tag or PR deployment rule. Protect `main` against history
   rewrites. Configure a dedicated Tailscale workload identity for GitHub's
   OIDC issuer. The repository uses
   [immutable subject claims](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims),
   so the subject has this form, with the numeric owner and repository IDs:
   `repo:octadecimal@<owner-id>/slotbench@<repo-id>:environment:scenaria-dev`.
   Read the current prefix with
   `gh api repos/octadecimal/slotbench/actions/oidc/customization/sub`
   and compare it with the issued subject and the Tailscale binding. Limit
   access to `tag:scenaria-dev-deploy`. Grant that ephemeral tag
   only TCP 22 to the existing VPS. Verify that broader grants do not
   include the tag. No reusable tailnet key or OAuth secret is needed.
   Keep the identity's `ref` claim at `refs/heads/main`. In December 2026
   the Tailscale console discarded edits to the Subject of an identity with
   custom claims. Check the field before saving, then reopen the identity and
   compare the saved subject and claim before you enable deployment.

| GitHub scope | Field | Value |
| --- | --- | --- |
| `scenaria-dev` variable | `TS_OIDC_CLIENT_ID` | Dedicated federated identity client ID |
| `scenaria-dev` variable | `TS_OIDC_AUDIENCE` | Its exact audience |
| `scenaria-dev` variable | `SCENARIA_DEV_DEPLOY_HOST` | VPS Tailscale IPv4 address |
| `scenaria-dev` variable | `SCENARIA_DEV_DEPLOY_KNOWN_HOSTS` | One line `<same IP> ssh-ed25519 <verified base64 public key>` |
| `scenaria-dev` secret | `SCENARIA_DEV_DEPLOY_SSH_KEY` | Distinct dedicated OpenSSH private key with LF line breaks (never reuse or read back an old secret) |
| repository variable | `SCENARIA_DEV_DEPLOY_ENABLED` | Set to `true` last, after the above checks |

Leave the repository variable unset to build without deployment. To stop
future jobs, clear it. Revoke the key or tailnet grant for immediate access
revocation. Existing sessions may need to be terminated separately.

## Activation and recovery

The SSH input is one ASCII line of space-separated SHA, order, artifact
ID, workflow run ID, packaging attempt and SHA-256, followed by the raw ZIP.
The root-owned receiver takes an exclusive lock and stages ordinary files
under the installation root. It limits size, rejects links, aliases and
unknown roots and ignores archived permissions. It never invokes npm, Node
or scripts from the release as root. Only the unprivileged API unit runs
the application. The current relative symlink includes the order, SHA,
artifact ID and digest, so the active order changes atomically with the code.
Retries at the same order and SHA check the incoming digest and active
health. Even when a rebuild has a new artifact ID, the original files stay
in place. The job reports **Already active** with the installed ID and
digest. Reusing an ID with different bytes, an older order or another SHA
at the same order fails. Rerun just the failed job to keep its artifact ID.
The 180-second upload deadline ends before publication. SSH allows 540
seconds for the upload, switch, health checks, rollback and cleanup.

Before any switch, the receiver requires an identical migration fingerprint
on the staged and current releases. A missing or invalid fingerprint blocks
the change. Without a current release, existing SQLite files or sidecars
also block activation, including after a failed first startup. The receiver
checks names only. It never opens the API's database or follows its links.
This gate assumes the state belongs to the installed release. Handle
out-of-band database changes and incompatible application data formats
under maintenance even if the SQL is unchanged.

A failed restart or wrong `sha` at `http://127.0.0.1:3190/healthz` restores
the previous link, restarts the previous build and checks its SHA. A first
failure removes the link and stops both service and socket. The receiver
retains the active and prior managed releases after success. It does not
restore the database or touch artwork. For a failed
rollback or interrupted switch, disable deployment, inspect `current`,
`releases`, `journalctl -u scenaria-dev-api` and health from the host.
Resolve any state issue before restarting.

## First activation by hand

When provisioning a new installation beside existing or migrated state (such
as Switch 2), place the first release by hand before starting services: the
receiver refuses existing SQLite files or sidecars when no `current` release
baseline exists.

1. Obtain the exact green `main` artifact (`scenaria-dev.zip`) and its
   recorded SHA, order, artifact ID, run ID, attempt, SHA-256 digest and
   provenance. Verify the archive digest and confirm its migration
   fingerprint matches the target database before continuing.
2. Under the new root's receiver lock (`/opt/scenaria-dev/.activate.lock`),
   unpack the archive with the reviewed receiver's `unpack` function and the
   expected provenance into a fresh root-owned directory at
   `/opt/scenaria-dev/releases/<order>-<sha>-<artifact>-<digest>`.
3. Write that exact relative path (`releases/<order>-<sha>-<artifact>-<digest>`)
   to `.installed` inside the unpacked directory, and atomically point the
   relative `/opt/scenaria-dev/current` symlink at it.
4. Check `REVISION`, `PROVENANCE.json`, `MIGRATIONS.sha256` and confirm that
   the receiver's own `current` check accepts `/opt/scenaria-dev/current`.
5. When the optional worker is enabled, make the worker's separate
   root-owned copy at `/opt/scenaria-dev/worker` outside `releases/` so
   receiver pruning never touches it.

## Changing the database contract

An intentional code revert goes through `main` as a new commit. Keep all
applied migrations and their SQL intact. A revert that drops an applied
migration also trips the gate. Prefer a forward correction. The deploy
receiver trusts the authenticated publisher to submit the fingerprint from
the checked build.

For an approved migration or a database with no known baseline, use a
maintenance window with a host administrator.

1. Disable automatic deployment, drain in-flight deploys, close ingress and
   stop the Scenaria service and socket. Confirm all writers are stopped.
   Record the current release link and fingerprint. Take a consistent
   private backup of the whole state directory, including any WAL, sidecars
   and artwork. Preserve permissions and ownership. Use the API identity
   for data access and reject links or special files.
2. Restore to a separate empty directory, verify the copy against the backup,
   require SQLite integrity and foreign-key checks to pass, and rehearse
   reopening projects and artwork with the matching old build. Keep this
   verified pre-change point untouched. Rehearse the new build's migration
   on another copy under the API identity and verify the same checks.
3. Obtain the exact green `main` artifact by ID and verify its archive digest,
   revision, provenance and increasing order. With the deployment lock held,
   stage it under a fresh root-owned `releases/<order>-<sha>-<id>-<digest>`
   using the reviewed receiver's `unpack` function with the expected
   provenance. Preserve the fingerprint shipped in the new artifact. Record
   the relative target in `.installed`, atomically replace the `current`
   symlink and start the service. Only the API identity runs migration code.
4. Keep ingress closed while checking the health SHA, database integrity,
   sign-in, project reads and artwork. On failure stop both units, preserve
   the migrated state separately, restore the verified old point into a
   fresh private directory and restore the matching previous link before
   restarting. Reconcile any newer writes before cutover. Never point old
   code at a database with newer migrations. Reopen ingress and re-enable
   deployment only after validation.

## Checks

In `apps/scenaria`, after `npm run build`, run `npm test`,
`python3 -B hosted/release/test_release.py`,
`python3 -B hosted/release/test_switch.py` and
`bash hosted/release/test-deploy.sh` without credentials. `npm test`
includes `apps/scenaria/tests/release-workflow.test.ts`, which evaluates the checked-in
`deploy_scenaria` workflow guard. CI also runs ShellCheck, the archive smoke test
and `bash hosted/release/test-install.sh`, which runs only on the
disposable GitHub-hosted runner and refuses to run elsewhere. After
deployment, compare the workflow summary's artifact ID, SHA and digest with
the active link, and verify the canonical browser origin separately.
