import {
  constants,
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementResultingChanges,
} from "node:sqlite";

export interface Migration {
  readonly id: number;
  readonly sql: string;
}

export class MigrationHistoryMismatch extends Error {}

type Row = Record<string, SQLOutputValue>;

export interface Snapshot {
  get(sql: string, ...values: SQLInputValue[]): Row | undefined;
  all(sql: string, ...values: SQLInputValue[]): Row[];
}

export interface Transaction extends Snapshot {
  run(sql: string, ...values: SQLInputValue[]): StatementResultingChanges;
}

function migrate(db: DatabaseSync, migrations: readonly Migration[]) {
  const ordered = migrations.toSorted((a, b) => a.id - b.id);
  for (const [index, { id }] of ordered.entries()) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid migration ID");
    if (ordered[index - 1]?.id === id) throw new Error(`Duplicate migration ID ${id}`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations(
      id INTEGER PRIMARY KEY, sql TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS event_journal(
      project TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY(project, sequence)
    ) STRICT, WITHOUT ROWID;
  `);
  const applied = db.prepare("SELECT id, sql FROM schema_migrations ORDER BY id").all();
  for (const [index, row] of applied.entries()) {
    const migration = ordered[index];
    if (!migration || migration.id !== row.id || migration.sql !== row.sql) {
      throw new MigrationHistoryMismatch(`Migration history differs at ID ${String(row.id)}`);
    }
  }
  const record = db.prepare("INSERT INTO schema_migrations(id, sql) VALUES (?, ?)");
  for (const { id, sql } of ordered.slice(applied.length)) {
    db.exec(sql);
    record.run(id, sql);
  }
}

const busyTimeout = 2000;
const connectionSettings = new Set(["foreign_keys", "journal_mode", "busy_timeout", "query_only"]);

export function isBusy(error: unknown) {
  if (!(error instanceof Error) || !("errcode" in error) || typeof error.errcode !== "number") {
    return false;
  }
  // Extended results such as SQLITE_BUSY_RECOVERY (261) retain SQLITE_BUSY in the low byte.
  return (error.errcode & 0xff) === 5;
}

function enableWal(db: DatabaseSync) {
  // Concurrent opens can bypass SQLite's busy handler during journal conversion
  // or WAL recovery. Share one deadline across all busy results.
  const deadline = performance.now() + busyTimeout;
  const delay = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      if (db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode !== "wal") {
        throw new Error("SQLite WAL requires a local database file");
      }
      return;
    } catch (error) {
      const remaining = deadline - performance.now();
      if (!isBusy(error) || remaining <= 0) throw error;
      Atomics.wait(delay, 0, 0, Math.min(10, remaining));
    }
  }
}

export function openDatabase(path: string, options?: { readonly readOnly?: boolean }) {
  const readOnly = options?.readOnly === true;
  const db = new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true });
  let inCallback = false;
  try {
    if (!readOnly) {
      enableWal(db);
      db.exec(`PRAGMA busy_timeout = ${busyTimeout}`);
    }
    db.setAuthorizer((action, name, value) => {
      if (!inCallback) return constants.SQLITE_OK;
      // ALTER TABLE can issue its own PRAGMA quick_check(table).
      const changesSetting =
        action === constants.SQLITE_PRAGMA &&
        value !== null &&
        connectionSettings.has(name?.toLowerCase() ?? "");
      if (
        changesSetting ||
        action === constants.SQLITE_TRANSACTION ||
        action === constants.SQLITE_SAVEPOINT
      ) {
        return constants.SQLITE_DENY;
      }
      return constants.SQLITE_OK;
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function transaction<T>(write: boolean, work: (tx: Transaction) => T): T {
    if (write && readOnly) throw new Error("Database is open read-only");
    if (inCallback) throw new Error("Pass the current transaction instead of nesting");
    if (!write && !readOnly) db.exec("PRAGMA query_only = ON");
    let active = true;
    function prepare(sql: string) {
      if (!active || !db.isTransaction) throw new Error("Transaction expired");
      return db.prepare(sql);
    }
    try {
      db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      inCallback = true;
      const result = work({
        get: (sql, ...values) => prepare(sql).get(...values),
        all: (sql, ...values) => prepare(sql).all(...values),
        run: (sql, ...values) => prepare(sql).run(...values),
      });
      if (result && typeof (result as { then?: unknown }).then === "function") {
        // An async continuation can still run and reject after the handle expires.
        void Promise.resolve(result).catch(() => undefined);
        throw new TypeError("Transactions require a synchronous callback");
      }
      inCallback = false;
      db.exec("COMMIT");
      return result;
    } finally {
      active = false;
      inCallback = false;
      if (db.isTransaction) db.exec("ROLLBACK");
      if (!write && !readOnly) db.exec("PRAGMA query_only = OFF");
    }
  }

  return {
    migrate(migrations: readonly Migration[]) {
      transaction(true, () => migrate(db, migrations));
    },
    read<T>(this: void, work: (tx: Snapshot) => T) {
      return transaction(false, work);
    },
    write<T>(this: void, work: (tx: Transaction) => T) {
      return transaction(true, work);
    },
    close() {
      if (inCallback) throw new Error("Cannot close during a transaction");
      db.close();
    },
  };
}

export function appendEvent(tx: Transaction, project: string, payload: string) {
  // BEGIN IMMEDIATE reserves the writer before it reads the project cursor.
  const sequence = latestSequence(tx, project) + 1;
  tx.run(
    "INSERT INTO event_journal(project, sequence, payload) VALUES (?, ?, ?)",
    project,
    sequence,
    payload,
  );
  return sequence;
}

export function latestSequence(tx: Snapshot, project: string) {
  const row = tx.get("SELECT MAX(sequence) AS n FROM event_journal WHERE project = ?", project);
  return Number(row?.n ?? 0);
}

export function eventsAfter(tx: Snapshot, project: string, cursor: number) {
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new RangeError("Invalid event cursor");
  return tx
    .all(
      "SELECT sequence, payload FROM event_journal WHERE project = ? AND sequence > ? ORDER BY sequence",
      project,
      cursor,
    )
    .map((row) => ({ sequence: Number(row.sequence), payload: String(row.payload) }));
}
