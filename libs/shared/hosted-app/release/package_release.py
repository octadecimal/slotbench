"""Build a reproducible ZIP and check it with the receiver before upload."""
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE / "server"))
import activate


def package(archive, app, pages, sha, order):
    def add(name, data):
        entry = zipfile.ZipInfo(name)
        entry.create_system = 3
        entry.external_attr = (stat.S_IFREG | 0o644) << 16
        z.writestr(entry, data)

    def visit(path, name):
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode):
            for child in sorted(path.iterdir()):
                visit(child, name + "/" + child.name)
        elif stat.S_ISREG(mode):
            add(name, path.read_bytes())
        else:
            raise ValueError("unsupported file: " + name)

    if app not in activate.PORTS:
        raise ValueError("unknown app")
    with zipfile.ZipFile(archive, "w") as z:
        add("REVISION", (sha + "\n").encode())
        add("PROVENANCE.json", activate.provenance(app, sha, order))
        visit(HERE / "src/server.ts", "server.ts")
        visit(pages, "public")
    if archive.tell() > activate.MAX_ARCHIVE:
        raise ValueError("archive too large")
    with tempfile.TemporaryDirectory() as tmp:
        activate.unpack(archive, Path(tmp), app, sha, order)


def command(*args):
    return subprocess.check_output(args, text=True).strip()


if __name__ == "__main__":
    env = os.environ
    sha = env["GITHUB_SHA"]
    if (env["GITHUB_REPOSITORY"] != "octadecimal/slotbench" or
            command("node", "--version") != activate.NODE or
            command("git", "rev-parse", "HEAD") != sha or
            command("git", "rev-parse", "--is-shallow-repository") != "false"):
        raise ValueError("unexpected repository, Node or checkout")
    order = int(command("git", "rev-list", "--count", "HEAD"))
    with open(env["GITHUB_OUTPUT"], "a") as out:
        print(f"order={order}", file=out)
        for app in activate.PORTS:
            with (Path(env["RUNNER_TEMP"]) / (app + ".zip")).open("x+b") as archive:
                package(archive, app, Path("apps/login-pages/dist") / app, sha, order)
                archive.seek(0)
                print(f"{app}={hashlib.sha256(archive.read()).hexdigest()}", file=out)
