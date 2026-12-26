import { createRoot } from 'react-dom/client';
import { ProductionReview } from '../../studio/production/ProductionReview.tsx';
import type { Artwork, Request } from '../../studio/production/garden.ts';

// A test-only provider lets the artist change focus or cancel before completion.
let result: PromiseWithResolvers<Artwork>;
let candidate: Artwork;
const log = document.body.appendChild(document.createElement('pre'));
function requestArt(request: Request) {
  const { target, kind, base } = request;
  log.textContent += [kind, target, base.id, request.kind === 'refine' ? request.marks.length
    : request.kind === 'prompt' ? request.prompt : ''].join(' ') + '\n';
  candidate = { ...base, id: 'replacement', name: 'Replacement' };
  result = Promise.withResolvers<Artwork>();
  return result.promise;
}

createRoot(document.body.appendChild(document.createElement('div'))).render(<>
  <button onClick={() => result.reject(new Error('Synthetic failure'))}>Reject request</button>
  <button onClick={() => result.resolve(candidate)}>Finish request</button>
  <ProductionReview onRequest={requestArt}
    onApply={(target, art) => { log.textContent += 'apply ' + target + ' ' + art.id + '\n'; }} />
</>);
