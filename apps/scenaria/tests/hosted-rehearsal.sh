#!/usr/bin/env bash
# Run only on the fresh GitHub-hosted VM allocated to the recovery job.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(ps -p 1 -o comm=)" = systemd
runner=$(id -un)
node=$(command -v node)
: "${PLAYWRIGHT_BROWSERS_PATH:?Set the browser install path before running the rehearsal}"
test "${PLAYWRIGHT_BROWSERS_PATH:0:1}" = /
for path in /opt/scenaria /etc/scenaria /var/lib/scenaria /var/lib/scenaria-rehearsal-source \
  /etc/systemd/system/scenaria-api.service /etc/systemd/system/scenaria-worker.service; do
  sudo test ! -e "$path"
  sudo test ! -L "$path"
done
for ns in scenaria-rehearsal-vps scenaria-rehearsal-provider; do
  sudo test ! -e "/run/netns/$ns"
  sudo test ! -L "/run/netns/$ns"
done
for unit in scenaria-api scenaria-worker; do
  test "$(systemctl show --property=LoadState --value "$unit")" = not-found
done
for path in dist/harness/index.html dist/node/apps/scenaria/{api,worker}/server.js \
  dist/node/apps/scenaria/hosted/{policy,recovery,r2}.js; do
  test -s "$path"
done

work=$(mktemp -d)
metadata="$work/fixture.json"
vps=scenaria-rehearsal-vps
desktop=scenaria-rehearsal-provider
cleanup() {
  rc=$?
  if (( rc != 0 )); then
    sudo journalctl --no-pager -n 80 -u scenaria-api -u scenaria-worker || true
    cat "$work/proxy.log" "$work/provider.log" 2>/dev/null || true
  fi
  sudo systemctl stop scenaria-worker scenaria-api || true
  for ns in "$vps" "$desktop"; do
    if sudo ip netns list | cut -d' ' -f1 | grep -Fxq "$ns"; then
      sudo ip netns pids "$ns" | xargs -r sudo kill || true
      sudo ip netns del "$ns"
    fi
  done
}
trap cleanup EXIT
runs_in() {
  local namespace=$1
  shift
  sudo ip netns exec "$namespace" runuser -u "$runner" -- \
    env PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" "$node" "$@"
}

sudo groupadd scenaria-data
for unit in scenaria-api scenaria-worker; do
  sudo useradd --system -g scenaria-data -s /usr/sbin/nologin "$unit"
done
# The packaged units use /usr/bin/node. Place the runner's pinned test binary there.
if [[ ! "$node" -ef /usr/bin/node ]]; then
  sudo install -m 0755 "$node" /usr/bin/node
fi
sudo install -d -m 0755 /opt/scenaria /opt/scenaria/current
python3 -B hosted/release/production_install.py "$work/production"
sudo cp -R package.json dist "$work/production/node_modules" /opt/scenaria/current/
sudo chmod -R go-w /opt/scenaria/current
sudo install -d -m 0700 /etc/scenaria
key=$(openssl rand -hex 32)
printf 'SCENARIA_ORIGIN=https://127.0.0.1:3443\nSCENARIA_SESSION_KEY=%s\n' "$key" \
  | sudo install -m 0600 /dev/stdin /etc/scenaria/api.env
printf 'SCENARIA_COMFY_ORIGIN=http://100.90.80.70:8188\n' \
  | sudo install -m 0600 /dev/stdin /etc/scenaria/provider.env
printf '%s\n' '{"grants":[{"src":["tag:scenaria-vps"],"dst":["100.90.80.70"],"ip":["tcp:8188"]}]}' \
  | sudo install -m 0600 /dev/stdin /etc/scenaria/effective-grant.json

# These two namespaces share only this veth, with no default route or host peer.
for ns in "$vps" "$desktop"; do
  sudo ip netns add "$ns"
  sudo ip -n "$ns" link set lo up
done
sudo ip -n "$vps" link add tailscale0 type veth peer name provider0 netns "$desktop"
sudo ip -n "$vps" addr add 100.90.80.69/30 dev tailscale0
sudo ip -n "$desktop" addr add 100.90.80.70/30 dev provider0
sudo ip -n "$vps" link set tailscale0 up
sudo ip -n "$desktop" link set provider0 up
sudo /usr/bin/node /opt/scenaria/current/dist/node/apps/scenaria/hosted/policy.js render > "$work/rules.json"
for family in v4 v6; do
  firewall=iptables
  if [[ "$family" == v6 ]]; then firewall=ip6tables; fi
  while read -r -a rule; do
    sudo ip netns exec "$vps" "$firewall" "${rule[@]}"
  done < <(jq -r --arg family "$family" '.[$family][]' "$work/rules.json")
done

for unit in scenaria-api scenaria-worker; do
  sudo install -m 0644 "hosted/$unit.service" "/etc/systemd/system/$unit.service"
  sudo install -d "/etc/systemd/system/$unit.service.d"
  printf '[Service]\nNetworkNamespacePath=/run/netns/%s\n' "$vps" \
    | sudo install -m 0644 /dev/stdin "/etc/systemd/system/$unit.service.d/network.conf"
