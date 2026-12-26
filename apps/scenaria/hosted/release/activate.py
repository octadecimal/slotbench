#!/usr/bin/python3 -I
"""Root-owned Scenaria dev receiver. No command arguments or environment overrides."""
import contextlib
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import zipfile

ROOT = Path("/opt/scenaria-dev")
STATE = Path("/var/lib/scenaria-dev")
UNIT = "scenaria-dev-api.service"
NODE = "v24.19.0"
MAX_ARCHIVE = 128 << 20
MAX_BYTES = 384 << 20
NUMBER = r"[1-9][0-9]{0,19}"
SHA = r"[0-9a-f]{40}"
DIGEST = r"[0-9a-f]{64}"
TARGET = rf"releases/({NUMBER})-({SHA})-({NUMBER})-({DIGEST})"
PAYLOAD = ("package.json", "dist/harness/index.html", "dist/node/apps/hosted/dev/server.js",
           "node_modules/@img/sharp-linux-x64/package.json",
           "node_modules/@node-rs/argon2-linux-x64-gnu/package.json")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unpack(archive, destination, provenance):
    # Create ordinary files exclusively in a fresh private directory. Never
    # extract metadata, trust member modes, or let zipfile rewrite paths.
    size = 0
    directories = set()
    with zipfile.ZipFile(archive) as z:
        require(len(z.infolist()) <= 30000, "too many files")
        for entry in z.infolist():
            name = entry.filename
            require(entry.orig_filename == name and "\\" not in name and
                    len(name) <= 512 and name.count("/") <= 32 and
                    all(p not in ("", ".", "..") for p in name.split("/")) and
                    (name in ("package.json", "REVISION", "PROVENANCE.json", "MIGRATIONS.sha256") or
                     name.startswith(("dist/", "node_modules/"))) and
                    stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG) and
                    entry.compress_type in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED),
                    "unsupported archive member")
            size += entry.file_size
            require(size <= MAX_BYTES, "expanded release too large")
            directories.update(Path(name).parents)
            require(len(directories) <= 10000, "too many directories")
            path = destination / name
            path.parent.mkdir(parents=True, exist_ok=True)
            require(not path.exists(), "duplicate member")
            with z.open(entry) as src, path.open("xb") as out:
                shutil.copyfileobj(src, out)
                require(out.tell() == entry.file_size, "truncated file")
    for name in PAYLOAD:
        path = destination / name
        require(path.is_file() and path.stat().st_size > 0, "incomplete release")
    revision = destination / "REVISION"
    metadata = destination / "PROVENANCE.json"
    require(revision.stat().st_size <= 41 and revision.read_text().strip() == provenance["sha"]
            and metadata.stat().st_size < 4096 and json.loads(metadata.read_bytes()) == provenance,
            "release provenance mismatch")
    migration_contract(destination)


def migration_contract(release):
    path = release / "MIGRATIONS.sha256"
    require(path.is_file() and not path.is_symlink() and path.stat().st_size == 64,
            "missing migration contract")
    contract = path.read_text("ascii")
    require(re.fullmatch(DIGEST, contract), "invalid migration contract")
    return contract


def check_schema(stage, previous):
    # Never open the API-owned SQLite files as root. Require the same contract
    # even if the database temporarily disappears during a running deployment.
    require(stat.S_ISDIR(STATE.lstat().st_mode), "invalid state directory")
    if previous:
        require(migration_contract(stage) == migration_contract(previous),
                "migration contract changed, manual maintenance required")
    else:
        require(not any(name.startswith("scenaria.sqlite") for name in os.listdir(STATE)),
                "existing SQLite state has no release baseline, manual maintenance required")


@contextlib.contextmanager
def lock(root):
    import fcntl
    with (root / ".activate.lock").open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def current(root):
    link = root / "current"
    if not link.is_symlink():
        require(not link.exists(), "unmanaged current")
        return None
    name = os.readlink(link)
    match = re.fullmatch(TARGET, name)
    require(match and not (root / name).is_symlink() and
            (root / name / "REVISION").read_text().strip() == match[2], "invalid current")
    return name


def switch(root, target):
    if target is None:
        (root / "current").unlink()
    else:
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            link = Path(tmp) / "next"
            link.symlink_to(target)
            link.replace(root / "current")


