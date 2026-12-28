import { useSyncExternalStore, type ReactNode } from 'react';
import { controlJob, JobStatus } from '../home/Jobs.tsx';
import { LiveScene } from '../live/LiveScene.tsx';
import '../live/live.css';
import type { JobSnapshot } from '../../../../libs/scenaria/contracts/index.ts';
import type { Sample } from './sample.ts';

const settled = async () => {};
const ignore = () => {};

/** Like a project's own page, follows each job that is still going, and the newest. `production` once its build is approved. */
export function SampleJobs({ snapshot: { jobs }, client, production }: {
  snapshot: JobSnapshot; client: Pick<Sample['client'], 'control' | 'job'>; production: boolean;
}) {
  return jobs.filter((job, index) => job.state !== 'completed' || index === jobs.length - 1).map(job =>
    <JobStatus key={job.id} job={job} production={production} busy={false} conceptProgress={production ? undefined : {}}
      // A control that came too late changes nothing. The job already shows how it ended.
      control={(target, action) => { controlJob(client, target, action).catch(() => {}); }} />);
}

/** The real editor on a sample. Whoever created the sample closes it. */
export function SampleScene({ sample, status }: { sample: Sample; status: ReactNode }) {
  const snapshot = useSyncExternalStore(sample.subscribe, sample.snapshot);
  const { client, project } = sample;
  const info = () => <div className="project-info">
    <strong>{project.name}</strong>
    <SampleJobs snapshot={snapshot} client={client} production />
  </div>;
  return <LiveScene {...{ client, project, snapshot, status, info }} account={sample.account} controller={sample.controller}
    document={sample.document} signal={sample.signal} conceptId={sample.conceptId} offline={false}
    // Access to a sample can't be lost, and every change arrives by subscription.
    expire={ignore} refresh={settled} />;
}
