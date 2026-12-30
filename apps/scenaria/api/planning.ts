import { BadRequestException, Controller, Get, HttpCode, HttpException, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { artworkStore, findArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { Id } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { IdeaRequest } from '../../../libs/scenaria/planning/idea.ts';
import { PlanningError, type ideaPlanner, type PlanImageInput, type PlanningIssue } from '../../../libs/scenaria/planning/service.ts';
import { SymbolPlanRequest } from '../../../libs/scenaria/planning/symbols.ts';
import { ownedProject } from '../../../libs/scenaria/projects/index.ts';
import { parse } from './jobs.ts';

const status: Record<PlanningIssue, number> = {
  disabled: 503, missing: 503, signed_out: 503, allowance: 429, timeout: 504, busy: 429,
  no_key: 503, key_refused: 502, no_credit: 502, model_missing: 502,
  bad_reply: 502, failed: 502, cleanup: 503,
};

export function planningController(
  authorize: (req: FastifyRequest) => void,
  planner: ReturnType<typeof ideaPlanner>,
  db?: ReturnType<typeof openDatabase>,
  requireAccount?: (tx: Snapshot, req: FastifyRequest) => { id: string },
  artworkRoot?: string,
) {
  @Controller()
  class PlanningController {
    @Get('plan-idea')
    status(@Req() req: FastifyRequest) {
      authorize(req);
      return planner.status();
    }

    @Post('plan-idea')
    @HttpCode(200)
    async plan(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
      authorize(req);
      const input = parse(IdeaRequest, req.body);
      const disconnect = new AbortController();
      const close = () => disconnect.abort();
      reply.raw.once('close', close);
      try {
        return await planner.plan(input, disconnect.signal);
      } catch (error) {
        const code = error instanceof PlanningError ? error.code : 'failed';
        throw new HttpException({ code }, status[code]);
      } finally {
        reply.raw.off('close', close);
      }
    }

    @Post('projects/:project/symbols/plan')
    @HttpCode(200)
    async planSymbols(
      @Req() req: FastifyRequest,
      @Res({ passthrough: true }) reply: FastifyReply,
      @Param('project') project: string,
    ) {
      if (!db || !requireAccount) throw new NotFoundException();
      const check = (tx: Snapshot) => {
        const owner = requireAccount(tx, req);
        if (!Id.safeParse(project).success || !ownedProject(tx, owner.id, project)) throw new NotFoundException();
      };
      db.read(check);
      const input = parse(SymbolPlanRequest, req.body);
      let conceptPromptFromArt: string | undefined;
      if (input.conceptId) {
        db.read(tx => {
          check(tx);
          const art = findArtwork(tx, project, input.conceptId!);
          if (!art || art.workflow.id !== 'flux-concept') {
            throw new BadRequestException('conceptId must refer to a concept artwork in this project.');
          }
          if (art.prompt.trim().length > 0 && art.prompt !== 'concept') {
            conceptPromptFromArt = art.prompt.trim();
          }
        });
      }
      let image: PlanImageInput | undefined;
      if (input.conceptId && artworkRoot && input.mode === 'look') {
        try {
          const stored = await artworkStore(db, artworkRoot).read(project, input.conceptId, check);
          image = { mimeType: `image/${stored.format}`, bytes: stored.bytes };
        } catch (error) {
          if (error instanceof HttpException) throw error;
          throw new HttpException({ code: 'failed' }, status.failed);
        }
      }
      const effectiveInput = conceptPromptFromArt && input.conceptPrompt === 'Slot game scene'
        ? { ...input, conceptPrompt: conceptPromptFromArt.slice(0, 8192) }
        : input;
      const disconnect = new AbortController();
      const close = () => disconnect.abort();
      reply.raw.once('close', close);
      try {
        return await planner.planSymbols(effectiveInput, image, disconnect.signal);
      } catch (error) {
        const code = error instanceof PlanningError ? error.code : 'failed';
        throw new HttpException({ code }, status[code]);
      } finally {
        reply.raw.off('close', close);
      }
    }
  }
  return PlanningController;
}
