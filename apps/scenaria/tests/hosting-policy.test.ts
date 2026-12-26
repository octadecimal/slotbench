import assert from 'node:assert/strict';
import test from 'node:test';
import * as policy from '../hosted/policy.ts';
import { r2 } from '../hosted/r2.ts';

test('reject missing, shadowed or widened egress policy and a changed worker identity', () => {
  const origin = 'http://100.90.80.70:8188';
  const rules = policy.hostRules(origin, 61002);
  const grant = { grants: [{ src: ['tag:scenaria-vps'], dst: ['100.90.80.70'], ip: ['tcp:8188'] }] };
  const oldGrant = { grants: [{ src: ['tag:scenerra-vps'], dst: ['100.90.80.70'], ip: ['tcp:8188'] }] };
  const check = (v4: string[], v6: string[], actual: unknown, worker = 61002, api = 61001) =>
    policy.checkPolicy(origin, api, worker, actual, v4.join('\n'), v6.join('\n'));
  check(rules.v4, rules.v6, grant);
  assert.throws(() => check([], [], grant), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, [], grant), /Scenaria egress policy/);
  assert.throws(() => check(['-A OUTPUT -j ACCEPT', ...rules.v4], rules.v6, grant), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, oldGrant), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, undefined), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, { ...grant, acls: [{}] }), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, grant, 61001), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, grant, 61003), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, grant, 61002, 0), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, grant, 61002, Number.NaN), /Scenaria egress policy/);
  assert.throws(() => check(rules.v4, rules.v6, grant, 0), /Invalid worker UID/);
  assert.throws(() => check(rules.v4, rules.v6, grant, Number.NaN), /Invalid worker UID/);
  assert.throws(() => check(policy.hostRules(origin, 61002, 'lo').v4, rules.v6, grant), /Scenaria egress policy/);
  for (const invalid of ['http://100.128.0.1:8188', 'http://localhost:8188', origin + '/path',
    'http://100.90.80.70:0', 'http://user@100.90.80.70:8188', 'http://100.90.80.70:65536']) {
    assert.throws(() => policy.hostRules(invalid, 61002));
  }
});

test('R2 requires a private bucket configuration and explicit credentials', () => {
  const config = { R2_ACCOUNT: 'a'.repeat(32), R2_BUCKET: 'scenaria-test', R2_ACCESS_KEY: 'test',
    R2_SECRET_KEY: 'test', R2_PRIVATE: 'yes' };
  assert.ok(r2(config));
  assert.throws(() => r2({ ...config, R2_PRIVATE: 'no' }));
  assert.throws(() => r2({ ...config, R2_SECRET_KEY: '' }));
  assert.throws(() => r2({ ...config, R2_ACCOUNT: 'elsewhere.invalid' }));
});
