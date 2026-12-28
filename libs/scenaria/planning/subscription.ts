import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { constants, existsSync } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { devNull, homedir, tmpdir } from 'node:os';
import { Transform } from 'node:stream';
import { promisify } from 'node:util';
import { z } from 'zod';
import { rules } from './idea.ts';
import { PlanningError, type PlanSources } from './service.ts';

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|TEMP|TMP|LANG|XDG_CONFIG_HOME)$/i.test(name)));
const safeOptions = { env: environment, windowsHide: true };
const noteId = z.uuid();
const quota = z.object({
  command: z.object({ data: z.object({ groups: z.array(z.object({
    buckets: z.array(z.object({ id: z.string(), remaining_fraction: z.number().optional() })),
  })) }) }),
});
const event = z.discriminatedUnion('event', [
  z.object({ event: z.literal('init'), conversation_id: noteId }),
  z.object({ event: z.literal('result'), result: z.object({
    status: z.string(), response: z.string().optional(), error: z.string().optional(),
  }) }),
]);

type Phase = 'version' | 'allowance' | 'answer' | 'cleanup';
type End = 'exited' | 'killed' | 'never_started' | 'unknown';

export interface SubscriptionTrace {
  phase: Phase;
  started: string;
  milliseconds: number;
  ended: End;
  exitCode: number | null;
  error: string | null;
  inputSha256?: string;
}

export const agentInstructions = `---
name: scenaria-plan
description: Propose structured artwork fields for a slot game.
excludeDefaultComponents: true
tools: []
---
${rules}
`;

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
    throw error;
  }
}

async function stopTree(pid: number) {
  if (!windows) {
    try {
      process.kill(-pid, 'SIGKILL');
      return true;
    }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
      return false;
    }
  }
  if (!running(pid)) return false;
  try {
    await exec(join(process.env.SystemRoot ?? 'C:/Windows', 'System32/taskkill.exe'),
      ['/pid', String(pid), '/t', '/f'], { ...safeOptions, timeout: 2500 });
    return true;
  } catch {
    if (running(pid)) throw new PlanningError('cleanup');
    return false;
  }
}

