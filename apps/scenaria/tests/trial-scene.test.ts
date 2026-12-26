import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { migrateApiDatabase, openApiDatabase } from '../api/database.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { openScene } from '../../../libs/scenaria/revisions/index.ts';
import { seedRedesignScene } from '../tools/trial-scene.ts';

test('restart finishes the trial fixture after interruption between artwork commits', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-trial-recovery-'));
  const db = await openApiDatabase(join(directory, 'trial.sqlite'));
  try {
    await migrateApiDatabase(db);
    const ownerId = db.write(tx => {
      tx.run(`CREATE TRIGGER interrupt_trial_seed BEFORE INSERT ON artwork_variants
        WHEN (SELECT count(*) FROM artwork_variants) > 0
        BEGIN SELECT RAISE(ABORT, 'interrupted fixture setup'); END`);
      return insertAccount(tx, 'artist', 'fixture-digest');
    });
    await assert.rejects(seedRedesignScene(db, directory, ownerId), /interrupted fixture setup/);
    assert.equal(db.read(tx => tx.get('SELECT count(*) AS n FROM artwork_variants')?.n), 1);
    db.write(tx => tx.run('DROP TRIGGER interrupt_trial_seed'));
    const scope = await seedRedesignScene(db, directory, ownerId);
    assert.equal(db.read(tx => openScene(tx, scope).scene.state), 'built');
    assert.deepEqual(await seedRedesignScene(db, directory, ownerId), scope);
  } finally {
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
