import type { ReactNode } from 'react';
import type { JobView } from '../../../../libs/scenaria/contracts/index.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { Frame } from './Frame.tsx';

/** What a project shows until it has a concept. */
export function ConceptWait({ job, status, info, chat, busy, again }: {
  job: JobView | undefined; status: ReactNode; info: ReactNode; chat: ReactNode; busy: boolean; again: () => void;
}) {
  return <Frame status={status}>
    <div className="workspace-home project-wait">
      <h1>Concept generation</h1>
      {info}
      <div className="chat-content">{chat}</div>
      {job && ['failed', 'blocked', 'cancelled'].includes(job.state) && <Button disabled={busy} onClick={again}>Generate again</Button>}
    </div>
  </Frame>;
}
