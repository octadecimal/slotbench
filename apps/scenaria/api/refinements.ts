import {
  BadRequestException, ConflictException, Controller, Get, NotFoundException, Param, Post, Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ApplyCandidate, Id, RetryElement, SubmitRefinement } from '../../../libs/scenaria/contracts/index.ts';
import { MissingReference, readJob } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject } from '../../../libs/scenaria/projects/index.ts';
import { getJob, InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { isTrialDesign, ProviderError, selectLayerWorkflow } from '../../../libs/scenaria/provider/workflows.ts';
import { authorizeComparison, comparisonReadiness, requestComparison, type Trial } from '../../../libs/scenaria/refinements/comparisons.ts';
import { colorWorkflow } from '../../../libs/scenaria/refinements/color.ts';
import {
  applyCandidate, bindDesign, brushFits, candidate, frozen, requestRefinement, retryInputs,
  sameUpgradeInputs, upgradedBy, type LocalDesign,
} from '../../../libs/scenaria/refinements/index.ts';
import { RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { LockError } from '../../../libs/scenaria/scene/index.ts';

function respond<T>(work: () => T) {
  try { return work(); } catch (error) {
    if (error instanceof MissingReference || error instanceof RevisionMissing) throw new NotFoundException();
    if (error instanceof InvalidTransition) throw new ConflictException();
    if (error instanceof LockError) throw new ConflictException({ code: 'locked', confirmation: error.confirmation });
    if (error instanceof RevisionConflict) throw new ConflictException({ code: 'conflict', saved: error.saved });
    if (error instanceof z.ZodError) throw new BadRequestException();
    throw error;
  }
}

export function refinementController(db: ReturnType<typeof openDatabase>,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string }, local?: LocalDesign, trial?: Trial,
  defaultMaterialRouting = false) {
  function scope(tx: Snapshot, req: FastifyRequest, projectId: string) {
    const ownerId = requireAccount(tx, req).id;
    if (!Id.safeParse(projectId).success || !ownedProject(tx, ownerId, projectId)) throw new NotFoundException();
    return { ownerId, projectId };
  }

  @Controller('projects/:project')
  class RefinementController {
    @Get('comparisons')
    readiness(@Req() req: FastifyRequest, @Param('project') project: string) {
      return respond(() => db.read(tx => comparisonReadiness(tx, scope(tx, req, project), trial)));
    }

    @Post('comparisons')
    compare(@Req() req: FastifyRequest, @Param('project') project: string) {
      return respond(() => db.write(tx => requestComparison(tx, scope(tx, req, project), req.body, trial)));
    }

    @Post('refinements')
    submit(@Req() req: FastifyRequest, @Param('project') project: string) {
      db.read(tx => scope(tx, req, project));
      const input = respond(() => SubmitRefinement.parse(req.body));
      return respond(() => db.write(tx => requestRefinement(tx, scope(tx, req, project), input, local, defaultMaterialRouting)));
    }

    @Get('refinements/:id')
    details(@Req() req: FastifyRequest, @Param('project') project: string, @Param('id') id: string) {
      return respond(() => db.read(tx => {
        const owner = scope(tx, req, project);
        const spec = frozen(tx, project, id);
        const { workflow, operation, revisionId, elementId } = spec;
        const job = readJob(tx, project, id);
        const saved = getJob(tx, project, id);
        const blockedReason = saved?.blockedReason ?? null;
        const retry = RetryElement.safeParse(saved?.payload);
        const replacement = job.state === 'blocked' ? upgradedBy(tx, project, id) : null;
        let canUpgrade = false;
        if (!job.comparisonId && !replacement && operation.kind !== 'concept') {
          if (!isTrialDesign(workflow.id)) {
            canUpgrade = (spec.color ? colorWorkflow : bindDesign(tx, project, {
              ...spec, workflow: selectLayerWorkflow(operation.kind, workflow, 'latest'),
            }).workflow).version !== workflow.version;
          } else if ((local || (defaultMaterialRouting && spec.routed)) && job.state === 'blocked' && operation.kind === 'regenerate') {
            try {
              const next = retry.success ? retryInputs(tx, owner, { ...retry.data, workflow: 'latest' })
                : { ...spec, workflow: selectLayerWorkflow('regenerate', workflow, 'latest') };
              canUpgrade = !!next && sameUpgradeInputs(spec, bindDesign(tx, project, next));
            } catch (error) {
              if (!(error instanceof MissingReference || error instanceof InvalidTransition || error instanceof ProviderError
                || error instanceof z.ZodError || error instanceof RevisionMissing)) throw error;
            }
          }
        }
        const warnings = {
          unknown_workflow: 'The saved workflow is unavailable.',
          missing_dependency: 'A required workflow dependency is missing.',
          rejected_output: operation.kind === 'regenerate' && operation.drawing
            ? 'The painted picture couldn’t be used, and nothing changed. Try again.'
            : 'The result failed the artwork or opening checks.',
          detached_output: (operation.kind === 'regenerate' && operation.drawing?.ops.some(op => op.tool === 'brush')
            ? 'The added part came out separate from the prop.' : 'The result didn’t come out as one clean object.')
            + ' It can’t be used, and nothing changed.',
          invalid_artwork: blockedReason === 'invalid_artwork' && !brushFits(spec)
            ? 'The brush covers too much area. Try fewer strokes or a smaller radius.'
            : 'The saved artwork is missing or damaged.',
        };
        const upgrade = canUpgrade && (blockedReason === 'unknown_workflow' || blockedReason === 'missing_dependency');
        const warning = blockedReason
          ? warnings[blockedReason] + (upgrade ? ' Choose latest explicitly to upgrade.' : '') : job.warning;
        return { job, warning, blockedReason, canUpgrade, workflow, operation, revisionId, elementId,
          retry: retry.success ? retry.data : null, upgradedBy: replacement };
      }));
    }

    @Get('candidates/:id')
    inspect(@Req() req: FastifyRequest, @Param('project') project: string, @Param('id') id: string) {
      return respond(() => db.read(tx => {
        const item = candidate(tx, scope(tx, req, project), id);
        // Keep harness seeds in the saved evidence, outside the client response.
        if (frozen(tx, project, item.jobId).designRun) delete item.artwork.settings.seed;
        return item;
      }));
    }

    @Post('candidates/apply')
    apply(@Req() req: FastifyRequest, @Param('project') project: string) {
      db.read(tx => scope(tx, req, project));
      const input = respond(() => ApplyCandidate.parse(req.body));
      return respond(() => db.write(tx => {
        const owner = scope(tx, req, project);
        const row = tx.get('SELECT job FROM refinements WHERE project=? AND candidate=?', project, input.candidateId);
        const action = row && getJob(tx, project, String(row.job))?.comparisonId;
        if (action) {
          authorizeComparison(tx, project, action, trial);
          if (trial === 'material' && input.confirmation !== undefined) throw new InvalidTransition();
        }
        return applyCandidate(tx, owner, input);
      }));
    }
  }
  return RefinementController;
}
