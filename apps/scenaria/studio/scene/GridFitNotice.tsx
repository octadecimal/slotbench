import { useEffect, useState } from 'react';
import type { Dimensions, Region } from '../../../../libs/scenaria/contracts/index.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import type { GridCheck, GridFit } from './grid-fit.worker.ts';

type Result = GridFit | { kind: 'worker-error' };

export function GridFitNotice({ gridKey, size: { width, height }, pixels, visible, editable, apply }: {
  gridKey: string; size: Dimensions; pixels: Uint8Array; visible: boolean; editable: boolean;
  apply: (opening: Region) => true | undefined;
}) {
  const [answer, setAnswer] = useState<{ pixels: Uint8Array; result: Result }>();
  const [requested, request] = useState(false);
  useEffect(() => {
    // A scene edit can replace the scene object without changing the grid or mask.
    // Only restart for inputs that affect the check, and stop work on an obsolete grid.
    const failed = () => setAnswer({ pixels, result: { kind: 'worker-error' } });
    let worker: Worker;
    try {
      worker = new Worker(new URL('./grid-fit.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      failed();
      return;
    }
    worker.onmessage = ({ data }: MessageEvent<GridFit>) => setAnswer({ pixels, result: data });
    worker.onerror = failed;
    worker.postMessage({ gridKey, size: { width, height }, pixels } satisfies GridCheck);
    return () => worker.terminate();
  }, [gridKey, width, height, pixels]);

  const result = answer?.pixels === pixels ? answer.result : undefined;
  if (!visible) return null;
  if (result?.kind === 'worker-error') return <div className="scene-grid-fit">
    <p role="status">Couldn’t check whether the grid fits. Reload the page to try again.</p>
  </div>;
  const opening = result?.kind === 'misfit' ? result.opening : result?.kind === 'fits' ? result.centeredOpening : undefined;
  if (result?.kind !== 'misfit' && !opening) return null;
  return <div className="scene-grid-fit">
    {result?.kind === 'misfit' && <p role="status">{requested && !opening ? 'No grid placement was found that fits this reel opening.'
      : 'The symbol grid doesn’t fit the frame’s opening.'}</p>}
    <Button disabled={!editable} onClick={event => {
      if (!opening) { request(true); return; }
      const canvas = event.currentTarget.closest<HTMLElement>('section.workbench-scene');
      if (apply(opening)) canvas?.focus();
    }}>Fit grid</Button>
  </div>;
}
