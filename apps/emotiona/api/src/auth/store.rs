use super::{
    AccountSummary, Auth, AuthError, Clock, LoginRecord, Role, Shared,
    limits::AttemptLimiter,
    normalize_username,
    sessions::{ABSOLUTE_SECONDS, IDLE_SECONDS, parse_role},
};
use argon2::{
    Argon2, PasswordHash,
    password_hash::{PasswordHasher, PasswordVerifier, SaltString},
};
use rusqlite::{Connection, OptionalExtension as _, Transaction, TransactionBehavior, ffi};
use std::{
    fs::OpenOptions,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

const DATABASE_FILE: &str = "accounts.sqlite3";
const SCHEMA_VERSION: i64 = 4;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_PASSWORD_BYTES: usize = 1024;
const SALT_BYTES: usize = 16;

/// Migration 1.
const SCHEMA_1: &str = "
CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('root', 'member')),
    disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
    created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
    token_hash BLOB PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
);
CREATE INDEX sessions_account ON sessions(account_id);
";

/// Migration 2. `credential_version` counts the changes that must stop a sign-in
/// already in progress: disabling, enabling, a password change or reset, and
/// revoking sessions. Version 1 disabled an account without deleting its
/// sessions, so the migration deletes those too: enabling the account later
/// must not bring them back.
const SCHEMA_2: &str = "
ALTER TABLE accounts ADD COLUMN credential_version INTEGER NOT NULL DEFAULT 0;
DELETE FROM sessions WHERE account_id IN (SELECT id FROM accounts WHERE disabled = 1);
";

/// Migration 3. Stores up to the last 10 successful logins per account.
const SCHEMA_3: &str = "
CREATE TABLE account_logins (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    logged_in_at INTEGER NOT NULL,
    client TEXT NOT NULL
);
CREATE INDEX account_logins_account ON account_logins(account_id, logged_in_at DESC, id DESC);
";

/// Migration 4. Tracks the last client address on each live session so resumed
/// visits after an idle gap or from a new IP can be recorded.
const SCHEMA_4: &str = "
ALTER TABLE sessions ADD COLUMN client TEXT NOT NULL DEFAULT '';
";

impl Auth {
    /// Opens `accounts.sqlite3` in `data_dir`, creating or migrating it.
    pub fn open(data_dir: &Path) -> Result<Auth, AuthError> {
        let path = data_dir.join(DATABASE_FILE);
        create_private_file(&path)?;
        let mut connection = Connection::open(&path)?;
        connection.busy_timeout(BUSY_TIMEOUT)?;
        connection.execute_batch("PRAGMA foreign_keys = ON;")?;
        migrate(&mut connection)?;
        crate::games::migrate(&mut connection)?;
        crate::jobs::migrate(&mut connection)?;
        crate::jobs::migrate_exports(&mut connection)?;
        crate::chat::migrate_keys(&mut connection)?;
        crate::round_counter::migrate(&mut connection)?;
        connection.execute_batch("PRAGMA journal_mode = WAL;")?;
        Ok(Auth {
            shared: Arc::new(Shared {
                db: Mutex::new(connection),
                limiter: Mutex::new(AttemptLimiter::default()),
            }),
            clock: Clock::system(),
        })
    }

    /// Creates the root account. Refuses when any root account exists.
    pub fn create_root(&self, username: &str, password: &str) -> Result<(), AuthError> {
        self.create(username, password, Role::Root)
    }

    pub fn create_member(&self, username: &str, password: &str) -> Result<(), AuthError> {
        self.create(username, password, Role::Member)
    }

    /// Every account, the root account first and then by username, with its
    /// live session count and recent logins.
    pub fn list_accounts(&self) -> Result<Vec<AccountSummary>, AuthError> {
        let now = self.clock.now_secs();
        let db = self.db();
        let mut statement = db.prepare(&format!(
            "{SUMMARY_SELECT} ORDER BY (a.role = 'root') DESC, a.username ASC"
        ))?;
        let mut rows: Vec<(i64, AccountSummary)> = statement
            .query_map(live_bounds(now), read_summary)?
            .collect::<rusqlite::Result<_>>()?;
        drop(statement);
        for (account_id, account) in &mut rows {
            account.recent_logins = recent_logins(&db, *account_id)?;
        }
        Ok(rows.into_iter().map(|(_, account)| account).collect())
    }

    /// One account by username. An invalid or unknown name is `NoSuchAccount`.
    pub fn account(&self, username: &str) -> Result<AccountSummary, AuthError> {
        let username = normalize_username(username).ok_or(AuthError::NoSuchAccount)?;
        summary(&self.db(), &username, self.clock.now_secs())
    }

    /// Disables or enables a member. Disabling deletes the account's sessions and
    /// its OpenRouter key in the same transaction, and enabling never brings them
    /// back.
    pub fn set_disabled(
        &self,
        username: &str,
        disabled: bool,
    ) -> Result<AccountSummary, AuthError> {
        let username = normalize_username(username).ok_or(AuthError::NoSuchAccount)?;
        let now = self.clock.now_secs();
        let mut db = self.db();
        let transaction = Transaction::new(&mut db, TransactionBehavior::Immediate)?;
        let id = member_id(&transaction, &username)?;
        transaction.execute(
            "UPDATE accounts SET disabled = ?1, credential_version = credential_version + 1 \
             WHERE id = ?2",
            (i64::from(disabled), id),
        )?;
        if disabled {
            delete_sessions(&transaction, id)?;
            crate::chat::delete_key(&transaction, id)?;
        }
        let result = summary(&transaction, &username, now)?;
        transaction.commit()?;
        Ok(result)
    }

