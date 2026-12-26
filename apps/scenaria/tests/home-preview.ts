// Standalone, synthetic HTTP counterpart for the editor while the concept API is in flight.
// Never mounted by the production editor or the private API.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { preview } from 'vite';
import sharp from 'sharp';
import { ConfirmPlan, JobControl, SubmitJob, type JobSnapshot, type JobView } from '../../../libs/scenaria/contracts/index.ts';
import { retryWarning } from '../../../libs/scenaria/queue/index.ts';
import { approval, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import type { Concepts, Project } from '../studio/home/http.ts';

type Example = {
  owner: string; project: Project; snapshot: JobSnapshot; concepts: Concepts;
  buildEnabled: boolean;
  streams: Set<ServerResponse>;
};

export async function homePreview(port: number, beforeSignOut?: () => Promise<void> | undefined) {
  const sessions = new Map<string, string>();
  const examples = new Map<string, Example>();
  const images = syntheticImages().get(approval.conceptId)!;
  const painting = sharp(images, { raw: { ...approval.source, channels: 4 } });
  const variants = await Promise.all([0, 75, 210].map(hue => painting.clone().modulate({ hue }).png().toBuffer()));

  function publish(example: Example, job: JobView) {
    const { snapshot, streams } = example;
    const message = { projectId: snapshot.projectId, sequence: ++snapshot.cursor,
      event: { type: 'job', jobId: job.id, state: job.state, progress: job.progress } };
    for (const stream of streams) stream.write('data: ' + JSON.stringify(message) + '\n\n');
  }
  function generate(example: Example, body: unknown) {
    const { requestId, payload } = SubmitJob.parse(body);
    const { snapshot, project, concepts } = example;
    const prior = snapshot.jobs.find(job => job.requestId === requestId);
    if (prior) return prior;
    const job: JobView = { id: randomUUID(), requestId, state: 'queued', progress: 0, attempt: 1,
      pauseRequested: false, result: null, warning: null };
    snapshot.jobs.push(job);
    snapshot.chat.entries.push({ sequence: ++snapshot.cursor, jobId: job.id, requestId, attempt: 1,
      message: { kind: 'prompt', prompt: payload.prompt } });
    publish(example, job);
    setTimeout(() => {
      if (job.state !== 'queued') return;
      const conceptId = 'painting-' + concepts.directions.length;
      job.result = { kind: 'concept', conceptId };
      job.state = 'completed';
      job.progress = 1;
      concepts.directions.push({ jobId: job.id, references: [], uncertain: ['reels'],
        plan: { ...structuredClone(approval), projectId: project.projectId, sceneId: project.sceneId,
          conceptId, approvalId: randomUUID() } });
      publish(example, job);
    }, 350);
    return job;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const [root, projectId = '', resource, item, action] = req.url!.split('?')[0]!.slice(1).split('/');
    const cookies = Object.fromEntries((req.headers.cookie ?? '').split('; ').map(pair => pair.split('=')));
    const guest = cookies['preview15-guest'] || randomUUID();
    const auth = cookies['preview15-session'];
    const owner = sessions.get(auth);
    const csrfToken = owner ? auth : guest;
    const send = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    const cookie = (name: string, value: string) =>
      res.setHeader('Set-Cookie', 'preview15-' + name + '=' + value + '; HttpOnly; Path=/; SameSite=Strict');
    const post = req.method === 'POST';
    if (req.method !== 'GET' && (req.headers['x-csrf-token'] !== csrfToken || !cookies['preview15-guest'])) {
      return send({}, 403);
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = post ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    if (root === 'session') {
      if (post) {
        if (body.password !== 'test' || !body.username) return send({}, 401);
        const token = randomUUID();
        sessions.delete(auth);
        sessions.set(token, body.username);
        cookie('session', token);
        return send({ account: { id: body.username, username: body.username }, csrfToken: token });
      }
      if (req.method === 'DELETE') {
        await beforeSignOut?.();
        sessions.delete(auth);
        return send(null, 204);
      }
      if (!cookies['preview15-guest']) cookie('guest', guest);
      return send({ account: owner ? { id: owner, username: owner } : null, csrfToken });
    }
    if (!owner) return send({}, 401);
    const mine = [...examples.values()].filter(example => example.owner === owner);
    if (root === 'concepts' && post) {
      const project = { projectId: randomUUID(), sceneId: randomUUID(), name: body.payload.prompt.slice(0, 60) };
      const example = mine.find(row => row.snapshot.jobs[0]?.requestId === body.requestId) ?? {
        owner, project, snapshot: { projectId: project.projectId, jobs: [], chat: { entries: [], before: null }, cursor: 0 },
        concepts: { directions: [], current: null }, streams: new Set<ServerResponse>(), buildEnabled: false,
      };
      examples.set(example.project.projectId, example);
      return send({ project: example.project, job: generate(example, body) });
    }
    if (!projectId) return send(mine.map(row => row.project).reverse());
    const example = examples.get(projectId);
    if (!example || example.owner !== owner) return send({}, 404);
    const { project, snapshot, concepts, streams } = example;
    if (!resource) return send(project);
    if (resource === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      streams.add(res);
      res.on('close', () => streams.delete(res));
      res.write(': connected\n\n');
      if (Number(new URL(req.url!, 'http://localhost').searchParams.get('after')) !== snapshot.cursor) {
        res.write('event: reset\ndata: {}\n\n');
      }
      return;
    }
    if (resource === 'scene') return send({ scene: { state: 'unbuilt', projectId, sceneId: project.sceneId } });
    if (resource === 'files') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      return res.end(variants[Number(item?.split('-')[1]) % variants.length]);
    }
    if (resource === 'jobs') {
      if (!item) return send(post ? generate(example, body) : { ...snapshot, chat: chatPage(snapshot) });
      const job = snapshot.jobs.find(job => job.id === item)!;
      if (action === 'control') {
        const command = JobControl.parse(body);
        if (command.kind === 'retry') job.attempt++;
        job.state = ['cancel', 'dismiss'].includes(command.kind) ? 'cancelled'
          : command.kind === 'pause' ? 'paused' : 'waiting';
        job.warning = null;
        publish(example, job);
      }
      return send(job);
    }
    if (resource === 'chat') {
      const before = new URL(req.url!, 'http://localhost').searchParams.get('before');
      return send(chatPage(snapshot, Number(before)));
    }
    const current = concepts.current;
    if (current) current.canEdit = !current.job || ['blocked', 'failed', 'cancelled'].includes(current.job.state);
    if (!post) return send(concepts);
    if (item === 'edit') {
      if (!current?.canEdit || current.frozen.approval.approvalId !== body.approvalId) return send({}, 409);
      const saved = concepts.directions.find(row => row.plan.approvalId === body.approvalId)!;
      saved.plan = { ...saved.plan, approvalId: randomUUID(), planRevision: saved.plan.planRevision + 1 };
      concepts.current = null;
      return send(saved);
    }
    const draft = concepts.directions.find(row => row.plan.conceptId === (body.conceptId ?? body.plan?.conceptId));
    if (!draft || (concepts.current && (item !== 'confirm'
      || concepts.current.frozen.approval.conceptId !== draft.plan.conceptId))) return send({}, 409);
    if (item === 'draft') {
      if (body.plan.approvalId !== draft.plan.approvalId) return send({}, 409);
      const plan = { ...body.plan, planRevision: body.plan.planRevision + 1 };
      if (isDeepStrictEqual({ ...body, plan }, draft)) return send(draft);
      if (body.plan.planRevision !== draft.plan.planRevision) return send({}, 409);
      draft.plan = plan;
      return send(draft);
    }
    if (item === 'confirm' && ConfirmPlan.parse(body).planRevision === draft.plan.planRevision) {
      concepts.current ??= { frozen: { kind: 'build', approval: draft.plan, references: [] },
        job: null, canEdit: !example.buildEnabled };
      if (example.buildEnabled && !concepts.current.job) {
        concepts.current.canEdit = false;
        concepts.current.job = { id: randomUUID(), requestId: body.requestId, state: 'queued', progress: 0,
          attempt: 1, pauseRequested: false, result: null, warning: null };
        snapshot.jobs.push(concepts.current.job);
      }
      return send(concepts.current);
    }
    return send({}, 409);
  }

  const server = await preview({
    configFile: false, build: { outDir: 'dist/harness' }, preview: { host: '127.0.0.1', port, strictPort: true },
    plugins: [{ name: 'synthetic-home', configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!/^\/(session|projects|concepts)(\/|$)/.test(req.url ?? '')) return next();
        void handle(req, res).catch(() => res.writeHead(400).end());
      });
    } }],
  });
  return { server, examples, publish, retryWarning };
}

function chatPage(snapshot: JobSnapshot, before = Infinity) {
  const entries = snapshot.chat.entries.filter(entry => entry.sequence < before);
  const page = entries.slice(-50);
  return { entries: page, before: entries.length > page.length ? page[0]!.sequence : null };
}

if (import.meta.main) {
  const { server } = await homePreview(Number(process.argv[2] ?? 4315));
  server.printUrls();
}
