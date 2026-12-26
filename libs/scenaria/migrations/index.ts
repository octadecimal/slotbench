import { artworkMigrations } from '../artwork/index.ts';
import { conceptMigrations } from '../concepts/index.ts';
import { jobMigrations } from '../jobs/index.ts';
import { projectMigrations } from '../projects/index.ts';
import { queueMigrations } from '../queue/index.ts';
import { revisionMigrations } from '../revisions/schema.ts';

export const appMigrations = [
  ...projectMigrations, ...artworkMigrations, ...queueMigrations, ...revisionMigrations, ...jobMigrations,
  ...conceptMigrations,
  {
    id: 1900,
    sql: `
      CREATE TABLE refinements (
        job TEXT PRIMARY KEY REFERENCES worker_jobs(id),
        project TEXT NOT NULL REFERENCES projects(id),
        request TEXT NOT NULL, spec TEXT NOT NULL, candidate TEXT, original TEXT,
        UNIQUE (project, candidate), UNIQUE (project, original),
        FOREIGN KEY (project, original) REFERENCES artwork_files(project, id),
        FOREIGN KEY (project, candidate) REFERENCES artwork_variants(project, id)
      ) STRICT;
    `,
  },
  {
    id: 1901,
    sql: `
      ALTER TABLE worker_jobs ADD COLUMN refinement_version INTEGER NOT NULL DEFAULT 0
        CHECK (refinement_version IN (0, 1900, 1901));
      UPDATE worker_jobs SET refinement_version=1900 WHERE id IN (SELECT job FROM refinements);
      CREATE TRIGGER mark_refinement AFTER INSERT ON refinements BEGIN
        UPDATE worker_jobs SET refinement_version=1901 WHERE id=NEW.job;
      END;
    `,
  },
  {
    id: 1902,
    sql: `
      DROP TRIGGER mark_refinement;
      CREATE TRIGGER mark_refinement AFTER INSERT ON refinements BEGIN
        UPDATE worker_jobs SET refinement_version=CASE
          WHEN job ->> '$.payload.kind'='retryElement' AND
            (NEW.spec ->> '$.prior.id' IS NULL OR
              (NEW.spec ->> '$.operation.kind'='refine' AND NEW.spec ->> '$.maskInput.id' IS NULL))
          THEN 1900 ELSE 1901 END
        WHERE id=NEW.job;
      END;
    `,
  },
  {
    id: 1903,
    sql: `
      CREATE TABLE comparison_groups (
        project TEXT NOT NULL REFERENCES projects(id),
        action TEXT NOT NULL, receipt TEXT NOT NULL, seed INTEGER NOT NULL CHECK(seed >= 0),
        PRIMARY KEY (project, action)
      ) STRICT;
      CREATE INDEX comparison_members ON worker_jobs(project, job ->> '$.comparisonId')
        WHERE job ->> '$.comparisonId' IS NOT NULL;
    `,
  },
  {
    id: 1904,
    sql: `
      ALTER TABLE worker_jobs ADD COLUMN live_steps TEXT CHECK (live_steps IS NULL OR json_valid(live_steps));
      CREATE TRIGGER clear_live_steps AFTER UPDATE OF job ON worker_jobs
      WHEN OLD.live_steps IS NOT NULL AND
        (NEW.state != 'running' OR (NEW.job ->> '$.claim') IS NOT (OLD.job ->> '$.claim'))
      BEGIN
        UPDATE worker_jobs SET live_steps=NULL WHERE id=NEW.id;
      END;
    `,
  },
] as const;
