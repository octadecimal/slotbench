import { readdirSync, readFileSync } from 'node:fs';
import { isIP, SocketAddress } from 'node:net';
import { extname, join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';

// Only the dedicated cloudflared tunnel may front this IPv4 loopback socket.
// Keep the direct peer budget for missing, multiple or malformed addresses.
export function hostedSignInKey(req: FastifyRequest) {
  const visitor = req.headers['cf-connecting-ip'];
  if (req.raw.socket.remoteAddress !== '127.0.0.1' || typeof visitor !== 'string'
    || visitor.includes('%')) return req.ip;
  switch (isIP(visitor)) {
    case 4: return 'cf:' + visitor;
    case 6: return 'cf:' + new SocketAddress({ address: visitor, family: 'ipv6' }).address;
    default: return req.ip;
  }
}

// Match Fastify's resolved route templates, never a client-supplied URL.
// Keep new mutations closed until they have been checked for queue writes.
export const privateDevWrites = new Set([
  'POST /session', 'DELETE /session', 'POST /projects',
  'POST /projects/:projectId/scene/commands',
  'POST /projects/:projectId/scene/history',
  'POST /projects/:projectId/scene/restore',
  'POST /projects/:project/candidates/apply',
]);

export const privateDevGenerationWrites = new Set([
  'POST /concepts',
  'POST /projects/:project/concepts/draft',
  'POST /projects/:project/concepts/confirm',
  'POST /projects/:project/concepts/edit',
  'POST /projects/:project/concepts/project',
  'POST /projects/:project/jobs',
  'POST /projects/:project/jobs/:id/control',
  'POST /projects/:project/refinements',
  'POST /projects/:project/splits',
  'POST /projects/:project/splits/repairs',
]);

export function servePrivateDev(server: FastifyInstance, root: string) {
  // Pin the revision and the small Vite bundle together at startup. A change
  // to the current symlink must never change the old process's health reply.
  const sha = readFileSync(join(root, 'REVISION'), 'utf8').trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid private dev REVISION');
  const editor = join(root, 'dist/harness');
  const index = readFileSync(join(editor, 'index.html'), 'utf8');
  const assets = join(editor, 'assets');
  const paths = new Set<string>();
  const assetTypes = new Map([
    ['.js', 'text/javascript'],
    ['.css', 'text/css'],
    ['.woff2', 'font/woff2'],
    ['.svg', 'image/svg+xml'],
    ['.png', 'image/png'],
    ['.webmanifest', 'application/manifest+json'],
  ]);
  for (const file of readdirSync(assets, { withFileTypes: true })) {
    if (!file.isFile() || !/^[\w.-]+$/.test(file.name)) continue;
    const type = assetTypes.get(extname(file.name));
    if (!type) continue;
    const path = '/assets/' + file.name;
    const bytes = readFileSync(join(assets, file.name));
    const hashed = /-[\w-]{8}\.(js|css|woff2)$/.test(file.name);
    if (type === 'text/javascript') paths.add(path);
    server.get(path, {
      onSend(_, reply, payload) {
        return new Promise(resolve => {
          if (hashed && reply.statusCode === 200 && !reply.hasHeader('set-cookie')) {
            reply.header('Cache-Control', 'public, max-age=31536000, immutable');
          }
          resolve(payload);
        });
      },
    }, (_, reply) => reply.type(type).send(bytes));
  }
  const entry = /<script\b[^>]*\bsrc="([^"]+)"/.exec(index)?.[1];
  if (!entry || !paths.has(entry)) throw new Error('Missing private dev editor entry point');
  for (const route of ['/', '/project/:id', '/project/:id/']) {
    server.get(route, (_, reply) => reply.type('text/html; charset=utf-8').send(index));
  }
  server.get('/healthz', () => Promise.resolve({ sha }));
}
