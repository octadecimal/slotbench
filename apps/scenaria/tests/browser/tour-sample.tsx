import { createRoot } from 'react-dom/client';
import { saffronPictures } from '../../studio/tours/pictures.ts';
import { redesignSample } from '../../studio/tours/redesign.ts';
import { SampleScene } from '../../studio/tours/Sample.tsx';
import { createSample, type Sample } from '../../studio/tours/sample.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';

const pictures = await saffronPictures();
const input = redesignSample(pictures);
// Start with a redesign the artist already asked for, as a later tour can.
if (location.search === '?finished') input.jobs = [...input.jobs, {
  id: 'earlier', requestId: 'earlier', state: 'completed', attempt: 1, pauseRequested: false, progress: 1, warning: null,
  made: {
    request: { elementId: 'urn', change: { kind: 'prompt', prompt: 'Give the urn a weathered bronze finish' },
      original: input.scene.variants.find(({ id }) => id === 'urn-1')! },
    result: { picture: pictures.get('comparison-2-flux-control-result')! },
  },
}];
const root = createRoot(document.body.appendChild(document.createElement('div')));
let sample: Sample | undefined;
let count = 0;
function start() {
  sample?.close();
  sample = createSample(input, { confirm: question => window.confirm(question) });
  root.render(<SampleScene key={++count} sample={sample} status={<Button onClick={start}>Start again</Button>} />);
}
start();
