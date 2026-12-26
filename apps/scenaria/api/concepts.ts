import { BadRequestException, Controller, Get, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { concepts, confirm, editPlan, NoFrameRailSpace, saveDraft, startConcept } from '../../../libs/scenaria/concepts/index.ts';
import { ConceptDraft, ConfirmPlan, EditPlan, Id, SubmitJob } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase, Snapshot, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject, type Project } from '../../../libs/scenaria/projects/index.ts';
import { command, parse } from './jobs.ts';

export function conceptController(
  db: ReturnType<typeof openDatabase>, buildEnabled: boolean,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string },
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
      return command(() => db.write(tx => startConcept(tx, requireAccount(tx, req).id, input)));
    }

    @Get('projects/:project/concepts')
    list(@Req() req: FastifyRequest, @Param('project') id: string) {
      return db.read(tx => concepts(tx, project(tx, req, id).projectId));
    }

    @Post('projects/:project/concepts/draft')
    save(@Req() req: FastifyRequest, @Param('project') id: string) {
      return write(req, id, (tx, scope) => saveDraft(tx, scope, parse(ConceptDraft, req.body)));
    }

    @Post('projects/:project/concepts/confirm')
    approve(@Req() req: FastifyRequest, @Param('project') id: string) {
      try {
        return write(req, id, (tx, scope) => confirm(tx, scope, parse(ConfirmPlan, req.body), buildEnabled));
      } catch (error) {
        if (error instanceof NoFrameRailSpace) throw new BadRequestException(error.message);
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
