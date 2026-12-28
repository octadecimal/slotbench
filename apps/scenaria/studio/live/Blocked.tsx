import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Id, OperationInput, RetryElement, Workflow, type BuiltScene, type JobView, type ShapeDrawing } from '../../../../libs/scenaria/contracts/index.ts';
import { canChangePicture } from '../../../../libs/scenaria/scene/index.ts';
import { Button, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import { denied } from '../home/http.ts';
import { pictureProtectionReason } from '../scene/protection.ts';
import { Rejected } from '../scene/revisions.ts';
import type { DocumentSession } from './session.ts';

const Details = z.object({
  warning: z.string().nullable(), canUpgrade: z.boolean(), elementId: Id, workflow: Workflow,
  operation: OperationInput.shape.operation, blockedReason: z.string().nullable(),
  retry: RetryElement.nullable(), upgradedBy: Id.nullable(),
});

export function endedWithoutResult(job: JobView) {
  return ['failed', 'cancelled', 'blocked'].includes(job.state);
}

export function Blocked({ document, signal, expire, jobId, jobs, scene, ready, send, redraw, painting }: {
  document: Pick<DocumentSession, 'read'>; signal: AbortSignal; expire: () => void; jobId: string; jobs: JobView[];
  scene: BuiltScene; ready: boolean; send: (path: string, body: object) => Promise<string | undefined>;
  // Reopen a drawn shape change: paint it again, or edit it first.
  redraw?: ((elementId: string, prompt: string, drawing: ShapeDrawing, run: boolean) => void) | undefined;
  // Whether a prop's drawing is being painted now. Its older drawings wait until that run ends.
  painting?: ((elementId: string) => boolean) | undefined;
}) {
  const [details, show] = useState<z.infer<typeof Details>>();
  const [failed, fail] = useState(false);
  const [attempt, reload] = useState(0);
  // Watch for an upgrade in another tab and for a replacement ending without a result.
  const released = jobs.some(job => job.id === details?.upgradedBy && endedWithoutResult(job));
  useEffect(() => {
    const scope = new AbortController();
    const active = AbortSignal.any([signal, scope.signal]);
    void document.read('/refinements/' + jobId, Details, active).then(result => {
      fail(false);
      show(result);
    }, error => {
      // A blocked build or concept has no refinement. The read
      // verifies project access before treating its 404 as an absent result.
      if (active.aborted || error instanceof Rejected) return;
      if (denied(error)) expire();
      else fail(true);
    });
    return () => scope.abort();
  }, [jobId, jobs.length, released, document, signal, expire, attempt]);
  const recovery = failed ? <>
    <FieldError id={'blocked-error-' + jobId}>Could not load the saved workflow.</FieldError>
    <Button wrap onClick={() => reload(n => n + 1)}>Retry loading workflow</Button>
  </> : null;
  if (!details) return recovery;
  if (details.upgradedBy && !released) return null;
  const { operation, elementId, workflow, retry } = details;
  const element = scene.hierarchy.elements.find(e => e.id === elementId);
  if (!element || !('variantId' in element)) return null;
  const current = scene.variants.find(v => v.id === element.variantId)!;
  function upgrade() {
    if (retry) {
      const { jobId, ...action } = retry;
      return { path: '/jobs/' + jobId + '/control', body: { ...action, workflow: 'latest' } };
    }
    if (operation.kind === 'concept' || operation.sourceId !== current.sourceId) return;
    const target = { kind: 'refine', revisionId: scene.revisionId, elementId, variantId: current.id };
    if (operation.kind === 'refine' && operation.maskId === current.maskId) {
      return { path: '/refinements', body: { workflow: 'latest', sourceId: current.sourceId, maskId: current.maskId,
        payload: { ...target, change: { kind: 'mask', marks: operation.marks } } } };
    }
    if (operation.kind === 'regenerate' && operation.drawing) {
      // The server checks the drawing against the room this artwork has now.
      return { path: '/refinements', body: { workflow: 'latest',
        payload: { ...target, change: { kind: 'shape', prompt: operation.prompt, drawing: operation.drawing } } } };
    }
    if (operation.kind === 'regenerate') {
      const { x, y, width, height } = current.crop.region;
      if (operation.region.x !== x || operation.region.y !== y ||
        operation.region.width !== width || operation.region.height !== height) return;
      return { path: '/refinements', body: { workflow: 'latest',
        payload: { ...target, change: { kind: 'prompt', prompt: operation.prompt } } } };
    }
  }
  const allowed = canChangePicture(scene, elementId);
  const protection = pictureProtectionReason(scene, elementId);
  const next = allowed && !released && !failed && details.canUpgrade && upgrade();
  // A rejected drawing can be painted again or changed while its artwork is still selected.
  const drawing = allowed && operation.kind === 'regenerate' && operation.sourceId === current.sourceId
    && (details.blockedReason === 'rejected_output' || details.blockedReason === 'detached_output') ? operation.drawing : undefined;
  return <div className="live-issue">
    <strong>{element.name} · {workflow.id} {workflow.version}</strong>
    <p>{details.warning ?? 'Workflow blocked.'}</p>
    {recovery}
    {!allowed && protection && <p>{protection}</p>}
    {allowed && !released && !failed && details.canUpgrade && !next && <p>Select the original artwork to upgrade this request.</p>}
    {next && <Button wrap disabled={!ready} onClick={() => {
      void (async () => {
        if (!window.confirm('Run this request again with the latest workflow for ' + element.name + '?')) return;
        const upgradedBy = await send(next.path, { ...next.body, upgradeOf: jobId });
        if (upgradedBy) show({ ...details, upgradedBy });
      })();
    }}>Use latest workflow</Button>}
    {drawing && redraw && operation.kind === 'regenerate' && <div className="scene-row">
      <Button wrap disabled={!ready || painting?.(elementId)} onClick={() => redraw(elementId, operation.prompt, drawing, true)}>Try again</Button>
      <Button wrap disabled={painting?.(elementId)} onClick={() => redraw(elementId, operation.prompt, drawing, false)}>Edit the drawing</Button>
    </div>}
  </div>;
}
