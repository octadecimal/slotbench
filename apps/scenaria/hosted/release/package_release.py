"""Package the already-built Linux tree, then smoke-test the receiver's output."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

import activate
from production_install import install


# The live service files and the receiver name these two paths, which every release from the old
# repository has. So a rollback to one of those starts with the same service files.
ENTRIES = {
    "dist/node/apps/hosted/dev/server.js": "import '../../../apps/scenaria/hosted/dev/server.js';\n",
    "dist/node/apps/worker/server.js": "import '../../apps/scenaria/worker/server.js';\n",
}

# Use SQLite's actual ordered history, including data-only migrations, plus
# bootstrap DDL from persistence. Recheck inside the extracted production app.
CONTRACT_JS = """
    import { createHash } from 'node:crypto';
    function migrationContract(db) {
      const result = db.read(tx => ({
        history: tx.all('SELECT id, sql FROM schema_migrations ORDER BY id'),
        schema: tx.all('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name'),
      }));
      if (!result.history.length) throw new Error('Missing migrations');
      return createHash('sha256').update(JSON.stringify(result)).digest('hex');
    }
"""


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def package(archive, provenance, work):
    contract = command("node", "--input-type=module", "--eval", CONTRACT_JS + """
        import { openApiDatabase, migrateApiDatabase } from './dist/node/apps/scenaria/api/database.js';
        const db = await openApiDatabase(process.argv[1]);
        await migrateApiDatabase(db);
        console.log(migrationContract(db));
        db.close();
    """, work / "contract.sqlite")
    deps = work / "dependencies"
    install(deps)
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED, compresslevel=3) as z:
        z.writestr("REVISION", provenance["sha"] + "\n")
        z.writestr("PROVENANCE.json", json.dumps(provenance))
        z.writestr("MIGRATIONS.sha256", contract)
        z.write("package.json")
        for name, content in ENTRIES.items():
            if Path(name).exists():
                raise ValueError(f"the build already has {name}")
            z.writestr(name, content)
        for parent, directory in ((Path("."), "dist"), (deps, "node_modules")):
            for path in sorted((parent / directory).rglob("*")):
                if path.is_symlink():
                    raise ValueError(f"unexpected symlink: {path}")
                if path.is_file():
                    z.write(path, path.relative_to(parent))
    if archive.stat().st_size > activate.MAX_ARCHIVE:
        raise ValueError("archive too large")
    smoke = work / "smoke"
    smoke.mkdir()
    activate.unpack(archive, smoke, provenance)
    subprocess.run(["node", "--input-type=module", "-"], cwd=smoke, check=True, input=CONTRACT_JS + """
        import assert from 'node:assert/strict';
        import { randomBytes } from 'node:crypto';
        import { readFileSync } from 'node:fs';
        import { hash } from '@node-rs/argon2';
        import sharp from 'sharp';
        import { openApiDatabase } from './dist/node/apps/scenaria/api/database.js';
        import { createApi } from './dist/node/apps/scenaria/api/http.js';
        import { createComfyProvider } from './dist/node/libs/scenaria/provider/index.js';
        assert.equal(process.platform + '-' + process.arch, 'linux-x64');
        assert.equal(typeof createComfyProvider('http://127.0.0.1:8188').probe, 'function');
        await hash('test');
        await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } })
          .png().toBuffer();
        const db = await openApiDatabase('synthetic.sqlite');
        const app = await createApi({ db, key: randomBytes(32), origin: 'https://dev.example',
          privateDevRoot: process.cwd() });
        try {
          assert.equal(migrationContract(db), readFileSync('MIGRATIONS.sha256', 'ascii'));
          const health = await app.inject('/healthz');
          assert.equal(health.statusCode, 200);
          assert.equal(health.json().sha, process.env.GITHUB_SHA);
          assert.equal((await app.inject('/')).statusCode, 200);
        } finally {
          await app.close();
          db.close();
        }
    """, text=True)
    # Each entry has to reach its server, which refuses to start without settings.
    for name, message in (("hosted/dev", "Set SCENARIA_ORIGIN (HTTPS)"),
                          ("worker", "Set SCENARIA_DATABASE and SCENARIA_COMFY_ORIGIN")):
        started = subprocess.run(["node", f"dist/node/apps/{name}/server.js"], cwd=smoke, text=True,
                                 env={"PATH": os.environ["PATH"]}, capture_output=True, timeout=60)
        if started.returncode != 1 or message not in started.stderr:
            raise ValueError(f"the {name} entry did not reach its server: {started.stderr[-2000:]}")


if __name__ == "__main__":
    env = os.environ
    node = command("node", "--version")
    if node != activate.NODE or command("git", "rev-parse", "HEAD") != env["GITHUB_SHA"]:
        raise ValueError("unexpected Node or checkout")
    if command("git", "rev-parse", "--is-shallow-repository") != "false":
        raise ValueError("release order requires full history")
    metadata = dict(repository=env["GITHUB_REPOSITORY"], sha=env["GITHUB_SHA"], node=node,
                    order=int(command("git", "rev-list", "--count", "HEAD")),
                    run=int(env["GITHUB_RUN_ID"]), attempt=int(env["GITHUB_RUN_ATTEMPT"]))
    path = Path(env["RUNNER_TEMP"]) / "scenaria-dev.zip"
    with tempfile.TemporaryDirectory(dir=path.parent) as temp:
        package(path, metadata, Path(temp))
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    with open(env["GITHUB_OUTPUT"], "a") as out:
        print(f"sha256={digest}", f"order={metadata['order']}", f"attempt={metadata['attempt']}",
              sep="\n", file=out)
