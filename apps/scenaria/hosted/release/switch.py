"""Moves the deployments of www.scenaria.app from octadecimal/scenaria to octadecimal/slotbench.

switch-to-slotbench.md says when to run each step. Run it as root on the server, from a folder that
only root can change:

  python3 -I -B switch.py check               Says what is live and who may deploy. Changes nothing.
  python3 -I -B switch.py add-key <key.pub>   Lets the new key deploy beside the old one.
  python3 -I -B switch.py install <commit>    Installs the new receiver. <commit> is the live old one.
  python3 -I -B switch.py finish <commit>     Takes the old key out. <commit> is the live new one.
  python3 -I -B switch.py undo                Puts the old receiver and only the old key back.
  python3 -I -B switch.py point-back          Makes the recorded old release live again.
  python3 -I -B switch.py repair <file>       Replaces a receiver that does not belong here now.

Each step checks first, and says at the end whether it changed anything. Each can be repeated, and
waits for an activation that is under way.
"""
import contextlib
import hashlib
import http.client
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time

OLD = "octadecimal/scenaria"
NEW = "octadecimal/slotbench"
ROOT = Path("/opt/scenaria-dev")
HELPERS = Path("/usr/local/lib/scenaria-dev")
NOTES = Path(__file__).resolve().parent
# The two reviewed receivers. They differ only in the repository that they accept, so either one can
# be made from the other. test_switch.py compares the new one with activate.py.
RECEIVERS = {
    OLD: "29085c3a0f4669187fc6ea153fc80b020e745f66857b28fd11b58fc9021e651a",
    NEW: "21ea86a201be71cb04896a95d9b9c7e0623afd00d5e28137a1d7e19376f851c9",
}
KEY = r"ssh-ed25519 [A-Za-z0-9+/=]+"
LINE = rf'(from="[^"]+",restrict,command="[^"]+") ({KEY})'


# What this run has done, for the message when it stops.
changes = []


class Stop(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Stop(message)


def write(path, body, mode):
    """Replaces a file at once, so that nobody ever sees half of it."""
    handle, name = tempfile.mkstemp(dir=path.parent, prefix=".switch-")
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(body)
            out.flush()
            os.fsync(out.fileno())
        os.chmod(name, mode)
        os.replace(name, path)
        changes.append(f"wrote {path}")
    except BaseException:
        os.unlink(name)
        raise


# The receiver

def accepted():
    digest = hashlib.sha256((HELPERS / "activate").read_bytes()).hexdigest()
    for repository, known in RECEIVERS.items():
        if digest == known:
            return repository
    raise Stop("the installed receiver is neither of the two reviewed ones. The runbook says what to do")


def install_receiver(repository):
    previous = accepted()
    if previous != repository:
        body = (HELPERS / "activate").read_bytes().replace(
            f'repository="{previous}"'.encode(), f'repository="{repository}"'.encode())
        require(hashlib.sha256(body).hexdigest() == RECEIVERS[repository], "the receiver to install is wrong")
        write(HELPERS / "activate", body, 0o755)


def load():
    accepted()
    loader = importlib.machinery.SourceFileLoader("activate", str(HELPERS / "activate"))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("activate", loader))
    loader.exec_module(module)
    return module


# The keys

class Keys:
    """The old and the new line of the deploy account. `old-key` names the old one while there are two."""

    def __init__(self):
        self.path = HELPERS / ".ssh" / "authorized_keys"
        self.note = NOTES / "old-key"
        lines = self.path.read_text("ascii").splitlines()
        require(len(lines) in (1, 2) and len(set(lines)) == len(lines)
                and all(re.fullmatch(LINE, line) for line in lines)
                and len({re.fullmatch(LINE, line)[1] for line in lines}) == 1,
                "the deploy account's keys are not as install.sh and this script write them")
        if self.note.exists():
            self.old = self.note.read_text("ascii").strip()
        else:
            require(len(lines) == 1, f"there are two keys, and {self.note} does not say which is the old one")
            self.old = lines[0]
        others = [line for line in lines if line != self.old]
        require(len(others) < 2, f"neither key is the one in {self.note}")
        self.old_works = self.old in lines
        self.new = others[0] if others else None

    def set(self, *lines):
        write(self.path, "".join(line + "\n" for line in lines).encode(), 0o644)


# The releases

