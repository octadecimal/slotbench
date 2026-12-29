import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [, , directory, ...args] = process.argv;
const store = join(directory, '.gemini', 'antigravity-cli', 'conversations');
const owned = '11111111-1111-4111-8111-111111111111';
const unrelated = '22222222-2222-4222-8222-222222222222';

if (args[0] === '--version') {
  console.log(existsSync(join(directory, 'version')) ? (await readFile(join(directory, 'version'), 'utf8')).trim() : '1.6.4');
} else if (args[0] === 'usage') {
  if (existsSync(join(directory, 'slow-probe'))) {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    await writeFile(join(directory, 'probe-child'), String(child.pid));
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  if (existsSync(join(directory, 'interrupted-probe'))) process.kill(process.pid, 'SIGTERM');
  if (existsSync(join(directory, 'large-probe'))) {
    await new Promise(resolve => process.stdout.write('x'.repeat(600_000), resolve));
    process.exit(0);
  }
  if (existsSync(join(directory, 'malformed-probe'))) {
    console.log('not JSON');
    process.exit(0);
  }
  if (existsSync(join(directory, 'signed-out'))) process.exit(1);
  console.log(JSON.stringify({ command: { data: { groups: [
    { buckets: [{ id: 'gemini-weekly', remaining_fraction: existsSync(join(directory, 'exhausted')) ? 0 : 0.5 }] },
  ] } } }));
} else if (args[0] === 'conversations') {
  assert.deepEqual(args, ['conversations', 'clean', '--yes', owned]);
  if (existsSync(join(directory, 'cleanup-fails'))) process.exit(9);
  await rm(join(store, owned + '.db'));
} else {
  assert.equal(Object.keys(process.env).some(name => name.startsWith('SCENARIA_')), false);
  assert.equal(args[args.indexOf('--settings') + 1], '{"useG1Credits":false}');
  assert.equal(args.includes('--sandbox'), true);
  assert.equal(process.cwd().startsWith(directory), false);
  const agent = await readFile('.agents/agents/scenaria-plan.md', 'utf8');
  assert.match(agent, /tools: \[\]/);
  if (existsSync(join(directory, 'exit-before-init'))) process.exit(7);
  await mkdir(store, { recursive: true });
  if (!existsSync(join(store, unrelated + '.db'))) await writeFile(join(store, unrelated + '.db'), 'untouched');
  await writeFile(join(store, owned + '.db'), '');
  console.log(JSON.stringify({ event: 'init', conversation_id: owned }));
  for await (const line of createInterface({ input: process.stdin })) {
    const { message } = JSON.parse(line);
    assert.ok(JSON.parse(message.content).idea.includes('« bleu »'));
    assert.match(await readFile(join(directory, 'notes', owned), 'utf8'), /^[1-9]\d*$/);
    if (existsSync(join(directory, 'hang'))) {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
      await writeFile(join(directory, 'pids'), JSON.stringify([process.pid, child.pid]));
      await new Promise(resolve => setTimeout(resolve, 20_000));
      break;
    }
    console.log(JSON.stringify({
      event: 'result', result: { status: 'SUCCESS', response: await readFile(join(directory, 'reply'), 'utf8') },
    }));
    break;
  }
}
