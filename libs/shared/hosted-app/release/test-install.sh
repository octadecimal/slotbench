#!/usr/bin/env bash
set -euo pipefail
if [[ ${GITHUB_ACTIONS-} != true || ${RUNNER_ENVIRONMENT-} != github-hosted || $(uname -s) != Linux ]]; then
  echo 'Refusing to run installer test outside the disposable GitHub-hosted runner' >&2
  exit 1
fi
if [[ $EUID != 0 ]]; then
  exec sudo -n --preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT bash "$(realpath "$0")" \
    "$(dirname "$(dirname "$(command -v node)")")" "$RUNNER_TEMP" "$GITHUB_SHA" "$1"
fi

node=$1
archives=$2
sha=$3
order=$4
cd "$(dirname "$0")"
src=../server
account=slotbench-apps-deploy
helpers=/usr/local/lib/slotbench-apps
root=/opt/slotbench-apps
policy=/etc/sudoers.d/$account
config=/etc/slotbench-apps
units=(animatica.socket animatica.service mechanaria.socket mechanaria.service slotbench-apps-tunnel.service)
paths=("$root" "$policy" "$helpers" "$config" "${units[@]/#//etc/systemd/system/}")
permissions() {
  stat -c '%n %U:%G %a' "$@"
  if command -v getfacl >/dev/null; then
    getfacl -p "$@"
  else
    python3 -I - "$@" <<'PY'
import os, sys
for path in sys.argv[1:]:
    print(path, {k: os.getxattr(path, k).hex() for k in os.listxattr(path) if k.startswith("system.posix_acl_")})
PY
  fi
}
expect_mode() {
  local mode=$1 path
  shift
  for path in "$@"; do
    [[ $(stat -c '%u:%g:%a' "$path") == "0:0:$mode" ]] || { permissions "$path"; exit 1; }
  done
}
absent() {
  for path in "${paths[@]}"; do [[ ! -e $path && ! -L $path ]] || exit 1; done
  if getent passwd "$account" || getent group "$account"; then exit 1; fi
  for unit in "${units[@]}"; do
    [[ $(systemctl show "$unit" -p LoadState --value) == not-found ]]
  done
}
absent
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ssh-keygen -q -t ed25519 -N '' -C fixture -f "$tmp/key"
refused() {
  if bash "${3:-$src/install.sh}" "$1" "$2" >"$tmp/log" 2>&1; then echo "Unexpected install" >&2; exit 1; fi
  grep -Fq 'Refusing installation' "$tmp/log" || { cat "$tmp/log"; exit 1; }
}
mkdir "$tmp/bin"
ln -s /usr/bin/true "$tmp/bin/node"
refused "$tmp/key.pub" "$tmp"
grep -q 'wrong Node' "$tmp/log"
# Occupied loopback ports must stop installation before anything is written.
python3 -B - "$src/install.sh" "$tmp/key.pub" "$node" <<'PY'
import socket, subprocess, sys
for port in (3200, 3201, 3202):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", port))
        listener.listen()
        result = subprocess.run(["bash", *sys.argv[1:]], capture_output=True)
        assert result.returncode and b"port in use" in result.stderr, result
PY
cat "$tmp/key.pub" "$tmp/key.pub" > "$tmp/multiple"
refused "$tmp/multiple" "$node"
refused /dev/null "$node"
absent
runtime=/run/systemd/system
wants=$runtime/hosting-test.target.wants
mkdir "$wants"
for path in "${paths[@]}" "$runtime/animatica.service" "$wants/animatica.socket"; do
  ln -s "$tmp/missing" "$path"
  refused "$tmp/key.pub" "$node"
  [[ $(readlink "$path") == "$tmp/missing" ]]
  unlink "$path"
done
rmdir "$wants"
dropin=$runtime/mechanaria.socket.d
mkdir "$dropin"
touch "$dropin/local.conf"
refused "$tmp/key.pub" "$node"
rm "$dropin/local.conf"
rmdir "$dropin"
for name in "$account" animatica mechanaria slotbench-apps-tunnel; do
  groupadd --system "$name"
  refused "$tmp/key.pub" "$node"
  getent group "$name"
  groupdel "$name"
  useradd --system --no-user-group --gid nogroup --no-create-home "$name"
  refused "$tmp/key.pub" "$node"
  getent passwd "$name"
  userdel "$name"
done
(
  exec 8</opt
  flock -n 8
  refused "$tmp/key.pub" "$node"
  grep -Fq 'installation in progress' "$tmp/log"
)
(
  mkdir -p "$tmp/tree/libs/shared/hosted-app"
  cp "$src/../../../../.nvmrc" "$tmp/tree/"
  cp -r "$src" "$tmp/tree/libs/shared/hosted-app/"
  copy=$tmp/tree/libs/shared/hosted-app/server
  rm "$copy/app.service"
  refused "$tmp/key.pub" "$node" "$copy/install.sh"
  grep -Fq 'missing or invalid app.service' "$tmp/log"
)
absent

