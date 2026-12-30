import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BadRequestException, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException,
  Param, Post, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, UnknownFile } from '../../../libs/scenaria/artwork/index.ts';
import { Id, JobControl, JobPayload, SubmitJob, WholeGameDisabled, type Workflow } from '../../../libs/scenaria/contracts/index.ts';
import { submitConcept } from '../../../libs/scenaria/concepts/index.ts';
import {
  changeJob, chatHistory, MissingReference, readJob, replay, snapshot,
} from '../../../libs/scenaria/jobs/index.ts';
import { readLiveProgress } from '../../../libs/scenaria/jobs/progress.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject, RequestConflict } from '../../../libs/scenaria/projects/index.ts';
import { getJob, InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { authorizeComparison, type Trial } from '../../../libs/scenaria/refinements/comparisons.ts';
import { checkDesignAccess, freezeRetry, rejectComparisonSource, type LocalDesign } from '../../../libs/scenaria/refinements/index.ts';

const number = z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).pipe(z.int().nonnegative());
const page = z.strictObject({
  before: number.pipe(z.int().positive()).optional(),
  limit: number.pipe(z.int().min(1).max(100)).optional(),
});

export function parse<T>(schema: z.ZodType<T>, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) throw new BadRequestException();
  return result.data;
}

export function command<T>(work: () => T) {
  try { return work(); } catch (error) {
    if (error instanceof MissingReference) throw new NotFoundException();
    if (error instanceof WholeGameDisabled) throw new ForbiddenException(error.message);
    if (error instanceof InvalidTransition || error instanceof RequestConflict) throw new ConflictException();
    if (error instanceof z.ZodError) throw new BadRequestException();
    throw error;
  }
}

