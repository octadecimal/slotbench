export const migrations = [
  { id: 1, sql: "CREATE TABLE projects(id TEXT PRIMARY KEY) STRICT" },
  {
    id: 2,
    sql: `
      CREATE TABLE jobs(
        id TEXT PRIMARY KEY,
        project TEXT REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
        worker TEXT
      ) STRICT;
      INSERT INTO projects VALUES ('p');
      INSERT INTO jobs VALUES ('render', 'p', NULL);
    `,
  },
];
