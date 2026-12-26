"""Run without privileges or network access with python3 -B test_switch.py.

The rehearsal on a disposable server covers systemd, sshd and the real files. This covers every state.
"""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import activate
import switch

LIMITS = 'from="100.64.0.0/10",restrict,command="/usr/local/lib/scenaria-dev/forced-command"'
OLD_KEY = f"{LIMITS} ssh-ed25519 AAAAold"
NEW_KEY = f"{LIMITS} ssh-ed25519 AAAAnew"
FIRST, OLD_SHA, NEW_SHA, LATER = "1" * 40, "a" * 40, "b" * 40, "c" * 40


def body(repository):
    text = Path(activate.__file__).read_bytes().replace(b"\r\n", b"\n")
    return text.replace(b'repository="octadecimal/slotbench"', f'repository="{repository}"'.encode())


class SwitchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.root, self.helpers, self.notes, state = (base / name for name in ("root", "helpers", "notes", "state"))
        for folder in (self.root / "releases", self.helpers / ".ssh", self.notes, state):
            folder.mkdir(parents=True)
        (self.helpers / "activate").write_bytes(body(switch.OLD))
        self.keys = self.helpers / ".ssh" / "authorized_keys"
        self.keys.write_text(OLD_KEY + "\n", newline="\n")
        self.pub = base / "key.pub"
        self.pub.write_text("ssh-ed25519 AAAAnew comment\n")
        # Which commit the service runs, and which ones can start.
        self.running, self.broken, self.restarts = OLD_SHA, set(), 0
        self.link = None
        for target, name, value in (
                (switch, "HELPERS", self.helpers), (switch, "NOTES", self.notes), (switch, "load", self.load),
                (switch, "linked", lambda: self.root / self.link), (switch, "ROOT", self.root), (switch, "running", lambda: self.running),
                (switch.subprocess, "run", lambda *_, **__: None), (switch, "activation_lock", self.lock),
                (activate, "ROOT", self.root), (activate, "STATE", state),
                (activate, "healthy", lambda sha: self.running == sha), (activate, "service", self.service),
                (activate, "current", lambda _: self.link), (activate, "switch", self.relink)):
            p = patch.object(target, name, value)
            self.addCleanup(p.stop)
            p.start()
        self.first = self.release(switch.OLD, FIRST, 1)
        self.old = self.release(switch.OLD, OLD_SHA, 2)
        self.link = self.old

    def load(self):
        switch.accepted()
        return activate

    @contextlib.contextmanager
    def lock(self, _root):
        yield

    def relink(self, _root, target):
        self.link = target

    def service(self, _action):
        self.restarts += 1
        sha = self.link.split("-")[1]
        self.running = None if sha in self.broken else sha

    def release(self, repository, sha, order, contract="d" * 64):
        target = f"releases/{order}-{sha}-{order}-{'e' * 64}"
        folder = self.root / target
        folder.mkdir()
        (folder / "PROVENANCE.json").write_text(json.dumps({"repository": repository}))
        (folder / "MIGRATIONS.sha256").write_text(contract)
        (folder / ".installed").write_text(target)
        return target

    def deploy(self, sha, order=3, prune=()):
        self.link = self.release(switch.NEW, sha, order)
        self.running = sha
        for target in prune:
            (self.root / target / ".installed").unlink()

    def state(self):
        files = {path.name: path.read_bytes() for path in (self.helpers / "activate", self.keys, *self.notes.iterdir())}
        return files, self.link

    def run_step(self, *args):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            switch.main(*args)
        return out.getvalue()

    def refuses(self, reason, *args):
        before = self.state()
        with self.assertRaisesRegex((switch.Stop, ValueError), reason):
            self.run_step(*args)
        self.assertEqual(self.state(), before, "a refused step changed something")
        return list(switch.changes)

    def receiver(self):
        return switch.accepted()

    def lines(self):
        return self.keys.read_text().splitlines()

    def installed(self):
        self.run_step("add-key", str(self.pub))
        self.run_step("install", OLD_SHA)

    def assert_as_before(self):
        self.assertEqual((self.helpers / "activate").read_bytes(), body(switch.OLD))
        self.assertEqual(self.lines(), [OLD_KEY])
        self.assertEqual(list(self.notes.iterdir()), [])
        self.assertEqual((self.link, self.running), (self.old, OLD_SHA))

    def test_the_new_receiver_is_the_reviewed_file(self):
        for repository, known in switch.RECEIVERS.items():
            self.assertEqual(hashlib.sha256(body(repository)).hexdigest(), known)

    def test_every_step_twice_then_finish(self):
        for _ in range(2):
            self.run_step("add-key", str(self.pub))
            self.assertEqual(self.lines(), [OLD_KEY, NEW_KEY])
        for _ in range(2):
            self.assertIn(f"The receiver accepts releases of {switch.NEW}", self.run_step("install", OLD_SHA))
            self.assertEqual((self.helpers / "activate").read_bytes(), body(switch.NEW))
            self.assertEqual((self.notes / "old-release").read_text().strip(), self.old)
        self.deploy(NEW_SHA)
        self.refuses("already from octadecimal/slotbench", "install", OLD_SHA)
        for _ in range(2):
            self.assertIn("Keys that can deploy: new.", self.run_step("finish", NEW_SHA))
            self.assertEqual(self.lines(), [NEW_KEY])
        self.assertEqual(self.restarts, 0)

    def test_undo_from_every_stage_before_a_deploy(self):
        self.run_step("undo")
        self.assert_as_before()
        self.run_step("add-key", str(self.pub))
        self.run_step("undo")
        self.assert_as_before()
        self.installed()
        for _ in range(2):
            self.run_step("undo")
            self.assert_as_before()
        self.assertEqual(self.restarts, 0)

    def test_undo_after_the_first_deploy_needs_point_back(self):
        for finished in (False, True):
            with self.subTest(finished=finished):
                self.installed()
                self.deploy(NEW_SHA, order=3 + finished)
                if finished:
                    self.run_step("finish", NEW_SHA)
                self.refuses("Run point-back first", "undo")
                for _ in range(2):
                    self.run_step("point-back")
                    self.assertEqual((self.link, self.running), (self.old, OLD_SHA))
                self.assertEqual(self.receiver(), switch.NEW)
                self.run_step("undo")
                self.assert_as_before()

    def test_undo_starts_an_old_site_that_does_not_answer(self):
        self.installed()
        self.running = None
        self.run_step("undo")
        self.assertEqual(self.restarts, 1)
        self.assert_as_before()

    def test_undo_keeps_the_new_receiver_while_the_old_site_is_down(self):
        self.installed()
        self.running, self.broken = None, {OLD_SHA}
        self.assertEqual(self.refuses("is linked, but does not answer", "undo"), ["restarted the service"])
        self.assertEqual(self.receiver(), switch.NEW)
        self.broken = set()
        self.run_step("undo")
        self.assert_as_before()

    def test_point_back_takes_the_recorded_one_of_two_old_releases(self):
        self.installed()
        self.deploy(NEW_SHA)
        self.run_step("point-back")
        self.assertEqual(self.link, self.old)

    def test_point_back_returns_when_the_old_release_does_not_start(self):
        self.installed()
        self.deploy(NEW_SHA)
        self.broken = {OLD_SHA}
        self.refuses("does not answer, so .* is linked again. It answers", "point-back")
        self.assertEqual(self.running, NEW_SHA)
        self.broken = {OLD_SHA, NEW_SHA}
        self.refuses("It does not answer either", "point-back")

    def cut_off(self, *step):
        """Ends a step at its first restart, as a lost host would."""
        with patch.object(activate, "service", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.run_step(*step)

    def test_a_point_back_that_was_cut_off_still_knows_the_newer_release(self):
        self.installed()
        self.deploy(NEW_SHA)
        newer = self.link
        self.cut_off("point-back")
        self.assertEqual(self.link, self.old)
        self.running, self.broken = None, {OLD_SHA}
        self.refuses("Run it again first", "undo")
        for again in range(2):
            with self.subTest(cut_off_again=bool(again)), self.assertRaisesRegex(switch.Stop, "is linked again. It answers"):
                self.run_step("point-back")
            self.assertEqual((self.link, self.running), (newer, NEW_SHA))
            self.cut_off("point-back")
            self.cut_off("point-back")
            self.running = None
        self.broken = set()
        self.assertNotIn("did not finish", self.run_step("point-back").split("After:")[1])
        self.assertEqual((self.link, self.running), (self.old, OLD_SHA))
        self.assertFalse((self.notes / "newer-release").exists())
        self.run_step("undo")
        self.assert_as_before()

    def test_check_tells_the_linked_and_the_answering_release_apart(self):
        self.assertRegex(self.run_step("check"), f"Linked release: {OLD_SHA}.*\n.*answers as: {OLD_SHA}")
        self.running = NEW_SHA
        with contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaisesRegex(switch.Stop, "does not answer"):
            switch.main("check")
        self.assertRegex(out.getvalue(), f"Linked release: {OLD_SHA}.*\n.*answers as: {NEW_SHA}")

    def test_a_site_that_fails_after_a_change_is_not_called_unchanged(self):
        with patch.object(switch.Keys, "set", lambda keys, *lines: (switch.write(keys.path, "".join(
                line + "\n" for line in lines).encode(), 0o644), setattr(self, "running", None))):
            with self.assertRaisesRegex(switch.Stop, "does not answer"):
                self.run_step("add-key", str(self.pub))
        self.assertIn(f"wrote {self.keys}", switch.changes)

    def repairs(self, right):
        """`repair` refuses everything but this receiver, names it, and puts it in place."""
        wrong = switch.OLD if right == switch.NEW else switch.NEW
        file = self.notes.parent / "activate.py"
        for content in (body(wrong), body(right) + b"# changed\n", body(right)[:100]):
            file.write_bytes(content)
            self.assertEqual(self.refuses(f"the one of {right}, with SHA-256 {switch.RECEIVERS[right]}", "repair", str(file)), [])
        file.write_bytes(body(right))
        for _ in range(2):
            self.run_step("repair", str(file))
            self.assertEqual((self.helpers / "activate").read_bytes(), body(right))

    def test_repair_replaces_an_unknown_receiver_with_the_one_that_belongs_there(self):
        unknown = body(switch.OLD) + b"# changed\n"

        def breaks():
            (self.helpers / "activate").write_bytes(unknown)
        breaks()
        self.repairs(switch.OLD)
        self.installed()
        breaks()
        self.repairs(switch.NEW)
        self.deploy(NEW_SHA)
        breaks()
        self.repairs(switch.NEW)
        self.run_step("point-back")
        breaks()
        self.repairs(switch.NEW)
        self.assertEqual([path.read_bytes() for path in self.notes.glob("unknown-receiver-*")], [unknown])
        for path in self.notes.glob("unknown-receiver-*"):
            path.unlink()
        self.run_step("undo")
        self.assert_as_before()

    def test_repair_corrects_a_known_receiver_that_does_not_fit_the_live_release(self):
        self.installed()
        self.repairs(switch.NEW)
        self.deploy(NEW_SHA)
        (self.helpers / "activate").write_bytes(body(switch.OLD))
        self.refuses("no old release is recorded", "point-back")
        self.refuses("Run point-back first", "undo")
        self.refuses("already from octadecimal/slotbench", "install", OLD_SHA)
        self.repairs(switch.NEW)
        self.assertEqual(list(self.notes.glob("unknown-receiver-*")), [])
        self.run_step("point-back")
        self.run_step("undo")
        self.assert_as_before()

    def test_repair_leaves_a_receiver_that_install_or_undo_can_go_on_from(self):
        # A step that was cut off between its two files.
        self.run_step("add-key", str(self.pub))
        (self.notes / "old-release").write_text(self.old + "\n")
        self.repairs(switch.OLD)
        self.run_step("install", OLD_SHA)
        self.repairs(switch.NEW)

    def test_point_back_refuses_without_a_usable_release(self):
        self.refuses("no old release is recorded", "point-back")
        self.installed()
        self.deploy(NEW_SHA)
        marker = self.root / self.old / ".installed"
        marker.write_text("other")
        self.refuses("no longer on the server", "point-back")
        marker.write_text(self.old)
        contract = self.root / self.old / "MIGRATIONS.sha256"
        contract.write_text("f" * 64)
        self.refuses("migration contract changed", "point-back")
        contract.write_text("d" * 64)
        for file in (self.root / self.old).iterdir():
            file.unlink()
        (self.root / self.old).rmdir()
        self.refuses("no longer on the server", "point-back")

    def test_install_and_finish_refuse_another_commit_or_a_silent_site(self):
        self.assertEqual(self.refuses("the new key is missing", "install", OLD_SHA), [])
        self.running = None
        self.assertEqual(self.refuses("the live release does not answer", "add-key", str(self.pub)), [])
        self.running = OLD_SHA
        self.run_step("add-key", str(self.pub))
        self.refuses(f"the live release is {OLD_SHA}, not {FIRST}", "install", FIRST)
        self.refuses("name the commit in full", "install", OLD_SHA[:8])
        self.running = None
        self.refuses("the old site does not answer", "install", OLD_SHA)
        self.running = OLD_SHA
        self.refuses("the new receiver is not installed", "finish", OLD_SHA)
        self.run_step("install", OLD_SHA)
        self.refuses("still from octadecimal/scenaria", "finish", OLD_SHA)
        self.deploy(NEW_SHA)
        self.refuses(f"the live release is {NEW_SHA}, not {LATER}", "finish", LATER)
        self.running = None
        self.refuses("the new site does not answer", "finish", NEW_SHA)

    def test_an_unknown_receiver_stops_every_step(self):
        for repository in (switch.OLD, switch.NEW):
            (self.helpers / "activate").write_bytes(body(repository) + b"# changed\n")
            for step in (["check"], ["add-key", str(self.pub)], ["install", OLD_SHA], ["finish", OLD_SHA], ["undo"], ["point-back"]):
                self.refuses("neither of the two reviewed ones", *step)
        (self.helpers / "activate").write_bytes(body(switch.OLD))
        self.run_step("undo")
        self.assert_as_before()

    def test_keys_that_are_not_as_expected(self):
        for text, reason in (("", "is not one Ed25519"), ("ssh-rsa AAAA\n", "is not one Ed25519"),
                             ("ssh-ed25519 AAAAold\n", "that is the old key"),
                             ("ssh-ed25519 AAAAnew\nssh-ed25519 AAAAother\n", "is not one Ed25519")):
            self.pub.write_text(text)
            self.refuses(reason, "add-key", str(self.pub))
        self.pub.write_bytes(b"ssh-ed25519 AAAAnew comment\r\n")
        self.run_step("add-key", str(self.pub))
        self.pub.write_text("ssh-ed25519 AAAAother\n")
        self.refuses("another new key is there already", "add-key", str(self.pub))
        (self.notes / "old-key").unlink()
        self.refuses("does not say which is the old one", "undo")
        self.keys.write_text(f"ssh-ed25519 AAAAold\n{NEW_KEY}\n", newline="\n")
        self.refuses("are not as install.sh", "undo")

    @unittest.skipIf(os.name == "nt", "file modes")
    def test_modes(self):
        self.installed()
        self.assertEqual((self.helpers / "activate").stat().st_mode & 0o777, 0o755)
        self.assertEqual(self.keys.stat().st_mode & 0o777, 0o644)

    def test_a_step_that_dies_can_be_repeated(self):
        real, steps = switch.write, 0

        def dies(*args):
            nonlocal steps
            steps -= 1
            if steps < 0:
                raise OSError("power lost")
            real(*args)
        for start, step in ((lambda: None, ["add-key", str(self.pub)]),
                            (lambda: self.run_step("add-key", str(self.pub)), ["install", OLD_SHA]),
                            (self.installed, ["undo"])):
            for allowed in range(2):
                with self.subTest(step=step[0], writes=allowed):
                    start()
                    steps = allowed
                    with patch.object(switch, "write", dies), self.assertRaises(OSError):
                        self.run_step(*step)
                    self.run_step(*step)
                    self.run_step("undo")
                    self.assert_as_before()


if __name__ == "__main__":
    unittest.main()