export function jobController(
  db: ReturnType<typeof openDatabase>, artworkRoot: string | undefined,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string }, local?: LocalDesign, trial?: Trial,
  defaultMaterialRouting = false, wholeGame = false, guidedConcepts = false, localConceptDefault?: Workflow,
  localTighterEdge = false, splitConcepts = false,
) {
  const store = artworkRoot && artworkStore(db, artworkRoot);
  const streams = new Set<() => void>();
  function authorize(tx: Snapshot, req: FastifyRequest, project: string) {
    const owner = requireAccount(tx, req);
    if (!Id.safeParse(project).success || !ownedProject(tx, owner.id, project)) throw new NotFoundException();
    return owner.id;
  }

  @Controller('projects/:project')
  class JobsController {
    beforeApplicationShutdown() {
      for (const shutdown of streams) shutdown();
    }

    @Post('jobs')
    submit(@Req() req: FastifyRequest, @Param('project') project: string) {
      db.read(tx => authorize(tx, req, project));
      const input = parse(SubmitJob, req.body);
      return command(() => db.write(tx => {
        authorize(tx, req, project);
        return submitConcept(tx, project, input, false, guidedConcepts, localConceptDefault);
      }));
    }

    @Get('jobs')
    current(@Req() req: FastifyRequest, @Param('project') project: string) {
      return db.read(tx => {
        authorize(tx, req, project);
        return snapshot(tx, project);
      });
    }

    @Get('jobs/:id')
    job(@Req() req: FastifyRequest, @Param('project') project: string, @Param('id') id: string) {
      return command(() => db.read(tx => {
        authorize(tx, req, project);
        return readJob(tx, project, id);
      }));
    }

    @Post('jobs/:id/control')
    @HttpCode(200)
    control(@Req() req: FastifyRequest, @Param('project') project: string, @Param('id') id: string) {
      db.read(tx => authorize(tx, req, project));
      const action = parse(JobControl, req.body);
      return command(() => db.write(tx => {
        const ownerId = authorize(tx, req, project);
        // An owner may still stop work or dismiss an interruption after opt-out.
        if (action.kind === 'retryElement') {
          rejectComparisonSource(tx, project, id);
          if (action.upgradeOf) rejectComparisonSource(tx, project, action.upgradeOf);
        }
        if (action.kind === 'retry' || action.kind === 'resume') {
          const current = getJob(tx, project, id);
          const payload = current ? JobPayload.safeParse(current.payload).data : undefined;
          if (payload?.kind === 'repairSplit' && !splitConcepts) {
            throw new ForbiddenException('This app can’t repair a split.');
          }
          if (payload?.kind === 'step') {
            if (!wholeGame) throw new WholeGameDisabled('wholeGame is disabled');
          } else if (payload?.kind === 'repairSplit' && payload.tighter) {
            if (!localTighterEdge) throw new ForbiddenException('Trying a tighter edge is only available in the local app.');
          } else {
            const group = current?.comparisonId;
            if (group) authorizeComparison(tx, project, group, trial);
            else checkDesignAccess(tx, project, id, local, defaultMaterialRouting);
          }
        }
        const job = changeJob(tx, project, id, action);
        if (action.kind === 'retryElement') {
          const retry = { ...action };
          Reflect.deleteProperty(retry, 'requestId');
          freezeRetry(tx, { ownerId, projectId: project }, job.id, { ...retry, jobId: id }, local, defaultMaterialRouting);
        }
        return job;
      }));
    }

    @Get('chat')
    chat(@Req() req: FastifyRequest, @Param('project') project: string) {
      return db.read(tx => {
        authorize(tx, req, project);
        const { before, limit } = parse(page, req.query);
        return chatHistory(tx, project, before, limit);
      });
    }

    @Get('files/:id')
    async file(@Req() req: FastifyRequest, @Res() reply: FastifyReply,
      @Param('project') project: string, @Param('id') id: string) {
      const check = (tx: Snapshot) => authorize(tx, req, project);
      if (!store || !Id.safeParse(id).success) {
        db.read(check);
        throw new NotFoundException();
      }
      try {
        const file = await store.read(project, id, check);
        // ComfyUI can embed its graph and private generation settings in the PNG.
        const providerOriginal = db.read(tx => tx.get(`
          SELECT 1 FROM concept_drafts WHERE project = ? AND concept = ?
          UNION ALL SELECT 1 FROM refinements WHERE project = ? AND original = ?
        `, project, id, project, id));
        const bytes = providerOriginal ? await sharp(file.bytes, { ignoreIcc: true }).png().toBuffer() : file.bytes;
        db.read(check);
        return reply.type('image/' + file.format).send(bytes);
      } catch (error) {
        if (error instanceof UnknownFile) throw new NotFoundException();
        throw error;
      }
    }

    @Get('events')
    events(@Req() req: FastifyRequest, @Res() reply: FastifyReply, @Param('project') project: string) {
      db.read(tx => authorize(tx, req, project));
      const { after } = parse(z.strictObject({ after: number.optional() }), req.query);
      let cursor = req.headers['last-event-id'] === undefined ? after ?? 0 : parse(number, req.headers['last-event-id']);
      if (req.method === 'HEAD') return reply.type('text/event-stream').send();
      const controller = new AbortController();
      const { signal } = controller;
      function shutdown() {
        // A paused reader can leave writes pending even after the response
        // emits close. Bound the drain by the lifetime of the socket itself.
        const socket = reply.raw.socket;
        if (socket) {
          const deadline = setTimeout(() => socket.destroy(), 1000);
          socket.once('close', () => clearTimeout(deadline));
        }
        controller.abort();
      }
      streams.add(shutdown);
      reply.raw.once('close', () => {
        controller.abort();
        streams.delete(shutdown);
      });
      async function* tail() {
        yield ': connected\n\n';
        let heartbeat = Date.now();
        let lastProgress: string | undefined;
        while (!signal.aborted) {
          let batch;
          let progress;
          try {
            ({ batch, progress } = db.read(tx => {
              authorize(tx, req, project);
              return { batch: replay(tx, project, cursor), progress: readLiveProgress(tx, project) };
            }));
          } catch (error) {
            if (error instanceof UnauthorizedException || error instanceof NotFoundException) return;
            throw error;
          }
          if (!batch || batch.some((item, i) => item.sequence !== cursor + i + 1)) {
            yield 'event: reset\ndata: {}\n\n';
            return;
          }
          for (const item of batch) {
            if (signal.aborted) return;
            cursor = item.sequence;
            yield 'id: ' + cursor + '\ndata: ' + JSON.stringify(item) + '\n\n';
          }
          // Latest state for this connection only. These frames have no journal cursor.
          const encoded = JSON.stringify(progress);
          if (!signal.aborted && encoded !== lastProgress) {
            if (lastProgress !== undefined || progress.jobs.length) {
              yield 'event: job-progress\ndata: ' + encoded + '\n\n';
            }
            lastProgress = encoded;
          }
          if (Date.now() - heartbeat >= 15000) {
            yield ': heartbeat\n\n';
            heartbeat = Date.now();
          }
          if (batch.length < 64) await delay(250, undefined, { signal }).catch(error => {
            if (!signal.aborted) throw error;
          });
        }
      }
      return reply.type('text/event-stream').header('X-Accel-Buffering', 'no')
        .send(Readable.from(tail(), { objectMode: false }));
    }
  }
  return JobsController;
}
