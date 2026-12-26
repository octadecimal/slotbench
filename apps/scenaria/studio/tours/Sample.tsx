import { useSyncExternalStore, type ReactNode } from 'react';
import { controlJob, JobStatus } from '../home/Jobs.tsx';
import { LiveScene } from '../live/LiveScene.tsx';
import '../live/live.css';
import type { Sample } from './sample.ts';

const settled = async () => {};

/** The real editor on a sample. Whoever created the sample closes it. */
export function SampleScene({ sample, status }: { sample: Sample; status: ReactNode }) {
  const snapshot = useSyncExternalStore(sample.subscribe, sample.snapshot);
  const { client, project } = sample;
  // Like a project's own page: name the project and follow each job that is still going, and the newest.
  const info = <div className="project-info">
    <strong>{project.name}</strong>
    {snapshot.jobs.filter((job, index) => job.state !== 'completed' || index === snapshot.jobs.length - 1).map(job =>
      <JobStatus key={job.id} job={job} production busy={false}
        // A control that came too late changes nothing. The job already shows how it ended.
        control={(target, action) => { controlJob(client, target, action).catch(() => {}); }} />)}
  </div>;
  return <LiveScene {...{ client, project, snapshot, status, info }} account={sample.account} controller={sample.controller}
    document={sample.document} signal={sample.signal} conceptId={sample.conceptId} offline={false}
    // Access to a sample can't be lost, and every change arrives by subscription.
    expire={settled} refresh={settled} />;
}
