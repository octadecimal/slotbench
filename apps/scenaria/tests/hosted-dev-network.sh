#!/usr/bin/env bash
# Disposable Linux checks for hosted/dev:
# 1. systemd-analyze verify for all rendered dev units (paused and generation drop-in)
# 2. Disposable mount + network namespace rehearsal for provider.nft,
#    provider-switch.nft, and provider-rollback.nft (including failed-load preservation)
set -euo pipefail

repo_root=$(pwd)
node_bin=$(command -v node)

verify_units() {
  local root
  root=$(mktemp -d)
  trap 'rm -rf "$root"' RETURN

  mkdir -p \
    "$root/etc/systemd/system" \
    "$root/usr/lib/systemd/system" \
    "$root/etc/scenaria-dev" \
    "$root/etc/scenaria-edge" \
    "$root/opt/scenaria-dev/node/bin" \
    "$root/opt/scenaria-dev/current" \
    "$root/opt/scenaria-dev/worker" \
    "$root/var/lib/scenaria-dev" \
    "$root/usr/sbin" \
    "$root/usr/bin" \
    "$root/usr/local/bin"

  for bin in \
    "$root/opt/scenaria-dev/node/bin/node" \
    "$root/usr/sbin/nft" \
    "$root/usr/bin/cmp" \
    "$root/usr/local/bin/cloudflared"; do
    printf '#!/bin/sh\nexit 0\n' > "$bin"
    chmod 0755 "$bin"
  done

  : > "$root/etc/scenaria-dev/api.env"
  : > "$root/etc/scenaria-dev/generation.env"
  : > "$root/etc/scenaria-dev/provider.env"
  : > "$root/etc/scenaria-dev/provider.nft"
  : > "$root/etc/scenaria-edge/tunnel.json"
  : > "$root/etc/scenaria-edge/config.yml"

  cat > "$root/etc/group" <<'EOF'
root:x:0:
scenaria-dev-api:x:61103:
scenaria-dev-worker:x:61102:
scenaria-dev-data:x:61104:
EOF
  cat > "$root/etc/passwd" <<'EOF'
root:x:0:0:root:/root:/bin/sh
scenaria-dev-api:x:61103:61103::/nonexistent:/usr/sbin/nologin
scenaria-dev-worker:x:61102:61102::/nonexistent:/usr/sbin/nologin
EOF

  for target in local-fs.target network-pre.target shutdown.target sysinit.target network-online.target multi-user.target; do
    printf '[Unit]\nDescription=Stub %s\n' "$target" > "$root/usr/lib/systemd/system/$target"
  done
  for svc in nftables.service tailscaled.service; do
    printf '[Unit]\nDescription=Stub %s\n\n[Service]\nType=oneshot\nExecStart=/usr/bin/cmp --version\n' "$svc" \
      > "$root/usr/lib/systemd/system/$svc"
  done

  cp "$repo_root/hosted/dev/scenaria-dev-api.socket" "$root/etc/systemd/system/"
  cp "$repo_root/hosted/dev/scenaria-dev-api.service" "$root/etc/systemd/system/"
  cp "$repo_root/hosted/dev/scenaria-dev-egress.service" "$root/etc/systemd/system/"
  sed 's/@DESKTOP4@/100.90.80.70/g' "$repo_root/hosted/dev/scenaria-dev-worker.service" \
    > "$root/etc/systemd/system/scenaria-dev-worker.service"
  cp "$repo_root/hosted/dev/scenaria-tunnel.service" "$root/etc/systemd/system/"

  # Paused mode (without generation drop-in)
  systemd-analyze --root="$root" --man=no verify \
    scenaria-dev-api.socket \
    scenaria-dev-api.service \
    scenaria-dev-egress.service \
    scenaria-dev-worker.service \
    scenaria-tunnel.service

  # Generation-enabled mode (with generation.conf drop-in)
  mkdir -p "$root/etc/systemd/system/scenaria-dev-api.service.d"
  cp "$repo_root/hosted/dev/generation.conf" \
    "$root/etc/systemd/system/scenaria-dev-api.service.d/generation.conf"
  systemd-analyze --root="$root" --man=no verify \
    scenaria-dev-api.socket \
    scenaria-dev-api.service \
    scenaria-dev-egress.service \
    scenaria-dev-worker.service \
    scenaria-tunnel.service

  echo 'Verified all rendered Scenaria dev units and drop-in with systemd-analyze verify.'
}

verify_units

exec sudo -n unshare --mount --net -- bash -seu -- "$node_bin" "$repo_root" <<'ISOLATED'
node_bin=$1
repo_root=$2

test "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)"
command -v nft >/dev/null || { echo 'nft command not found' >&2; exit 1; }