# Fail the final command and make sure even the units and sudo policy disappear.
printf '#!/bin/sh\nexit 42\n' > "$tmp/bin/useradd"
chmod 755 "$tmp/bin/useradd"
status=0
PATH="$tmp/bin:$PATH" bash "$src/install.sh" "$tmp/key.pub" "$node" || status=$?
[[ $status == 42 ]]
absent

# Record what a plain mkdir inherits on this runner, without changing /opt.
(
  umask 022
  probe=$(mktemp -d /opt/hosting-probe.XXXXXXXX)
  trap 'rm -rf "$probe"' EXIT
  mkdir "$probe/plain"
  permissions /opt "$probe/plain"
)
bash "$src/install.sh" "$tmp/key.pub" "$node"
dirs=("$root" "$root"/{animatica,mechanaria}{,/releases} "$root"/node{,/bin} "$config" "$helpers" "$helpers/.ssh")
run_probe=
cleanup() {
  local status=$?
  if [[ -n $run_probe ]]; then
    if mountpoint -q "$run_probe/mount"; then umount "$run_probe/mount"; fi
    rm -rf "$run_probe"
  fi
  if (( status != 0 )); then permissions /opt "${dirs[@]}" >&2; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
expect_mode 755 "${dirs[@]}" "$root/node/bin/node" "$helpers/activate" "$helpers/forced-command"
expect_mode 644 "$helpers/.ssh/authorized_keys" "$config/tunnel.yml" "${units[@]/#//etc/systemd/system/}"
expect_mode 440 "$policy"
python3 -I - "${dirs[@]}" <<'PY'
import os, sys
for path in sys.argv[1:]:
    assert not any(k.startswith("system.posix_acl_") for k in os.listxattr(path)), path
PY
refused "$tmp/key.pub" "$node"
for unit in "${units[@]}"; do
  [[ $(systemctl show "$unit" -p ActiveState --value) == inactive ]]
  if [[ $unit == *.socket ]]; then
    [[ $(systemctl show "$unit" -p UnitFileState --value) == static ]]
  else
    [[ $(systemctl show "$unit" -p UnitFileState --value) == disabled ]]
  fi
done
systemd-analyze verify animatica.service mechanaria.service animatica.socket mechanaria.socket
cmp "$node/bin/node" "$root/node/bin/node"
cmp "$src/tunnel.yml" "$config/tunnel.yml"
cmp "$src/activate.py" "$helpers/activate"
cmp "$src/forced-command.sh" "$helpers/forced-command"
[[ $(<"$policy") == "$account ALL=(root) NOPASSWD: $helpers/activate \"\"" ]]
[[ $(<"$helpers/.ssh/authorized_keys") == "from=\"100.64.0.0/10\",restrict,command=\"$helpers/forced-command\" $(cut -d' ' -f1-2 "$tmp/key.pub")" ]]
if sudo -u "$account" sudo -n -- "$helpers/activate" extra; then exit 1; fi
receive() {
  sudo -u "$account" env SSH_ORIGINAL_COMMAND=activate "$helpers/forced-command"
}
if receive </dev/null 2>"$tmp/error"; then exit 1; fi
grep -Fxq 'invalid activation request' "$tmp/error"
send() {
  local digest
  digest=$(sha256sum "$5")
  { printf '%s %s %s %s %s\n' "$1" "$2" "$3" "$4" "${digest%% *}"; cat "$5"; } | receive
}
check_app() {
  local url=http://127.0.0.1:$2
  expect_mode 755 "$root/$1/current/." "$root/$1/current/public"
  expect_mode 644 "$root/$1/current/server.ts" "$root/$1/current/public/index.html"
  [[ $(curl -fsS "$url/healthz") == "{\"sha\":\"${3:-$sha}\"}" ]]
  curl -fsS "$url/" | cmp - "$root/$1/current/public/index.html"
  systemctl is-enabled --quiet "$1.service"
}
send mechanaria "$sha" "$order" 11 "$archives/mechanaria.zip"
check_app mechanaria 3201
pid=$(systemctl show mechanaria -p MainPID --value)
[[ -e /proc/$pid/ns/ipc && ! /proc/$pid/ns/ipc -ef /proc/self/ns/ipc ]]

bad=1111111111111111111111111111111111111111
probe_sha=2222222222222222222222222222222222222222
python3 -B - "$archives/animatica.zip" "$tmp" "$bad" "$order" "$probe_sha" <<'PY'
import json, sys, zipfile
from pathlib import Path
from package_release import activate
source, target, bad, order, probe = sys.argv[1:]

def fixture(name, sha, number, changes):
    changes["REVISION"] = (sha + "\n").encode()
    changes["PROVENANCE.json"] = activate.provenance("animatica", sha, number)
    with zipfile.ZipFile(source) as src, zipfile.ZipFile(f"{target}/{name}.zip", "x") as out:
        for entry in src.infolist():
            out.writestr(entry, changes.get(entry.filename, src.read(entry)))

fixture("crash", bad, int(order)+1, {"server.ts": b"process.exit(1)"})
fixture("bad", bad, int(order)+1, {"server.ts": b"setInterval(() => {}, 10000)"})
test = json.dumps(Path("sandbox_probe.py").read_text())
prefix = f"""import {{ spawnSync }} from "node:child_process";
process.once("SIGUSR2", () => {{
  const child = spawnSync("/usr/bin/python3", ["-I", "-"], {{input: {test}, stdio: ["pipe", "inherit", "inherit", 3]}});
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}});
process.on("SIGTERM", () => {{}});
"""
with zipfile.ZipFile(source) as src:
    fixture("probe", probe, int(order)-1, {"server.ts": prefix.encode() + src.read("server.ts"),
                                          "public/index.html": b"x" * (2 << 20)})
PY
if send animatica "$bad" "$((order+1))" 10 "$tmp/crash.zip" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'new revision did not become healthy' "$tmp/error"
for unit in animatica.service animatica.socket; do
  [[ $(systemctl show "$unit" -p ActiveState --value) == inactive ]]
done
[[ $(systemctl show animatica.service -p UnitFileState --value) == disabled ]]
[[ ! -L $root/animatica/current ]]
# Create both fixtures before systemd builds the service's mount namespace.
run_probe=$(mktemp -d /run/hosting-probe.XXXXXXXX)
chmod 755 "$run_probe"
mkdir "$run_probe/mount"
mount -t tmpfs -o size=1M,mode=0755,nosuid,nodev,noexec tmpfs "$run_probe/mount"
mkdir -m 1777 "$run_probe/plain" "$run_probe/mount/nested"
if ! send animatica "$probe_sha" "$((order-1))" 15 "$tmp/probe.zip"; then
  journalctl -u animatica.service --no-pager -n 60
  exit 1
fi
check_app animatica 3200 "$probe_sha"
curl -fsSI http://127.0.0.1:3200/ | tr -d '\r' | grep -ix 'Content-Length: 2097152'
[[ $(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3200/missing) == 404 ]]
[[ $(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3200/) == 405 ]]
[[ $(systemctl show animatica.service -p TimeoutStopUSec --value) == 10s ]]
# DynamicUser can keep the root read-only even if the explicit policy is lost.
grep -Fxq 'ProtectSystem=strict' /etc/systemd/system/animatica.service || {
  echo 'Missing ProtectSystem=strict in the installed service.' >&2
  exit 1
}
# The probe shuts down the inherited listener, so run it only after the HTTP checks.
invocation=$(systemctl show animatica.service -p InvocationID --value)
systemctl kill --kill-whom=main --signal=USR2 animatica.service
for _ in {1..120}; do
  journalctl "_SYSTEMD_INVOCATION_ID=$invocation" --no-pager -o cat > "$tmp/probe.log"
  if grep -Fxq 'sandbox probe passed' "$tmp/probe.log"; then break; fi
  [[ $(systemctl show animatica.service -p InvocationID --value) == "$invocation" ]] || break
  sleep 1
done
cat "$tmp/probe.log"
probe_error=
if [[ $(systemctl show animatica.service -p InvocationID --value) != "$invocation" ]]; then
  # The probe already reported its failures. Only diagnose a silent exit here.
  if [[ -s $tmp/probe.log ]]; then exit 1; fi
  probe_error='The service stopped or restarted during the sandbox probe.'
elif ! grep -Fxq 'sandbox probe passed' "$tmp/probe.log"; then
  probe_error='Timed out after 120 seconds waiting for the sandbox probe.'
fi
if [[ -n $probe_error ]]; then
  echo "$probe_error" >&2
  systemctl show animatica.service -p ActiveState -p SubState -p Result -p MainPID -p NRestarts
  journalctl -u animatica.service --no-pager -n 60
  exit 1
fi
# The probe ignores SIGTERM. Replacing it must finish inside the receiver's timeout.
send animatica "$sha" "$order" 12 "$archives/animatica.zip"
check_app animatica 3200
if send animatica "$bad" "$((order+1))" 16 "$tmp/crash.zip" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'new revision did not become healthy' "$tmp/error"
check_app animatica 3200
if send animatica "$bad" "$((order+1))" 13 "$tmp/bad.zip" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'new revision did not become healthy' "$tmp/error"
check_app animatica 3200
if send animatica "$bad" "$((order-1))" 14 "$tmp/bad.zip" 2>"$tmp/error"; then exit 1; fi
grep -Fq 'stale or conflicting release' "$tmp/error"
check_app animatica 3200
check_app mechanaria 3201
[[ $pid != 0 && $pid == "$(systemctl show mechanaria -p MainPID --value)" ]]

# Rehearse the documented removal verbatim.
sed -n '/Remove everything\./,$ { s/^  sudo /sudo /p; }' ../README.md > "$tmp/remove"
[[ $(wc -l < "$tmp/remove") == 5 ]]
bash -eu "$tmp/remove"
absent
