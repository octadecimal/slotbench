"""Run without privileges or network access with python3 -B test_release.py."""
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import activate
from package_release import CONTRACT_JS


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "releases").mkdir()
        self.state = self.root / "state"
        self.state.mkdir()
        state = patch.object(activate, "STATE", self.state, create=True)
        self.addCleanup(state.stop)
        state.start()
        self.service = self.mock("service")
        self.health = self.mock("healthy", return_value=True)
        if os.name == "nt":  # Linux CI exercises the real symlink and flock.
            self.link = None
            self.mock("current", side_effect=lambda _: self.link)
            self.mock("switch", side_effect=lambda _, link: setattr(self, "link", link))

    def mock(self, name, **kwargs):
        p = patch.object(activate, name, **kwargs)
        self.addCleanup(p.stop)
        return p.start()

    def release(self, sha="a"*40, order=1, artifact=12, extra=None, revision=None,
                contract="d"*64, repository="octadecimal/slotbench"):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as z:
            z.writestr("REVISION", revision or sha)
            if contract is not None:
                z.writestr("MIGRATIONS.sha256", contract)
            z.writestr("PROVENANCE.json", json.dumps({
                "repository": repository, "sha": sha, "order": order,
                "run": 22, "attempt": 1, "node": "v24.19.0",
            }))
            for name in activate.PAYLOAD:
                z.writestr(name, "test")
            if extra:
                z.writestr(extra, "bad")
        digest = hashlib.sha256(data.getvalue()).hexdigest()
        header = f"{sha} {order} {artifact} 22 1 {digest}\n"
        return io.BytesIO(header.encode() + data.getvalue())

    def run_release(self, **kwargs):
        return activate.deploy(self.root, self.release(**kwargs))

    def test_repository_provenance_requires_new_repository_on_fresh_activations(self):
        rejected = ("octadecimal/scenaria", "octadecimal/scenerra", "other/slotbench")
        for repository in rejected:
            with self.subTest(phase="initial", repository=repository), \
                    self.assertRaisesRegex(ValueError, "provenance"):
                self.run_release(repository=repository)
            self.assertIsNone(activate.current(self.root))
            self.assertEqual(list((self.root / "releases").iterdir()), [])
        self.service.assert_not_called()

        self.assertEqual(self.run_release(repository="octadecimal/slotbench"), "activated")
        previous = activate.current(self.root)
        self.assertIsNotNone(previous)
        self.assertEqual(self.service.call_count, 1)

        for repository in rejected:
            with self.subTest(phase="upgrade", repository=repository), \
                    self.assertRaisesRegex(ValueError, "provenance"):
                self.run_release(sha="b"*40, order=2, artifact=13, repository=repository)
            self.assertEqual(activate.current(self.root), previous)
            self.assertEqual(
                [entry.name for entry in (self.root / "releases").iterdir()],
                [previous.removeprefix("releases/")],
            )
            self.assertEqual(self.service.call_count, 1)

        self.assertEqual(
            self.run_release(sha="b"*40, order=2, artifact=13, repository="octadecimal/slotbench"),
            "activated",
        )
        self.assertNotEqual(activate.current(self.root), previous)
        self.assertEqual(self.service.call_count, 2)

    def test_state_without_baseline_blocks_first_activation(self):
        for suffix in ("", "-wal", "-shm", "-journal"):
            file = self.state / ("scenaria.sqlite" + suffix)
            file.write_bytes(b"preserve")
            with self.subTest(suffix=suffix), self.assertRaisesRegex(ValueError, "baseline"):
                self.run_release()
            self.assertEqual(file.read_bytes(), b"preserve")
            file.unlink()
        self.service.assert_not_called()

    def test_transitive_revision_migration_changes_contract(self):
        # Change only the SQL recorded by a nested schema import, leaving
        # sqlite_schema identical. A table-only fingerprint would miss this.
        subprocess.run(["node", "--input-type=module", "--eval", CONTRACT_JS + """
            import assert from 'node:assert/strict';
            import { join } from 'node:path';
            import { openApiDatabase, migrateApiDatabase } from './dist/node/apps/scenaria/api/database.js';
            import { revisionMigrations } from './dist/node/libs/scenaria/revisions/schema.js';
            async function fingerprint(file) {
              const db = await openApiDatabase(join(process.argv[1], file));
              await migrateApiDatabase(db);
              const digest = migrationContract(db);
              db.close();
              return digest;
            }
            const before = await fingerprint('before.sqlite');
            revisionMigrations[0].sql += ' ';
            assert.notEqual(await fingerprint('after.sqlite'), before);
        """, self.root], check=True, cwd=Path(__file__).resolve().parents[2])

    def test_changed_missing_or_malformed_migrations_never_restart(self):
        self.run_release()
        previous = activate.current(self.root)
        db = self.state / "scenaria.sqlite"
        db.write_bytes(b"untouched")
        for contract in ("e"*64, None, "unknown"):
            with self.subTest(contract=contract), self.assertRaises(ValueError):
                self.run_release(sha="b"*40, order=2, artifact=13, contract=contract)
            self.assertEqual(activate.current(self.root), previous)
            self.assertEqual(db.read_bytes(), b"untouched")
            self.assertEqual(self.service.call_count, 1)
        self.run_release(sha="b"*40, order=2, artifact=13)
        self.assertEqual(self.service.call_count, 2)

    def test_rebuilt_sha_preserves_actual_artifact_and_requires_health(self):
        self.assertEqual(self.run_release(), "activated")
        previous = activate.current(self.root)
        self.assertEqual(self.run_release(artifact=14, extra="dist/other"), "already-active")
        self.assertEqual(activate.current(self.root), previous)
        self.assertEqual(self.service.call_count, 1)
        with self.assertRaises(ValueError):
            self.run_release(extra="dist/conflict")
        self.health.return_value = False
        with self.assertRaisesRegex(ValueError, "unhealthy"):
            self.run_release(artifact=14)

    def test_alarm_cancelled_before_release_is_published(self):
        with patch.object(activate.signal, "alarm", create=True, side_effect=TimeoutError):
            with self.assertRaises(TimeoutError):
                self.run_release()
        self.service.assert_not_called()
        self.assertEqual(list((self.root / "releases").iterdir()), [])

    def test_invalid_archive_never_switches(self):
        link = zipfile.ZipInfo("dist/link")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        backslash = zipfile.ZipInfo("dist/unsafe")
        backslash.filename = "node_modules\\bad"
        for name in ("dist/../../escape", "/etc/hosts", "dist//alias", "dist/./x",
                     backslash, ".env", link):
            with self.subTest(name=str(name)), self.assertRaises(ValueError):
                self.run_release(extra=name)
        with self.assertRaises(ValueError):
            self.run_release(revision="b"*40)
        self.service.assert_not_called()
        self.assertEqual(list((self.root / "releases").iterdir()), [])

    def test_invalid_request_or_corrupt_bytes(self):
        raw = self.release().getvalue()
        for bad in [raw + b"x", b"force " + raw, raw.replace(b" 22 ", b" 23 ", 1),
                    raw.replace(b" 12 ", b" 0 ", 1), raw.replace(b" 1 ", b" 2 ", 1)]:
            with self.subTest(header=bad[:66]), self.assertRaises(ValueError):
                activate.deploy(self.root, io.BytesIO(bad))
        self.service.assert_not_called()

    def test_forward_only_and_immutable(self):
        self.run_release(order=2)
        before = activate.current(self.root)
        self.run_release(order=3, sha="b"*40, artifact=13)
        after = activate.current(self.root)
        self.assertNotEqual(before, after)
        self.assertTrue((self.root / before).is_dir())
        for sha, order in [("c"*40, 2), ("c"*40, 3), ("b"*40, 4)]:
            with self.assertRaises(ValueError):
                self.run_release(order=order, sha=sha, artifact=14)
        self.assertEqual(activate.current(self.root), after)
        self.assertEqual(self.service.call_count, 2)

    def test_failed_restart_rolls_back_and_rechecks(self):
        self.run_release()
        before = activate.current(self.root)
        self.service.side_effect = [RuntimeError("restart failed"), None, None]
        with self.assertRaisesRegex(RuntimeError, "restart failed"):
            self.run_release(sha="b"*40, order=2, artifact=13)
        self.assertEqual(activate.current(self.root), before)
        self.health.assert_called_with("a"*40)
        self.service.assert_called_with("restart")

    def test_size_limits_and_missing_runtime(self):
        for limit in ["MAX_ARCHIVE", "MAX_BYTES"]:
            with patch.object(activate, limit, 10), self.assertRaises(ValueError):
                self.run_release()
        incomplete = self.release()
        with patch.object(activate, "PAYLOAD", (*activate.PAYLOAD, "missing.node")), \
                self.assertRaises(ValueError):
            activate.deploy(self.root, incomplete)
        self.service.assert_not_called()

    def test_retry_and_cleanup_only_managed_releases(self):
        unmanaged = self.root / "releases" / ("7-" + "e"*40 + "-8-" + "f"*64)
        unmanaged.mkdir()
        data = self.release().getvalue()
        activate.deploy(self.root, io.BytesIO(data))
        before = activate.current(self.root)
        activate.deploy(self.root, io.BytesIO(data))
        self.assertEqual(self.service.call_count, 1)
        self.run_release(order=2, sha="b"*40, artifact=13)
        previous = activate.current(self.root)
        self.run_release(order=3, sha="c"*40, artifact=14)
        self.assertFalse((self.root / before).exists())
        self.assertTrue((self.root / previous).exists())
        self.assertTrue(unmanaged.exists())

    def test_wrong_sha_and_failed_rollback(self):
        self.run_release()
        before = activate.current(self.root)
        self.health.return_value = False
        with self.assertRaisesRegex(RuntimeError, "rollback failed, inspect Scenaria dev"):
            self.run_release(sha="b"*40, order=2, artifact=13)
        self.assertEqual(activate.current(self.root), before)

    def test_failed_health_check_rolls_back_to_previous_release(self):
        self.run_release()
        before = activate.current(self.root)
        self.health.side_effect = [False, True]
        with self.assertRaisesRegex(RuntimeError, "did not become healthy"):
            self.run_release(sha="b"*40, order=2, artifact=13)
        self.assertEqual(activate.current(self.root), before)
        self.assertEqual([entry.name for entry in (self.root / "releases").iterdir()],
                         [Path(before).name])
        self.assertEqual([call.args for call in self.health.call_args_list],
                         [("a"*40,), ("b"*40,), ("a"*40,)])
        self.assertEqual([call.args for call in self.service.call_args_list],
                         [("restart",), ("restart",), ("reset-failed",), ("restart",)])

    def test_first_deploy_failure_stops_service(self):
        self.health.return_value = False
        with self.assertRaises(RuntimeError):
            self.run_release()
        self.assertIsNone(activate.current(self.root))
        self.service.assert_called_with("stop")

    @unittest.skipUnless(os.name == "posix", "Linux activation lock and symlink")
    def test_lock_and_unmanaged_current(self):
        with activate.lock(self.root), self.assertRaises(BlockingIOError):
            with activate.lock(self.root):
                self.fail("second lock accepted")
        (self.root / "current").symlink_to("../outside")
        with self.assertRaises(ValueError):
            self.run_release()
        self.service.assert_not_called()


class DeliveryContractTests(unittest.TestCase):
    def test_scenaria_delivery_paths_units_and_messages(self):
        self.assertEqual(activate.ROOT, Path("/opt/scenaria-dev"))
        self.assertEqual(activate.STATE, Path("/var/lib/scenaria-dev"))
        self.assertEqual(activate.UNIT, "scenaria-dev-api.service")
        self.assertIn("Scenaria dev receiver", activate.__doc__ or "")
        with self.assertRaisesRegex(TimeoutError, "Scenaria activation timed out"):
            activate.timeout(None, None)
        with patch.object(activate.subprocess, "run") as run:
            activate.service("restart")
            activate.service("stop")
        self.assertEqual(
            [call.args[0] for call in run.call_args_list],
            [
                ["/usr/bin/systemctl", "restart", "scenaria-dev-api.service"],
                ["/usr/bin/systemctl", "stop", "scenaria-dev-api.service", "scenaria-dev-api.socket"],
            ],
        )


if __name__ == "__main__":
    unittest.main()
