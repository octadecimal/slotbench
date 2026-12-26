#!/usr/bin/env bash
# Synthetic IPv4 listeners, no veth, no route to the host, no persistent namespace.
set -euo pipefail
sudo -n unshare --net -- bash -seu -- "$(command -v node)" <<'ISOLATED'
test "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)"
ip link set lo up
ip addr add 100.90.80.70/32 dev lo
"$1" --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { checkPolicy, hostRules } from './hosted/policy.ts';

const host = '100.90.80.70';
const origin = 'http://' + host + ':8188';
const grant = { grants: [{ src: ['tag:scenaria-vps'], dst: [host], ip: ['tcp:8188'] }] };
const api = 61001, worker = 61002;
const rules = hostRules(origin, worker, 'lo');
const read = tool => execFileSync(tool, ['-S', 'OUTPUT'], { encoding: 'utf8' });
const verify = () => checkPolicy(origin, api, worker, grant, read('iptables'), read('ip6tables'), 'lo');
assert.throws(verify);

const servers = [];
for (const port of [8188, 8189]) {
  const server = createServer(socket => socket.end('ok'));
  server.listen(port, host);
  await once(server, 'listening');
  servers.push(server);
}
async function probe(uid, port) {
  // A separate process drops privileges before opening its socket. Only a
  // connection timeout counts as a policy denial. Errors fail the rehearsal.
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['-e', `
    process.setgroups([]);
    process.setgid(${uid});
    process.setuid(${uid});
    // Keep replies off the simulated Desktop destination on this single interface.
    const socket = require('node:net').connect({ port: ${port}, host: '${host}', localAddress: '127.0.0.1' });
    socket.setTimeout(1500, () => process.exit(2));
    socket.on('data', data => process.exit(data.toString() === 'ok' ? 0 : 1));
    socket.on('end', () => process.exit(1));
  `], { stdio: 'inherit' });
  const [code] = await once(child, 'exit');
  assert.ok(code === 0 || code === 2, 'probe failed');
  return code === 0;
}
for (const uid of [worker, api]) {
  for (const port of [8188, 8189]) assert.equal(await probe(uid, port), true);
}
for (const [tool, entries] of [['iptables', rules.v4], ['ip6tables', rules.v6]]) {
  for (const entry of entries) execFileSync(tool, entry.split(' '));
}
verify();
for (const uid of [worker, api]) {
  assert.equal(await probe(uid, 8188), uid === worker);
  assert.equal(await probe(uid, 8189), false);
}
execFileSync('iptables', ['-I', 'OUTPUT', '-j', 'ACCEPT']);
assert.throws(verify);
for (const server of servers) server.close();
console.log('Worker alone reached the test service. Both identities were denied the other port.');
JS
ISOLATED
bash "$(dirname "$0")/hosted-dev-network.sh"
