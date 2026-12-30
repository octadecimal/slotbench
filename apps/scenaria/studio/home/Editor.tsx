import { Activity, createContext, lazy, Suspense, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Frame } from './Frame.tsx';
import { PromptForm } from './PromptForm.tsx';
import { Id } from '../../../../libs/scenaria/contracts/index.ts';
import { Button, EmptyState, FieldError, Skeleton } from '../../../../libs/scenaria/ui/index.tsx';
import { conceptRequest, Created, denied, Project, read, readSession, request, Session } from './http.ts';
import { SignIn, type SignInPhase } from './SignIn.tsx';
import type { Listing } from '../tours/list.ts';
import { Tours, type Loaded, type OpenScene as Opened } from '../tours/Menu.tsx';
import '../workspace.css';
import './home.css';

const ProjectReview = lazy(async () => {
  // The hosted editor requires CSP-safe shaders even for accounts that can generate.
  await import('pixi.js/unsafe-eval');
  return import('./Review.tsx');
});
export const OpenScene = createContext<RefObject<Opened | null> | null>(null);
export const UnsavedConcept = createContext<((dirty: boolean) => void) | null>(null);
const route = Id.safeParse(/^\/project\/([^/]+)\/?$/.exec(location.pathname)?.[1]);
const loading = <p className="panel-copy" role="status">Connecting to Scenaria…</p>;

function Home({ status, session, signal, expire }: {
  status: (creating: boolean) => ReactNode; session: Session; signal: AbortSignal; expire: () => void;
}) {
  const [projects, setProjects] = useState<Project[]>();
  // The list loads again after a tour, so its message stays apart from the one about creating a project.
  const [listError, setListError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void (async () => {
      try {
        const list = await read('/projects', Project.array(), signal);
        // The shared cookie jar may have changed while the list was in flight.
        const current = await read('/session', Session, signal);
        if (current.account?.id !== session.account?.id || current.csrfToken !== session.csrfToken) return expire();
        setProjects(list);
        setListError('');
      } catch (error) {
        if (denied(error)) expire();
        else setListError('Could not load recent projects. Reload to try again.');
      }
    })();
  }, [session, signal, expire]);

  async function create(prompt: string, requestId: string) {
    setBusy(true);
    try {
      const result = await read('/concepts', Created, signal, session.csrfToken, conceptRequest(prompt, requestId));
      location.assign('/project/' + result.project.projectId);
    } catch (error) {
      if (denied(error)) return expire();
      setBusy(false);
      throw error;
    }
  }

  return <Frame status={status(busy)}><div className="workspace-home">
    {session.generationDisabled ? <section>
      <h1>Open a saved project</h1>
      <p className="home-description">You can edit and save existing scenes.</p>
    </section> : <PromptForm busy={busy} create={create} />}
    <section>
      <h2>Recent projects</h2>
      {listError && <FieldError id="list-error">{listError}</FieldError>}
      {!projects ? !listError && <Skeleton rows={3} showIcon={false} label="Connecting to Scenaria…" />
        : projects.length === 0 ? <EmptyState align="start" title={session.generationDisabled
          ? 'No saved projects for this account.' : 'Your first project will appear here.'} /> :
        projects.map(project => <Button key={project.projectId} className="project-row" wrap
          onClick={() => location.assign('/project/' + project.projectId)}>
          <span className="project-details"><strong>{project.name}</strong><span>Landscape · 1 scene</span></span>
          <span aria-hidden="true">→</span>
        </Button>)}
    </section>
  </div></Frame>;
}

