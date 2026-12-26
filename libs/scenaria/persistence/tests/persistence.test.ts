import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import {
  appendEvent,
  eventsAfter,
  latestSequence,
  openDatabase,
  type Snapshot,
  type Transaction,
} from "../src/index.ts";
import { migrations } from "./fixture.ts";

function database(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "scenaria-"));
  const path = join(dir, "test.sqlite");
  const connections: ReturnType<typeof openDatabase>[] = [];
  t.after(() => {
    for (const db of connections) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function connect() {
    const db = openDatabase(path);
    connections.push(db);
    return db;
  }
  return { path, connect };
}

test("each connection uses WAL, foreign keys and a bounded busy timeout", (t) => {
  const { connect } = database(t);
  for (const db of [connect(), connect()]) {
    db.read((tx) => {
      assert.equal(tx.get("PRAGMA journal_mode")?.journal_mode, "wal");
      assert.equal(tx.get("PRAGMA foreign_keys")?.foreign_keys, 1);
      const timeout = tx.get("PRAGMA busy_timeout")?.timeout;
      assert.ok(typeof timeout === "number" && timeout > 0 && timeout <= 5000);
    });
  }
});

test("migrations apply once in ID order across restarts and reject invalid history", (t) => {
  const { connect } = database(t);
  const db = connect();
  db.migrate(migrations.toReversed());
  db.migrate(migrations);
  const other = connect();
  other.migrate(migrations);
  assert.equal(
    other.read((tx) => tx.get("SELECT id FROM jobs")?.id),
    "render",
  );
  const extra = { id: 3, sql: "DELETE FROM jobs" };
  assert.throws(() => db.migrate([...migrations, extra, extra]), /duplicate/i);
  assert.throws(() => db.migrate([...migrations, { ...extra, id: 2.5 }]), /id/i);
  assert.throws(() => db.migrate(migrations.slice(1)), /history/i);
  assert.throws(() => db.migrate([{ ...extra, id: 1 }]), /history/i);
  assert.equal(
    db.read((tx) => tx.get("SELECT id FROM jobs")?.id),
    "render",
  );
  other.migrate([
    ...migrations,
    { id: 3, sql: "ALTER TABLE jobs ADD COLUMN attempts INTEGER DEFAULT 0" },
  ]);
  assert.equal(
    db.read((tx) => tx.get("SELECT attempts FROM jobs")?.attempts),
    0,
  );
});

test("failed schema changes and their migration records roll back together", (t) => {
  const { connect } = database(t);
  const db = connect();
  assert.throws(() => db.migrate([...migrations, { id: 3, sql: "DROP TABLE missing" }]), /missing/);
  assert.equal(
    db.read((tx) => tx.get("SELECT name FROM sqlite_schema WHERE name='jobs'")),
    undefined,
  );
  assert.throws(() => db.migrate([...migrations, { id: 3, sql: "COMMIT" }]), /authorized/i);
  db.migrate(migrations);
});

function state(tx: Snapshot) {
  return {
    projects: tx.get("SELECT count(*) AS n FROM projects")?.n,
    jobs: tx.get("SELECT count(*) AS n FROM jobs")?.n,
    cursor: latestSequence(tx, "next"),
  };
}

function submit(tx: Transaction) {
  tx.run("INSERT INTO projects VALUES (?)", "next");
  tx.run("INSERT INTO jobs VALUES (?, ?, NULL)", "build", "next");
  appendEvent(tx, "next", "submitted");
}

test("an exception rolls back project, job and event, including sequence allocation", (t) => {
  const { connect } = database(t);
  const db = connect();
  db.migrate(migrations);
  assert.throws(
    () =>
      db.write((tx) => {
        submit(tx);
        throw new Error("injected failure");
      }),
    /injected failure/,
  );
  assert.deepEqual(connect().read(state), { projects: 1, jobs: 1, cursor: 0 });
  db.write(submit);
  assert.deepEqual(db.read(state), { projects: 2, jobs: 2, cursor: 1 });
});

test("a failed deferred constraint at commit also rolls back the journal", (t) => {
  const { connect } = database(t);
  const db = connect();
  db.migrate(migrations);
  assert.throws(
    () =>
      db.write((tx) => {
        tx.run("INSERT INTO jobs VALUES ('orphan', 'missing', NULL)");
        appendEvent(tx, "next", "invalid");
      }),
    /FOREIGN KEY/,
  );
  assert.deepEqual(db.read(state), { projects: 1, jobs: 1, cursor: 0 });
});

test("a reader sees one snapshot and can replay across the commit boundary", (t) => {
  const { connect } = database(t);
  const writer = connect();
  writer.migrate(migrations);
  const reader = connect();
  const before = { projects: 1, jobs: 1, cursor: 0 };
  const cursor = reader.read((snapshot) => {
    assert.deepEqual(state(snapshot), before);
    writer.write(submit);
    assert.deepEqual(state(snapshot), before);
    return latestSequence(snapshot, "next");
  });
  assert.deepEqual(reader.read(state), { projects: 2, jobs: 2, cursor: 1 });
  writer.write((tx) => {
    tx.run("INSERT INTO jobs VALUES ('retry', 'next', NULL)");
    assert.deepEqual(reader.read(state), { projects: 2, jobs: 2, cursor: 1 });
    appendEvent(tx, "next", "retry");
    assert.deepEqual(reader.read(state), { projects: 2, jobs: 2, cursor: 1 });
  });
  assert.deepEqual(reader.read(state), { projects: 2, jobs: 3, cursor: 2 });
  assert.deepEqual(
    reader.read((tx) => eventsAfter(tx, "next", cursor)),
    [
      { sequence: 1, payload: "submitted" },
      { sequence: 2, payload: "retry" },
    ],
  );
});

test("replay is strictly after the project cursor and preserves opaque text", (t) => {
  const { connect } = database(t);
  const db = connect();
  db.migrate([]);
  db.write((tx) => {
    assert.equal(appendEvent(tx, "a", "one"), 1);
    assert.equal(appendEvent(tx, "b", "other"), 1);
    assert.equal(appendEvent(tx, "a", "two ' 🌅"), 2);
    assert.equal(appendEvent(tx, "a", "three"), 3);
  });
  connect().read((tx) => {
    assert.equal(latestSequence(tx, "b"), 1);
    assert.deepEqual(eventsAfter(tx, "a", 1), [
      { sequence: 2, payload: "two ' 🌅" },
      { sequence: 3, payload: "three" },
    ]);
    assert.deepEqual(eventsAfter(tx, "b", 1), []);
    assert.throws(() => eventsAfter(tx, "a", -1), /cursor/i);
  });
});

test("only the synchronous callback may use its handle or finish the transaction", (t) => {
  const { connect } = database(t);
  const db = connect();
  db.migrate(migrations);
  const expired = db.write((tx) => tx);
  db.write((tx) => {
    assert.throws(() => expired.run("DELETE FROM jobs"), /expired/i);
    assert.throws(() => db.write(submit), /nesting/i);
    assert.throws(() => tx.run("COMMIT"), /authorized/i);
    assert.throws(() => tx.run("PRAGMA busy_timeout = 0"), /authorized/i);
    assert.throws(() => db.close(), /transaction/i);
  });
  assert.throws(() => db.read((tx) => tx.get("DELETE FROM jobs RETURNING id")), /readonly/);
  assert.throws(
    () =>
      db.write(async (tx) => {
        submit(tx);
        await Promise.resolve();
        tx.run("DELETE FROM jobs");
      }),
    /synchronous/i,
  );
  assert.deepEqual(db.read(state), { projects: 1, jobs: 1, cursor: 0 });
});

test("a blocked writer times out before running its callback and can try again", (t) => {
  const { connect } = database(t);
  const writer = connect();
  writer.migrate(migrations);
  const contender = connect();
  writer.write(() => {
    assert.throws(() => contender.write(() => assert.fail("ran without a write lock")), {
      errcode: 5,
    });
  });
  contender.write(submit);
  assert.deepEqual(writer.read(state), { projects: 2, jobs: 2, cursor: 1 });
});

test("two processes migrate a fresh file and only one claims the job and publishes", (t) =>
  raceClaims(database(t)));

test("two processes reopen during WAL recovery without losing committed rows", async (t) => {
  const target = database(t);
  const path = target.path + ".source";
  const source = new DatabaseSync(path);
  try {
    source.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      CREATE TABLE samples(data BLOB) STRICT;
      WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM rows WHERE n < 6000)
      INSERT INTO samples SELECT zeroblob(4096) FROM rows;
    `);
    // Simulate a restart with committed pages still in the WAL and no shared index.
    copyFileSync(path, target.path);
    copyFileSync(path + "-wal", target.path + "-wal");
  } finally {
    source.close();
  }

  await raceClaims(target);
  assert.equal(target.connect().read((tx) => tx.get("SELECT count(*) AS n FROM samples")?.n), 6000);
});

async function raceClaims({ path, connect }: ReturnType<typeof database>) {
  const entry = join(import.meta.dirname, "contender" + extname(import.meta.filename));
  const start = () => fork(entry, [path], { execArgv: [] });
  const children = [start(), start()];
  const exits = children.map((child) => once(child, "exit"));
  async function barrier(command?: string) {
    return Promise.all(
      children.map(async (child, index) => {
        const message = once(child, "message", { signal: AbortSignal.timeout(10000) });
        if (command) child.send(command);
        const [result] = await Promise.race([
          message,
          exits[index]!.then(() => {
            throw new Error(`Process ${child.pid} exited before replying`);
          }),
        ]);
        return result;
      }),
    );
  }

  try {
    assert.deepEqual(await barrier(), ["ready", "ready"]);
    assert.deepEqual(await barrier("migrate"), ["migrated", "migrated"]);
    const results = await barrier("claim");
    assert.deepEqual(results.toSorted(), [false, true]);
    const winner = String(children[results.indexOf(true)]?.pid);
    assert.deepEqual(await Promise.all(exits), [
      [0, null],
      [0, null],
    ]);
    connect().read((tx) => {
      assert.equal(tx.get("SELECT worker FROM jobs WHERE id='render'")?.worker, winner);
      assert.deepEqual(eventsAfter(tx, "p", 0), [{ sequence: 1, payload: winner }]);
    });
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await Promise.all(exits);
  }
}
