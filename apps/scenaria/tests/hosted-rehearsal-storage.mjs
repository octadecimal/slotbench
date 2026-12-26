import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

const [path, identity, previous] = process.argv.slice(2);
const identities = ['scenaria-api', 'scenaria-worker'];
if (identity) {
  process.umask(0o007);
  const db = new DatabaseSync(path);
  try {
    if (previous) {
      assert.equal(db.prepare('SELECT writer FROM rehearsal_write').get().writer, previous);
      db.prepare('UPDATE rehearsal_write SET writer = ?').run(identity);
    } else {
      db.exec('CREATE TABLE IF NOT EXISTS rehearsal_write (writer TEXT); DELETE FROM rehearsal_write');
      db.prepare('INSERT INTO rehearsal_write VALUES (?)').run(identity);
    }
    console.log('ready');
    process.stdin.resume();
    await once(process.stdin, 'end');
  } finally {
    db.close();
  }
} else {
  const database = await stat(path);
  assert.equal(database.mode & 0o7777, 0o660);
  const start = (user, ...args) => {
    const child = spawn('runuser', ['-u', user, '--', '/usr/bin/node', import.meta.filename, path, user, ...args],
      { cwd: '/', stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout });
    const finished = once(child, 'exit');
    const ready = (async () => {
      for await (const line of lines) {
        if (line === 'ready') return;
      }
      throw new Error(user + ' failed to write');
    })();
    return { child, finished, ready };
  };
  for (const first of identities) {
    const second = identities.find(user => user !== first);
    for (const suffix of ['-wal', '-shm']) {
      await assert.rejects(stat(path + suffix), { code: 'ENOENT' });
    }
    const writer = start(first);
    try {
      await writer.ready;
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = await stat(path + suffix);
        assert.equal(sidecar.gid, database.gid);
        assert.equal(sidecar.mode & 0o7777, 0o660);
      }
      const peer = start(second, first);
      try {
        await peer.ready;
      } finally {
        peer.child.stdin.end();
        assert.deepEqual(await peer.finished, [0, null]);
      }
      const reader = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(reader.prepare('SELECT writer FROM rehearsal_write').get().writer, second);
      } finally {
        reader.close();
      }
    } finally {
      writer.child.stdin.end();
      assert.deepEqual(await writer.finished, [0, null]);
    }
  }
}