export function Editor() {
  const scene = useRef<Opened | null>(null);
  const [conceptDirty, setConceptDirty] = useState(false);
  useEffect(() => {
    if (!conceptDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [conceptDirty]);
  // A tour plays over Home or the open project. Its count makes every start a new one.
  const [tour, setTour] = useState<{ listing: Listing; loaded: Loaded; count: number }>();
  const [session, setSession] = useState<Session>();
  const [signInPhase, setSignInPhase] = useState<SignInPhase>();
  const [privacy, setPrivacy] = useState<{ resume?: () => void }>();
  const [error, setError] = useState('');
  const [scope] = useState(() => new AbortController());
  const { signal } = scope;
  const [channel] = useState(() => new BroadcastChannel('scenaria-session'));
  const [expire] = useState(() => () => {
    if (signal.aborted) return;
    scope.abort();
    setSession(undefined);
    location.replace('/');
  });

  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (event.persisted) location.reload();
    }
    function leave() {
      scope.abort();
      channel.close();
      document.body.hidden = true;
    }
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', restore);
    readSession(signal).then(setSession, () => setError('Could not connect to Scenaria. Check your connection and reconnect.'));
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', restore);
      channel.close();
      scope.abort();
    };
  }, [channel, scope, signal]);

  useEffect(() => {
    if (!session) return;
    let verification: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let signOut: 'pending' | 'rechecking' | undefined;
    function verify(privateHidden: boolean, resume = false) {
      if (signal.aborted) return;
      verification?.abort();
      clearTimeout(retry);
      retry = undefined;
      verification = new AbortController();
      const active = AbortSignal.any([signal, verification.signal]);
      void readSession(active).then(current => {
        if (active.aborted) return;
        // A rotated guest token should not reload the form and erase feedback.
        if (!session?.account && !current.account) {
          verification = undefined;
          if (current.csrfToken !== session?.csrfToken) setSession(current);
          return;
        }
        if (current.csrfToken !== session?.csrfToken || current.account?.id !== session.account?.id) return expire();
        verification = undefined;
        // A valid read can overtake a delayed DELETE. Never reveal private
        // content on a timer. Recheck before allowing an explicit return.
        if (signOut && !resume) {
          if (signOut === 'pending') {
            signOut = 'rechecking';
            retry = setTimeout(() => verify(true), 1000);
          } else {
            setPrivacy({ resume: () => {
              setPrivacy({});
              verify(true, true);
            } });
          }
          return;
        }
        signOut = undefined;
        setPrivacy(undefined);
      }, error => {
        if (active.aborted) return;
        if (denied(error)) return expire();
        if (privateHidden) retry = setTimeout(() => verify(true), 1000);
        else verification = undefined;
      });
    }
    function check() {
      // The form owns confirmation, including a read-only retry. A guest
      // probe could mistake the new cookie for a switch and lose the URL.
      if (signInPhase && !session?.account) return;
      if (!document.hidden && !verification && !retry) verify(false);
    }
    // A delayed broadcast can belong to a previous login. Keep drafts hidden
    // until we verify this exact session, including in a background tab.
    channel.onmessage = event => {
      if (session.account) flushSync(() => {
        setPrivacy({});
        // Whatever the other tab did, come back to the page itself.
        setTour(undefined);
      });
      if (session.account && event.data === 'signing-out') {
        // The sender may close before the server revokes the session.
        signOut = 'pending';
        verification?.abort();
        verification = undefined;
        clearTimeout(retry);
        retry = setTimeout(() => verify(true), 5000);
        return;
      }
      verify(!!session.account);
    };
    const timer = setInterval(check, 30000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      verification?.abort();
      clearTimeout(retry);
      channel.onmessage = null;
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [channel, session, signal, expire, signInPhase]);

  if (error) return <Frame><div className="workspace-home"><p role="alert">{error}</p>
    <Button onClick={() => location.reload()}>Reconnect</Button></div></Frame>;
  if (!session) return <Frame>{loading}</Frame>;
  if (!session.account) return <SignIn session={session} signal={signal}
    phase={signInPhase} setPhase={setSignInPhase} updateSession={next => {
      if (next.account) channel.postMessage('changed');
      setSession(next);
    }} />;

  const { username } = session.account;
  async function signOut() {
    if (!session || signal.aborted) return;
    if ((scene.current?.dirty || conceptDirty) && !window.confirm(
      scene.current?.dirty
        ? 'Sign out and discard unsaved scene changes?'
        : 'Sign out and discard unsaved concept edits?'
    )) return;
    setConceptDirty(false);
    channel.postMessage('signing-out');
    scope.abort();
    setSession(undefined);
    try {
      await request('/session', AbortSignal.timeout(5000), session.csrfToken);
      channel.postMessage('changed');
      location.replace('/');
    } catch {
      setError('Could not verify sign-out. Reconnect and check your account.');
    }
  }
  const tours = (creating = false, opened?: () => void) => <Tours {...{ session, scene, opened }} disabled={creating}
    start={(listing, loaded) => setTour(previous => ({ listing, loaded, count: (previous?.count ?? 0) + 1 }))} />;
  function exitTour() {
    flushSync(() => setTour(undefined));
    document.querySelector<HTMLElement>('.tour-button')?.focus();
  }
  const account = {
    bar: <>
      {session.generationDisabled && <span>Generation is disabled</span>}
      <span>{username}</span>
      <Button tone="quiet" onClick={() => { void signOut(); }}>Sign out</Button>
    </>,
    menu: <>
      {session.generationDisabled && <span className="account-name">Generation is disabled</span>}
      <span className="account-name">{username}</span>
      <Button tone="quiet" onClick={() => { void signOut(); }}>Sign out</Button>
    </>,
  };
  const status = (creating = false) => <span className="user-menu">
    {tours(creating)}
    {account.bar}</span>;
  return <>
    {privacy && <Frame>{privacy.resume ? <div className="workspace-home">
      <p role="status">Sign-out is unconfirmed. Your session is still active.</p>
      <Button onClick={privacy.resume}>Continue session</Button>
    </div> : loading}</Frame>}
    <OpenScene.Provider value={scene}><UnsavedConcept.Provider value={setConceptDirty}><Activity mode={privacy || tour ? 'hidden' : 'visible'}>
      {route.success
        ? <Suspense fallback={<Frame>{loading}</Frame>}><ProjectReview id={route.data} session={session}
            signal={signal} expire={expire} status={status()} tours={tours()} account={account} /></Suspense>
        // Home moves to a new project by itself, so no tour can start while it creates one.
        : <Home session={session} signal={signal} expire={expire} status={status} />}
    </Activity></UnsavedConcept.Provider></OpenScene.Provider>
    {tour && <tour.loaded.Tour key={tour.count} listing={tour.listing} pictures={tour.loaded.pictures} session={session}
      tours={opened => tours(false, opened)} exit={exitTour} />}
  </>;
}
