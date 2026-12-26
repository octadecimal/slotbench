import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

export const DEPLOY_ENABLED_VAR = 'SCENARIA_DEV_DEPLOY_ENABLED';

const EXPECTED_PATHS = [
  'github.repository',
  'github.event_name',
  'github.ref',
  'needs.check.result',
  'needs.scenaria.result',
  'needs.scenaria_recovery.result',
  'needs.scenaria.outputs.release',
  `vars.${DEPLOY_ENABLED_VAR}`,
] as const;

type GuardPath = (typeof EXPECTED_PATHS)[number];

export interface GuardClause {
  path: GuardPath;
  literal: string;
}

export interface DeployGuardContext {
  github: { repository: string; event_name: string; ref: string };
  needs: {
    check: { result: string };
    scenaria: { result: string; outputs: { release: string } };
    scenaria_recovery: { result: string };
  };
  vars: Record<string, string | undefined>;
}

export interface DeployGuardOverrides {
  github?: Partial<DeployGuardContext['github']>;
  needs?: {
    check?: Partial<DeployGuardContext['needs']['check']>;
    scenaria?: Partial<DeployGuardContext['needs']['scenaria']>;
    scenaria_recovery?: Partial<DeployGuardContext['needs']['scenaria_recovery']>;
  };
  vars?: Record<string, string | undefined>;
}

const workflowUrl = new URL('../../../.github/workflows/ci.yml', import.meta.url);
// Without it, GitHub skips the job whenever one that `check` waits for was skipped.
const STATUS_CLAUSE = '!cancelled()';
const CLAUSE_PATTERN = /^([A-Za-z_][A-Za-z0-9_.]*)\s*==\s*'([^']*)'$/;

function indentOf(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === ' ') n += 1;
  return n;
}

export function readWorkflow(): string {
  return readFileSync(workflowUrl, 'utf8');
}

