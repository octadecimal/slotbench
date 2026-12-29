import { BadRequestException, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Id, MoreTriesInput, PickTryInput } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject } from '../../../libs/scenaria/projects/index.ts';
import {
  listSteps, OutdatedStepVersionError, pickStepTry, requestMoreTries, retryFailedSet, RetryFailedSetInput,
  StartSymbolSheetInput, startSymbolSheetStep,
} from '../../../libs/scenaria/tries/steps.ts';
import { command, parse } from './jobs.ts';

function parseLookErrors(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Invalid symbol sheet request';
  if (issue.path[0] === 'look' && typeof issue.path[1] === 'string') {
    const labels: Record<string, string> = {
      style: 'Style',
      line: 'Outlines',
      form: 'Shapes',
      material: 'Material',
      light: 'Light',
    };
    const field = labels[issue.path[1]] ?? issue.path[1];
    return `${field}: ${issue.message}`;
  }
  return issue.message;
}

export function triesController(
  db: ReturnType<typeof openDatabase>,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string },
  wholeGame = false,
) {
  function authorize(tx: Snapshot, req: FastifyRequest, project: string) {
    const owner = requireAccount(tx, req);
    if (!Id.safeParse(project).success || !ownedProject(tx, owner.id, project)) throw new NotFoundException();
    return owner.id;
  }

  @Controller('projects/:project/tries')
  class TriesController {
    @Get()
    list(@Req() req: FastifyRequest, @Param('project') project: string) {
      return command(() => db.read(tx => {
        authorize(tx, req, project);
        return listSteps(tx, project, { wholeGame });
      }));
    }

    @Post('symbol-sheet')
    startSymbolSheet(@Req() req: FastifyRequest, @Param('project') project: string) {
      db.read(tx => authorize(tx, req, project));
      const parsed = StartSymbolSheetInput.safeParse(req.body);
      if (!parsed.success) {
        throw new BadRequestException(parseLookErrors(parsed.error));
      }
      return command(() => db.write(tx => {
        authorize(tx, req, project);
        return startSymbolSheetStep(tx, project, parsed.data, { wholeGame });
      }));
    }

    @Post(':jobId/pick')
    @HttpCode(200)
    pick(@Req() req: FastifyRequest, @Param('project') project: string, @Param('jobId') jobId: string) {
      db.read(tx => authorize(tx, req, project));
      if (!Id.safeParse(jobId).success) throw new NotFoundException();
      const input = parse(PickTryInput, req.body);
      return command(() => db.write(tx => {
        authorize(tx, req, project);
        return pickStepTry(tx, project, jobId, input, { wholeGame });
      }));
    }

    @Post(':jobId/more')
    more(@Req() req: FastifyRequest, @Param('project') project: string, @Param('jobId') jobId: string) {
      db.read(tx => authorize(tx, req, project));
      if (!Id.safeParse(jobId).success) throw new NotFoundException();
      const input = parse(MoreTriesInput, req.body);
      return command(() => {
        try {
          return db.write(tx => {
            authorize(tx, req, project);
            return requestMoreTries(tx, project, jobId, input, { wholeGame });
          });
        } catch (error) {
          if (error instanceof OutdatedStepVersionError) {
            throw new ConflictException(error.message);
          }
          throw error;
        }
      });
    }

    @Post(':jobId/retry-set')
    retrySet(@Req() req: FastifyRequest, @Param('project') project: string, @Param('jobId') jobId: string) {
      db.read(tx => authorize(tx, req, project));
      if (!Id.safeParse(jobId).success) throw new NotFoundException();
      const input = parse(RetryFailedSetInput, req.body);
      return command(() => {
        try {
          return db.write(tx => {
            authorize(tx, req, project);
            return retryFailedSet(tx, project, jobId, input, { wholeGame });
          });
        } catch (error) {
          if (error instanceof OutdatedStepVersionError) {
            throw new ConflictException(error.message);
          }
          throw error;
        }
      });
    }
  }
  return TriesController;
}