    /// Replaces a member's password and deletes all of the account's sessions and
    /// its OpenRouter key.
    /// The password is checked before the account is looked up.
    pub fn reset_password(
        &self,
        username: &str,
        password: &str,
    ) -> Result<AccountSummary, AuthError> {
        if !valid_password(password) {
            return Err(AuthError::InvalidPassword);
        }
        let username = normalize_username(username).ok_or(AuthError::NoSuchAccount)?;
        // Hash before taking the database lock: hashing is slow on purpose.
        let hash = hash_password(password)?;
        let now = self.clock.now_secs();
        let mut db = self.db();
        let transaction = Transaction::new(&mut db, TransactionBehavior::Immediate)?;
        let id = member_id(&transaction, &username)?;
        transaction.execute(
            "UPDATE accounts SET password_hash = ?1, credential_version = credential_version + 1 \
             WHERE id = ?2",
            (hash, id),
        )?;
        delete_sessions(&transaction, id)?;
        crate::chat::delete_key(&transaction, id)?;
        let result = summary(&transaction, &username, now)?;
        transaction.commit()?;
        Ok(result)
    }

    /// Deletes every session of a member.
    pub fn revoke_sessions(&self, username: &str) -> Result<AccountSummary, AuthError> {
        let username = normalize_username(username).ok_or(AuthError::NoSuchAccount)?;
        let now = self.clock.now_secs();
        let mut db = self.db();
        let transaction = Transaction::new(&mut db, TransactionBehavior::Immediate)?;
        let id = member_id(&transaction, &username)?;
        delete_sessions(&transaction, id)?;
        transaction.execute(
            "UPDATE accounts SET credential_version = credential_version + 1 WHERE id = ?1",
            [id],
        )?;
        let result = summary(&transaction, &username, now)?;
        transaction.commit()?;
        Ok(result)
    }

    fn create(&self, username: &str, password: &str, role: Role) -> Result<(), AuthError> {
        let username = normalize_username(username).ok_or(AuthError::InvalidUsername)?;
        if !valid_password(password) {
            return Err(AuthError::InvalidPassword);
        }
        // Hash before taking the database lock: hashing is slow on purpose.
        let hash = hash_password(password)?;
        let created_at = self.clock.now_secs();
        let mut db = self.db();
        let transaction = Transaction::new(&mut db, TransactionBehavior::Immediate)?;
        if role == Role::Root && root_exists(&transaction)? {
            return Err(AuthError::RootExists);
        }
        let inserted = transaction.execute(
            "INSERT INTO accounts (username, password_hash, role, created_at) \
             VALUES (?1, ?2, ?3, ?4)",
            (username, hash, role.as_str(), created_at),
        );
        match inserted {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(error, _))
                if error.extended_code.get() == ffi::SQLITE_CONSTRAINT_UNIQUE =>
            {
                return Err(AuthError::UsernameTaken);
            }
            Err(error) => return Err(error.into()),
        }
        transaction.commit()?;
        Ok(())
    }
}

/// Whether `password` is 1 to 1024 bytes.
pub(super) fn valid_password(password: &str) -> bool {
    !password.is_empty() && password.len() <= MAX_PASSWORD_BYTES
}

/// The columns of an `AccountSummary`. The two parameters bound a live session:
/// `last_seen_at` after `?1` and `created_at` after `?2`.
const SUMMARY_SELECT: &str = "SELECT a.id, a.username, a.role, a.disabled, a.created_at, \
    (SELECT count(*) FROM sessions s WHERE s.account_id = a.id \
     AND s.last_seen_at > ?1 AND s.created_at > ?2) \
    FROM accounts a";

/// The `SUMMARY_SELECT` parameters at time `now`.
fn live_bounds(now: i64) -> (i64, i64) {
    (
        now.saturating_sub(IDLE_SECONDS),
        now.saturating_sub(ABSOLUTE_SECONDS),
    )
}

fn read_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<(i64, AccountSummary)> {
    Ok((
        row.get(0)?,
        AccountSummary {
            username: row.get(1)?,
            role: parse_role(&row.get::<_, String>(2)?),
            disabled: row.get::<_, i64>(3)? != 0,
            created_at: row.get(4)?,
            sessions: row.get(5)?,
            recent_logins: Vec::new(),
        },
    ))
}

fn recent_logins(connection: &Connection, account_id: i64) -> rusqlite::Result<Vec<LoginRecord>> {
    let mut statement = connection.prepare(
        "SELECT logged_in_at, client \
         FROM account_logins \
         WHERE account_id = ?1 \
         ORDER BY logged_in_at DESC, id DESC \
         LIMIT 10",
    )?;
    let rows = statement.query_map([account_id], |row| {
        Ok(LoginRecord {
            logged_in_at: row.get(0)?,
            client: row.get(1)?,
        })
    })?;
    rows.collect()
}

/// The summary of the account named `username`, which must be normalized.
fn summary(connection: &Connection, username: &str, now: i64) -> Result<AccountSummary, AuthError> {
    let (idle, absolute) = live_bounds(now);
    let (account_id, mut account) = connection
        .query_row(
            &format!("{SUMMARY_SELECT} WHERE a.username = ?3"),
            (idle, absolute, username),
            read_summary,
        )
        .optional()?
        .ok_or(AuthError::NoSuchAccount)?;
    account.recent_logins = recent_logins(connection, account_id)?;
    Ok(account)
}

