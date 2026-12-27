"""Exercise the actual ZIP and filesystem, with just systemd and loopback replaced."""
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import call, patch
import warnings
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import activate
from package_release import package


class HealthTests(unittest.TestCase):
    def test_wrong_commit_times_out_after_25_seconds(self):
        with patch.object(activate.http.client, "HTTPConnection") as http, \
             patch.object(activate.signal, "alarm") as alarm, \
             patch.object(activate.time, "sleep", side_effect=activate.Deadline):
            response = http.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps({"sha": "b"*40}, separators=(",", ":")).encode()
            self.assertFalse(activate.healthy("animatica", "a"*40))
            self.assertEqual(alarm.call_args_list, [call(25), call(0)])
            self.assertTrue(activate.healthy("animatica", "b"*40))


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.app = self.root / "animatica"
        for name in ("animatica", "mechanaria"):
            (self.root / name / "releases").mkdir(parents=True)
        self.pages = self.root / "pages"
        (self.pages / "assets").mkdir(parents=True)
        for name in ("index.html", "favicon.svg", "assets/index-12345678.js"):
            (self.pages / name).write_text("file")
        self.mock("ROOT", new=self.root)
        self.service = self.mock("service")
        self.health = self.mock("healthy", return_value=True)

    def mock(self, name, **kwargs):
        p = patch.object(activate, name, **kwargs)
        self.addCleanup(p.stop)
        return p.start()

    def build(self, app="animatica", order=1, artifact=11, sha="a"*40, mutate=None, output=io.BytesIO):
        data = io.BytesIO()
        package(data, app, self.pages, sha, order)
        if mutate:
            with zipfile.ZipFile(data) as z:
                files = [(i, z.read(i)) for i in z.infolist()]
            data = output()
            with zipfile.ZipFile(data, "w") as z, warnings.catch_warnings():
                warnings.simplefilter("ignore", UserWarning)
                for entry, content in mutate(files):
                    z.writestr(entry, content)
        digest = hashlib.sha256(data.getvalue()).hexdigest()
        return f"{app} {sha} {order} {artifact} {digest}\n".encode() + data.getvalue()

    def send(self, **kwargs):
        return activate.deploy(io.BytesIO(self.build(**kwargs)))

    def test_reproducible_one_app(self):
        one = self.build()
        os.utime(self.pages / "index.html", (100, 100))
        self.assertEqual(one, self.build())
        with zipfile.ZipFile(io.BytesIO(one.split(b"\n", 1)[1])) as z:
            self.assertEqual(set(z.namelist()), {"REVISION", "PROVENANCE.json", "server.ts",
                             "public/index.html", "public/favicon.svg", "public/assets/index-12345678.js"})
            self.assertEqual(json.loads(z.read("PROVENANCE.json")), dict(
                app="animatica", sha="a"*40, order=1, node="v24.19.0", repository="octadecimal/slotbench"))

    def test_invalid_input_never_selects_another_app_or_starts_a_service(self):
        raw = self.build()
        with self.assertRaisesRegex(ValueError, "invalid activation request"):
            activate.deploy(io.BytesIO(raw.replace(b"animatica ", b"scenaria ", 1)))
        for bad in (b"", raw[:-1], raw + b"x", b"../" + raw, b"/" + raw, b"\xff" + raw,
                    raw.replace(b"animatica ", b"mechanaria ", 1),
                    raw.replace(b" 11 ", b" 0 ", 1), raw.replace(b" 1 ", b" 2 ", 1),
                    raw.replace(b"a"*40, b"b"*40, 1)):
            with self.subTest(header=bad[:60]), self.assertRaises(ValueError):
                activate.deploy(io.BytesIO(bad))
        self.service.assert_not_called()

    def test_invalid_members_and_origin_leave_no_files(self):
        for name in ("../bad", "/etc/hosts", "public/assets/../escape", "public/assets//alias",
                     "public/assets/./bad", "public/assets\\bad", "public/index.html",
                     "public/.env", "public/assets/plain.js", "server.ts", "public/REVISION"):
            extra = zipfile.ZipInfo(name)
            extra.external_attr = (stat.S_IFREG | 0o644) << 16
            reason = "duplicate" if name in activate.PAYLOAD else "unsupported"
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, reason):
                self.send(mutate=lambda files: files + [(extra, b"test")])
        for mode in (stat.S_IFLNK | 0o777, stat.S_IFDIR, stat.S_IFIFO, stat.S_IFREG | 0o4755):
            extra = zipfile.ZipInfo("public/assets/new-12345678.js")
            extra.external_attr = mode << 16
            with self.subTest(mode=mode), self.assertRaises(ValueError):
                self.send(mutate=lambda files: files + [(extra, b"bad")])
        for member in ("server.ts", "public/index.html", "public/favicon.svg", "REVISION", "PROVENANCE.json"):
            with self.subTest(omitted=member), self.assertRaisesRegex(ValueError, "incomplete release"):
                self.send(mutate=lambda files: [(i, b) for i, b in files if i.filename != member])
            with self.subTest(member=member), self.assertRaises(ValueError):
                self.send(mutate=lambda files: [(i, b"" if i.filename == member else b) for i, b in files])
        with self.assertRaisesRegex(ValueError, "provenance"):
            self.send(mutate=lambda files: [(i, b.replace(b"octadecimal", b"someone")) for i, b in files])
        self.service.assert_not_called()
        self.assertEqual(list((self.app / "releases").iterdir()), [])

    def test_compression_and_data_descriptor_flags_are_refused(self):
        def compress(files):
            entry, _ = files[-1]
            entry.compress_type = zipfile.ZIP_DEFLATED
            # Five repeated bytes deflate to five bytes, so the size check alone passes.
            return [*files[:-1], (entry, b"aaaaa")]

        class Stream(io.BytesIO):
            def seek(self, *args):
                raise io.UnsupportedOperation("write a ZIP with data descriptors")

        with self.assertRaisesRegex(ValueError, "unsupported archive member"):
            self.send(mutate=compress)
        with self.assertRaisesRegex(ValueError, "unsupported archive member"):
            self.send(mutate=lambda files: files, output=Stream)
        self.service.assert_not_called()

    def test_limits(self):
        raw = self.build()
        for limit in ("MAX_ARCHIVE", "MAX_BYTES", "MAX_FILES"):
            with patch.object(activate, limit, 1), self.assertRaises(ValueError):
                activate.deploy(io.BytesIO(raw))
        with patch.object(activate.shutil, "disk_usage") as usage, self.assertRaisesRegex(ValueError,"space"):
            usage.return_value.free = 1
            self.send()
        self.service.assert_not_called()

    def test_writable_installation_directories_are_refused(self):
        for path in (self.root, self.app, self.app / "releases"):
            path.chmod(0o775)
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "unsafe installation directory"):
                self.send()
            path.chmod(0o755)
        self.service.assert_not_called()

    def test_links_and_lock(self):
        releases = self.app / "releases"
        releases.rmdir()
        releases.symlink_to(self.root / "mechanaria" / "releases")
        with self.assertRaisesRegex(ValueError, "unsafe installation directory"):
            self.send()
        releases.unlink()
        releases.mkdir()
        (self.pages / "loop").symlink_to(self.pages)
        with self.assertRaises(ValueError):
            self.build()
        (self.pages / "loop").unlink()
        with activate.lock(self.app), self.assertRaises(BlockingIOError):
            self.send()
        (self.app / "current").symlink_to("../mechanaria")
        with self.assertRaises(ValueError):
            self.send()
        self.service.assert_not_called()

    def test_unmanaged_current_and_existing_release_are_preserved(self):
        link = self.app / "current"
        link.mkdir()
        with self.assertRaisesRegex(ValueError, "unmanaged current"):
            self.send()
        link.rmdir()
        digest = self.build().split(b"\n", 1)[0].split()[-1].decode()
        existing = self.app / "releases" / f"1-{'a'*40}-11-{digest}"
        existing.mkdir()
        with self.assertRaisesRegex(ValueError, "release already exists"):
            self.send()
        self.assertTrue(existing.is_dir())
        self.service.assert_not_called()

    def test_retry_after_exit_at_switch_or_before_enable(self):
        for app, interrupted in [("animatica", "restart"), ("mechanaria", "enable")]:
            with self.subTest(interrupted=interrupted):
                self.health.side_effect = None
                pid = os.fork()
                if not pid:
                    # A hard exit skips the receiver's exception rollback.
                    self.service.side_effect = lambda _, action: os._exit(42) if action == interrupted else None
                    try:
                        self.send(app=app)
                    finally:
                        os._exit(1)
                self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 42)
                target = activate.current(self.root / app)
                self.assertIsNotNone(target)
                self.service.reset_mock()
                self.health.side_effect = [False, True] if interrupted == "restart" else [True]
                self.assertIn("already-active", self.send(app=app))
                expected = [call(app, "restart")] if interrupted == "restart" else []
                self.assertEqual(self.service.call_args_list, expected + [call(app, "enable")])
                self.assertEqual(activate.current(self.root / app), target)

    def test_retry_conflicts_and_pruning(self):
        self.send(order=2)
        first = activate.current(self.app)
        self.assertIn("already-active", self.send(order=2, artifact=14))
        self.assertEqual(first, activate.current(self.app))
        self.service.reset_mock()
        self.health.return_value = False
        with self.assertRaisesRegex(ValueError, "unhealthy"):
            self.send(order=2)
        self.service.assert_called_once_with("animatica", "restart")
        self.health.return_value = True
        for order, sha, artifact in [(1, "b", 13), (2, "b", 13), (3, "a", 13), (3, "b", 11)]:
            with self.assertRaises(ValueError):
                self.send(order=order, sha=sha*40, artifact=artifact)
        (self.pages / "index.html").write_text("different")
        with self.assertRaises(ValueError):
            self.send(order=2)
        self.assertEqual(first, activate.current(self.app))
        other = self.app / "releases" / ("9-" + "e"*40 + "-8-" + "f"*64)
        other.mkdir()
        self.send(order=3, sha="b"*40, artifact=12)
        previous = activate.current(self.app)
        self.send(order=4, sha="c"*40, artifact=13)
        self.assertFalse((self.app / first).exists())
        self.assertTrue((self.app / previous).is_dir())
        self.assertTrue(other.is_dir())

    def test_isolation_and_rollback(self):
        self.send(app="mechanaria")
        other = activate.current(self.root / "mechanaria")
        self.service.reset_mock()
        self.send()
        before = activate.current(self.app)
        self.health.side_effect = [False, True]
        with self.assertRaisesRegex(RuntimeError, "healthy"):
            self.send(order=2, sha="b"*40, artifact=12)
        self.assertEqual(activate.current(self.app), before)
        self.assertEqual(activate.current(self.root / "mechanaria"), other)
        self.health.assert_called_with("animatica", "a"*40)
        self.assertEqual(self.service.call_args_list[-2:], [
            call("animatica", "reset-failed"), call("animatica", "restart")])
        self.assertTrue(all(c.args[0] == "animatica" for c in self.service.call_args_list))
        self.assertEqual(len(list((self.app / "releases").iterdir())), 1)
        self.health.side_effect = [False, False]
        with self.assertRaisesRegex(RuntimeError, "rollback failed"):
            self.send(order=3, sha="c"*40, artifact=13)

    def test_failed_first_release_stops_units(self):
        self.health.return_value = False
        with self.assertRaises(RuntimeError):
            self.send()
        self.assertIsNone(activate.current(self.app))
        self.service.assert_any_call("animatica", "stop")
        self.service.assert_any_call("animatica", "reset-failed")
        self.service.assert_any_call("animatica", "disable")


if __name__ == "__main__":
    unittest.main()
