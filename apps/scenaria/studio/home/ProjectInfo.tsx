import type { ReactNode } from 'react';
import { isSplitPlan } from '../../../../libs/scenaria/splits/saved.ts';
import type { Concepts } from './http.ts';

/** A project's name, how far its plan is, and whatever needs the artist or is still going. */
export function ProjectInfo({ name, concepts: { current, directions }, notice, action, children }: {
  name: string; concepts: Concepts; notice?: ReactNode; action?: ReactNode; children: ReactNode;
}) {
  return <div className="project-info">
    <strong>{name}</strong>
    {notice}
    {current && <p role="status">{current.job ? 'Scene approved' : 'Build unavailable · Approval saved. No job started.'}</p>}
    {action}
    {!current && directions.some(draft => draft.uncertain.length) &&
      <p>{directions.every(({ plan }) => isSplitPlan(plan)) ? 'Check where the reel grid sits before building.'
        : 'Check the proposed opening and subject positions before building.'}</p>}
    {children}
  </div>;
}