function extractDeployCondition(workflowSource: string): string {
  const lines = workflowSource.replaceAll('\r\n', '\n').split('\n');
  const jobsLines = lines.flatMap((line, i) => (/^jobs:\s*(?:#.*)?$/.test(line) ? [i] : []));
  assert.equal(jobsLines.length, 1, 'Expected exactly one top-level jobs section');

  let jobLine = -1;
  let jobIndent = -1;
  for (let i = jobsLines[0]! + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = indentOf(line);
    if (indent === 0) break;
    if (jobIndent === -1) jobIndent = indent;
    if (indent === jobIndent && /^deploy_scenaria:\s*(?:#.*)?$/.test(trimmed)) {
      assert.equal(jobLine, -1, 'Duplicate deploy_scenaria job');
      jobLine = i;
    }
  }
  assert.notEqual(jobLine, -1, 'Missing deploy_scenaria job');

  let fieldIndent = -1;
  let condition: string | undefined;
  for (let i = jobLine + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = indentOf(line);
    if (indent <= jobIndent) break;
    if (fieldIndent === -1) fieldIndent = indent;
    if (indent !== fieldIndent || !trimmed.startsWith('if:')) continue;

    assert.equal(condition, undefined, 'Duplicate if field on deploy_scenaria');
    assert.match(trimmed, /^if:\s*>-\s*$/, `deploy_scenaria.if must use a bare >- block scalar, got: ${trimmed}`);

    const block: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j]!;
      if (!next.trim()) {
        block.push('');
        continue;
      }
      if (indentOf(next) <= fieldIndent) break;
      block.push(next);
    }
    while (block.length > 0 && block.at(-1) === '') block.pop();
    assert.ok(block.length > 0, 'Empty deploy_scenaria.if block');

    const contentIndent = indentOf(block[0]!);
    assert.ok(contentIndent > fieldIndent, 'Invalid deploy_scenaria.if block indentation');
    const folded = block.map(blockLine => {
      assert.ok(blockLine.trim().length > 0, 'Blank line inside deploy_scenaria.if block is not allowed');
      assert.equal(indentOf(blockLine), contentIndent, 'Inconsistent indentation in deploy_scenaria.if block');
      return blockLine.slice(contentIndent).trim();
    });
    condition = folded.join(' ');
    i += block.length;
  }

  assert.ok(condition !== undefined, 'Missing if field on deploy_scenaria');
  assert.ok(!condition.includes('${{') && !condition.includes('}}'), 'deploy_scenaria.if must not use ${{ }}');
  return condition;
}

export function parseDeployGuard(workflowSource: string): GuardClause[] {
  const [status, ...rawClauses] = extractDeployCondition(workflowSource).split('&&');
  assert.equal(status?.trim(), STATUS_CLAUSE, `deploy_scenaria.if must start with ${STATUS_CLAUSE}`);
  assert.equal(
    rawClauses.length,
    EXPECTED_PATHS.length,
    `Expected ${EXPECTED_PATHS.length} &&-joined comparisons, got ${rawClauses.length}`,
  );
  const expected = new Set<string>(EXPECTED_PATHS);
  const seen = new Set<string>();
  return rawClauses.map(raw => {
    const match = CLAUSE_PATTERN.exec(raw.trim());
    assert.ok(match, `Unsupported clause in deploy_scenaria.if: ${raw.trim()}`);
    const path = match[1]!;
    assert.ok(expected.has(path) && !seen.has(path), `Unexpected or duplicate path: ${path}`);
    seen.add(path);
    return { path: path as GuardPath, literal: match[2]! };
  });
}

function resolveGuardPath(context: DeployGuardContext, path: GuardPath): string {
  if (path === 'github.repository') return context.github.repository;
  if (path === 'github.event_name') return context.github.event_name;
  if (path === 'github.ref') return context.github.ref;
  if (path === 'needs.check.result') return context.needs.check.result;
  if (path === 'needs.scenaria.result') return context.needs.scenaria.result;
  if (path === 'needs.scenaria_recovery.result') return context.needs.scenaria_recovery.result;
  if (path === 'needs.scenaria.outputs.release') return context.needs.scenaria.outputs.release;
  return context.vars[DEPLOY_ENABLED_VAR] ?? '';
}

export const allowedDeployContext: DeployGuardContext = {
  github: { repository: 'octadecimal/slotbench', event_name: 'push', ref: 'refs/heads/main' },
  needs: {
    check: { result: 'success' },
    scenaria: { result: 'success', outputs: { release: 'true' } },
    scenaria_recovery: { result: 'success' },
  },
  vars: { [DEPLOY_ENABLED_VAR]: 'true' },
};

export function buildDeployGuardContext(overrides: DeployGuardOverrides = {}): DeployGuardContext {
  return {
    github: { ...allowedDeployContext.github, ...overrides.github },
    needs: {
      check: { ...allowedDeployContext.needs.check, ...overrides.needs?.check },
      scenaria: { ...allowedDeployContext.needs.scenaria, ...overrides.needs?.scenaria },
      scenaria_recovery: { ...allowedDeployContext.needs.scenaria_recovery, ...overrides.needs?.scenaria_recovery },
    },
    vars: overrides.vars ? { ...overrides.vars } : { ...allowedDeployContext.vars },
  };
}

export function evaluateDeployGuard(
  overrides: DeployGuardOverrides = {},
  workflowSource: string = readWorkflow(),
): boolean {
  const clauses = parseDeployGuard(workflowSource);
  const context = buildDeployGuardContext(overrides);
  return clauses.every(
    ({ path, literal }) => resolveGuardPath(context, path).toLowerCase() === literal.toLowerCase(),
  );
}

test('deploy_scenaria workflow guard allows only enabled main pushes on octadecimal/slotbench after green checks', () => {
  const workflow = readWorkflow();
  assert.equal(evaluateDeployGuard({}, workflow), true);

  const denied: Array<[string, DeployGuardOverrides]> = [
    ['old repository', { github: { repository: 'octadecimal/scenaria' } }],
    ['unrelated repository', { github: { repository: 'other/slotbench' } }],
    ['pull request event', { github: { event_name: 'pull_request' } }],
    ['manual dispatch event', { github: { event_name: 'workflow_dispatch' } }],
    ['non-main branch', { github: { ref: 'refs/heads/master' } }],
    ['feature branch', { github: { ref: 'refs/heads/scenaria-rename-3' } }],
    ['tag ref', { github: { ref: 'refs/tags/v1.0.0' } }],
    ['failed check job', { needs: { check: { result: 'failure' } } }],
    ['cancelled check job', { needs: { check: { result: 'cancelled' } } }],
    ['skipped check job', { needs: { check: { result: 'skipped' } } }],
    ['failed scenaria job', { needs: { scenaria: { result: 'failure' } } }],
    ['cancelled scenaria job', { needs: { scenaria: { result: 'cancelled' } } }],
    ['skipped scenaria job', { needs: { scenaria: { result: 'skipped' } } }],
    ['no stored release', { needs: { scenaria: { outputs: { release: 'false' } } } }],
    ['no answer about a release', { needs: { scenaria: { outputs: { release: '' } } } }],
    ['failed recovery job', { needs: { scenaria_recovery: { result: 'failure' } } }],
    ['cancelled recovery job', { needs: { scenaria_recovery: { result: 'cancelled' } } }],
    ['skipped recovery job', { needs: { scenaria_recovery: { result: 'skipped' } } }],
    ['switch unset', { vars: {} }],
    ['only the old switch on', { vars: { SCENERRA_DEV_DEPLOY_ENABLED: 'true' } }],
    ['switch false', { vars: { [DEPLOY_ENABLED_VAR]: 'false' } }],
    ['switch empty', { vars: { [DEPLOY_ENABLED_VAR]: '' } }],
    ['switch non-true string', { vars: { [DEPLOY_ENABLED_VAR]: '1' } }],
  ];
  for (const [label, overrides] of denied) {
    assert.equal(evaluateDeployGuard(overrides, workflow), false, `expected skip for ${label}`);
  }
});

test('deploy_scenaria workflow guard rejects weakened YAML forms, mixed-type comparisons, and extra operators', () => {
  const normalized = readWorkflow().replaceAll('\r\n', '\n');
  const body = [
    '      !cancelled() &&',
    "      github.repository == 'octadecimal/slotbench' &&",
    "      github.event_name == 'push' && github.ref == 'refs/heads/main' &&",
    "      needs.check.result == 'success' && needs.scenaria.result == 'success' &&",
    "      needs.scenaria_recovery.result == 'success' && needs.scenaria.outputs.release == 'true' &&",
    `      vars.${DEPLOY_ENABLED_VAR} == 'true'`,
  ].join('\n');
  const currentIf = `    if: >-\n${body}`;
  assert.ok(normalized.includes(currentIf), 'expected checked-in deploy_scenaria.if block');

  const replaceIf = (replacement: string) => normalized.replace(currentIf, replacement);
  const appendIf = (suffix: string) => replaceIf(`${currentIf}\n      ${suffix}`);
  const mutations: Array<[string, string]> = [
    ['folded scalar > wrapping ${{ ... }}', replaceIf(`    if: >\n      \${{\n${body}\n      }}`)],
    ['literal scalar | wrapping ${{ ... }}', replaceIf(`    if: |\n      \${{\n${body}\n      }}`)],
    ['bare >- containing ${{ ... }}', replaceIf(`    if: >-\n      \${{\n${body}\n      }}`)],
    ['folded scalar > without chomp', replaceIf(`    if: >\n${body}`)],
    ['literal scalar |-', replaceIf(`    if: |-\n${body}`)],
    ['multi-line plain scalar adding ||', replaceIf(`    if: ${body.trimStart()}\n      || github.event_name == 'push'`)],
    ['blank line in >- block followed by ||', replaceIf(`${currentIf}\n\n      || github.event_name == 'push'`)],
    ['mixed-type || vars == null', appendIf(`|| vars.${DEPLOY_ENABLED_VAR} == null`)],
    ['mixed-type || vars == false', appendIf(`|| vars.${DEPLOY_ENABLED_VAR} == false`)],
    ['unquoted boolean literal', replaceIf(currentIf.replaceAll("== 'true'", '== true'))],
    ['added || for unlisted event_name schedule', appendIf("|| github.event_name == 'schedule'")],
    ['parenthesized clause', replaceIf(currentIf.replace("github.repository == 'octadecimal/slotbench'", "(github.repository == 'octadecimal/slotbench')"))],
    ['function call in condition', replaceIf(currentIf.replace("needs.check.result == 'success'", 'always()'))],
    ['always() instead of !cancelled()', replaceIf(currentIf.replace('!cancelled()', 'always()'))],
    ['no status function', replaceIf(currentIf.replace('      !cancelled() &&\n', ''))],
    ['missing required comparison', replaceIf(currentIf.replace(" && needs.scenaria.result == 'success'", ''))],
    ['extra unexpected comparison', appendIf("&& vars.EXTRA_FLAG == 'true'")],
  ];
  for (const [label, mutated] of mutations) {
    assert.throws(() => parseDeployGuard(mutated), `expected rejection for ${label}`);
  }
});

test('deploy_scenaria deploys only the stored artifact of its own run, after it looks for a later live commit', () => {
  const job = readWorkflow().replaceAll('\r\n', '\n').split('\n  deploy_scenaria:\n')[1]!.split(/\n {2}\S/)[0]!;
  assert.match(job, /^ {4}needs: \[check, scenaria, scenaria_recovery\]$/m);
  assert.match(job, /^ {4}environment: scenaria-dev$/m);
  assert.match(job, /^ {4}concurrency:\n {6}group: scenaria-dev\n {6}queue: max$/m);
  assert.match(job, /^ {4}permissions:\n {6}contents: read\n {6}id-token: write\n {4}\S/m);
  const steps = job.split(/^ {6}- /m).slice(1);
  const decided = steps.findIndex(step => step.includes('hosted/release/superseded.sh'));
  assert.ok(decided > 0);
  assert.match(steps[decided - 1]!, /fetch-depth: 0/);
  for (const [index, step] of steps.entries()) {
    assert.equal(/^ {8}if: steps\.current\.outputs\.deploy == 'true'$/m.test(step), index > decided, step);
  }
  assert.match(job, /artifact-ids: \$\{\{ needs\.scenaria\.outputs\.artifact \}\}/);
});
