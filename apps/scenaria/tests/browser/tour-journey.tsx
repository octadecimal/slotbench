import { Activity, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { proposal } from '../../../../libs/scenaria/concepts/proposal.ts';
import { ConceptDraft } from '../../../../libs/scenaria/contracts/index.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { HomeLink } from '../../studio/BrandMark.tsx';
import { ConceptReview } from '../../studio/concept/ConceptReview.tsx';
import { PromptForm } from '../../studio/home/PromptForm.tsx';
import { createHands, focusEvents } from '../../studio/tours/hands.ts';
import { SampleJourney } from '../../studio/tours/Journey.tsx';
import { createJourney } from '../../studio/tours/journey.ts';
import { saffronPictures } from '../../studio/tours/pictures.ts';
import '../../studio/tours/tour.css';

const pictures = await saffronPictures();
const size = { width: 1600, height: 900 };
const { uncertain, ...proposed } = proposal(size, true);
const { plan } = ConceptDraft.parse({ jobId: 'real', references: [], uncertain,
  plan: { projectId: 'real', sceneId: 'real', conceptId: 'real', source: size, approvalId: 'real', planRevision: 1, ...proposed } });
const waits = new URLSearchParams(location.search).get('step');
const open = () => createJourney(pictures, { confirm: question => window.confirm(question), stepMs: () => Number(waits ?? 150) });

/** Stands in for the tour: its bar, its card at the right of the canvas, its highlight and its cursor. */
function Page() {
  const [journey] = useState(open);
  const [exits, exit] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const [hands] = useState(() => createHands({ stage: () => stage.current, cursor: () => null,
    reduced: () => true,
    // It only presses buttons of its own, so the hands never ask about the sample.
    opened: () => ({ page: journey.state().page, sample: journey.state().sample, jobs: [] }) }));
  useEffect(() => {
    for (const kind of focusEvents) addEventListener(kind, hands.watchFocus, true);
    window.scenariaTestOpening = () => journey.state().sample?.controller.scene.grid.opening;
    return () => journey.close();
  }, [journey, hands]);
  const press = (name: string) => hands.keepFocus(() => {
    [...stage.current!.querySelectorAll('button')].find(item => item.textContent === name)!.click();
  });
  return <>
    {/* A person's own Home and concept review, with its confirmation open, as they wait under a tour. */}
    <Activity mode="hidden"><div className="real">
      <PromptForm busy={false} create={() => Promise.reject(new Error('A tour used the real page'))} />
      <ConceptReview confirming newBuild project="Real" prompt="Real" exactPreview={() => null} onExplore={() => {}} onChange={() => {}} onApprove={() => {}}
        directions={[{ title: 'Real', image: null, plan }]} splits={{ load: () => Promise.resolve([]) }} />
    </div></Activity>
    <HomeLink value={false}><div className="tour-stage" ref={stage}>
      <SampleJourney journey={journey} status={<div className="tour-bar">
        <Button onClick={() => exit(exits + 1)}>Exit</Button><output>{exits}</output></div>} />
    </div></HomeLink>
    <div className="ember">
      <div className="tour-ring" hidden /><div className="tour-cursor" hidden />
      <section className="tour-card" aria-label="Tour" style={{ left: innerWidth - 372, top: 300 }}>
        <Button onClick={() => press('Build Scene')}>Ask first</Button>
        <Button onClick={() => press('Cancel')}>Take it back</Button>
      </section>
    </div>
  </>;
}
createRoot(document.body.appendChild(document.createElement('div'))).render(<Page />);
