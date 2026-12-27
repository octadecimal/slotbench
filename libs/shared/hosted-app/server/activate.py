#!/usr/bin/python3 -I
"""Root-owned receiver. Only systemd runs code from the archive, as a dynamic user."""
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

ROOT = Path("/opt/slotbench-apps")
PORTS = {"animatica": 3200, "mechanaria": 3201}
NODE = "v24.19.0"
MAX_ARCHIVE = 16 << 20
MAX_BYTES = 12 << 20
MAX_FILES = 256
NUMBER = r"[1-9][0-9]{0,19}"
SHA = r"[0-9a-f]{40}"
DIGEST = r"[0-9a-f]{64}"
TARGET = rf"releases/({NUMBER})-({SHA})-({NUMBER})-({DIGEST})"
PAYLOAD = {"REVISION", "PROVENANCE.json", "server.ts", "public/index.html", "public/favicon.svg"}
ASSET = r"public/assets/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(?:js|css|woff2|svg)"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def provenance(app, sha, order):
    return json.dumps(dict(repository="octadecimal/slotbench", app=app, sha=sha,
                           order=int(order), node=NODE), sort_keys=True).encode()


def unpack(archive, destination, app, sha, order):
    # Only stored members: no decompressor or archived modes under root.
    size = 0
    seen = set()
    with zipfile.ZipFile(archive) as z:
        require(len(z.infolist()) <= MAX_FILES, "too many files")
        for entry in z.infolist():
            name = entry.filename
            require(entry.orig_filename == name and len(name) <= 240 and
                    (name in PAYLOAD or re.fullmatch(ASSET, name)) and
                    entry.external_attr == (stat.S_IFREG | 0o644) << 16 and
                    entry.compress_type == zipfile.ZIP_STORED and
                    entry.compress_size == entry.file_size > 0 and not entry.flag_bits,
                    "unsupported archive member")
            require(name not in seen, "duplicate member")
            seen.add(name)
            size += entry.file_size
            require(size <= MAX_BYTES, "expanded release too large")
            path = destination / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with z.open(entry) as src, path.open("xb") as out:
                shutil.copyfileobj(src, out)
                require(out.tell() == entry.file_size, "truncated file")
    require(PAYLOAD <= seen, "incomplete release")
    require((destination / "REVISION").read_bytes() == (sha + "\n").encode() and
            (destination / "PROVENANCE.json").read_bytes() == provenance(app, sha, order),
            "release provenance mismatch")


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


def service(app, action):
    units = [app + ".service"]
    if action in ("stop", "reset-failed"):
        units.append(app + ".socket")
    subprocess.run(["/usr/bin/systemctl", action, *units], check=True, timeout=60,
                   stdin=subprocess.DEVNULL, env={"PATH": "/usr/sbin:/usr/bin"})


class Deadline(RuntimeError):
    pass


def timeout(_signal, _frame):
    raise Deadline("activation timed out")


def healthy(app, sha):
    # Bound the whole response, even if a broken service trickles bytes forever.
    signal.alarm(25)
    try:
        while True:
            connection = http.client.HTTPConnection("127.0.0.1", PORTS[app], timeout=2)
            try:
                connection.request("GET", "/healthz")
                response = connection.getresponse()
                if response.status == 200 and response.read(128) == json.dumps(
                        {"sha": sha}, separators=(",", ":")).encode():
                    return True
            except (OSError, http.client.HTTPException):
                pass
            finally:
                connection.close()
            time.sleep(1)
    except Deadline:
        return False
    finally:
        signal.alarm(0)


def deploy(stream):
    header = stream.readline(256).decode("ascii")
    request = re.fullmatch(rf"([a-z]+) ({SHA}) ({NUMBER}) ({NUMBER}) ({DIGEST})\n", header)
    require(request and request[1] in PORTS, "invalid activation request")
    app, sha, order, artifact, digest = request.groups()
    root = ROOT / app
    for path in (ROOT, root, root / "releases"):
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o022,
                "unsafe installation directory")
    with lock(root):
        result = activate(stream, root, app, sha, order, artifact, digest)
        return f"{result} {current(root)}"


def activate(stream, root, app, sha, order, artifact, digest):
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
            stage = Path(tmp) / "release"
            stage.mkdir()
            unpack(archive, stage, app, sha, order)
        signal.alarm(0)
        if retry:
            if not healthy(app, sha):
                service(app, "restart")
                require(healthy(app, sha), "active revision is unhealthy")
            service(app, "enable")
            return "already-active"
        require(not os.path.lexists(root / target), "release already exists")
        (stage / ".installed").write_text(target)
        stage.rename(root / target)

    try:
        switch(root, target)
        service(app, "restart")
        if not healthy(app, sha):
            raise RuntimeError("new revision did not become healthy")
        if previous is None:
            service(app, "enable")
    except BaseException:
        try:
            if current(root) == target:
                switch(root, previous)
                if previous is None:
                    service(app, "stop")
                    service(app, "reset-failed")
                    service(app, "disable")
                else:
                    service(app, "reset-failed")
                    service(app, "restart")
                    require(healthy(app, old_sha), "previous revision unhealthy")
        except BaseException as failure:
            raise RuntimeError("rollback failed, inspect " + app) from failure
        shutil.rmtree(root / target)
        raise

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
    resource.setrlimit(resource.RLIMIT_AS, (256 << 20, 256 << 20))
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(180)
    try:
        print(deploy(sys.stdin.buffer))
    except (ValueError, OSError, RuntimeError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        sys.exit(str(error))