def service(action):
    units = [UNIT, "scenaria-dev-api.socket"] if action == "stop" else [UNIT]
    subprocess.run(["/usr/bin/systemctl", action, *units], check=True, timeout=60,
                   stdin=subprocess.DEVNULL, env={"PATH": "/usr/sbin:/usr/bin"})


def timeout(_signal, _frame):
    raise TimeoutError("Scenaria activation timed out")


def healthy(sha):
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        connection = http.client.HTTPConnection("127.0.0.1", 3190, timeout=2)
        try:
            connection.request("GET", "/healthz")
            response = connection.getresponse()
            if response.status == 200:
                body = json.loads(response.read(4096))
                if isinstance(body, dict) and body.get("sha") == sha:
                    return True
        except (OSError, ValueError, http.client.HTTPException):
            pass
        finally:
            connection.close()
        time.sleep(1)
    return False


def deploy(root, stream):
    header = stream.readline(256).decode("ascii")
    request = re.fullmatch(rf"({SHA}) ({NUMBER}) ({NUMBER}) ({NUMBER}) ({NUMBER}) ({DIGEST})\n", header)
    require(request, "invalid activation request")
    sha, order, artifact, run, attempt, digest = request.groups()
    provenance = dict(repository="octadecimal/slotbench", sha=sha, order=int(order),
                      run=int(run), attempt=int(attempt), node=NODE)
    target = f"releases/{order}-{sha}-{artifact}-{digest}"
    previous = current(root)
    retry = False
    if previous:
        old_order, old_sha, old_artifact, old_digest = re.fullmatch(TARGET, previous).groups()
        retry = order == old_order and sha == old_sha
        require(retry or (int(order) > int(old_order) and sha != old_sha),
                "stale or conflicting release")
        require(artifact != old_artifact or (retry and digest == old_digest),
                "conflicting artifact identity")
    require(shutil.disk_usage(root).free > MAX_BYTES + MAX_ARCHIVE + (1 << 30),
            "insufficient free space")
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        with tempfile.TemporaryFile(dir=tmp) as archive:
            checksum = hashlib.sha256()
            while chunk := stream.read(1 << 20):
                require(archive.tell() + len(chunk) <= MAX_ARCHIVE, "archive too large")
                archive.write(chunk)
                checksum.update(chunk)
            require(checksum.hexdigest() == digest, "digest mismatch")
            if retry:
                require(healthy(sha), "active revision is unhealthy")
                return "already-active"
            stage = Path(tmp) / "release"
            stage.mkdir()
            unpack(archive, stage, provenance)
        check_schema(stage, root / previous if previous else None)
        require(not os.path.lexists(root / target), "release already exists")
        (stage / ".installed").write_text(target)
        if hasattr(signal, "alarm"):
            signal.alarm(0)  # Never interrupt publication, switch or rollback.
        stage.rename(root / target)

    try:
        switch(root, target)
        service("restart")
        if not healthy(sha):
            raise RuntimeError("new revision did not become healthy")
    except BaseException:
        try:
            if current(root) == target:
                switch(root, previous)
                if previous is None:
                    service("stop")
                else:
                    # A crashing build can consume systemd's restart burst.
                    service("reset-failed")
                    service("restart")
                    require(healthy(old_sha), "previous revision unhealthy")
        except BaseException as failure:
            raise RuntimeError("rollback failed, inspect Scenaria dev") from failure
        shutil.rmtree(root / target)
        raise

    # Keep the active and previous builds. Never prune unmarked directories.
    for entry in (root / "releases").iterdir():
        name = f"releases/{entry.name}"
        if name in (previous, target) or not re.fullmatch(TARGET, name) or entry.is_symlink():
            continue
        marker = entry / ".installed"
        if marker.is_file() and not marker.is_symlink() and marker.read_text() == name:
            shutil.rmtree(entry)
    return "activated"


if __name__ == "__main__":
    import resource
    require(len(sys.argv) == 1 and os.geteuid() == 0, "requires root without arguments")
    os.umask(0o022)
    for path in (ROOT, ROOT / "releases"):
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
                "unsafe installation directory")
    resource.setrlimit(resource.RLIMIT_AS, (512 << 20, 512 << 20))
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGALRM, timeout)
    with lock(ROOT):
        signal.alarm(180)
        result = deploy(ROOT, sys.stdin.buffer)
        print(result, current(ROOT))
