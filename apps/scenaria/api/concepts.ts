import { BadRequestException, ConflictException, Controller, Get, NotFoundException, Param, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { artworkStore, DamagedFile, UnknownFile } from '../../../libs/scenaria/artwork/index.ts';
import { concepts, conceptWorkflow, confirm, editPlan, newProjectFromConcept, NoFrameRailSpace, saveDraft, SplitRefused, startConcept } from '../../../libs/scenaria/concepts/index.ts';
import { ConceptDraft, ConceptProject, ConfirmPlan, EditPlan, Id, SubmitJob, type Workflow } from '../../../libs/scenaria/contracts/index.ts';
import { MissingReference } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase, Snapshot, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject, RequestConflict, type Project } from '../../../libs/scenaria/projects/index.ts';
import { InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { SplitMethod } from '../../../libs/scenaria/splits/index.ts';
import { checkMethod, type CheckModels } from '../../../libs/scenaria/splits/models.ts';
import { command, parse } from './jobs.ts';

export function conceptController(
  db: ReturnType<typeof openDatabase>, buildEnabled: boolean,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string; username: string }, checkModels?: CheckModels,
  splits = !!checkModels, canSplit: (username: string) => boolean = () => splits,
  artworkRoot?: string, guidedConcepts = false, localConceptWorkflow?: (requestId: string) => Workflow | undefined,
  localConceptDefault?: Workflow,
) {
  const store = artworkRoot ? artworkStore(db, artworkRoot) : undefined;
  const inflight = new Map<string, {
    sourceProjectId: string;
    conceptId: string;
    promise: Promise<Awaited<ReturnType<typeof newProjectFromConcept>>>;
  }>();
  function project(tx: Snapshot, req: FastifyRequest, id: string) {
    const owner = requireAccount(tx, req);
    const result = Id.safeParse(id).success && ownedProject(tx, owner.id, id);
    if (!result) throw new NotFoundException();
    return result;
  }
  function write<T>(req: FastifyRequest, id: string, work: (tx: Transaction, scope: Project) => T) {
    db.read(tx => project(tx, req, id));
    return command(() => db.write(tx => work(tx, project(tx, req, id))));
  }

  @Controller()
  class ConceptsController {
    @Post('concepts')
    create(@Req() req: FastifyRequest) {
      db.read(tx => requireAccount(tx, req));
      const input = parse(SubmitJob, req.body);
      return command(() => db.write(tx => startConcept(tx, requireAccount(tx, req).id, input, guidedConcepts,
        localConceptWorkflow?.(input.requestId) ?? localConceptDefault)));
    }

    @Get('projects/:project/concepts')
    list(@Req() req: FastifyRequest, @Param('project') id: string) {
      return db.read(tx => {
        const state = concepts(tx, project(tx, req, id).projectId);
        // Only a local app checks models. Its page treats version 5 concepts apart.
        const localV5 = checkModels ? state.directions.filter(({ jobId }) => conceptWorkflow(tx, jobId).version === 'v5')
          .map(({ plan }) => plan.conceptId) : [];
        return localV5.length ? { ...state, localV5 } : state;
      });
    }

    @Post('projects/:project/concepts/draft')
    save(@Req() req: FastifyRequest, @Param('project') id: string) {
      return write(req, id, (tx, scope) => saveDraft(tx, scope, parse(ConceptDraft, req.body)));
    }

    @Get('concepts/methods')
    async methods(@Req() req: FastifyRequest) {
      const account = db.read(tx => requireAccount(tx, req));
      if (!canSplit(account.username)) throw new NotFoundException();
      if (!checkModels) return { methods: SplitMethod.options.map(method => ({ method, status: 'unknown' as const })), checked: false };
      return { methods: await Promise.all(SplitMethod.options.map(method => checkMethod(method, checkModels))) };
    }

    @Post('projects/:project/concepts/confirm')
    async approve(@Req() req: FastifyRequest, @Param('project') id: string) {
      const { current } = db.read(tx => concepts(tx, project(tx, req, id).projectId));
      const input = parse(ConfirmPlan, req.body);
      // A repeated confirmation starts nothing. It gets its first answer, even if a model has gone since.
      const repeated = current && (current.job || !buildEnabled);
      if (input.method && checkModels && !repeated) {
        const found = await checkMethod(input.method, checkModels);
        if (found.status === 'missing') throw new ConflictException({ statusCode: 409, message: found.reason, missing: found.method });
      }
      try {
        return write(req, id, (tx, scope) => confirm(tx, scope, input, buildEnabled, splits));
      } catch (error) {
        if (error instanceof NoFrameRailSpace || error instanceof SplitRefused) throw new BadRequestException(error.message);
        throw error;
      }
    }

    @Post('projects/:project/concepts/edit')
    edit(@Req() req: FastifyRequest, @Param('project') id: string) {
      return write(req, id, (tx, scope) => editPlan(tx, scope, parse(EditPlan, req.body).approvalId));
    }

    @Post('projects/:project/concepts/project')
    async newProject(@Req() req: FastifyRequest, @Param('project') id: string) {
      const account = db.read(tx => project(tx, req, id) && requireAccount(tx, req));
      if (!canSplit(account.username) || !store) {
        throw new BadRequestException('This app can’t split a concept into layers.');
      }
      const input = parse(ConceptProject, req.body);
      const key = `${account.id}:${input.requestId}`;
      const run = async (work: Promise<Awaited<ReturnType<typeof newProjectFromConcept>>>) => {
        try {
          return await work;
        } catch (error) {
          if (error instanceof MissingReference) throw new NotFoundException();
          if (error instanceof InvalidTransition || error instanceof RequestConflict) throw new ConflictException();
          if (error instanceof DamagedFile || error instanceof UnknownFile) {
            throw new BadRequestException('A saved picture is missing or damaged.');
          }
          if (error instanceof SplitRefused) throw new BadRequestException(error.message);
          throw error;
        }
      };
      let existing = inflight.get(key);
      while (existing) {
        if (existing.sourceProjectId === id && existing.conceptId === input.conceptId) {
          return run(existing.promise);
        }
        try { await existing.promise; } catch { /* Previous attempt failed; re-check before starting. */ }
        existing = inflight.get(key);
      }
      const task = newProjectFromConcept(db, store, account.id, id, input, tx => {
        const current = requireAccount(tx, req);
        if (current.id !== account.id) throw new UnauthorizedException();
        if (!canSplit(current.username)) throw new SplitRefused('This app can’t split a concept into layers.');
      });
      inflight.set(key, { sourceProjectId: id, conceptId: input.conceptId, promise: task });
      try {
        return await run(task);
      } finally {
        if (inflight.get(key)?.promise === task) inflight.delete(key);
      }
    }
  }
  return ConceptsController;
}
