import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { lanternImages } from './fixture.ts';
import { SceneController, type Session } from './controller.ts';
import { revisions } from './revisions.ts';
import { SceneEditor } from './SceneEditor.tsx';

const images = lanternImages();
const artwork = () => images;
let account = 'demo';
const updates = new EventTarget();
function request(path: string, body?: object) {
  return fetch('/fixture' + path, {
    signal: AbortSignal.timeout(15000),
    headers: { 'x-scene-demo': '1', 'Content-Type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
}
const session: Session = {
  api: revisions(request), ownerId: account, current: () => account,
  subscribe(listener) {
    const onChange = () => listener();
    updates.addEventListener('change', onChange);
    return () => updates.removeEventListener('change', onChange);
  },
};

function Demo({ controller }: { controller: SceneController }) {
  const [message, setMessage] = useState('');
  return <SceneEditor controller={controller} artwork={artwork} session={session} title="Lantern garden"
    controls={<Button tone="quiet" onClick={() => {
      account = account === 'demo' ? 'guest' : 'demo';
      updates.dispatchEvent(new Event('change'));
    }}>Switch demo account</Button>}
    chat={(_, enabled) => <>
      <p>Simulate an automatic lighting change to test manual undo.</p>
      <Button disabled={!enabled} onClick={() => {
        void (async () => {
          try {
            if (!(await request('/automatic', {})).ok) throw new Error();
            updates.dispatchEvent(new Event('change'));
            setMessage('Right glow updated');
          } catch { setMessage('Could not update lighting. Check the connection and locks.'); }
        })();
      }}>Update right glow</Button>
      <p>{enabled && message}</p>
    </>} />;
}

const root = createRoot(document.getElementById('root')!);
try {
  const controller = new SceneController(await session.api.open(), session, question => window.confirm(question));
  root.render(<StrictMode><Demo controller={controller} /></StrictMode>);
} catch {
  root.render(<p role="alert">Scene unavailable. Open the synthetic scene preview.</p>);
}