export function subscriptionPlanSource(options: {
  command: string;
  commandArgs?: readonly string[];
  enabled: boolean;
  model: string;
  journal: string;
  account?: string;
  commandTimeoutMs?: number;
  report?: (trace: SubscriptionTrace) => void;
}): PlanSources['subscription'] & { recover(): Promise<void> } {
  const { command, commandArgs = [], enabled, model, journal, account = homedir(),
    commandTimeoutMs = 15_000, report } = options;
  const store = join(account, '.gemini/antigravity-cli');
  const installed = () => isAbsolute(command) && (!windows || command.toLowerCase().endsWith('.exe'))
    && existsSync(command);
  function record(phase: Phase, since: number, ended: End, exitCode: number | null, error: string | null, inputSha256?: string) {
    report?.({
      phase, started: new Date(since).toISOString(), milliseconds: Date.now() - since,
      ended, exitCode, error, ...(inputSha256 && { inputSha256 }),
    });
  }

  async function call(phase: Phase, args: string[], cwd: string, signal: AbortSignal) {
    const since = Date.now();
    try {
      const result = await exec(command, [...commandArgs, ...args], {
        ...safeOptions, cwd, signal, timeout: commandTimeoutMs, maxBuffer: 512 * 1024,
      });
      record(phase, since, 'exited', 0, null);
      return result;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : null;
      const killed = signal.aborted || error instanceof Error && 'killed' in error && error.killed === true;
      const missing = code === 'ENOENT' || code === 'EACCES';
      const ended = killed ? 'killed' : missing ? 'never_started' : typeof code === 'number' ? 'exited' : 'unknown';
      record(phase, since, ended, typeof code === 'number' ? code : null,
        killed ? 'Command timed out' : missing ? 'Could not start command' : 'Command failed');
      if (killed) throw new PlanningError('timeout');
      throw new PlanningError(phase === 'allowance' && !missing ? 'signed_out' : missing ? 'missing' : 'failed');
    }
  }

  async function clean(folder: string, id: string) {
    try {
      const database = join(store, 'conversations', id + '.db');
      if (existsSync(database)) {
        await call('cleanup', ['conversations', 'clean', '--yes', id], folder, AbortSignal.timeout(6000));
        if (existsSync(database)) throw new PlanningError('cleanup');
      }
      await rm(join(store, 'brain', id), { recursive: true, force: true });
      await rm(join(journal, id));
    } catch {
      throw new PlanningError('cleanup');
    }
  }

  async function recover(folder: string) {
    await mkdir(journal, { recursive: true, mode: 0o700 });
    for (const entry of await readdir(journal, { withFileTypes: true })) {
      if (!entry.isFile() || !noteId.safeParse(entry.name).success) continue;
      const owner = Number(await readFile(join(journal, entry.name), 'utf8'));
      if (!Number.isSafeInteger(owner) || owner <= 0) throw new PlanningError('cleanup');
      if (running(owner)) throw new PlanningError('busy');
      await clean(folder, entry.name);
    }
  }

  async function prepare(folder: string) {
    for (let parent = folder;; parent = dirname(parent)) {
      if (existsSync(join(parent, '.git'))) throw new PlanningError('failed');
      if (dirname(parent) === parent) break;
    }
    const agents = join(folder, '.agents');
    await mkdir(join(agents, 'agents'), { recursive: true });
    await writeFile(join(agents, 'agents/scenaria-plan.md'), agentInstructions);
    for (const kind of ['plugins', 'skills']) {
      const names = new Set<string>();
      for (const config of ['.gemini/config', '.agents']) {
        const directory = join(account, config, kind);
        if (!existsSync(directory)) continue;
        for (const name of await readdir(directory)) names.add(name);
      }
      await writeFile(join(agents, kind + '.json'), JSON.stringify({ exclude: [...names] }));
    }
  }

  async function checkAllowance(folder: string, signal: AbortSignal) {
    const version = await call('version', ['--version'], folder, signal);
    if (version.stdout.trim() !== '1.6.4') throw new PlanningError('disabled');
    const usage = (await call('allowance', ['usage', '--json'], folder, signal)).stdout;
    const parsed = quota.safeParse(JSON.parse(usage));
    if (!parsed.success) throw new PlanningError('signed_out');
    const prefix = model.startsWith('gemini-') ? 'gemini-' : '3p-';
    const buckets = parsed.data.command.data.groups.flatMap(group => group.buckets).filter(bucket => bucket.id.startsWith(prefix));
    if (!buckets.length) throw new PlanningError('failed');
    if (buckets.some(bucket => (bucket.remaining_fraction ?? 0) < 0.005)) throw new PlanningError('allowance');
  }

  async function askInFolder(data: string, folder: string, signal: AbortSignal) {
    const since = Date.now();
    const args = [
      ...commandArgs, '--no-server', '--disable-slash-commands', '--mode', 'plan', '--sandbox',
      '--agent', 'scenaria-plan', '--model', model, '--settings', '{"useG1Credits":false}',
      '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--log-file', devNull,
    ];
    const input = JSON.stringify({ event: 'user', message: { content: data } }) + '\n';
    const inputSha256 = createHash('sha256').update(JSON.stringify({ args, agentInstructions, input })).digest('hex');
    const child = spawn(command, args, { ...safeOptions, cwd: folder, stdio: ['pipe', 'pipe', 'ignore'], detached: !windows });
    let id: string | undefined;
    let size = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.byteLength;
        if (size > 1024 * 1024) done(new PlanningError('bad_reply'));
        else done(null, chunk);
      },
    });
    const lines = createInterface({ input: bounded, crlfDelay: Infinity });
    child.stdout.pipe(bounded);
    child.on('error', () => bounded.destroy(new PlanningError('failed')));
    child.stdin.on('error', () => bounded.destroy(new PlanningError('failed')));
    const interrupt = () => bounded.destroy(new PlanningError('timeout'));
    signal.addEventListener('abort', interrupt, { once: true });
    const closed = new Promise<void>(resolve => { child.once('close', () => resolve()); });
    let failure: string | null = null;
    try {
      signal.throwIfAborted();
      for await (const line of lines) {
        let json: unknown;
        try { json = JSON.parse(line); } catch { continue; }
        const parsed = event.safeParse(json);
        if (!parsed.success) continue;
        if (parsed.data.event === 'init') {
          if (id) throw new PlanningError('failed');
          const candidate = parsed.data.conversation_id;
          await writeFile(join(journal, candidate), String(process.pid), { flag: 'wx', mode: 0o600, flush: true });
          id = candidate;
          signal.throwIfAborted();
          child.stdin.write(input);
          continue;
        }
        if (parsed.data.result.status !== 'SUCCESS') {
          const message = parsed.data.result.error ?? '';
          if (/quota|allowance|resource.exhausted/i.test(message)) throw new PlanningError('allowance');
          if (/signed.out|not logged in|unauthenticated/i.test(message)) throw new PlanningError('signed_out');
          throw new PlanningError('failed');
        }
        if (id) return parsed.data.result.response ?? '';
      }
      throw new PlanningError('failed');
    } catch (error) {
      failure = error instanceof PlanningError ? error.code : 'Command failed';
      throw error;
    } finally {
      signal.removeEventListener('abort', interrupt);
      lines.close();
      child.stdout.destroy();
      const wasRunning = child.exitCode === null && child.signalCode === null;
      let killed = false;
      try {
        if (child.pid) killed = await stopTree(child.pid);
        child.stdin.destroy();
        await Promise.race([closed, new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 2000);
          timer.unref();
        })]);
      } finally {
        const ended = !child.pid ? 'never_started' : killed && wasRunning ? 'killed'
          : child.exitCode !== null || child.signalCode ? 'exited' : 'unknown';
        record('answer', since, ended, child.exitCode, failure, inputSha256);
      }
      if (id) await clean(folder, id);
    }
  }

  return {
    model, enabled, installed,
    async recover() {
      if (!existsSync(journal)) return;
      const folder = await mkdtemp(join(await realpath(tmpdir()), 'scenaria-plan-'));
      try {
        await prepare(folder);
        await recover(folder);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
    async ask(data, signal) {
      if (!enabled) throw new PlanningError('disabled');
      if (!installed() || !(await lstat(command)).isFile()) {
        record('version', Date.now(), 'never_started', null, 'Could not start command');
        throw new PlanningError('missing');
      }
      await access(command, constants.X_OK);
      const folder = await mkdtemp(join(await realpath(tmpdir()), 'scenaria-plan-'));
      try {
        await prepare(folder);
        await recover(folder);
        await checkAllowance(folder, signal);
        return await askInFolder(data, folder, signal);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}
