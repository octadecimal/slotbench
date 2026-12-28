# Single hosted development instance

This is the hosted Scenaria development instance. The `scenaria-dev` names
identify the installation on the shared host.
For the default paused mode use just the [socket](scenaria-dev-api.socket) and
[service](scenaria-dev-api.service) in this directory. Leave the separate
D55 worker, provider credentials, firewall policy and other services alone.

Keep both units, the Node executable under `/opt/scenaria-dev/node/bin`,
the releases and the `/opt/scenaria-dev/current` link under root control.
The release contains `REVISION` (full lowercase Git SHA), `dist/harness`,
`dist/node`, the package manifest and runtime dependencies. Use a dedicated
non-login `scenaria-dev-api` user and group with no supplementary access.
Only that account needs write access to `/var/lib/scenaria-dev` (0700),
including `scenaria.sqlite`, its sidecars and `art/`. Follow the
[account provisioning guide](../../api/README.md) as that user with the
same database and a private umask.

The root-only `/etc/scenaria-dev/api.env` contains only
`SCENARIA_ORIGIN=https://www.scenaria.app` and a persistent
`SCENARIA_SESSION_KEY` of 32 random bytes encoded as hex. The edge redirects
the bare apex and earlier hostnames to the canonical origin before sending
traffic to the application. Dedicate the canonical hostname to Scenaria since
cookies span ports. See the [Cloudflare edge runbook](EDGE.md) for the dedicated
connector, redirects and checks.
Use the dedicated Cloudflare Tunnel as the only public route to
`http://127.0.0.1:3190`. Never forward other front ends to that listener.
The hosted sign-in limit of 30 attempts per minute uses a single valid
[`CF-Connecting-IP`](https://developers.cloudflare.com/fundamentals/reference/http-headers/#trust-visitor-ip-headers)
from the IPv4 loopback peer. Local processes can also reach this socket.
An absent or invalid value falls back to the direct peer budget.
`X-Forwarded-For` is ignored. The separate six-attempt limit per normalized
username, session checks and CSRF checks remain active.

Honor the origin's cache headers. Only fingerprinted JS and CSS are public
and immutable. Keep event-stream buffering off and verify the initial SSE
comment arrives immediately through the edge.

Manage the service unit. It requires the matching socket and stopping it
stops the socket too. Systemd binds the single host listener and passes it
directly to Node as file descriptor 3. The process can accept requests and
stream replies while its own network namespace has only private loopback.
New sockets are limited to IPv4, and `bind`, `connect`, `sendto`, `sendmsg`,
`sendmmsg`, `flock`, and `io_uring_*` system calls are denied with `EPERM`.
`/run` is read-only, IPC is isolated (`PrivateIPC=yes`), `/dev/shm`,
`/dev/mqueue`, `/run/lock`, and `/run/shm` are inaccessible, and
`TimeoutStopSec=30s` limits stopping to 30 seconds.
Private `/tmp` and `/var/tmp` (`PrivateTmp=yes`) remain writable because
SQLite may write temporary files (such as transient sort, materialization, or
vacuum files) there, alongside `/var/lib/scenaria-dev`.
No proxy process, second port or host-wide rule is needed.

The service reads the editor bundle and SHA from its working directory on
startup. Check `GET /healthz` for the expected `{"sha":"…"}` after a restart.
The editor can open and save existing scenes. The API rejects job submission,
build, control and refinement requests with HTTP 503 before any queue write.
There is no worker or provider in this configuration.

## Opt in one private development account

Use only for personal development and evaluation. Check the
[FLUX.1 dev terms](https://huggingface.co/black-forest-labs/FLUX.1-dev/blob/main/LICENSE.md)
including filtering or review obligations before use. Keep prompts and outputs
private and review content before sharing. Reassess permissions before
production or access by others. The worker uses the existing concept, build
and refinement workflows. It has no local trial opt-ins.

1. Verify the existing private route and Desktop identity independently.
   Do not grant new tailnet access or expose ComfyUI through ingress.
   The shared VPS also answers SSH from Desktop, so the dedicated-host
   blanket drops in the parent guide are unsuitable here. Create a stable
   non-login `scenaria-dev-worker` user and separate `scenaria-dev-data` group.
   Check that no other workload depends on this provider port.
2. In [provider.nft](provider.nft), replace both address tokens with the
   verified numeric Desktop Tailscale IPv4 and IPv6 addresses. Install as
   root at `/etc/scenaria-dev/provider.nft`. Require nft with atomic
   `destroy table` support. Validate with `nft -c -f`, install and enable
   [the egress unit](scenaria-dev-egress.service) now and at boot. Check
   `nft list table inet scenaria_dev`. Only the worker UID can connect
   from the host to this IPv4 port via tailscale0. Other worker destinations,
   forwarded connections to this port and its IPv6 alternative are dropped.
   Keep this table intact through firewall reloads. Stop the worker before
   changing identities, routes or rules. Repeat these checks after changes.
3. Under root-only `/etc/scenaria-dev`, write `provider.env` containing
   `SCENARIA_COMFY_ORIGIN=http://<Desktop IPv4>:8188` (plus
   `SCENARIA_SPLIT_CONCEPTS=1` when concept splitting is enabled). Verify the
   worker UID can probe the required installed workflows, and both the API
   UID and an unrelated UID fail to reach the same listening provider.
   Offline operation after setup is supported. The API retains its network sandbox.
4. Follow [maintenance and rollback](../release/README.md#changing-the-database-contract)
   with ingress closed and **both** writers stopped. Back up and rehearse
   first. Apply the [shared storage modes](../README.md#prepare-shared-storage-before-either-unit-starts)
   to `/var/lib/scenaria-dev` with group `scenaria-dev-data`. Include sidecars.
   Inspect pending work before starting the worker. The username gate applies
   to new mutations and does not cancel previously authorized jobs.
5. Substitute the same numeric IPv4 address for `@DESKTOP4@` in
   [the worker unit](scenaria-dev-worker.service) before installing. Pin
   `/opt/scenaria-dev/worker` to a separate root-owned copy of the verified
   release outside the receiver's pruning directory. Verify its REVISION,
   worker entry point and migration fingerprint. Start and enable this single
   worker before enabling submissions. Never run a second copy against this DB.
   For each upgrade compare both fingerprints before switching either copy.
   A difference requires full maintenance with **both** writers stopped.
   Switch the API link while stopped, so the worker's preflight sees the
   matching contract. Start the worker first and verify the migrated state
   before starting the API. For a compatible worker update, drain with
   SIGTERM, wait for the unit to stop, switch its copy and verify startup.
   Normal API activation does not restart or repoint the worker.
6. Install [generation.conf](generation.conf) under
   `/etc/systemd/system/scenaria-dev-api.service.d/`. Set
   `SCENARIA_DEV_GENERATION_USER=<provisioned username>` (plus
   `SCENARIA_DEV_SPLIT_CONCEPTS=1` when concept splitting is enabled) in root-only
   `/etc/scenaria-dev/generation.env`. Run `systemctl daemon-reload`
   after changing units. Restart the API and verify SHA, session, data and
   artwork before opening ingress. Verify anonymous rejection and an
   authenticated synthetic concept through storage and reopen. If using a
   temporary test account, enable only that name for the check, log out,
   then select the owner and restart the API. Never share credentials.
   Before changing the name or pausing, let the owner finish or cancel
   work. Close ingress and stop the worker gracefully. Check again for
   pending jobs. Preserve them with the worker disabled until the same
   owner can manage them. An empty generation file and API restart pause
   all generation mutations, including job controls, while retaining
   shared storage permissions. Never leave the worker enabled in this mode.

### Enable or roll back concept splitting

Both `SCENARIA_DEV_SPLIT_CONCEPTS` (API) and `SCENARIA_SPLIT_CONCEPTS` (worker)
default to off. Before switching splitting on:

- Update the pinned worker copy under `/opt/scenaria-dev/worker` to a release
  that includes this slice (an older worker ignores `SCENARIA_SPLIT_CONCEPTS`).
- Confirm the split models are installed on Desktop ComfyUI, the owner has
  reviewed the pond four-way comparison and confirmed personal-testing use, and
  one real split build stays under the worker's 1 GB memory limit.

To enable splitting after owner approval, switch the worker first, then the API:

```sh
# 1. Worker (/etc/scenaria-dev/provider.env), then restart scenaria-dev-worker.service
SCENARIA_SPLIT_CONCEPTS=1

# 2. API (/etc/scenaria-dev/generation.env), then restart scenaria-dev-api.service
SCENARIA_DEV_SPLIT_CONCEPTS=1
```

To pause or roll back splitting later, follow the pause procedure in step 6:
let the owner finish or cancel active work, close ingress, stop
`scenaria-dev-worker.service` gracefully, check for pending jobs, and clear
`/etc/scenaria-dev/generation.env` before restarting `scenaria-dev-api.service`.
Never leave the worker enabled in this paused mode, and never unset both
split settings while generation remains enabled (builds would fall back to
painting from words). Existing scenes stay valid.

### Enable or roll back guided concepts (`flux-concept/v2`)

**Do not enable this switch yet.** It still brings `v2`. The version taken is
`v5`, which the local app uses, and no new concept is to be made with `v2`. Before
the switch is turned on, a later change must make it bring `v5`, and the live
worker must know `v5`.

`SCENARIA_DEV_GUIDED_CONCEPTS` (API) defaults to off at merge, keeping new
hosted concepts on `flux-concept/v1`. An older worker does not know `v2`, so
always update the worker first before enabling the API switch:

1. Update `/opt/scenaria-dev/worker` to a release that includes `flux-concept/v2`,
   confirm `flux1-dev-controlnet-union-pro-2.0.safetensors` is installed on
   Desktop ComfyUI, and confirm the owner has approved the guided-concept comparison.
2. Enable the API switch in `/etc/scenaria-dev/generation.env` and restart
   `scenaria-dev-api.service`:

```sh
SCENARIA_DEV_GUIDED_CONCEPTS=1
```

To roll back, remove `SCENARIA_DEV_GUIDED_CONCEPTS=1` from
`/etc/scenaria-dev/generation.env` and restart `scenaria-dev-api.service`. New
concepts then use `flux-concept/v1` again while existing `v2` jobs stay valid.

## Switch 2: move to the Scenaria installation

The move was completed on 24 December 2026. The
[results](../../../../docs/plans/scenaria-rename.md#switch-2-results) record what
ran. These steps stay as the record of the move and its rollback.

Follow [Switch 2 in the rename plan](../../../../docs/plans/scenaria-rename.md#switch-2-the-hosted-installation)
in exact step order. The shared VPS hosts other services, so every command
below targets only the `scenerra-dev`/`scenerra-tunnel` and
`scenaria-dev`/`scenaria-tunnel` installations. Never run `nft flush ruleset`,
never restart unrelated services or firewalls, and never delete the old
installation, old state, old configuration, backups or locked accounts.
Replace every `<...>` placeholder locally before running commands, and keep
private values out of repository files and pull requests.

### Steps 1–3: Off-host prerequisites

Complete Steps 1–3 before touching the VPS, with owner approval before Step 1
and again before Step 4:

1. Confirm automatic deployment switches are off/unset and deployments are
   drained. Archive the installed old release (ZIP, digest, SHA, provenance
   and pinned Node runtime) and verify it unpacks and its restore command runs.
   Merge the held slices in order (`4, 8, 9, 10, 11`) after passing integration
   checks.
2. Freeze merges after the final held slice, require its green `check` and
   `recovery` jobs, record `<ORDER>`, `<SHA>`, `<ARTIFACT>`, `<RUN_ID>`,
   `<ATTEMPT>`, `<DIGEST>` and `MIGRATIONS.sha256`, verify the migration
   fingerprint equals the installed one, and keep a private copy of the ZIP.
3. Rehearse Steps 4–8, reboot, rollback, reboot and forward again on a
   disposable Ubuntu x64 host with synthetic data, plus restoring one
   old-format recovery point through the archived reader, the offline state
   copy procedure and the final build.

### Step 4: Prepare beside the old installation

The existing `scenerra-dev` installation stays up throughout Step 4. First
confirm capacity, current release metadata, active units and unrelated
services without modifying anything:

```sh
df -h /opt /var/lib /etc
sudo readlink -f /opt/scenerra-dev/current
sudo cat /opt/scenerra-dev/current/REVISION
sudo cat /opt/scenerra-dev/current/MIGRATIONS.sha256
sudo systemctl status --no-pager \
  scenerra-dev-api.socket scenerra-dev-api.service \
  scenerra-dev-worker.service scenerra-dev-egress.service \
  scenerra-tunnel.service
sudo nft list tables
sudo ss -ltnp 'sport = :3190 or sport = :3191'
```

Also confirm off-host administrator access to Cloudflare (to view redirects
and rename the tunnel in place without placing the account certificate on the
VPS), Tailscale policy, GitHub settings and any R2 bucket access, and list
local launchers that set old variables. Stop if anything is missing.

Create the new accounts, group and directory trees beside the old ones.
Create only `/opt/scenaria-dev` here and let the release bootstrap installer
create `/opt/scenaria-dev/releases` (the installer refuses if `releases`
already exists). Leave `/var/lib/scenaria-dev` as an empty root-owned `0700`
directory until Step 6 runs `carry-state.js` and applies the runtime
ownership:

```sh
sudo groupadd --system scenaria-dev-data
sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin scenaria-dev-api
sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin scenaria-dev-worker

sudo install -d -m 0755 -o root -g root /opt/scenaria-dev
sudo install -d -m 0700 -o root -g root /etc/scenaria-dev
sudo install -d -m 0755 -o root -g root /etc/scenaria-edge
sudo install -d -m 0700 -o root -g root /var/lib/scenaria-dev
```

Install the pinned Node runtime under `/opt/scenaria-dev/node` under root
ownership (copying the verified pinned runtime tree without mutating the old
copy) and verify its version:

```sh
sudo test ! -e /opt/scenaria-dev/node || { echo 'STOP: /opt/scenaria-dev/node already exists' >&2; false; }
sudo cp -a /opt/scenerra-dev/node /opt/scenaria-dev/node
sudo chown -R root:root /opt/scenaria-dev/node
/opt/scenaria-dev/node/bin/node --version
```

Create `/etc/scenaria-dev/api.env` with a fresh 32-byte hex session key so
copied cookies stop working (keep the old key with the backup), plus
`provider.env` and `generation.env` if generation is used:

```sh
NEW_SESSION_KEY="$(openssl rand -hex 32)"
sudo install -m 0600 -o root -g root /dev/null /etc/scenaria-dev/api.env
sudo tee /etc/scenaria-dev/api.env >/dev/null <<EOF
SCENARIA_ORIGIN=https://www.scenaria.app
SCENARIA_SESSION_KEY=${NEW_SESSION_KEY}
EOF
unset NEW_SESSION_KEY

# Only when enabling the private development worker:
sudo install -m 0600 -o root -g root /dev/null /etc/scenaria-dev/provider.env
sudo tee /etc/scenaria-dev/provider.env >/dev/null <<'EOF'
SCENARIA_COMFY_ORIGIN=http://<DESKTOP_IP4>:8188
EOF
sudo install -m 0600 -o root -g root /dev/null /etc/scenaria-dev/generation.env
sudo tee /etc/scenaria-dev/generation.env >/dev/null <<'EOF'
SCENARIA_DEV_GENERATION_USER=<PROVISIONED_USER>
EOF
```

Copy the tunnel credential (keeping its UUID and credential intact) and write
`/etc/scenaria-edge/config.yml` keeping both `www.scenaria.app` and the
retained `scenerra.com` route plus the 404 fallback. The tunnel runs as a
dynamic user, so it must be able to read `config.yml`. Only the credential,
which systemd passes to it, stays root-only:

```sh
sudo install -m 0600 -o root -g root /etc/scenerra-edge/tunnel.json /etc/scenaria-edge/tunnel.json
sudo install -m 0644 -o root -g root /dev/null /etc/scenaria-edge/config.yml
sudo tee /etc/scenaria-edge/config.yml >/dev/null <<'EOF'
tunnel: <TUNNEL_UUID>
credentials-file: /run/credentials/scenaria-tunnel.service/tunnel.json
ingress:
  - hostname: www.scenaria.app
    service: http://127.0.0.1:3190
  - hostname: scenerra.com
    service: http://127.0.0.1:3190
  - service: http_status:404
EOF
```

Stage the files with LF line endings. An archive made on Windows can convert
them to CRLF, which the checks below refuse.

From a root-owned staging directory `<STAGE_DIR>` containing the reviewed
`apps/scenaria/hosted/dev` files, render and validate the firewall files as root
without applying them yet. Confirm the rendered `provider.nft` contains the
`table inet scenaria_dev` header and no unrendered `@DESKTOP` placeholder:

```sh
sudo sh -eu -c '
  install -m 0600 -o root -g root /dev/null /etc/scenaria-dev/provider.nft
  sed -e "s/@DESKTOP4@/$2/g" -e "s/@DESKTOP6@/$3/g" "$1/provider.nft" > /etc/scenaria-dev/provider.nft
  grep -q "^table inet scenaria_dev {\$" /etc/scenaria-dev/provider.nft
  ! grep -q "@DESKTOP" /etc/scenaria-dev/provider.nft
' _ '<STAGE_DIR>' '<DESKTOP_IP4>' '<DESKTOP_IP6>'
sudo install -m 0600 -o root -g root '<STAGE_DIR>/provider-switch.nft' /etc/scenaria-dev/provider-switch.nft
sudo install -m 0600 -o root -g root '<STAGE_DIR>/provider-rollback.nft' /etc/scenaria-dev/provider-rollback.nft

sudo nft -c -f /etc/scenaria-dev/provider.nft
sudo nft -c -f /etc/scenaria-dev/provider-switch.nft
sudo nft -c -f /etc/scenaria-dev/provider-rollback.nft
```

Install the new systemd units and generation drop-in, reload systemd, verify
the rendered units, and leave every new unit stopped and disabled:

```sh
sudo install -m 0644 -o root -g root '<STAGE_DIR>/scenaria-dev-api.socket' /etc/systemd/system/scenaria-dev-api.socket
sudo install -m 0644 -o root -g root '<STAGE_DIR>/scenaria-dev-api.service' /etc/systemd/system/scenaria-dev-api.service
sudo install -m 0644 -o root -g root '<STAGE_DIR>/scenaria-dev-egress.service' /etc/systemd/system/scenaria-dev-egress.service
sudo sh -eu -c '
  install -m 0644 -o root -g root /dev/null /etc/systemd/system/scenaria-dev-worker.service
  sed "s/@DESKTOP4@/$2/g" "$1/scenaria-dev-worker.service" > /etc/systemd/system/scenaria-dev-worker.service
  grep -q "^IPAddressAllow=$2/32\$" /etc/systemd/system/scenaria-dev-worker.service
  ! grep -q "@DESKTOP" /etc/systemd/system/scenaria-dev-worker.service
' _ '<STAGE_DIR>' '<DESKTOP_IP4>'
sudo install -m 0644 -o root -g root '<STAGE_DIR>/scenaria-tunnel.service' /etc/systemd/system/scenaria-tunnel.service

# Only when enabling the private development worker:
sudo install -d -m 0755 -o root -g root /etc/systemd/system/scenaria-dev-api.service.d
sudo install -m 0644 -o root -g root '<STAGE_DIR>/generation.conf' /etc/systemd/system/scenaria-dev-api.service.d/generation.conf

sudo systemctl daemon-reload
sudo systemd-analyze verify \
  scenaria-dev-api.socket scenaria-dev-api.service \
  scenaria-dev-egress.service scenaria-dev-worker.service \
  scenaria-tunnel.service
```

Back up the host's SSH server configuration into a fresh root-only directory
`<SSH_BACKUP_DIR>` **before** making any SSH changes:

```sh
sudo sh -eu -c '
  test ! -e "$1"
  install -d -m 0700 -o root -g root "$1"
  cp -a /etc/ssh/sshd_config "$1/"
  if [ -d /etc/ssh/sshd_config.d ]; then
    cp -a /etc/ssh/sshd_config.d "$1/"
  fi
' _ '<SSH_BACKUP_DIR>'
```

Run the reviewed bootstrap installer from [the release guide](../release/README.md)
once with a fresh dedicated Ed25519 key pair (this creates
`/opt/scenaria-dev/releases` and the root helper directory). Compare
effective `sshd` settings for the old and new deploy accounts with
`sudo sshd -T -C`. Keep an administrator session open before editing SSH
configuration, check `sudo sshd -t`, reload SSH only if changed, and verify
both the new forced command and an existing administrator login (restoring
from `<SSH_BACKUP_DIR>` if either fails). Create the new GitHub variables
and store the new private key as the new dev secret, keeping automatic
deployment off/unset.

Stage and publish the verified final release archive `<FINAL_RELEASE_ZIP>` by
hand under `/opt/scenaria-dev` using the new receiver's `lock`, `unpack` and
`current` checks (the receiver refuses first activation once state exists).
Load the extensionless `activate` helper through `SourceFileLoader` with
`python3 -I -B` so no `__pycache__` is written into the helper directory:

```sh
printf '%s  %s\n' '<DIGEST>' '<FINAL_RELEASE_ZIP>' | sudo sha256sum -c -
sudo python3 -I -B - /usr/local/lib/scenaria-dev '<FINAL_RELEASE_ZIP>' \
  '<ORDER>' '<SHA>' '<ARTIFACT>' '<RUN_ID>' '<ATTEMPT>' '<DIGEST>' <<'PY'
import importlib.machinery, importlib.util, os, sys, tempfile
from pathlib import Path

helpers, archive, order, sha, artifact, run_id, attempt, digest = sys.argv[1:]
helper_path = Path(helpers) / "activate"
loader = importlib.machinery.SourceFileLoader("activate", str(helper_path))
spec = importlib.util.spec_from_loader("activate", loader)
assert spec is not None, "could not load receiver helper"
activate = importlib.util.module_from_spec(spec)
loader.exec_module(activate)

os.umask(0o022)
root = Path("/opt/scenaria-dev")
target = f"releases/{order}-{sha}-{artifact}-{digest}"
provenance = dict(
    repository="octadecimal/scenaria",
    sha=sha,
    order=int(order),
    run=int(run_id),
    attempt=int(attempt),
    node=activate.NODE,
)
with activate.lock(root):
    assert not (root / target).exists(), "release already exists"
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        stage = Path(tmp) / "release"
        stage.mkdir()
        activate.unpack(Path(archive), stage, provenance)
        (stage / ".installed").write_text(target)
        stage.rename(root / target)
    activate.switch(root, target)
    assert activate.current(root) == target
    print("staged", target)
PY

sudo diff -u /opt/scenerra-dev/current/MIGRATIONS.sha256 /opt/scenaria-dev/current/MIGRATIONS.sha256
sudo test ! -e /opt/scenaria-dev/worker || { echo 'STOP: /opt/scenaria-dev/worker already exists' >&2; false; }
sudo cp -a /opt/scenaria-dev/current/. /opt/scenaria-dev/worker
sudo chown -R root:root /opt/scenaria-dev/worker
```

### Step 5: Stop and back up

If R2 backups are configured, take and verify an online recovery point with
the old release first. In the app, pause or cancel queued and waiting jobs.
Then close ingress, let the worker finish its current turn, stop the old
worker, API and socket, and confirm no process still listens on 3190/3191 or
has the old database open before copying:

```sh
sudo systemctl stop scenerra-tunnel.service
sudo systemctl stop scenerra-dev-worker.service
sudo systemctl stop scenerra-dev-api.service scenerra-dev-api.socket
pgrep -af 'scenerra-dev|scenerra-tunnel' || true
sudo ss -ltnp 'sport = :3190 or sport = :3191' || true
sudo sh -eu -c '
  command -v fuser >/dev/null || { echo "STOP: fuser (psmisc) is required" >&2; exit 1; }
  for p in /var/lib/scenerra-dev /var/lib/scenerra-dev/scenerra.sqlite \
    /var/lib/scenerra-dev/scenerra.sqlite-wal /var/lib/scenerra-dev/scenerra.sqlite-shm \
    /var/lib/scenerra-dev/scenerra.sqlite-journal; do
    if [ -e "$p" ] && fuser -v "$p"; then
      echo "STOP: process still has $p open" >&2
      exit 1
    fi
  done
  echo "Confirmed: no process has /var/lib/scenerra-dev or its database files open."
'
```

Record any job not yet finished, paused or cancelled. Choose a **new**
private root-owned directory `<BACKUP_DIR>` for each attempt (never reuse an
earlier attempt's directory) and copy the whole old state (preserving
ownership, modes, sidecars and artwork), configuration, units, SSH
configuration and both release targets:

```sh
sudo sh -eu -c '
  test ! -e "$1"
  install -d -m 0700 -o root -g root "$1" "$1/units" "$1/releases" "$1/ssh"
  cp -a /var/lib/scenerra-dev "$1/state"
  cp -a /etc/scenerra-dev "$1/etc-dev"
  cp -a /etc/scenerra-edge "$1/etc-edge"
  for u in scenerra-dev-api.socket scenerra-dev-api.service \
    scenerra-dev-worker.service scenerra-dev-egress.service \
    scenerra-tunnel.service scenerra-dev-api.service.d; do
    if [ -e "/etc/systemd/system/$u" ]; then
      cp -a "/etc/systemd/system/$u" "$1/units/"
    fi
  done
  cp -a /etc/ssh/sshd_config "$1/ssh/"
  if [ -d /etc/ssh/sshd_config.d ]; then
    cp -a /etc/ssh/sshd_config.d "$1/ssh/"
  fi
  cp -a "$(readlink -f /opt/scenerra-dev/current)" "$1/releases/api-current"
  if [ -d /opt/scenerra-dev/worker ]; then
    # The installed worker may be a link to a versioned directory.
    readlink -f /opt/scenerra-dev/worker > "$1/releases/worker.path"
    cp -a "$(readlink -f /opt/scenerra-dev/worker)" "$1/releases/worker"
  fi
' _ '<BACKUP_DIR>'
```

Restore `<BACKUP_DIR>/state` into a fresh empty private verification directory
`<VERIFY_COPY_DIR>` (guarded with `sudo test ! -e '<VERIFY_COPY_DIR>'`) and
verify integrity, foreign keys and readability with the old release before
continuing. Do not proceed without a verified copy. Then disable jobs in the
stopped old state:

```sh
sudo install -m 0640 -o scenerra-dev-api -g scenerra-dev-data /dev/null /var/lib/scenerra-dev/jobs.disabled
# If the old installation was paused (no scenerra-dev-data group):
# sudo install -m 0600 -o scenerra-dev-api -g scenerra-dev-api /dev/null /var/lib/scenerra-dev/jobs.disabled
```

### Step 6: Move

Confirm the old socket, API and worker remain stopped and nothing has the old
database open (`carry-state.js` refuses a source that changes during the copy
or contains unknown top-level entries). Then run `carry-state.js` from the
new release using the pinned Node by absolute path against the existing empty
private `/var/lib/scenaria-dev` directory. `carry-state.js` copies the
database via SQLite's backup API and `art/`, compares digests, schema
migrations and per-table row counts, checks integrity and foreign keys,
writes `jobs.disabled` and pauses queued/waiting jobs while marking running
ones interrupted, writing files owned by the invoking user with modes `0600`
and `0700`:

```sh
sudo sh -eu -c '
  command -v fuser >/dev/null || { echo "STOP: fuser (psmisc) is required" >&2; exit 1; }
  for p in /var/lib/scenerra-dev /var/lib/scenerra-dev/scenerra.sqlite \
    /var/lib/scenerra-dev/scenerra.sqlite-wal /var/lib/scenerra-dev/scenerra.sqlite-shm \
    /var/lib/scenerra-dev/scenerra.sqlite-journal; do
    if [ -e "$p" ] && fuser -v "$p"; then
      echo "STOP: process still has $p open" >&2
      exit 1
    fi
  done
  test -d /var/lib/scenaria-dev
  [ "$(stat -c "%u:%a" /var/lib/scenaria-dev)" = "0:700" ]
  [ -z "$(ls -A /var/lib/scenaria-dev)" ]
  cd /opt/scenaria-dev/current
  exec /opt/scenaria-dev/node/bin/node dist/node/apps/scenaria/hosted/carry-state.js \
    /var/lib/scenerra-dev /var/lib/scenaria-dev
'
```

Apply the new ownership and modes to `/var/lib/scenaria-dev` while keeping
`jobs.disabled` in place:

```sh
# For worker-enabled mode (shared storage modes):
sudo chown -R scenaria-dev-api:scenaria-dev-data /var/lib/scenaria-dev
sudo find /var/lib/scenaria-dev -type d -exec chmod 2770 {} +
sudo find /var/lib/scenaria-dev -type f -exec chmod 0660 {} +

# For paused mode only (no worker):
# sudo chown -R scenaria-dev-api:scenaria-dev-api /var/lib/scenaria-dev
# sudo find /var/lib/scenaria-dev -type d -exec chmod 0700 {} +
# sudo find /var/lib/scenaria-dev -type f -exec chmod 0600 {} +
```

Compare project, job and artwork inventories between `/var/lib/scenerra-dev`
and `/var/lib/scenaria-dev`.

Stop and disable every old unit, move their unit files and drop-in out of
`/etc/systemd/system` into `<BACKUP_DIR>/retired-units/` so nothing can start
them as a dependency, and reload systemd:

```sh
sudo systemctl disable --now \
  scenerra-tunnel.service scenerra-dev-worker.service \
  scenerra-dev-api.service scenerra-dev-egress.service
sudo systemctl stop scenerra-dev-api.socket
sudo sh -eu -c '
  dst="$1/retired-units"
  test ! -e "$dst"
  install -d -m 0700 -o root -g root "$dst"
  for u in scenerra-dev-api.socket scenerra-dev-api.service \
    scenerra-dev-worker.service scenerra-dev-egress.service \
    scenerra-tunnel.service scenerra-dev-api.service.d; do
    if [ -e "/etc/systemd/system/$u" ]; then
      mv "/etc/systemd/system/$u" "$dst/"
    fi
  done
' _ '<BACKUP_DIR>'
sudo systemctl daemon-reload
```

Atomically replace the outgoing `inet scenerra_dev` firewall table with the
rendered `inet scenaria_dev` table using [provider-switch.nft](provider-switch.nft),
then enable and start `scenaria-dev-egress.service` and confirm only
`inet scenaria_dev` remains while other host tables are unchanged:

```sh
sudo nft -c -f /etc/scenaria-dev/provider-switch.nft
sudo nft -f /etc/scenaria-dev/provider-switch.nft
sudo systemctl enable --now scenaria-dev-egress.service
sudo nft list tables
sudo nft list table inet scenaria_dev
```

### Step 7: Validate before any job runs

Confirm `/var/lib/scenaria-dev/jobs.disabled` is present (stop immediately
on `MISSING`) and ingress (`scenaria-tunnel.service`) is stopped. Start only
the API (which requires and starts its socket) and verify loopback health
against the exact SHA:

```sh
sudo test -f /var/lib/scenaria-dev/jobs.disabled && echo present || { echo 'MISSING: stop and do not start the API without jobs.disabled' >&2; false; }
sudo systemctl is-active scenaria-tunnel.service || true
sudo systemctl start scenaria-dev-api.service
curl -fsS http://127.0.0.1:3190/healthz
```

Verify database integrity, file access as `scenaria-dev-api` (and
`scenaria-dev-worker` when enabled), sign-in, project history, artwork, save
and reopen, and that the API and worker point at the same database and
artwork root. Verify egress isolation so only `scenaria-dev-worker` reaches
`http://<DESKTOP_IP4>:8188` while `scenaria-dev-api`, `scenerra-dev-worker`
and an unrelated account fail:

```sh
sudo -u scenaria-dev-worker curl -fsS --max-time 5 http://<DESKTOP_IP4>:8188/system_stats >/dev/null
! sudo -u scenaria-dev-api curl -fsS --max-time 3 http://<DESKTOP_IP4>:8188/system_stats >/dev/null
! sudo -u scenerra-dev-worker curl -fsS --max-time 3 http://<DESKTOP_IP4>:8188/system_stats >/dev/null
```

Confirm no job is queued, waiting or running. Leave paused and interrupted
work untouched for the owner. If generation was paused before Switch 2, keep
`jobs.disabled` in place and leave `scenaria-dev-worker.service` disabled.
Otherwise remove the marker, start the worker, and verify one approved
synthetic concept and its output prefix:

```sh
sudo rm /var/lib/scenaria-dev/jobs.disabled
sudo systemctl start scenaria-dev-worker.service
sudo systemctl status --no-pager scenaria-dev-worker.service
```

### Step 8: Open

Confirm Cloudflare redirects for `scenaria.app`, `scenerra.com`,
`scenerra.app` and `http://www.scenaria.app`, and confirm
`/etc/scenaria-edge/config.yml` keeps both `www.scenaria.app` and the
retained `scenerra.com` route to `http://127.0.0.1:3190` plus the 404
fallback. Start the new tunnel and complete all
[edge recovery checks](EDGE.md#recovery-checks), plus verifying an old cookie
is signed out, SSE arrives immediately and the owner can sign in:

```sh
sudo systemctl start scenaria-tunnel.service
curl -fsS --retry 15 --retry-delay 2 --retry-all-errors http://127.0.0.1:3191/ready
curl -fsS https://www.scenaria.app/healthz
```

From the administrator's machine, rename the tunnel in place to `scenaria`
without deleting it. `cloudflared` has no rename command. Use the Cloudflare
API: `PATCH /accounts/<ACCOUNT_ID>/cfd_tunnel/<TUNNEL_UUID>` with
`{"name":"scenaria"}`. If you use the dashboard instead, don't accept an offer
to migrate the tunnel, because this host keeps its own `config.yml`. The name
is only a label: the UUID and credential stay the same, so a failed rename
doesn't affect the site and can be done later.

Update the Tailscale policy to replace the old deploy tag and grant with the
new deploy tag limited to TCP 22 on this VPS. Enable the new units at boot
(include `scenaria-dev-worker.service` only if generation is active). If R2
backups are configured, point them at `/var/lib/scenaria-dev` and verify one
new recovery point. Then check the shared host's other services:

```sh
sudo systemctl enable \
  scenaria-dev-api.service scenaria-dev-egress.service \
  scenaria-tunnel.service
# Only when generation is active:
# sudo systemctl enable scenaria-dev-worker.service
```

### Step 9: Retain

Keep `/opt/scenerra-dev`, `/var/lib/scenerra-dev`, `/etc/scenerra-dev`,
`/etc/scenerra-edge`, `<BACKUP_DIR>`, `<SSH_BACKUP_DIR>` and the locked old
accounts private and unused. Update local launchers on both machines and
carry over local trial directories as described in the rename plan.

### Rollback

At any failure from Step 5 onward, keep both automatic deployment switches
off and run these steps in order:

1. Stop and disable all new units, confirm no new writer remains, move the
   new unit files and drop-in aside so nothing can start them as a
   dependency, and preserve `/var/lib/scenaria-dev` separately if it was
   populated or accepted writes (never delete state):

   ```sh
   sudo systemctl disable --now \
     scenaria-tunnel.service scenaria-dev-worker.service \
     scenaria-dev-api.service scenaria-dev-egress.service
   sudo systemctl stop scenaria-dev-api.socket
   pgrep -af 'scenaria-dev|scenaria-tunnel' || true
   sudo ss -ltnp 'sport = :3190 or sport = :3191' || true
   sudo sh -eu -c '
     command -v fuser >/dev/null || { echo "STOP: fuser (psmisc) is required" >&2; exit 1; }
     for p in /var/lib/scenaria-dev /var/lib/scenaria-dev/scenaria.sqlite \
       /var/lib/scenaria-dev/scenaria.sqlite-wal /var/lib/scenaria-dev/scenaria.sqlite-shm \
       /var/lib/scenaria-dev/scenaria.sqlite-journal; do
       if [ -e "$p" ] && fuser -v "$p"; then
         echo "STOP: process still has $p open" >&2
         exit 1
       fi
     done
     # Step 5 may have failed before it created the backup directory.
     install -d -m 0700 -o root -g root "$1"
     units_dst="$1/rolled-back-new-units"
     test ! -e "$units_dst"
     install -d -m 0700 -o root -g root "$units_dst"
     for u in scenaria-dev-api.socket scenaria-dev-api.service \
       scenaria-dev-worker.service scenaria-dev-egress.service \
       scenaria-tunnel.service scenaria-dev-api.service.d; do
       if [ -e "/etc/systemd/system/$u" ]; then
         mv "/etc/systemd/system/$u" "$units_dst/"
       fi
     done
     if [ -d /var/lib/scenaria-dev ] && [ -n "$(ls -A /var/lib/scenaria-dev)" ]; then
       state_dst="$1/rolled-back-new-state"
       test ! -e "$state_dst"
       cp -a /var/lib/scenaria-dev "$state_dst"
     fi
   ' _ '<BACKUP_DIR>'
   sudo systemctl daemon-reload
   ```

2. Restore the old unit files and drop-in by explicit name from
   `<BACKUP_DIR>/retired-units/` (or `<BACKUP_DIR>/units/` if Step 6 did not
   move them yet), reload systemd, atomically swap the firewall back with
   [provider-rollback.nft](provider-rollback.nft), enable and start
   `scenerra-dev-egress.service`, and confirm only `inet scenerra_dev`
   remains while unrelated host tables are unchanged:

   ```sh
   sudo sh -eu -c '
     src="$1/retired-units"
     [ -d "$src" ] || src="$1/units"
     for u in scenerra-dev-api.socket scenerra-dev-api.service \
       scenerra-dev-worker.service scenerra-dev-egress.service \
       scenerra-tunnel.service scenerra-dev-api.service.d; do
       if [ -e "$src/$u" ]; then
         cp -a "$src/$u" /etc/systemd/system/
       fi
     done
   ' _ '<BACKUP_DIR>'
   sudo systemctl daemon-reload
   # Still enabled if the failure came before Step 6.
   sudo systemctl disable --now scenerra-dev-worker.service
   sudo nft -c -f /etc/scenaria-dev/provider-rollback.nft
   sudo nft -f /etc/scenaria-dev/provider-rollback.nft
   sudo systemctl enable --now scenerra-dev-egress.service
   sudo nft list tables
   sudo nft list table inet scenerra_dev
   ```

3. Restore `/etc/scenerra-dev` or `/opt/scenerra-dev` from `<BACKUP_DIR>` if
   either changed (leave `/var/lib/scenerra-dev` untouched unless its checks
   fail, in which case restore from `<BACKUP_DIR>/state`). Create
   `/var/lib/scenerra-dev/jobs.disabled` if Step 5 failed before writing it,
   then start only the old API and socket:

   ```sh
   sudo test -f /var/lib/scenerra-dev/jobs.disabled ||
     sudo install -m 0640 -o scenerra-dev-api -g scenerra-dev-data /dev/null /var/lib/scenerra-dev/jobs.disabled
   sudo test -f /var/lib/scenerra-dev/jobs.disabled
   sudo systemctl start scenerra-dev-api.service
   curl -fsS http://127.0.0.1:3190/healthz
   ```

4. Compare jobs in `/var/lib/scenerra-dev` against `/var/lib/scenaria-dev`
   (and `<BACKUP_DIR>/rolled-back-new-state` if preserved). In the old app,
   pause or cancel every queued or waiting job; with the owner's approval,
   cancel any stuck running job without retrying it; reconcile any newer
   writes before reopening. Keep `scenerra-dev-worker.service` disabled until
   uncertain work is reviewed, and never restart a worker that was paused
   before Switch 2 without approval.

5. Restore `/etc/scenerra-edge` if modified, start `scenerra-tunnel.service`
   last, restore the old tunnel name from the administrator's machine and the
   backup schedule if changed, restore saved SSH settings from
   `<SSH_BACKUP_DIR>` (or `<BACKUP_DIR>/ssh`) if new ones caused the failure,
   re-enable the old units at boot, and verify the old SHA, sign-in,
   projects, artwork, egress and edge recovery checks:

   ```sh
   sudo systemctl start scenerra-tunnel.service
   sudo systemctl enable \
     scenerra-dev-api.service scenerra-dev-egress.service \
     scenerra-tunnel.service
   # Only if generation was active before Switch 2, uncertain work has been
   # reviewed, and the owner explicitly approved resuming the old worker:
   # sudo rm /var/lib/scenerra-dev/jobs.disabled
   # sudo systemctl enable --now scenerra-dev-worker.service
   curl -fsS --retry 15 --retry-delay 2 --retry-all-errors http://127.0.0.1:3191/ready
   curl -fsS https://www.scenaria.app/healthz
   ```

   If the tunnel was renamed in Step 8, name it `scenerra` again the same way.

### Forward again after a rollback

To attempt Switch 2 again after a rollback, never delete state and never
reuse an earlier attempt's `<BACKUP_DIR>`:

1. Pick a fresh `<RETAINED_NEW_STATE_DIR>` and a fresh `<BACKUP_DIR>` for the
   new attempt. Move the rolled-back `/var/lib/scenaria-dev` to the retained
   path and recreate `/var/lib/scenaria-dev` as an empty root-owned `0700`
   directory ready for `carry-state.js`:

   ```sh
   sudo sh -eu -c '
     test ! -e "$1"
     mv /var/lib/scenaria-dev "$1"
     install -d -m 0700 -o root -g root /var/lib/scenaria-dev
   ' _ '<RETAINED_NEW_STATE_DIR>'
   ```

2. Skip creating `scenaria-dev-api`, `scenaria-dev-worker` and
   `scenaria-dev-data`, and skip re-running `install.sh` (the bootstrap
   installer refuses existing accounts, helper directories, sudo policy and
   `/opt/scenaria-dev/releases`).
3. Reinstall the new systemd unit files and drop-in from `<STAGE_DIR>` (using
   the Step 4 unit-installation commands, or from the prior attempt's
   `<PREVIOUS_BACKUP_DIR>/rolled-back-new-units` if unchanged), run
   `sudo systemctl daemon-reload` and `sudo systemd-analyze verify`, and
   leave all new units stopped and disabled. Confirm `/etc/scenaria-dev/*`,
   `/etc/scenaria-edge/*`, `/opt/scenaria-dev/current` and
   `/opt/scenaria-dev/worker` match the exact rehearsed artifact (re-stage
   only if a new artifact was built and rehearsed).
4. Run Steps 5–9 from the top using the new `<BACKUP_DIR>`.