/// The id of the account named `username`, which must be normalized, for an
/// admin mutation: `NoSuchAccount` when unknown and `RootProtected` for the
/// root account. Every admin mutation goes through here, inside its transaction.
fn member_id(transaction: &Transaction<'_>, username: &str) -> Result<i64, AuthError> {
    let (id, role): (i64, String) = transaction
        .query_row(
            "SELECT id, role FROM accounts WHERE username = ?1",
            [username],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(AuthError::NoSuchAccount)?;
    if parse_role(&role) == Role::Root {
        return Err(AuthError::RootProtected);
    }
    Ok(id)
}

fn delete_sessions(transaction: &Transaction<'_>, account_id: i64) -> rusqlite::Result<usize> {
    transaction.execute("DELETE FROM sessions WHERE account_id = ?1", [account_id])
}

fn root_exists(transaction: &Transaction<'_>) -> rusqlite::Result<bool> {
    transaction.query_row(
        "SELECT EXISTS (SELECT 1 FROM accounts WHERE role = 'root')",
        [],
        |row| row.get(0),
    )
}

pub(super) fn hash_password(password: &str) -> Result<String, AuthError> {
    let mut salt = [0_u8; SALT_BYTES];
    getrandom::fill(&mut salt).map_err(|error| AuthError::Storage(error.to_string()))?;
    let salt =
        SaltString::encode_b64(&salt).map_err(|error| AuthError::Storage(error.to_string()))?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|error| AuthError::Storage(error.to_string()))
}

/// Whether `password` matches the argon2 PHC string `hash`.
pub(super) fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|parsed| {
        Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok()
    })
}

/// Creates the database file when it is missing, readable only by its owner.
fn create_private_file(path: &Path) -> Result<(), AuthError> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    options
        .open(path)
        .map(drop)
        .map_err(|error| AuthError::Storage(format!("cannot open {}: {error}", path.display())))
}

