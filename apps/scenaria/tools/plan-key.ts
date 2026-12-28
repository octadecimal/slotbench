import { execFileSync } from 'node:child_process';
import { open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { OpenRouterKey } from '../../../libs/scenaria/planning/openrouter.ts';

export function planningKeyPath(database: string) {
  return join(dirname(database), 'plan-idea.openrouter.key');
}

function privateWindowsFile(path: string) {
  const system = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
  const sid = /"(S-1-[\d-]+)"/.exec(execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8', windowsHide: true,
  }))?.[1];
  if (!sid) throw new Error('Could not identify the current Windows account');
  execFileSync(join(system, 'icacls.exe'), [path, '/inheritance:r', '/grant:r', `*${sid}:F`], {
    windowsHide: true, stdio: 'ignore',
  });
}

async function main() {
  const [, , action, database] = process.argv;
  if (process.argv.length !== 4 || !database || (action !== 'set' && action !== 'remove')) {
    throw new Error('Usage: node tools/plan-key.ts set|remove DATABASE');
  }
  const path = planningKeyPath(database);
  if (action === 'remove') {
    await unlink(path);
    return;
  }
  if (process.stdin.isTTY) throw new Error('Pipe the key through standard input');
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += String(chunk);
    if (input.length > 128) throw new Error('Invalid key');
  }
  const key = OpenRouterKey.safeParse(input.trim());
  if (!key.success) throw new Error('Invalid key');
  const file = await open(path, 'wx', 0o600);
  let written = false;
  try {
    if (process.platform === 'win32') privateWindowsFile(path);
    await file.writeFile(key.data + '\n');
    written = true;
  } finally {
    await file.close();
    if (!written) await unlink(path);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(() => {
    console.error('Could not update the planning key. Use set or remove with a local database path and pipe one key line into set. Remove an existing key before replacing it.');
    process.exitCode = 1;
  });
}
