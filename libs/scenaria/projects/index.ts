import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Id, SceneIdentity } from '../contracts/index.ts';
import type { Migration, Snapshot, Transaction } from '../persistence/src/index.ts';

export const projectMigrations: readonly Migration[] = [{
  id: 600,
  sql: `
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL
    ) STRICT;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX sessions_expiry ON sessions(expires_at);
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES accounts(id),
      request_id TEXT NOT NULL,
      name TEXT NOT NULL,
      UNIQUE(owner_id, request_id)
    ) STRICT;
    CREATE TABLE scenes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL UNIQUE REFERENCES projects(id)
    ) STRICT;
  `,
}];

export const Username = z.string().trim().regex(/^[a-zA-Z0-9_.-]{1,64}$/).toLowerCase();
export const CreateProject = z.strictObject({
  requestId: Id.max(128),
  name: z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u),
});
export const Project = SceneIdentity.extend({ name: z.string() });
export type Project = z.infer<typeof Project>;

export function insertAccount(tx: Transaction, username: string, passwordHash: string) {
  const id = randomUUID();
  tx.run('INSERT INTO accounts(id, username, password_hash) VALUES (?, ?, ?)',
    id, Username.parse(username), passwordHash);
  return id;
}

export function credentials(tx: Snapshot, username: string) {
  const normalized = Username.safeParse(username);
  if (!normalized.success) return undefined;
  const row = tx.get('SELECT id, password_hash FROM accounts WHERE username = ?', normalized.data);
  return row && { id: Id.parse(row.id), hash: String(row.password_hash) };
}

export function sessionAccount(tx: Snapshot, sessionId: string) {
  const row = tx.get(`SELECT a.id, a.username FROM sessions s JOIN accounts a ON s.account_id = a.id
    WHERE s.id = ? AND s.expires_at > ?`, sessionId, Date.now());
  return row && { id: Id.parse(row.id), username: Username.parse(row.username) };
}

export function revoke(tx: Transaction, sessionId: string) {
  tx.run('DELETE FROM sessions WHERE id = ?', sessionId);
}

export function startSession(tx: Transaction, accountId: string, lifetimeSeconds: number) {
  const id = randomUUID();
  const now = Date.now();
  tx.run('DELETE FROM sessions WHERE expires_at <= ?', now);
  tx.run('INSERT INTO sessions(id, account_id, expires_at) VALUES (?, ?, ?)',
    id, accountId, now + lifetimeSeconds * 1000);
  return id;
}

const selectOwned = `SELECT p.id AS projectId, s.id AS sceneId, p.name
  FROM projects p JOIN scenes s ON s.project_id = p.id WHERE p.owner_id = ?`;

export function ownedProject(tx: Snapshot, ownerId: string, projectId: string) {
  const row = tx.get(selectOwned + ' AND p.id = ?', ownerId, projectId);
  return row && Project.parse(row);
}

export function listProjects(tx: Snapshot, ownerId: string) {
  return Project.array().parse(tx.all(selectOwned + ' ORDER BY p.rowid DESC', ownerId));
}

export class RequestConflict extends Error {}

// The caller can enqueue the initial job and append events in this transaction
// only when created is true. A retry gets the original pair of IDs.
export function createProject(tx: Transaction, ownerId: string, raw: z.input<typeof CreateProject>, projectId?: string) {
  const { requestId, name } = CreateProject.parse(raw);
  const prior = tx.get(selectOwned + ' AND p.request_id = ?', ownerId, requestId);
  if (prior) {
    if (prior.name !== name) throw new RequestConflict();
    return { created: false, project: Project.parse(prior) };
  }
  const project = { projectId: projectId ? Id.parse(projectId) : randomUUID(), sceneId: randomUUID(), name };
  tx.run('INSERT INTO projects(id, owner_id, request_id, name) VALUES (?, ?, ?, ?)',
    project.projectId, ownerId, requestId, name);
  tx.run('INSERT INTO scenes(id, project_id) VALUES (?, ?)', project.sceneId, project.projectId);
  return { created: true, project };
}