fn migrate(connection: &mut Connection) -> Result<(), AuthError> {
    // Immediate, and read again inside, so two processes opening a new database
    // at once cannot both create the tables.
    let transaction = Transaction::new(connection, TransactionBehavior::Immediate)?;
    let version: i64 = transaction.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version > SCHEMA_VERSION {
        return Err(AuthError::Storage(format!(
            "database version {version} is newer than this release"
        )));
    }
    if version < 1 {
        transaction.execute_batch(SCHEMA_1)?;
    }
    if version < 2 {
        transaction.execute_batch(SCHEMA_2)?;
    }
    if version < 3 {
        transaction.execute_batch(SCHEMA_3)?;
    }
    if version < 4 {
        transaction.execute_batch(SCHEMA_4)?;
    }
    if version < SCHEMA_VERSION {
        transaction.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }
    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{
        sessions::{ChangePasswordError, CurrentAccount, SignInError},
        *,
    };
    use rusqlite::Connection;
    use std::{
        fs,
        path::Path,
        sync::{
            Arc,
            atomic::{AtomicU64, Ordering},
        },
        time::{Duration, SystemTime},
    };

    fn auth() -> (tempfile::TempDir, Auth) {
        let dir = tempfile::tempdir().unwrap();
        let auth = Auth::open(dir.path()).unwrap();
        (dir, auth)
    }

    fn raw(dir: &Path) -> Connection {
        Connection::open(dir.join("accounts.sqlite3")).unwrap()
    }

    fn user_version(dir: &Path) -> i64 {
        raw(dir)
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn creates_schema_and_reopens() {
        let (dir, auth) = auth();
        assert_eq!(user_version(dir.path()), 4);
        let tables: Vec<String> = {
            let connection = raw(dir.path());
            let mut statement = connection
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
                .unwrap();
            statement
                .query_map([], |row| row.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert!(tables.contains(&"accounts".to_owned()), "{tables:?}");
        assert!(tables.contains(&"sessions".to_owned()), "{tables:?}");
        assert!(tables.contains(&"account_logins".to_owned()), "{tables:?}");

        auth.create_member("alice", "secret").unwrap();
        drop(auth);
        let reopened = Auth::open(dir.path()).unwrap();
        assert_eq!(user_version(dir.path()), 4);
        assert_eq!(
            reopened.create_member("alice", "secret"),
            Err(AuthError::UsernameTaken)
        );
    }

    #[test]
    fn refuses_newer_database_version() {
        let dir = tempfile::tempdir().unwrap();
        raw(dir.path())
            .execute_batch("PRAGMA user_version = 5")
            .unwrap();
        assert_eq!(
            Auth::open(dir.path()).err(),
            Some(AuthError::Storage(
                "database version 5 is newer than this release".into()
            ))
        );
    }

    #[test]
    fn records_last_10_logins_newest_first() {
        let now = Arc::new(AtomicU64::new(1_700_000_000));
        let now_clock = Arc::clone(&now);
        let dir = tempfile::tempdir().unwrap();
        let auth = Auth::open(dir.path())
            .unwrap()
            .with_clock(Clock::new(move || {
                SystemTime::UNIX_EPOCH + Duration::from_secs(now_clock.load(Ordering::Relaxed))
            }));
        auth.create_member("alice", "secret").unwrap();
        assert!(auth.account("alice").unwrap().recent_logins.is_empty());

        // Failed login should not be recorded.
        assert!(matches!(
            auth.sign_in("alice", "wrong", "10.0.0.1"),
            Err(SignInError::InvalidCredentials)
        ));
        assert!(auth.account("alice").unwrap().recent_logins.is_empty());

        for i in 1..=12_u64 {
            now.store(1_700_000_000 + i * 10, Ordering::Relaxed);
            auth.sign_in("alice", "secret", &format!("10.0.0.{i}"))
                .unwrap();
        }

        let summary = auth.account("alice").unwrap();
        assert_eq!(summary.recent_logins.len(), 10);
        let expected: Vec<LoginRecord> = (3..=12_u64)
            .rev()
            .map(|i| LoginRecord {
                logged_in_at: (1_700_000_000 + i * 10) as i64,
                client: format!("10.0.0.{i}"),
            })
            .collect();
        assert_eq!(summary.recent_logins, expected);
    }

    #[test]
    fn records_resumed_visits_and_ip_changes_as_sessions() {
        let now = Arc::new(AtomicU64::new(1_700_000_000));
        let now_clock = Arc::clone(&now);
        let dir = tempfile::tempdir().unwrap();
        let auth = Auth::open(dir.path())
            .unwrap()
            .with_clock(Clock::new(move || {
                SystemTime::UNIX_EPOCH + Duration::from_secs(now_clock.load(Ordering::Relaxed))
            }));
        auth.create_member("alice", "secret").unwrap();

        let session = auth.sign_in("alice", "secret", "10.0.0.1").unwrap();
        assert_eq!(
            auth.account("alice").unwrap().recent_logins,
            vec![LoginRecord {
                logged_in_at: 1_700_000_000,
                client: "10.0.0.1".into(),
            }]
        );

        // Activity within 30 minutes from the same IP updates last_seen_at without adding a log entry.
        now.store(1_700_000_000 + 120, Ordering::Relaxed);
        assert!(
            auth.authenticate_from(&session.token, "10.0.0.1")
                .unwrap()
                .is_some()
        );
        assert_eq!(auth.account("alice").unwrap().recent_logins.len(), 1);

        // Passive poll after 30+ minutes does not record a resumed session.
        now.store(1_700_000_000 + 2_000, Ordering::Relaxed);
        assert!(auth.authenticate_passive(&session.token).unwrap().is_some());
        assert_eq!(auth.account("alice").unwrap().recent_logins.len(), 1);

        // Active request after 30+ minutes idle records a resumed session.
        assert!(
            auth.authenticate_from(&session.token, "10.0.0.1")
                .unwrap()
                .is_some()
        );
        // Active request shortly after from a different IP also records a session.
        now.store(1_700_000_000 + 2_010, Ordering::Relaxed);
        assert!(
            auth.authenticate_from(&session.token, "10.0.0.2")
                .unwrap()
                .is_some()
        );

        assert_eq!(
            auth.account("alice").unwrap().recent_logins,
            vec![
                LoginRecord {
                    logged_in_at: 1_700_002_010,
                    client: "10.0.0.2".into(),
                },
                LoginRecord {
                    logged_in_at: 1_700_002_000,
                    client: "10.0.0.1".into(),
                },
                LoginRecord {
                    logged_in_at: 1_700_000_000,
                    client: "10.0.0.1".into(),
                },
            ]
        );
    }

    #[test]
    fn stores_argon2id_hashes_not_passwords() {
        let (dir, auth) = auth();
        let password = "correct horse battery staple";
        auth.create_member("alice", password).unwrap();
        let hash: String = raw(dir.path())
            .query_row(
                "SELECT password_hash FROM accounts WHERE username = 'alice'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(hash.starts_with("$argon2id$"), "{hash}");
        for entry in fs::read_dir(dir.path()).unwrap() {
            let bytes = fs::read(entry.unwrap().path()).unwrap();
            assert!(
                !bytes
                    .windows(password.len())
                    .any(|window| window == password.as_bytes()),
                "a data file holds the plaintext password"
            );
        }
    }

    #[test]
    fn normalizes_and_validates_usernames() {
        assert_eq!(
            normalize_username("Studio-Root").as_deref(),
            Some("studio-root")
        );
        for valid in ["a", "0", "a.b_c-d", &"a".repeat(32)] {
            assert_eq!(normalize_username(valid).as_deref(), Some(valid));
        }
        for invalid in [
            "",
            &"a".repeat(33),
            "-x",
            ".x",
            "_x",
            "a b",
            "ü",
            "a/b",
            "a\n",
        ] {
            assert_eq!(normalize_username(invalid), None, "{invalid:?}");
        }
        let (_dir, auth) = auth();
        assert_eq!(
            auth.create_member("-x", "secret"),
            Err(AuthError::InvalidUsername)
        );
    }

    #[test]
    fn rejects_empty_and_oversized_passwords() {
        let (_dir, auth) = auth();
        assert_eq!(
            auth.create_member("alice", ""),
            Err(AuthError::InvalidPassword)
        );
        assert_eq!(
            auth.create_member("alice", &"p".repeat(1025)),
            Err(AuthError::InvalidPassword)
        );
        assert_eq!(
            auth.create_root("alice", &"p".repeat(1025)),
            Err(AuthError::InvalidPassword)
        );
        auth.create_member("alice", &"p".repeat(1024)).unwrap();
    }

    #[test]
    fn create_root_refuses_when_root_exists() {
        let (dir, auth) = auth();
        auth.create_root("Studio-Root", "secret").unwrap();
        assert_eq!(
            auth.create_root("studio-root", "secret"),
            Err(AuthError::RootExists)
        );
        assert_eq!(
            auth.create_root("another", "secret"),
            Err(AuthError::RootExists)
        );
        let (role, username): (String, String) = raw(dir.path())
            .query_row("SELECT role, username FROM accounts", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!((role.as_str(), username.as_str()), ("root", "studio-root"));
        auth.create_member("member", "secret").unwrap();
    }

    #[test]
    fn duplicate_usernames_are_refused() {
        let (_dir, auth) = auth();
        auth.create_member("alice", "one").unwrap();
        assert_eq!(
            auth.create_member("Alice", "two"),
            Err(AuthError::UsernameTaken)
        );
        assert_eq!(
            auth.create_root("ALICE", "two"),
            Err(AuthError::UsernameTaken)
        );
    }

    #[test]
    fn set_disabled_unknown_account_errors() {
        let (dir, auth) = auth();
        assert_eq!(
            auth.set_disabled("ghost", true),
            Err(AuthError::NoSuchAccount)
        );
        auth.create_member("alice", "secret").unwrap();
        let summary = auth.set_disabled("Alice", true).unwrap();
        assert_eq!(summary.username, "alice");
        assert!(summary.disabled);
        let disabled = |dir: &Path| -> i64 {
            raw(dir)
                .query_row(
                    "SELECT disabled FROM accounts WHERE username = 'alice'",
                    [],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert_eq!(disabled(dir.path()), 1);
        let summary = auth.set_disabled("alice", false).unwrap();
        assert!(!summary.disabled);
        assert_eq!(disabled(dir.path()), 0);
    }

    /// An `Auth` whose clock moves when the returned counter is added to.
    fn movable(auth: Auth) -> (Auth, Arc<AtomicU64>) {
        let elapsed = Arc::new(AtomicU64::new(0));
        let clock = {
            let elapsed = elapsed.clone();
            Clock::new(move || {
                SystemTime::UNIX_EPOCH
                    + Duration::from_secs(1_700_000_000 + elapsed.load(Ordering::SeqCst))
            })
        };
        (auth.with_clock(clock), elapsed)
    }

    fn session_rows(dir: &Path, username: &str) -> i64 {
        raw(dir)
            .query_row(
                "SELECT count(*) FROM sessions s JOIN accounts a ON a.id = s.account_id \
                 WHERE a.username = ?1",
                [username],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn token(auth: &Auth, username: &str, password: &str) -> String {
        auth.sign_in(username, password, "test-client")
            .unwrap()
            .token
    }

    fn current(auth: &Auth, token: &str) -> CurrentAccount {
        auth.authenticate(token).unwrap().unwrap()
    }

    fn can_sign_in(auth: &Auth, username: &str, password: &str) -> bool {
        auth.sign_in(username, password, "check-client").is_ok()
    }

    #[test]
    fn lists_accounts_root_first_with_state_and_live_sessions() {
        let (_dir, auth) = auth();
        let (auth, elapsed) = movable(auth);
        auth.create_member("bob", "bobpw").unwrap();
        auth.create_member("alice", "alicepw").unwrap();
        auth.create_root("root", "rootpw").unwrap();
        auth.set_disabled("bob", true).unwrap();
        token(&auth, "alice", "alicepw");
        token(&auth, "alice", "alicepw");

        let accounts = auth.list_accounts().unwrap();
        let names: Vec<_> = accounts.iter().map(|a| a.username.as_str()).collect();
        assert_eq!(names, ["root", "alice", "bob"]);
        let roles: Vec<_> = accounts.iter().map(|a| a.role).collect();
        assert_eq!(roles, [Role::Root, Role::Member, Role::Member]);
        let disabled: Vec<_> = accounts.iter().map(|a| a.disabled).collect();
        assert_eq!(disabled, [false, false, true]);
        let sessions: Vec<_> = accounts.iter().map(|a| a.sessions).collect();
        assert_eq!(sessions, [0, 2, 0]);
        assert!(accounts.iter().all(|a| a.created_at == 1_700_000_000));
        assert_eq!(auth.account("ALICE").unwrap(), accounts[1]);

        elapsed.fetch_add(43_200, Ordering::SeqCst);
        assert_eq!(auth.account("alice").unwrap().sessions, 0);
        assert!(
            auth.list_accounts()
                .unwrap()
                .iter()
                .all(|a| a.sessions == 0)
        );
    }

    #[test]
    fn disable_deletes_sessions_and_enable_does_not_revive_them() {
        let (dir, auth) = auth();
        auth.create_member("alice", "pw").unwrap();
        auth.create_member("bob", "pw").unwrap();
        let alice = token(&auth, "alice", "pw");
        token(&auth, "alice", "pw");
        token(&auth, "bob", "pw");
        assert_eq!(session_rows(dir.path(), "alice"), 2);

        let summary = auth.set_disabled("alice", true).unwrap();
        assert!(summary.disabled);
        assert_eq!(summary.sessions, 0);
        assert_eq!(session_rows(dir.path(), "alice"), 0);
        assert_eq!(session_rows(dir.path(), "bob"), 1);

        let summary = auth.set_disabled("alice", false).unwrap();
        assert!(!summary.disabled);
        assert_eq!(summary.sessions, 0);
        assert_eq!(session_rows(dir.path(), "alice"), 0);
        assert!(auth.authenticate(&alice).unwrap().is_none());
    }

    #[test]
    fn root_account_is_protected_from_every_admin_mutation() {
        let (dir, auth) = auth();
        auth.create_root("root", "rootpw").unwrap();
        let session = token(&auth, "root", "rootpw");
        for result in [
            auth.set_disabled("root", true),
            auth.set_disabled("ROOT", false),
            auth.reset_password("root", "other"),
            auth.revoke_sessions("root"),
        ] {
            assert_eq!(result, Err(AuthError::RootProtected));
        }
        let (role, disabled): (String, i64) = raw(dir.path())
            .query_row("SELECT role, disabled FROM accounts", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!((role.as_str(), disabled), ("root", 0));
        assert_eq!(session_rows(dir.path(), "root"), 1);
        assert!(auth.authenticate(&session).unwrap().is_some());
        assert!(can_sign_in(&auth, "root", "rootpw"));
        assert!(!can_sign_in(&auth, "root", "other"));
        assert_eq!(auth.account("root").unwrap().role, Role::Root);
    }

    #[test]
    fn reset_password_replaces_the_hash_and_revokes_sessions() {
        let (dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        token(&auth, "alice", "old");
        token(&auth, "alice", "old");
        let summary = auth.reset_password("Alice", "new").unwrap();
        assert_eq!(summary.sessions, 0);
        assert!(!summary.disabled);
        assert_eq!(session_rows(dir.path(), "alice"), 0);
        assert!(!can_sign_in(&auth, "alice", "old"));
        assert!(can_sign_in(&auth, "alice", "new"));
        let hash: String = raw(dir.path())
            .query_row("SELECT password_hash FROM accounts", [], |row| row.get(0))
            .unwrap();
        assert!(hash.starts_with("$argon2id$"), "{hash}");
    }

    #[test]
    fn reset_password_validates_before_lookup() {
        let (_dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        for password in [String::new(), "p".repeat(1025)] {
            assert_eq!(
                auth.reset_password("alice", &password),
                Err(AuthError::InvalidPassword)
            );
            assert_eq!(
                auth.reset_password("ghost", &password),
                Err(AuthError::InvalidPassword)
            );
        }
        assert_eq!(
            auth.reset_password("ghost", "valid"),
            Err(AuthError::NoSuchAccount)
        );
        auth.reset_password("alice", &"p".repeat(1024)).unwrap();
        assert!(can_sign_in(&auth, "alice", &"p".repeat(1024)));
    }

    #[test]
    fn revoke_sessions_ends_every_session_of_one_account_only() {
        let (dir, auth) = auth();
        auth.create_member("alice", "pw").unwrap();
        auth.create_member("bob", "pw").unwrap();
        token(&auth, "alice", "pw");
        token(&auth, "alice", "pw");
        let bob = token(&auth, "bob", "pw");
        let summary = auth.revoke_sessions("alice").unwrap();
        assert_eq!(summary.sessions, 0);
        assert!(!summary.disabled);
        assert_eq!(session_rows(dir.path(), "alice"), 0);
        assert_eq!(session_rows(dir.path(), "bob"), 1);
        assert!(auth.authenticate(&bob).unwrap().is_some());
        assert!(can_sign_in(&auth, "alice", "pw"));
    }

    #[test]
    fn admin_operations_on_unknown_or_invalid_names_are_no_such_account() {
        let (_dir, auth) = auth();
        auth.create_member("alice", "pw").unwrap();
        for name in ["ghost", "", "-bad", "a b", &"a".repeat(33)] {
            assert_eq!(auth.account(name), Err(AuthError::NoSuchAccount), "{name}");
            assert_eq!(
                auth.set_disabled(name, true),
                Err(AuthError::NoSuchAccount),
                "{name}"
            );
            assert_eq!(
                auth.reset_password(name, "pw"),
                Err(AuthError::NoSuchAccount),
                "{name}"
            );
            assert_eq!(
                auth.revoke_sessions(name),
                Err(AuthError::NoSuchAccount),
                "{name}"
            );
        }
    }

    #[test]
    fn change_password_requires_the_current_password_and_keeps_only_this_session() {
        let (dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        let this = token(&auth, "alice", "old");
        let other = token(&auth, "alice", "old");
        let current = current(&auth, &this);

        let result = auth.change_password(&current, "wrong", "new", "client");
        assert!(matches!(
            result,
            Err(ChangePasswordError::IncorrectPassword)
        ));
        assert_eq!(session_rows(dir.path(), "alice"), 2);
        assert!(can_sign_in(&auth, "alice", "old"));

        auth.change_password(&current, "old", "new", "client")
            .unwrap();
        assert_eq!(session_rows(dir.path(), "alice"), 1);
        assert!(auth.authenticate(&this).unwrap().is_some());
        assert!(auth.authenticate(&other).unwrap().is_none());
        assert!(!can_sign_in(&auth, "alice", "old"));
        assert!(can_sign_in(&auth, "alice", "new"));
    }

    #[test]
    fn migrates_a_version_1_database_in_place() {
        let dir = tempfile::tempdir().unwrap();
        {
            let connection = raw(dir.path());
            connection.execute_batch(super::SCHEMA_1).unwrap();
            connection
                .execute_batch(
                    "INSERT INTO accounts (username, password_hash, role, created_at) \
                     VALUES ('old', 'x', 'member', 5); PRAGMA user_version = 1;",
                )
                .unwrap();
        }
        let auth = Auth::open(dir.path()).unwrap();
        assert_eq!(user_version(dir.path()), 4);
        let version: i64 = raw(dir.path())
            .query_row(
                "SELECT credential_version FROM accounts WHERE username = 'old'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version, 0);
        assert_eq!(auth.account("old").unwrap().created_at, 5);
    }

    #[test]
    fn migration_drops_sessions_of_disabled_accounts() {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
        use sha2::{Digest as _, Sha256};

        // A session token from known bytes, and the hash the store keeps.
        let known = |byte: u8| {
            let bytes = [byte; 32];
            let hash: [u8; 32] = Sha256::digest(bytes).into();
            (URL_SAFE_NO_PAD.encode(bytes), hash)
        };
        let dir = tempfile::tempdir().unwrap();
        let now = i64::try_from(
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_secs(),
        )
        .unwrap();
        let (active_token, active_hash) = known(1);
        let (sleeper_token, sleeper_hash) = known(2);
        {
            // Version 1 set the flag and left the sessions behind.
            let connection = raw(dir.path());
            connection.execute_batch(super::SCHEMA_1).unwrap();
            connection
                .execute_batch(
                    "INSERT INTO accounts (id, username, password_hash, role, disabled, created_at) \
                     VALUES (1, 'active', 'x', 'member', 0, 5), (2, 'sleeper', 'x', 'member', 1, 5); \
                     PRAGMA user_version = 1;",
                )
                .unwrap();
            for (hash, account) in [(active_hash, 1), (sleeper_hash, 2)] {
                connection
                    .execute(
                        "INSERT INTO sessions (token_hash, account_id, created_at, last_seen_at) \
                         VALUES (?1, ?2, ?3, ?3)",
                        rusqlite::params![&hash[..], account, now],
                    )
                    .unwrap();
            }
        }

        // Opening twice is harmless: the second run finds version 2.
        drop(Auth::open(dir.path()).unwrap());
        let auth = Auth::open(dir.path()).unwrap();
        assert_eq!(user_version(dir.path()), 4);
        assert_eq!(session_rows(dir.path(), "sleeper"), 0);
        assert_eq!(session_rows(dir.path(), "active"), 1);

        auth.set_disabled("sleeper", false).unwrap();
        assert!(auth.authenticate(&sleeper_token).unwrap().is_none());
        assert!(auth.authenticate(&active_token).unwrap().is_some());
    }

    fn credential_version(dir: &Path, username: &str) -> i64 {
        raw(dir)
            .query_row(
                "SELECT credential_version FROM accounts WHERE username = ?1",
                [username],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn every_credential_change_bumps_the_version() {
        let (dir, auth) = auth();
        auth.create_member("alice", "pw").unwrap();
        let mut seen = vec![credential_version(dir.path(), "alice")];
        auth.set_disabled("alice", true).unwrap();
        seen.push(credential_version(dir.path(), "alice"));
        auth.set_disabled("alice", false).unwrap();
        seen.push(credential_version(dir.path(), "alice"));
        auth.reset_password("alice", "pw2").unwrap();
        seen.push(credential_version(dir.path(), "alice"));
        auth.revoke_sessions("alice").unwrap();
        seen.push(credential_version(dir.path(), "alice"));
        let session = token(&auth, "alice", "pw2");
        let current = current(&auth, &session);
        auth.change_password(&current, "pw2", "pw3", "client")
            .unwrap();
        seen.push(credential_version(dir.path(), "alice"));
        assert_eq!(seen, [0, 1, 2, 3, 4, 5]);
    }

    #[test]
    fn stale_sign_in_after_reset_creates_no_session() {
        let (dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        let verified = auth.verify_sign_in("alice", "old", "client").unwrap();
        auth.reset_password("alice", "new").unwrap();
        let result = auth.commit_sign_in(verified);
        assert!(matches!(result, Err(SignInError::InvalidCredentials)));
        assert_eq!(session_rows(dir.path(), "alice"), 0);
    }

    #[test]
    fn stale_sign_in_after_disable_creates_no_session() {
        let (dir, auth) = auth();
        auth.create_member("alice", "pw").unwrap();
        let verified = auth.verify_sign_in("alice", "pw", "client").unwrap();
        auth.set_disabled("alice", true).unwrap();
        let result = auth.commit_sign_in(verified);
        assert!(matches!(result, Err(SignInError::InvalidCredentials)));
        assert_eq!(session_rows(dir.path(), "alice"), 0);
    }

    #[test]
    fn stale_sign_in_after_disable_and_enable_creates_no_session() {
        let (dir, auth) = auth();
        auth.create_member("alice", "pw").unwrap();
        let verified = auth.verify_sign_in("alice", "pw", "client").unwrap();
        auth.set_disabled("alice", true).unwrap();
        auth.set_disabled("alice", false).unwrap();
        let result = auth.commit_sign_in(verified);
        assert!(matches!(result, Err(SignInError::InvalidCredentials)));
        assert_eq!(session_rows(dir.path(), "alice"), 0);
        // A fresh sign-in after the changes works.
        assert!(can_sign_in(&auth, "alice", "pw"));
        assert_eq!(session_rows(dir.path(), "alice"), 1);
    }

    #[test]
    fn stale_sign_in_after_revoke_creates_no_session() {
        let (dir, auth) = auth();
        auth.create_member("alice", "pw").unwrap();
        let verified = auth.verify_sign_in("alice", "pw", "client").unwrap();
        auth.revoke_sessions("alice").unwrap();
        let result = auth.commit_sign_in(verified);
        assert!(matches!(result, Err(SignInError::InvalidCredentials)));
        assert_eq!(session_rows(dir.path(), "alice"), 0);
    }

    #[test]
    fn concurrent_password_changes_let_exactly_one_win() {
        let (dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        let first = token(&auth, "alice", "old");
        let second = token(&auth, "alice", "old");
        let (a, b) = (current(&auth, &first), current(&auth, &second));
        let version_a = auth
            .verify_current_password(&a, "old", "new-a", "client")
            .unwrap();
        let version_b = auth
            .verify_current_password(&b, "old", "new-b", "client")
            .unwrap();

        auth.commit_password_change(&a, "new-a", version_a).unwrap();
        let result = auth.commit_password_change(&b, "new-b", version_b);
        assert!(matches!(
            result,
            Err(ChangePasswordError::CredentialsChanged)
        ));
        // The winner's session row survives and the loser's is gone.
        assert_eq!(session_rows(dir.path(), "alice"), 1);
        assert!(can_sign_in(&auth, "alice", "new-a"));
        assert!(!can_sign_in(&auth, "alice", "new-b"));
        assert!(auth.authenticate(&first).unwrap().is_some());
        assert!(auth.authenticate(&second).unwrap().is_none());
    }

    #[test]
    fn password_change_with_a_stale_version_is_refused_for_a_live_session() {
        let (_dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        let session = token(&auth, "alice", "old");
        let current = current(&auth, &session);
        let stale = auth
            .verify_current_password(&current, "old", "new-a", "client")
            .unwrap();
        let fresh = auth
            .verify_current_password(&current, "old", "new-b", "client")
            .unwrap();
        auth.commit_password_change(&current, "new-b", fresh)
            .unwrap();
        let result = auth.commit_password_change(&current, "new-a", stale);
        assert!(matches!(
            result,
            Err(ChangePasswordError::CredentialsChanged)
        ));
        assert!(can_sign_in(&auth, "alice", "new-b"));
    }

    #[test]
    fn password_change_needs_the_acting_session_to_still_exist() {
        let (dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        let first = token(&auth, "alice", "old");
        let second = token(&auth, "alice", "old");
        let a = current(&auth, &first);
        let version = auth
            .verify_current_password(&a, "old", "new", "client")
            .unwrap();
        // Signing out ends the session without changing the credentials.
        auth.sign_out(&a.token_hash).unwrap();
        assert_eq!(credential_version(dir.path(), "alice"), version);

        let result = auth.commit_password_change(&a, "new", version);
        assert!(matches!(
            result,
            Err(ChangePasswordError::CredentialsChanged)
        ));
        assert_eq!(credential_version(dir.path(), "alice"), version);
        assert!(auth.authenticate(&second).unwrap().is_some());
        assert!(can_sign_in(&auth, "alice", "old"));
        assert!(!can_sign_in(&auth, "alice", "new"));
    }

    #[test]
    fn password_change_loses_to_an_admin_reset_committed_first() {
        let (_dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        let session = token(&auth, "alice", "old");
        let current = current(&auth, &session);
        let version = auth
            .verify_current_password(&current, "old", "mine", "client")
            .unwrap();
        auth.reset_password("alice", "admin-set").unwrap();
        let result = auth.commit_password_change(&current, "mine", version);
        assert!(matches!(
            result,
            Err(ChangePasswordError::CredentialsChanged)
        ));
        assert!(can_sign_in(&auth, "alice", "admin-set"));
        assert!(!can_sign_in(&auth, "alice", "mine"));
    }

    #[test]
    fn change_password_failures_count_against_the_limit() {
        let (dir, auth) = auth();
        auth.create_member("alice", "old").unwrap();
        let session = token(&auth, "alice", "old");
        let current = current(&auth, &session);

        // An invalid new password costs no attempt.
        for new in [String::new(), "p".repeat(1025)] {
            for _ in 0..6 {
                let result = auth.change_password(&current, "wrong", &new, "client");
                assert!(matches!(result, Err(ChangePasswordError::InvalidPassword)));
            }
        }
        for _ in 0..5 {
            let result = auth.change_password(&current, "wrong", "new", "client");
            assert!(matches!(
                result,
                Err(ChangePasswordError::IncorrectPassword)
            ));
        }
        // The sixth attempt is limited, even with the right password.
        let result = auth.change_password(&current, "old", "new", "client");
        assert!(matches!(result, Err(ChangePasswordError::Limited(seconds)) if seconds > 0));
        // The limited request did not change the password.
        let hash: String = raw(dir.path())
            .query_row("SELECT password_hash FROM accounts", [], |row| row.get(0))
            .unwrap();
        assert!(super::verify_password("old", &hash));
        assert!(!super::verify_password("new", &hash));
    }

    #[test]
    fn records_creation_time_from_the_clock() {
        let (dir, auth) = auth();
        let now = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let auth = auth.with_clock(Clock::new(move || now));
        auth.create_member("alice", "secret").unwrap();
        let created: i64 = raw(dir.path())
            .query_row("SELECT created_at FROM accounts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(created, 1_700_000_000);
    }

    #[test]
    fn roles_have_stable_names() {
        assert_eq!(Role::Root.as_str(), "root");
        assert_eq!(Role::Member.as_str(), "member");
    }

    #[cfg(unix)]
    #[test]
    fn database_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, _auth) = auth();
        let mode = fs::metadata(dir.path().join("accounts.sqlite3"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
