import { Controller, Get, HttpCode, HttpException, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { IdeaRequest } from '../../../libs/scenaria/planning/idea.ts';
import { PlanningError, type ideaPlanner, type PlanningIssue } from '../../../libs/scenaria/planning/service.ts';
import { parse } from './jobs.ts';

const status: Record<PlanningIssue, number> = {
  disabled: 503, missing: 503, signed_out: 503, allowance: 429, timeout: 504, busy: 429,
  no_key: 503, key_refused: 502, no_credit: 502, model_missing: 502,
  bad_reply: 502, failed: 502, cleanup: 503,
};

export function planningController(
  authorize: (req: FastifyRequest) => void,
  planner: ReturnType<typeof ideaPlanner>,
) {
  @Controller('plan-idea')
  class PlanningController {
    @Get()
    status(@Req() req: FastifyRequest) {
      authorize(req);
      return planner.status();
    }

    @Post()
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
  }
  return PlanningController;
}
