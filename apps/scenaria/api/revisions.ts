import {
  BadRequestException, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { propContact } from '@slotbench/scene';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, hasFile } from '../../../libs/scenaria/artwork/index.ts';
import type { openDatabase, Snapshot } from '../../../libs/scenaria/persistence/src/index.ts';
import { ownedProject } from '../../../libs/scenaria/projects/index.ts';
import {
  compareRevision, editScene, history, openRevision, openScene, restore, RestoreCommand,
  RevisionConflict, RevisionMissing, snapshot, SnapshotCommand, WholeGameDisabled,
} from '../../../libs/scenaria/revisions/index.ts';
import { verifiedReelMask } from '../../../libs/scenaria/revisions/mask.ts';
import {
  EditCommand, editVariantIds, LockError, type CommandContext,
} from '../../../libs/scenaria/scene/index.ts';

// Only the candidate endpoint may supply a computed registration. Manual
// pivot changes must still pass SetPivot's active-variant and lock checks.
const manual = z.strictObject({ command: EditCommand, confirmation: z.string().optional() })
  .refine(({ command }) => command.edit.type !== 'SelectVariant' || command.edit.initialPivot === undefined);

function respond<T>(operation: () => T) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof RevisionMissing) throw new NotFoundException();
    if (error instanceof WholeGameDisabled) throw new ForbiddenException(error.message);
    if (error instanceof RevisionConflict) {
      throw new ConflictException({
        code: 'conflict',
        saved: error.saved,
        ...(error.reason !== undefined && { reason: error.reason }),
      });
    }
    if (error instanceof LockError) throw new ConflictException({ code: 'locked', confirmation: error.confirmation });
    if (error instanceof z.ZodError) throw new BadRequestException();
    throw error;
  }
}

async function verifySolidGrayMask(db: ReturnType<typeof openDatabase>, artworkRoot: string, projectId: string, maskId: string) {
  const exists = db.read(tx => hasFile(tx, projectId, maskId));
  if (!exists) return;
  if (!await verifiedReelMask(artworkStore(db, artworkRoot), projectId, maskId)) {
    throw new BadRequestException('Reel mask must be a solid gray picture');
  }
  return maskId;
}

