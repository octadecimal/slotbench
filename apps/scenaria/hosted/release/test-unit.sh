#!/usr/bin/env bash
# Runs only on the disposable GitHub-hosted Linux runner.
set -euo pipefail

if [[ ${GITHUB_ACTIONS-} != true || ${RUNNER_ENVIRONMENT-} != github-hosted || $(uname -s) != Linux ]]; then
  echo 'Refusing to run unit test outside the disposable GitHub-hosted runner' >&2
  exit 1
fi

if [[ $EUID != 0 ]]; then
  exec sudo -n --preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT bash "$(realpath "$0")" \
    "$(dirname "$(dirname "$(command -v node)")")" "$@"
fi

if [[ $# -ne 3 ]]; then
  echo 'Usage: test-unit.sh <node-dir> <archive-zip> <sha>' >&2
  exit 1
fi

node_dir=$1
archive=$2
sha=$3
release_dir=$(dirname "$(realpath "$0")")
dev_dir=$(realpath "$release_dir/../dev")

root=/opt/scenaria-dev
config=/etc/scenaria-dev
state=/var/lib/scenaria-dev
systemd_dir=/etc/systemd/system
dropin_dir=$systemd_dir/scenaria-dev-api.service.d
units=(scenaria-dev-api.socket scenaria-dev-api.service)
users=(scenaria-dev-api scenaria-dev-worker)
groups=(scenaria-dev-api scenaria-dev-worker scenaria-dev-data)
paths=("$root" "$config" "$state" "$dropin_dir" "${units[@]/#/$systemd_dir/}")

for account in "${users[@]}"; do
  if getent passwd "$account" >/dev/null; then
    echo "Refusing to run unit test: user $account already exists" >&2
    exit 1
  fi
done
for grp in "${groups[@]}"; do
  if getent group "$grp" >/dev/null; then
    echo "Refusing to run unit test: group $grp already exists" >&2
    exit 1
  fi
done
for existing in "${paths[@]}"; do
  if [[ -e $existing || -L $existing ]]; then
    echo "Refusing to run unit test: $existing already exists" >&2
    exit 1
  fi
done
for unit in "${units[@]}"; do
  if [[ $(systemctl show "$unit" -p LoadState --value) != not-found ]]; then
    echo "Refusing to run unit test: unit $unit is already loaded" >&2
    exit 1
  fi
done

python3 -B - <<'PY'
import socket
with socket.socket() as sock:
    try:
        sock.bind(("127.0.0.1", 3190))
    except OSError as error:
        raise SystemExit(f"Refusing to run unit test: 127.0.0.1:3190 is in use ({error})")
PY

tmp=$(mktemp -d)
run_probe=
tmp_marker=
vartmp_marker=
cleanup() {
  systemctl stop "${units[@]}" >/dev/null 2>&1 || true
  rm -rf "$dropin_dir" "$systemd_dir/scenaria-dev-api.service" "$systemd_dir/scenaria-dev-api.socket"
  systemctl daemon-reload >/dev/null 2>&1 || true
  if [[ -n $run_probe ]]; then
    if mountpoint -q "$run_probe/mount"; then umount "$run_probe/mount"; fi
    rm -rf "$run_probe"
  fi
  rm -rf "$root" "$config" "$state" "$tmp" "$tmp_marker" "$vartmp_marker"
  for account in "${users[@]}"; do
    if getent passwd "$account" >/dev/null; then userdel "$account" || true; fi
  done
  for grp in "${groups[@]}"; do
    if getent group "$grp" >/dev/null; then groupdel "$grp" || true; fi
  done
}
trap cleanup EXIT

groupadd --system scenaria-dev-data
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin scenaria-dev-api
useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin scenaria-dev-worker

install -d -m 0755 -o root -g root "$root" "$root/releases"
cp -a "$node_dir" "$root/node"
chown -R root:root "$root/node"

python3 -I -B - "$release_dir/activate.py" "$archive" "$sha" <<'PY'
import hashlib, importlib.machinery, importlib.util, json, os, sys, tempfile, zipfile
from pathlib import Path

helper_path, archive_path, expected_sha = sys.argv[1:]
loader = importlib.machinery.SourceFileLoader("activate", helper_path)
spec = importlib.util.spec_from_loader("activate", loader)
assert spec is not None
activate = importlib.util.module_from_spec(spec)
loader.exec_module(activate)

os.umask(0o022)
root = Path("/opt/scenaria-dev")
archive = Path(archive_path)
with zipfile.ZipFile(archive) as z:
    provenance = json.loads(z.read("PROVENANCE.json"))
assert provenance["sha"] == expected_sha, provenance
assert provenance["node"] == activate.NODE, provenance
with archive.open("rb") as stream:
    digest = hashlib.file_digest(stream, "sha256").hexdigest()
target = f"releases/{provenance['order']}-{expected_sha}-1-{digest}"
with activate.lock(root):
    with tempfile.TemporaryDirectory(dir=root) as tmp_dir:
        stage = Path(tmp_dir) / "release"
        stage.mkdir()
        activate.unpack(archive, stage, provenance)
        (stage / ".installed").write_text(target)
        stage.rename(root / target)
    activate.switch(root, target)
    assert activate.current(root) == target
PY

install -d -m 0700 -o root -g root "$config"
session_key=$(openssl rand -hex 32)
install -m 0600 -o root -g root /dev/null "$config/api.env"
cat > "$config/api.env" <<EOF
SCENARIA_ORIGIN=https://www.scenaria.app
SCENARIA_SESSION_KEY=${session_key}
EOF
install -m 0600 -o root -g root /dev/null "$config/generation.env"

install -d -m 2770 -o scenaria-dev-api -g scenaria-dev-data "$state" "$state/art"
sudo -u scenaria-dev-api -g scenaria-dev-data sh -c \
  "umask 0007 && exec $root/node/bin/node $root/current/dist/node/apps/scenaria/api/provision.js $state/scenaria.sqlite test" \
  <<< 'test-unit-secret'
chown -R scenaria-dev-api:scenaria-dev-data "$state"
find "$state" -type d -exec chmod 2770 {} +
find "$state" -type f -exec chmod 0660 {} +

install -m 0644 -o root -g root "$dev_dir/scenaria-dev-api.socket" "$systemd_dir/scenaria-dev-api.socket"
install -m 0644 -o root -g root "$dev_dir/scenaria-dev-api.service" "$systemd_dir/scenaria-dev-api.service"
install -d -m 0755 -o root -g root "$dropin_dir"
install -m 0644 -o root -g root "$dev_dir/generation.conf" "$dropin_dir/generation.conf"

systemctl daemon-reload
systemd-analyze verify scenaria-dev-api.socket scenaria-dev-api.service

run_probe=$(mktemp -d /run/scenaria-probe.XXXXXXXX)
chmod 755 "$run_probe"
mkdir "$run_probe/mount"
mount -t tmpfs -o size=1M,mode=0755,nosuid,nodev,noexec tmpfs "$run_probe/mount"
mkdir -m 1777 "$run_probe/plain" "$run_probe/mount/nested"
install -d -m 0770 -o root -g scenaria-dev-data "$run_probe/group"
tmp_marker=$(mktemp -p /tmp scenaria-unit-marker.XXXXXXXX)
vartmp_marker=$(mktemp -p /var/tmp scenaria-unit-marker.XXXXXXXX)
chmod 644 "$tmp_marker" "$vartmp_marker"
sudo -u scenaria-dev-api test -r "$tmp_marker"
sudo -u scenaria-dev-api test -r "$vartmp_marker"

systemctl start scenaria-dev-api.service

python3 -I -B - "$sha" "$root/current/dist/harness/index.html" "$state" "$root" <<'PY'
import http.client
import json
import subprocess
import sys
import time
from pathlib import Path

sha, index_path, state_dir, root_dir = sys.argv[1:]
origin = "https://www.scenaria.app"
username = "test"
password = "test-unit-secret"


def wait_healthz(timeout=20.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        conn = http.client.HTTPConnection("127.0.0.1", 3190, timeout=2)
        try:
            conn.request("GET", "/healthz")
            resp = conn.getresponse()
            body = resp.read()
            if resp.status == 200 and json.loads(body).get("sha") == sha:
                return
        except (OSError, ValueError, http.client.HTTPException):
            pass
        finally:
            conn.close()
        time.sleep(0.05)
    raise SystemExit("Timed out waiting for /healthz")


class Client:
    def __init__(self):
        self.cookies = {}
        self.csrf = ""

    def request(self, method, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", 3190, timeout=5)
        headers = {}
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        if method not in ("GET", "HEAD", "OPTIONS"):
            headers["Origin"] = origin
            headers["X-CSRF-Token"] = self.csrf
        if body is not None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body).encode()
        else:
            payload = None
        try:
            conn.request(method, path, body=payload, headers=headers)
            resp = conn.getresponse()
            for header in resp.headers.get_all("Set-Cookie") or []:
                pair = header.split(";", 1)[0]
                name, value = pair.split("=", 1)
                self.cookies[name.strip()] = value.strip()
            data = resp.read()
            return resp.status, resp.headers, data
        finally:
            conn.close()

    def sign_in(self):
        status, _, data = self.request("GET", "/session")
        assert status == 200, (status, data)
        self.csrf = json.loads(data)["csrfToken"]
        status, _, data = self.request("POST", "/session", {"username": username, "password": password})
        assert status == 200, (status, data)
        parsed = json.loads(data)
        assert parsed["account"]["username"] == username, parsed
        self.csrf = parsed["csrfToken"]


wait_healthz()

# Editor page loads.
conn = http.client.HTTPConnection("127.0.0.1", 3190, timeout=5)
conn.request("GET", "/")
resp = conn.getresponse()
page = resp.read()
conn.close()
assert resp.status == 200 and page == Path(index_path).read_bytes()

client = Client()
client.sign_in()

# Save a project and read it back.
status, _, data = client.request("POST", "/projects", {"requestId": "unit-proj-1", "name": "Unit Test Project"})
assert status in (200, 201), (status, data)
project = json.loads(data)
project_id = project["projectId"]
status, _, data = client.request("GET", f"/projects/{project_id}")
assert status == 200 and json.loads(data)["projectId"] == project_id, (status, data)
status, _, data = client.request("GET", f"/projects/{project_id}/scene")
assert status == 200 and "scene" in json.loads(data), (status, data)

# Event stream sends its first bytes immediately.
stream_conn = http.client.HTTPConnection("127.0.0.1", 3190, timeout=2)
stream_conn.request(
    "GET",
    f"/projects/{project_id}/events",
    headers={"Cookie": "; ".join(f"{k}={v}" for k, v in client.cookies.items())},
)
stream_resp = stream_conn.getresponse()
assert stream_resp.status == 200, stream_resp.status
first_line = stream_resp.readline()
stream_conn.close()
assert first_line == b": connected\n", first_line

# Second process as scenaria-dev-worker writes artwork and a concept_drafts row while API runs.
art_id = "11111111-1111-4111-8111-111111111111"
worker_js = f"""
import sharp from 'sharp';
import {{ openApiDatabase }} from './dist/node/apps/scenaria/api/database.js';
import {{ artworkStore }} from './dist/node/libs/scenaria/artwork/index.js';
const db = await openApiDatabase('{state_dir}/scenaria.sqlite');
try {{
  const bytes = await sharp({{ create: {{ width: 1, height: 1, channels: 3, background: 'red' }} }}).png().toBuffer();
  const store = artworkStore(db, '{state_dir}/art');
  const record = {{
    variant: {{
      id: '{art_id}',
      assetId: '00000000-0000-4000-8000-000000000002',
      sourceId: '{art_id}',
      crop: {{
        source: {{ width: 1, height: 1 }},
        region: {{ x: 0, y: 0, width: 1, height: 1 }},
        output: {{ width: 1, height: 1 }},
      }},
      pivot: {{ x: 0.5, y: 0.5 }},
    }},
    prompt: 'synthetic',
    provider: '00000000-0000-4000-8000-000000000001',
    model: 'synthetic',
    workflow: {{ id: 'flux-concept', version: 'v1' }},
    settings: {{}},
    references: [],
    derivatives: [],
  }};
  await store.publish('{project_id}', record, [{{ id: '{art_id}', bytes }}], tx => {{
    tx.run('INSERT INTO concept_drafts (project, concept, draft) VALUES (?, ?, ?)',
      '{project_id}', '{art_id}', JSON.stringify({{}}));
  }});
}} finally {{
  db.close();
}}
"""
subprocess.run(
    [
        "sudo", "-u", "scenaria-dev-worker", "-g", "scenaria-dev-data",
        "sh", "-c", f"umask 0007 && cd {root_dir}/current && exec {root_dir}/node/bin/node --input-type=module -",
    ],
    input=worker_js,
    text=True,
    check=True,
)

# Read artwork back through the API (exercises sharp on providerOriginal).
status, headers, png_bytes = client.request("GET", f"/projects/{project_id}/files/{art_id}")
assert status == 200, (status, png_bytes)
assert headers.get("Content-Type", "").startswith("image/png"), headers
assert png_bytes.startswith(b"\x89PNG\r\n\x1a\n"), png_bytes[:16]

# Keep one event stream open across the restart.
live_stream = http.client.HTTPConnection("127.0.0.1", 3190, timeout=5)
live_stream.request(
    "GET",
    f"/projects/{project_id}/events",
    headers={"Cookie": "; ".join(f"{k}={v}" for k, v in client.cookies.items())},
)
live_resp = live_stream.getresponse()
assert live_resp.status == 200, live_resp.status
assert live_resp.readline() == b": connected\n"

# Restart the unit inside the receiver's 60s limit and record how long it takes until /healthz answers.
restart_start = time.monotonic()
subprocess.run(["systemctl", "restart", "scenaria-dev-api.service"], check=True, timeout=60)
remaining = 60.0 - (time.monotonic() - restart_start)
assert remaining > 0, "Restart exceeded 60s limit"
wait_healthz(timeout=remaining)
restart_elapsed = time.monotonic() - restart_start
assert restart_elapsed <= 60.0, f"Restart took {restart_elapsed:.3f}s"
print(f"Restart to /healthz: {restart_elapsed:.3f}s", flush=True)

# The event stream opened before the restart must close promptly.
live_resp.read()
live_stream.close()

# Health, sign-in, saved project and artwork still work after restart.
post_client = Client()
post_client.sign_in()
status, _, data = post_client.request("GET", f"/projects/{project_id}")
assert status == 200 and json.loads(data)["projectId"] == project_id, (status, data)
status, _, png_bytes = post_client.request("GET", f"/projects/{project_id}/files/{art_id}")
assert status == 200 and png_bytes.startswith(b"\x89PNG\r\n\x1a\n")
PY

[[ $(systemctl show scenaria-dev-api.service -p TimeoutStopUSec --value) == 30s ]]
pid=$(systemctl show scenaria-dev-api.service -p MainPID --value)
[[ $pid != 0 && -e /proc/$pid/ns/ipc && ! /proc/$pid/ns/ipc -ef /proc/self/ns/ipc ]]

install -m 0644 -o root -g root "$release_dir/unit_probe.py" "$root/unit_probe.py"
cat > "$dropin_dir/zz-probe.conf" <<EOF
[Service]
ExecStart=
ExecStart=/usr/bin/python3 -I -B $root/unit_probe.py $tmp_marker $vartmp_marker
EOF
systemctl daemon-reload
systemctl restart scenaria-dev-api.service

invocation=$(systemctl show scenaria-dev-api.service -p InvocationID --value)
for _ in {1..100}; do
  journalctl "_SYSTEMD_INVOCATION_ID=$invocation" --no-pager -o cat > "$tmp/probe.log"
  if grep -Fxq 'sandbox probe passed' "$tmp/probe.log"; then break; fi
  sleep 0.2
done

cat "$tmp/probe.log"
if ! grep -Fxq 'sandbox probe passed' "$tmp/probe.log"; then
  systemctl show scenaria-dev-api.service -p ActiveState -p SubState -p Result -p ExecMainStatus
  exit 1
fi
[[ $(systemctl show scenaria-dev-api.service -p ExecMainStatus --value) == 0 ]]

rm -f "$dropin_dir/zz-probe.conf" "$root/unit_probe.py"
systemctl daemon-reload
echo 'Scenaria unit test passed.'