done
# Probe under the API service's actual sandbox and UID while the provider listens.
sudo install -m 0644 tests/hosted-rehearsal-net.mjs /opt/scenaria/current/
sudo install -m 0644 tests/hosted-rehearsal-storage.mjs /opt/scenaria/current/
printf '[Service]\nExecStartPost=/usr/bin/node /opt/scenaria/current/hosted-rehearsal-net.mjs deny\n' \
  | sudo install -m 0644 /dev/stdin /etc/systemd/system/scenaria-api.service.d/probe.conf
sudo systemctl daemon-reload

prepare_storage() {
  local stage=$1 database=/var/lib/scenaria/scenaria.sqlite suffix
  printf 'Preparing %s SQLite storage\n' "$stage"
  if ! sudo test -f "$database"; then
    printf 'Missing %s rehearsal database at %s\n' "$stage" "$database" >&2
    return 1
  fi
  sudo chgrp scenaria-data /var/lib/scenaria
  sudo chmod 2770 /var/lib/scenaria
  sudo chgrp -R scenaria-data /var/lib/scenaria/art
  sudo find /var/lib/scenaria/art -type d -exec chmod 2770 {} +
  sudo find /var/lib/scenaria/art -type f -exec chmod 0660 {} +
  sudo chgrp scenaria-data "$database"
  sudo chmod 0660 "$database"
  for suffix in -wal -shm; do
    if sudo test -f "$database$suffix"; then
      sudo chgrp scenaria-data "$database$suffix"
      sudo chmod 0660 "$database$suffix"
    fi
  done
  printf 'Checking %s SQLite writes and sidecar permissions under both service identities\n' "$stage"
  sudo /usr/bin/node /opt/scenaria/current/hosted-rehearsal-storage.mjs "$database"
}
wait_for_api() {
  if ! sudo ip netns exec "$vps" timeout 25s bash -o pipefail -c '
    until curl --noproxy "*" -fks --max-time 2 https://127.0.0.1:3443/session \
      | jq -e "$1" >/dev/null; do
      sleep 0.2
    done
  ' _ 'has("account") and .account == null and (.csrfToken | type == "string" and length > 0)'; then
    echo "Packaged API did not serve an HTTPS guest session within 25 seconds" >&2
    return 1
  fi
}
check_unit_identity() {
  local unit=$1 pid uid gid
  pid=$(systemctl show --property=MainPID --value "$unit")
  test "$pid" -gt 0
  uid=$(id -u "$unit")
  gid=$(getent group scenaria-data | cut -d: -f3)
  sudo awk -v uid="$uid" -v gid="$gid" '
    $1=="Uid:" && $2==uid && $3==uid && $4==uid && $5==uid { user=1 }
    $1=="Gid:" && $2==gid && $3==gid && $4==gid && $5==gid { group=1 }
    $1=="Umask:" && $2=="0007" { mask=1 }
    END { exit !(user && group && mask) }
  ' "/proc/$pid/status"
}
sudo "$node" tests/hosted-rehearsal-fixture.mjs seed /var/lib/scenaria unused "$metadata"
prepare_storage fresh
runs_in "$desktop" tests/hosted-rehearsal-net.mjs provider > "$work/provider.log" 2>&1 &
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
runs_in "$vps" tests/hosted-rehearsal-net.mjs proxy "$work" > "$work/proxy.log" 2>&1 &

for ((attempt=0; attempt<100; attempt++)); do
  if grep -qx ready "$work/provider.log" && grep -qx ready "$work/proxy.log"; then break; fi
  sleep 0.1
done
grep -qx ready "$work/provider.log"
grep -qx ready "$work/proxy.log"
sudo systemctl start scenaria-api scenaria-worker
wait_for_api
check_unit_identity scenaria-api
check_unit_identity scenaria-worker
runs_in "$vps" tests/hosted-rehearsal-client.mjs worker "$metadata"
sudo systemctl stop scenaria-worker scenaria-api
sudo ip netns pids "$desktop" | xargs -r sudo kill
sudo ip -n "$vps" link set tailscale0 down
sudo mv -T /var/lib/scenaria /var/lib/scenaria-rehearsal-source
sudo "$node" tests/hosted-rehearsal-fixture.mjs restore /var/lib/scenaria-rehearsal-source /var/lib/scenaria "$metadata"
prepare_storage restored
sudo test -f /var/lib/scenaria/jobs.disabled
sudo systemctl start scenaria-worker
test "$(systemctl show --property=ConditionResult --value scenaria-worker)" = no
test "$(systemctl show --property=MainPID --value scenaria-worker)" = 0
# Remove the test probe when there is no live endpoint to probe.
sudo rm /etc/systemd/system/scenaria-api.service.d/probe.conf
sudo systemctl daemon-reload
sudo systemctl start scenaria-api
wait_for_api
check_unit_identity scenaria-api
runs_in "$vps" tests/hosted-rehearsal-client.mjs browser "$metadata"