export function revisionController(db: ReturnType<typeof openDatabase>,
  requireAccount: (tx: Snapshot, req: FastifyRequest) => { id: string }, wholeGame = false, artworkRoot?: string,
  sceneLighting = false) {
  function scope(tx: Snapshot, req: FastifyRequest, projectId: string) {
    return { ownerId: requireAccount(tx, req).id, projectId };
  }

  @Controller('projects/:projectId/scene')
  class RevisionController {
    @Get()
    open(@Req() req: FastifyRequest, @Param('projectId') project: string) {
      return respond(() => db.read(tx => openScene(tx, scope(tx, req, project))));
    }

    @Post('commands')
    async edit(@Req() req: FastifyRequest, @Param('projectId') project: string) {
      // Reject invalid sessions before parsing or taking the writer lock.
      // scope rechecks the session in the protected transaction.
      db.read(tx => requireAccount(tx, req));
      const { command, confirmation } = respond(() => manual.parse(req.body));
      function commandOwner(tx: Snapshot) {
        const owner = scope(tx, req, project);
        if (!ownedProject(tx, owner.ownerId, project)) throw new RevisionMissing();
        return owner;
      }
      let verifiedMaskId: string | undefined;
      let verifiedFrameFeet: CommandContext['verifiedFrameFeet'];
      if (wholeGame && artworkRoot && command.edit.type === 'SetReelWindows' && command.edit.maskId) {
        respond(() => db.read(commandOwner));
        verifiedMaskId = await verifySolidGrayMask(db, artworkRoot, project, command.edit.maskId);
      }
      if (sceneLighting && command.edit.type === 'SetLightShadows' && command.expected === undefined) {
        const base = respond(() => db.read(tx => {
          const owner = commandOwner(tx);
          try {
            return openRevision(tx, owner, command.expectedRevision);
          } catch (error) {
            if (!(error instanceof RevisionMissing)) throw error;
            // The command transaction owns conflict and receipt replay handling.
            return undefined;
          }
        }));
        const frame = base?.hierarchy.elements.find(e => e.kind === 'frame');
        const choice = frame && command.edit.pieces.find(p => p.id === frame.id);
        if (base && frame && choice && choice.amount !== null && (choice.feet !== undefined || !frame.lit)) {
          if (!artworkRoot) throw new BadRequestException('Frame artwork is unavailable');
          const pictures = new Set([frame.variantId, base.layouts.portrait?.pictures?.[frame.id],
            ...(base.looks ?? []).flatMap(l => [l.pictures?.[frame.id], l.portraitPictures?.[frame.id]])]);
          const store = artworkStore(db, artworkRoot);
          const feet: NonNullable<typeof choice.feet> = {};
          for (const id of pictures) {
            if (!id) continue;
            const { bytes } = await store.read(project, id, tx => { commandOwner(tx); });
            const { data, info } = await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
            const alpha = new Uint8Array(info.width * info.height);
            for (let pixel = 0; pixel < alpha.length; pixel++) alpha[pixel] = data[pixel * 4 + 3]!;
            const foot = propContact(info, alpha)?.pivot;
            if (foot) feet[id] = foot;
          }
          verifiedFrameFeet = feet;
        }
      }
      return respond(() => {
        return db.write(tx => {
          const owner = commandOwner(tx);
          // Only Apply may introduce pending artwork into the scene. Later
          // manual switches reference a variant already registered by ID.
          const { edit } = command;
          if (edit.type === 'SelectVariant' && edit.variant && tx.get(
            'SELECT 1 FROM refinements WHERE project=? AND candidate=?', project, edit.variant.id,
          )) throw new RevisionMissing();
          if ((edit.type === 'SetPortraitLayout' || edit.type === 'SetLook' || edit.type === 'SetSymbols'
            || edit.type === 'SetSymbolPicture' || edit.type === 'SetReelWindows') && edit.variants?.length) {
            const used = new Set(editVariantIds(edit));
            const usedAssets = new Set(edit.variants.filter(v => used.has(v.id)).map(v => v.assetId));
            const companions = edit.variants.filter(v => !used.has(v.id));
            if (companions.some(v => !usedAssets.has(v.assetId) || !tx.get(
              `SELECT 1 FROM scene_revisions sr JOIN scenes s ON s.id=sr.scene, json_each(sr.document, '$.variants') j
               WHERE s.project_id=? AND json_extract(j.value, '$.id')=? LIMIT 1`,
              project, v.id,
            ))) {
              throw new BadRequestException('Every supplied variant must be referenced by the edit');
            }
            const ids = JSON.stringify(edit.variants.map(v => v.id));
            if (tx.get(
              `SELECT 1 FROM refinements r WHERE r.project=? AND r.candidate IN (SELECT value FROM json_each(?))
               AND NOT EXISTS (
                 SELECT 1 FROM scene_revisions sr JOIN scenes s ON s.id=sr.scene, json_each(sr.document, '$.variants') j
                 WHERE s.project_id=r.project AND json_extract(j.value, '$.id')=r.candidate
               ) LIMIT 1`,
              project, ids,
            )) throw new RevisionMissing();
          }
          if ((edit.type === 'SetSymbols' || edit.type === 'SetSymbolPicture') && command.expected === undefined) {
            const replayed = tx.get(
              'SELECT 1 FROM scene_receipts r JOIN scenes s ON s.id = r.scene WHERE s.project_id = ? AND r.command = ?',
              project,
              command.commandId,
            );
            if (!replayed) {
              const unsettled = tx.get(
                `SELECT 1 FROM worker_jobs
                 WHERE project = ?
                   AND job ->> '$.payload.kind' = 'step'
                   AND job ->> '$.payload.step' = 'symbol-sheet'
                   AND state NOT IN ('completed', 'cancelled', 'blocked', 'failed')
                 LIMIT 1`,
                project,
              );
              if (unsettled) {
                throw new ConflictException({
                  code: 'unsettled_step',
                  message: 'Finish or stop symbol painting before applying symbols to the scene.',
                });
              }
            }
          }
          return editScene(tx, owner, command, { actor: 'artist', confirmation },
            { wholeGame, sceneLighting, ...(verifiedMaskId !== undefined && { verifiedMaskId }),
              ...(verifiedFrameFeet !== undefined && { verifiedFrameFeet }) });
        });
      });
    }

    @Get('history')
    list(@Req() req: FastifyRequest, @Param('projectId') project: string) {
      return respond(() => db.read(tx => history(tx, scope(tx, req, project))));
    }

    @Post('history')
    name(@Req() req: FastifyRequest, @Param('projectId') project: string) {
      db.read(tx => requireAccount(tx, req));
      const input = respond(() => SnapshotCommand.parse(req.body));
      return respond(() => db.write(tx => snapshot(tx, scope(tx, req, project), input)));
    }

    @Get('history/:revisionId')
    compare(@Req() req: FastifyRequest, @Param('projectId') project: string, @Param('revisionId') id: string) {
      return respond(() => db.read(tx => compareRevision(tx, scope(tx, req, project), id, { wholeGame, sceneLighting })));
    }

    @Post('restore')
    async restore(@Req() req: FastifyRequest, @Param('projectId') project: string) {
      db.read(tx => requireAccount(tx, req));
      const input = respond(() => RestoreCommand.parse(req.body));
      let verifiedMaskId: string | undefined;
      if (wholeGame && artworkRoot) {
        const targetMask = respond(() => db.read(tx => openRevision(tx, scope(tx, req, project), input.revisionId).grid.maskId));
        if (targetMask) {
          verifiedMaskId = await verifySolidGrayMask(db, artworkRoot, project, targetMask);
        }
      }
      return respond(() => db.write(tx => restore(tx, scope(tx, req, project), input,
        { wholeGame, sceneLighting, ...(verifiedMaskId !== undefined && { verifiedMaskId }) })));
    }
  }
  return RevisionController;
}
