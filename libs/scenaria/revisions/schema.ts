import type { Migration } from '../persistence/src/index.ts';

export const revisionMigrations: readonly Migration[] = [{
  id: 1100,
  sql: `
    CREATE TABLE scene_revisions (
      seq INTEGER PRIMARY KEY,
      scene TEXT NOT NULL REFERENCES scenes(id),
      id TEXT NOT NULL UNIQUE,
      document TEXT NOT NULL CHECK(json_valid(document)),
      UNIQUE(scene, id)
    ) STRICT;
    CREATE INDEX scene_head ON scene_revisions(scene, seq);
    CREATE TABLE scene_receipts (
      seq INTEGER PRIMARY KEY,
      scene TEXT NOT NULL,
      command TEXT NOT NULL,
      revision TEXT NOT NULL,
      account TEXT NOT NULL REFERENCES accounts(id),
      request TEXT NOT NULL CHECK(json_valid(request)),
      point TEXT NOT NULL CHECK(json_valid(point)),
      inverse TEXT CHECK(json_valid(inverse)),
      FOREIGN KEY(scene, revision) REFERENCES scene_revisions(scene, id),
      UNIQUE(scene, command)
    ) STRICT;
    CREATE INDEX scene_history ON scene_receipts(scene, seq);
  `,
}];
