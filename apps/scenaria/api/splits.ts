import { BadRequestException, ConflictException, Controller, Get, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { splitAgain, SplitRefused } from '../../../libs/scenaria/concepts/index.ts';
import { Id, SubmitRepair, SubmitSplit } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject } from '../../../libs/scenaria/projects/index.ts';
import { jobByRequest } from '../../../libs/scenaria/queue/index.ts';
import { finishedSplits, RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { checkFill, RepairRefused, repairSplit } from '../../../libs/scenaria/splits/repair-request.ts';
import { checkMethod, type CheckModels } from '../../../libs/scenaria/splits/models.ts';
import { command, parse } from './jobs.ts';

/** Splits a finished scene's picture again, and lists every finished split. Applying one is an edit of the scene. */
export function splitController(db: ReturnType<typeof openDatabase>, artworkRoot: string | undefined,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string }, checkModels?: CheckModels, splits = !!checkModels, local = false) {
  const store = artworkRoot && artworkStore(db, artworkRoot);
  function project(tx: Snapshot, req: FastifyRequest, id: string) {
    const ownerId = requireAccount(tx, req).id;
    const found = Id.safeParse(id).success && ownedProject(tx, ownerId, id);
    if (!found) throw new NotFoundException();
    return { ...found, ownerId };
  }

  @Controller('projects/:project/splits')
  class SplitsController {
    @Get()
    list(@Req() req: FastifyRequest, @Param('project') id: string) {
      return db.read(tx => {
        const { ownerId, projectId } = project(tx, req, id);
        return finishedSplits(tx, { ownerId, projectId });
      });
    }

    @Post()
    async start(@Req() req: FastifyRequest, @Param('project') id: string) {
      const { projectId } = db.read(tx => project(tx, req, id));
      const input = parse(SubmitSplit, req.body);
      // A repeated request starts nothing. It gets its first answer, even if a model has gone since.
      if (checkModels && !db.read(tx => jobByRequest(tx, projectId, input.requestId))) {
        const found = await checkMethod(input.method, checkModels);
        if (found.status === 'missing') throw new ConflictException({ statusCode: 409, message: found.reason, missing: found.method });
      }
      try {
        return command(() => db.write(tx => splitAgain(tx, project(tx, req, id), input, splits)));
      } catch (error) {
        if (error instanceof SplitRefused) throw new BadRequestException(error.message);
        throw error;
      }
    }

    @Post('repairs')
    async repair(@Req() req: FastifyRequest, @Param('project') id: string) {
      const scope = db.read(tx => project(tx, req, id));
      const input = parse(SubmitRepair, req.body);
      try {
        if ('tighter' in input && input.tighter && !local) {
          throw new RepairRefused('Trying a tighter edge is only available in the local app.');
        }
        if ('fill' in input && input.fill) {
          if (!store || !splits) throw new RepairRefused('This app can’t fill a layer of a split.');
          await checkFill(db, store, scope, input, checkModels);
        }
        return command(() => db.write(tx => {
          if (!splits) throw new RepairRefused('This app can’t repair a split.');
          const { ownerId, projectId } = project(tx, req, id);
          return repairSplit(tx, { ownerId, projectId }, input);
        }));
      } catch (error) {
        if (error instanceof RepairRefused) throw new BadRequestException(error.message);
        if (error instanceof RevisionMissing) throw new NotFoundException();
        if (error instanceof RevisionConflict) throw new ConflictException();
        throw error;
      }
    }
  }
  return SplitsController;
}
