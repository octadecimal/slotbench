import { BadRequestException, ConflictException, Controller, Get, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { concepts, confirm, editPlan, NoFrameRailSpace, saveDraft, SplitRefused, startConcept } from '../../../libs/scenaria/concepts/index.ts';
import { ConceptDraft, ConfirmPlan, EditPlan, Id, SubmitJob } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase, Snapshot, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject, type Project } from '../../../libs/scenaria/projects/index.ts';
import { SplitMethod } from '../../../libs/scenaria/splits/index.ts';
import { checkMethod, type CheckModels } from '../../../libs/scenaria/splits/models.ts';
import { command, parse } from './jobs.ts';

export function conceptController(
  db: ReturnType<typeof openDatabase>, buildEnabled: boolean,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string; username: string }, checkModels?: CheckModels,
  splits = !!checkModels, canSplit: (username: string) => boolean = () => splits, guidedConcepts = true,
) {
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
      return command(() => db.write(tx => startConcept(tx, requireAccount(tx, req).id, input, guidedConcepts)));
    }

    @Get('projects/:project/concepts')
    list(@Req() req: FastifyRequest, @Param('project') id: string) {
      return db.read(tx => concepts(tx, project(tx, req, id).projectId));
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
  }
  return ConceptsController;
}