mount --make-rprivate /
tmp=$(mktemp -d)
desktop_pid=""
listener_pid=""
cleanup() {
  if [[ -n "$listener_pid" ]]; then kill "$listener_pid" 2>/dev/null || true; fi
  if [[ -n "$desktop_pid" ]]; then kill "$desktop_pid" 2>/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT

mkdir -p "$tmp/etc-upper" "$tmp/etc-work"
mount -t overlay overlay -o "lowerdir=/etc,upperdir=$tmp/etc-upper,workdir=$tmp/etc-work" /etc

printf 'scenerra-dev-worker:x:61101:\nscenaria-dev-worker:x:61102:\nscenaria-dev-api:x:61103:\n' >> /etc/group
printf 'scenerra-dev-worker:x:61101:61101::/nonexistent:/usr/sbin/nologin\n' >> /etc/passwd
printf 'scenaria-dev-worker:x:61102:61102::/nonexistent:/usr/sbin/nologin\n' >> /etc/passwd
printf 'scenaria-dev-api:x:61103:61103::/nonexistent:/usr/sbin/nologin\n' >> /etc/passwd

mkdir -p /etc/scenerra-dev /etc/scenaria-dev
cat > "$tmp/old-provider.nft" <<'EOF'
destroy table inet scenerra_dev
table inet scenerra_dev {
  chain output {
    type filter hook output priority -10; policy accept;
    meta skuid "scenerra-dev-worker" oifname "tailscale0" ip daddr 100.90.80.70 tcp dport 8188 accept
    meta skuid "scenerra-dev-worker" drop
    ip daddr 100.90.80.70 tcp dport 8188 drop
    ip6 daddr fd7a:115c:a1e0::70 tcp dport 8188 drop
  }
  chain forward {
    type filter hook forward priority -10; policy accept;
    ip daddr 100.90.80.70 tcp dport 8188 drop
    ip6 daddr fd7a:115c:a1e0::70 tcp dport 8188 drop
  }
}
EOF
sed -e 's/@DESKTOP4@/100.90.80.70/g' -e 's/@DESKTOP6@/fd7a:115c:a1e0::70/g' \
  "$repo_root/hosted/dev/provider.nft" > "$tmp/new-provider.nft"
cp "$tmp/old-provider.nft" /etc/scenerra-dev/provider.nft
cp "$tmp/new-provider.nft" /etc/scenaria-dev/provider.nft

unshare --net -- sleep 120 &
desktop_pid=$!
for _ in $(seq 1 50); do
  if [[ -e "/proc/$desktop_pid/ns/net" ]] && \
     [[ "$(readlink "/proc/$desktop_pid/ns/net")" != "$(readlink /proc/self/ns/net)" ]]; then
    break
  fi
  sleep 0.1
done
test "$(readlink "/proc/$desktop_pid/ns/net")" != "$(readlink /proc/self/ns/net)"

ip link set lo up
ip link add tailscale0 type veth peer name desktop0
ip link set desktop0 netns "$desktop_pid"
ip link set tailscale0 up
ip addr add 100.90.80.1/24 dev tailscale0
ip -6 addr add fd7a:115c:a1e0::1/64 nodad dev tailscale0

nsenter -t "$desktop_pid" -n ip link set lo up
nsenter -t "$desktop_pid" -n ip link set desktop0 up
nsenter -t "$desktop_pid" -n ip addr add 100.90.80.70/24 dev desktop0
nsenter -t "$desktop_pid" -n ip -6 addr add fd7a:115c:a1e0::70/64 nodad dev desktop0

nsenter -t "$desktop_pid" -n "$node_bin" --input-type=module - "$tmp/listeners.ready" <<'JS' &
import { writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';

const readyFile = process.argv[2];
const bindings = [
  ['100.90.80.70', 8188],
  ['100.90.80.70', 8189],
  ['fd7a:115c:a1e0::70', 8188],
];
for (const [host, port] of bindings) {
  const server = createServer(socket => socket.end('ok'));
  server.listen(port, host);
  await once(server, 'listening');
}
writeFileSync(readyFile, 'ready\n');
await new Promise(() => {});
JS
listener_pid=$!

for _ in $(seq 1 50); do
  [[ -f "$tmp/listeners.ready" ]] && break
  sleep 0.1
done
test -f "$tmp/listeners.ready"

"$node_bin" --input-type=module - "$repo_root" "$tmp" <<'JS'
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';

const [repoRoot, tmpDir] = process.argv.slice(2);
const oldWorker = 61101;
const newWorker = 61102;
const apiUid = 61103;
const switchFile = join(repoRoot, 'hosted/dev/provider-switch.nft');
const rollbackFile = join(repoRoot, 'hosted/dev/provider-rollback.nft');
const unrenderedFile = join(repoRoot, 'hosted/dev/provider.nft');

function nftTables() {
  return execFileSync('nft', ['list', 'tables'], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter(Boolean)
    .sort();
}

async function probe(uid, host, port) {
  const child = spawn(process.execPath, ['-e', `
    process.setgroups([]);
    process.setgid(${uid});
    process.setuid(${uid});
    const socket = require('node:net').connect({ port: ${port}, host: '${host}' });
    socket.setTimeout(1200, () => process.exit(2));
    socket.on('data', data => process.exit(data.toString() === 'ok' ? 0 : 1));
    socket.on('error', () => process.exit(2));
    socket.on('end', () => process.exit(1));
  `], { stdio: 'inherit' });
  const [code] = await once(child, 'exit');
  assert.ok(code === 0 || code === 2, `unexpected probe exit ${code} for uid=${uid} ${host}:${port}`);
  return code === 0;
}

async function assertOnlyWorkerReaches(allowedUid, blockedUid) {
  assert.equal(await probe(allowedUid, '100.90.80.70', 8188), true);
  assert.equal(await probe(blockedUid, '100.90.80.70', 8188), false);
  assert.equal(await probe(apiUid, '100.90.80.70', 8188), false);
  assert.equal(await probe(allowedUid, '100.90.80.70', 8189), false);
  assert.equal(await probe(allowedUid, 'fd7a:115c:a1e0::70', 8188), false);
  assert.equal(await probe(apiUid, 'fd7a:115c:a1e0::70', 8188), false);
}

// Create an unrelated host table to prove Switch 2 never touches other services.
const otherTableFile = join(tmpDir, 'other-service.nft');
writeFileSync(
  otherTableFile,
  'table inet other_service {\n  chain output {\n    type filter hook output priority 0; policy accept;\n  }\n}\n',
);
execFileSync('nft', ['-f', otherTableFile]);

// 1. Baseline: outgoing scenerra_dev table active.
execFileSync('nft', ['-f', '/etc/scenerra-dev/provider.nft']);
assert.deepEqual(nftTables(), ['table inet other_service', 'table inet scenerra_dev']);
await assertOnlyWorkerReaches(oldWorker, newWorker);

// 2. Failed forward swap (unrendered incoming file) must leave inet scenerra_dev intact.
copyFileSync(unrenderedFile, '/etc/scenaria-dev/provider.nft');
const failedSwitch = spawnSync('nft', ['-f', switchFile], { encoding: 'utf8' });
assert.notEqual(failedSwitch.status, 0, 'unrendered incoming provider.nft must fail nft -f');
assert.deepEqual(nftTables(), ['table inet other_service', 'table inet scenerra_dev']);
await assertOnlyWorkerReaches(oldWorker, newWorker);

// 3. Valid forward swap atomically replaces inet scenerra_dev with inet scenaria_dev.
copyFileSync(join(tmpDir, 'new-provider.nft'), '/etc/scenaria-dev/provider.nft');
execFileSync('nft', ['-c', '-f', switchFile]);
execFileSync('nft', ['-f', switchFile]);
assert.deepEqual(nftTables(), ['table inet other_service', 'table inet scenaria_dev']);
await assertOnlyWorkerReaches(newWorker, oldWorker);

// Reapplying /etc/scenaria-dev/provider.nft directly remains idempotent.
execFileSync('nft', ['-f', '/etc/scenaria-dev/provider.nft']);
assert.deepEqual(nftTables(), ['table inet other_service', 'table inet scenaria_dev']);
await assertOnlyWorkerReaches(newWorker, oldWorker);

// 4. Failed rollback swap (invalid outgoing file) must leave inet scenaria_dev intact.
writeFileSync('/etc/scenerra-dev/provider.nft', 'table inet scenerra_dev { invalid syntax\n');
const failedRollback = spawnSync('nft', ['-f', rollbackFile], { encoding: 'utf8' });
assert.notEqual(failedRollback.status, 0, 'invalid rollback provider.nft must fail nft -f');
assert.deepEqual(nftTables(), ['table inet other_service', 'table inet scenaria_dev']);
await assertOnlyWorkerReaches(newWorker, oldWorker);

// 5. Valid rollback swap atomically replaces inet scenaria_dev with inet scenerra_dev.
copyFileSync(join(tmpDir, 'old-provider.nft'), '/etc/scenerra-dev/provider.nft');
execFileSync('nft', ['-c', '-f', rollbackFile]);
execFileSync('nft', ['-f', rollbackFile]);
assert.deepEqual(nftTables(), ['table inet other_service', 'table inet scenerra_dev']);
await assertOnlyWorkerReaches(oldWorker, newWorker);

console.log('Verified forward and rollback nftables swaps, worker-only egress, and atomic preservation on failed loads.');
JS
ISOLATED
