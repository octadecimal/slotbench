import { useSyncExternalStore, type ReactNode } from 'react';
import { conceptTitle, ConceptReview } from '../concept/ConceptReview.tsx';
import { ExactPainting, Painting } from '../home/Artwork.tsx';
import { ConceptWait } from '../home/ConceptWait.tsx';
import { Frame } from '../home/Frame.tsx';
import { Chat, ChatHistory } from '../home/Jobs.tsx';
import { ProjectInfo } from '../home/ProjectInfo.tsx';
import { PromptForm } from '../home/PromptForm.tsx';
import { BuildProgress } from '../live/BuildProgress.tsx';
import type { Journey } from './journey.ts';
import { SampleJobs, SampleScene } from './Sample.tsx';
import '../workspace.css';
import '../home/home.css';

/** The app's own pages, from the prompt to the first scene, on a journey. Whoever created the journey closes it. */
export function SampleJourney({ journey, status }: { journey: Journey; status: ReactNode }) {
  const { snapshot } = useSyncExternalStore(journey.subscribe, journey.state);
  return <ChatHistory initial={snapshot.chat}><Page journey={journey} status={status} /></ChatHistory>;
}

function Page({ journey, status }: { journey: Journey; status: ReactNode }) {
  const { sample, snapshot, concepts } = useSyncExternalStore(journey.subscribe, journey.state);
  const { client, pictures, project } = journey;
  if (sample) return <SampleScene sample={sample} status={status} />;
  if (!snapshot.jobs.length) return <Frame status={status}><div className="workspace-home">
    <PromptForm busy={false} create={(prompt, requestId) => {
      journey.create(prompt, requestId);
      return Promise.resolve();
    }} />
  </div></Frame>;

  const { current, directions: [draft] } = concepts;
  const chat = <Chat snapshot={snapshot} client={client} expire={pictures.expire} />;
  const projectInfo = (action?: ReactNode) => <ProjectInfo name={project.name} concepts={concepts} action={action}>
    <SampleJobs snapshot={snapshot} client={client} production={!!current} />
  </ProjectInfo>;
  if (current) return <BuildProgress {...{ snapshot, current, status, projectInfo, chat, pictures }} />;
  if (!draft) return <ConceptWait job={snapshot.jobs.at(-1)} status={status} info={projectInfo()} chat={chat} busy={false}
    again={() => journey.explore('')} />;

  const { plan } = draft;
  const title = conceptTitle(0);
  const source = { ...pictures, id: plan.conceptId };
  return <ConceptReview modal={false} newBuild splits={journey.splits} project={projectInfo()} chat={chat} status={status} prompt=""
    directions={[{ title, plan, serverApprovalId: plan.approvalId, image: <Painting source={source} name={title} /> }]}
    exactPreview={shown => <ExactPainting plan={shown} source={source} />}
    onExplore={(_, text) => journey.explore(text)}
    onChange={journey.change} onApprove={journey.approve} />;
}
