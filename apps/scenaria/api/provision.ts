import { hash } from '@node-rs/argon2';
import { insertAccount, Username } from '../../../libs/scenaria/projects/index.ts';
import { migrateApiDatabase, openApiDatabase } from './database.ts';

class UsageError extends Error {}

async function provision() {
  const [, , path, name] = process.argv;
  const username = Username.safeParse(name);
  if (!path || !username.success || process.argv.length !== 4 || process.stdin.isTTY) {
    throw new UsageError('Usage: node api/provision.ts DATABASE USERNAME with one password line piped on stdin');
  }
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    if (input.length > 1026) throw new UsageError('Input too long');
  }
  const password = input.replace(/\r?\n$/, '');
  if (password.length < 15 || password.length > 1024 || /[\r\n]/.test(password)) {
    throw new UsageError('Supply 15 to 1024 characters on one line');
  }
  const passwordHash = await hash(password);
  const db = await openApiDatabase(path);
  try {
    await migrateApiDatabase(db);
    const id = db.write(tx => insertAccount(tx, username.data, passwordHash));
    console.log('Created account', id);
  } finally {
    db.close();
  }
}

provision().catch((error: unknown) => {
  // Never echo input, SQL or credentials to an operator log.
  console.error(error instanceof UsageError ? error.message : 'Could not provision account. Check the database and username.');
  process.exitCode = 1;
});