class Site:
    def __init__(self):
        self.receiver = load()
        self.root = self.receiver.ROOT
        self.note = NOTES / "old-release"
        self.newer = NOTES / "newer-release"
        self.target = self.receiver.current(self.root)
        require(self.target, "no release is live")
        self.repository, self.commit = self.origin(self.target)
        self.recorded = self.note.read_text("ascii").strip() if self.note.exists() else None
        # The release to return to, while a point-back has linked the old one and not seen it answer.
        self.unfinished = (self.newer.read_text("ascii").strip()
                           if self.target == self.recorded and self.newer.exists() else None)

    def origin(self, target):
        provenance = json.loads((self.root / target / "PROVENANCE.json").read_bytes())
        return provenance["repository"], re.fullmatch(self.receiver.TARGET, target)[2]

    def answers(self, commit):
        return self.receiver.healthy(commit)

    def link(self, target):
        self.receiver.switch(self.root, target)
        changes.append(f"linked {target}")

    def restart(self, commit):
        changes.append("restarted the service")
        # After too many crashes systemd refuses to start the service, and the socket that it needs,
        # until this. A unit that is not loaded has nothing to reset.
        subprocess.run(["/usr/bin/systemctl", "reset-failed", self.receiver.UNIT, "scenaria-dev-api.socket"],
                       stderr=subprocess.DEVNULL)
        try:
            self.receiver.service("restart")
        except subprocess.SubprocessError as error:
            print(f"systemd: {error}")
        return self.answers(commit)

    def wake(self):
        if not self.answers(self.commit):
            print(f"{self.commit} does not answer. Starting it again.")
            require(self.restart(self.commit), f"{self.target} is linked, but does not answer. "
                    "See journalctl -u scenaria-dev-api")


@contextlib.contextmanager
def activation_lock(root, seconds=600):
    import fcntl
    with (root / ".activate.lock").open("a") as handle:
        for left in range(seconds, -1, -1):
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                require(left, "an activation is still running")
                if left == seconds:
                    print("An activation is running. Waiting for it.")
                time.sleep(1)
        yield


def running():
    connection = http.client.HTTPConnection("127.0.0.1", 3190, timeout=2)
    try:
        connection.request("GET", "/healthz")
        return json.loads(connection.getresponse().read(4096))["sha"]
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        return None
    finally:
        connection.close()


def describe():
    site, keys = Site(), Keys()
    healthy = site.answers(site.commit)
    print(f"  Linked release: {site.commit} from {site.repository}.")
    print(f"  The site answers as: {site.commit if healthy else running() or 'nothing. It is down'}.")
    print(f"  The receiver accepts releases of {accepted()}.")
    print(f"  Keys that can deploy: {', '.join(['old'] * keys.old_works + ['new'] * bool(keys.new))}.")
    print(f"  Old release to go back to: {site.recorded or 'not recorded yet'}.")
    if site.unfinished:
        print("  A point-back did not finish. Run it again.")
    return healthy


# The steps

def add_key(path):
    site, keys = Site(), Keys()
    require(site.answers(site.commit), "the live release does not answer")
    lines = Path(path).read_text("ascii").splitlines()
    require(len(lines) == 1 and re.match(rf"{KEY}(?: |$)", lines[0]), f"{path} is not one Ed25519 public key")
    line = f"{re.fullmatch(LINE, keys.old)[1]} {' '.join(lines[0].split()[:2])}"
    require(line != keys.old, "that is the old key")
    require(keys.new in (None, line), "another new key is there already. Run undo first")
    if not keys.new:
        write(keys.note, (keys.old + "\n").encode(), 0o600)
        keys.set(keys.old, line)


def install(commit):
    site, keys = Site(), Keys()
    require(site.repository == OLD, f"the live release is already from {site.repository}")
    require(site.commit == commit, f"the live release is {site.commit}, not {commit}")
    require(keys.old_works and keys.new, "the new key is missing. Run add-key first")
    require(site.answers(commit), "the old site does not answer")
    if accepted() == NEW:
        require(site.recorded == site.target, "the recorded release is not the live one")
        return
    write(site.note, (site.target + "\n").encode(), 0o600)
    install_receiver(NEW)


