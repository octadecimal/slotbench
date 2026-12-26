import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { isDeepStrictEqual } from 'node:util';

function endpoint(origin: string) {
  const [, address, port] = /^http:\/\/(100\.\d+\.\d+\.\d+):([1-9]\d{0,4})$/.exec(origin) ?? [];
  const subnet = Number(address?.split('.')[1]);
  if (!address || !isIPv4(address) || subnet < 64 || subnet > 127 || !port || Number(port) > 65535) {
    throw new Error('Expected a numeric tailnet ComfyUI origin with an explicit TCP port');
  }
  return { address, port };
}

export function hostRules(origin: string, worker: number, device: 'tailscale0' | 'lo' = 'tailscale0') {
  const { address, port } = endpoint(origin);
  if (!Number.isSafeInteger(worker) || worker <= 0) throw new Error('Invalid worker UID');
  return {
    v4: [
      `-A OUTPUT -d ${address}/32 -o ${device} -p tcp -m tcp --dport ${port} -m owner --uid-owner ${worker} -j ACCEPT`,
      `-A OUTPUT -d ${address}/32 -j DROP`,
    ],
    // The hosted development configuration uses IPv4 throughout.
    v6: ['-A OUTPUT -d fd7a:115c:a1e0::/48 -j DROP'],
  };
}

export function checkPolicy(origin: string, api: number, worker: number, policy: unknown,
  ipv4: string, ipv6: string, device: 'tailscale0' | 'lo' = 'tailscale0') {
  const { address, port } = endpoint(origin);
  const expected = hostRules(origin, worker, device);
  const grant = { grants: [{ src: ['tag:scenaria-vps'], dst: [address], ip: ['tcp:' + port] }] };
  const leading = (rules: string, required: string[]) => {
    const output = rules.split('\n').filter(line => line.startsWith('-A OUTPUT '));
    return required.every((line, index) => output[index] === line);
  };
  if (!Number.isSafeInteger(api) || api <= 0 || api === worker || !isDeepStrictEqual(policy, grant)
    || !leading(ipv4, expected.v4) || !leading(ipv6, expected.v6)) {
    throw new Error('Missing or conflicting Scenaria egress policy');
  }
}

if (import.meta.main) {
  const uid = (name: string) => Number(execFileSync('/usr/bin/id', ['-u', name], { encoding: 'utf8' }));
  const config = readFileSync('/etc/scenaria/provider.env', 'utf8').trim();
  const origin = /^SCENARIA_COMFY_ORIGIN=([^\s]+)$/.exec(config)?.[1];
  if (!origin) throw new Error('Invalid provider.env');
  const worker = uid('scenaria-worker');
  if (process.argv[2] === 'render') {
    console.log(JSON.stringify(hostRules(origin, worker), null, 2));
  } else {
    const rules = (tool: string) => execFileSync(tool, ['-S', 'OUTPUT'], { encoding: 'utf8' });
    checkPolicy(origin, uid('scenaria-api'), worker,
      JSON.parse(readFileSync('/etc/scenaria/effective-grant.json', 'utf8')),
      rules('/usr/sbin/iptables'), rules('/usr/sbin/ip6tables'));
  }
}