def finish(commit):
    site, keys = Site(), Keys()
    require(accepted() == NEW, "the new receiver is not installed")
    require(site.repository == NEW, f"the live release is still from {site.repository}")
    require(site.commit == commit, f"the live release is {site.commit}, not {commit}")
    require(keys.new, "the new key is missing")
    require(site.answers(commit), "the new site does not answer")
    if keys.old_works:
        keys.set(keys.new)


def undo():
    site, keys = Site(), Keys()
    require(site.repository == OLD, f"the live release is from {site.repository}. Run point-back first")
    require(not site.unfinished, "a point-back did not finish. Run it again first")
    site.wake()
    install_receiver(OLD)
    if keys.new or not keys.old_works:
        keys.set(keys.old)
    site.note.unlink(missing_ok=True)
    keys.note.unlink(missing_ok=True)
    site.newer.unlink(missing_ok=True)


def point_back():
    site = Site()
    target = site.recorded
    require(accepted() == NEW and target, "no old release is recorded, so there is nothing to point back to")
    release = site.root / target
    require(re.fullmatch(site.receiver.TARGET, target) and release.is_dir() and not release.is_symlink()
            and (release / ".installed").read_text() == target, f"{target} is no longer on the server")
    repository, commit = site.origin(target)
    require(repository == OLD, f"{target} is from {repository}")
    linked = site.target == target
    newer = site.unfinished if linked else site.target
    if not newer:
        site.wake()
        return
    site.receiver.check_schema(release, site.root / newer)
    # First, so that a run that is cut off here still knows the way back.
    write(site.newer, (newer + "\n").encode(), 0o600)
    if not linked:
        site.link(target)
    if not (linked and site.answers(commit)) and not site.restart(commit):
        site.link(newer)
        state = "answers" if site.restart(site.origin(newer)[1]) else "does not answer either"
        site.newer.unlink()
        raise Stop(f"{target} does not answer, so {newer} is linked again. It {state}. "
                   "See journalctl -u scenaria-dev-api")
    site.newer.unlink()


def linked():
    return ROOT / "current"


def repair(path):
    # Without the installed receiver, which may be anyone's.
    live = json.loads((linked() / "PROVENANCE.json").read_bytes())["repository"]
    installed = (HELPERS / "activate").read_bytes()
    digest = hashlib.sha256(installed).hexdigest()
    known = digest in RECEIVERS.values()
    if known and live == OLD:
        right = accepted()  # Either one fits, and install and undo go on from both.
    else:
        right = NEW if live == NEW or (NOTES / "old-release").exists() else OLD
    body = Path(path).read_bytes()
    require(hashlib.sha256(body).hexdigest() == RECEIVERS[right],
            f"{path} is not the receiver that belongs here now. That is the one of {right}, with SHA-256 {RECEIVERS[right]}")
    if digest != RECEIVERS[right]:
        if not known:
            write(NOTES / f"unknown-receiver-{digest[:12]}", installed, 0o600)
        write(HELPERS / "activate", body, 0o755)
    require(accepted() == right, "the receiver is still not the right one")


STEPS = {"check": (None, 0), "add-key": (add_key, 1), "install": (install, 1), "finish": (finish, 1),
         "undo": (undo, 0), "point-back": (point_back, 0), "repair": (repair, 1)}


def main(name=None, *args):
    require(name in STEPS and len(args) == STEPS[name][1], __doc__)
    step = STEPS[name][0]
    if name in ("install", "finish"):
        require(re.fullmatch(r"[0-9a-f]{40}", args[0]), "name the commit in full")
    changes.clear()
    with activation_lock(ROOT):
        if not step:
            require(describe(), "the live release does not answer")
            return
        # An unknown receiver has nothing to say before it is replaced.
        if name != "repair":
            print("Before:")
            describe()
        step(*args)
        print("After:")
        require(describe(), "the live release does not answer")
    print(f"{name}: done.")


if __name__ == "__main__":
    os.umask(0o022)
    # A lost connection must not stop a step halfway.
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    try:
        info = NOTES.stat()
        require(os.geteuid() == 0, "run this as root")
        require(info.st_uid == 0 and not stat.S_IMODE(info.st_mode) & 0o022, f"others can change {NOTES}")
        main(*sys.argv[1:])
    except (Stop, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"Stopped: {error}", file=sys.stderr)
        print(f"Changed: {', '.join(changes)}. Run check to see what is live, then this step again or undo."
              if changes else "Nothing changed.", file=sys.stderr)
        sys.exit(1)
