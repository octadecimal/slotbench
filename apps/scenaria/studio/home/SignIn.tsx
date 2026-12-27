import { lazy, Suspense, useEffect, useState } from 'react';
import { BrandMark } from '../BrandMark.tsx';
import { Button, Field, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { read, readSession, Session } from './http.ts';
import { SignInBackdrop } from './SignInBackdrop.tsx';
import './sign-in.css';

// Signed-in visitors never load the carousel, and the form works without it.
const SignInCarousel = lazy(() => import('./SignInCarousel.tsx').catch(() => ({ default: () => <></> })));

type SignInFeedback = { message: string; action?: 'check' | 'wait' };
export type SignInPhase = 'submitting' | 'checking' | 'unconfirmed' | undefined;
const rejectedCredentials: SignInFeedback = { message: 'Check your username and password.' };
const rejectedRequest: SignInFeedback = {
  action: 'check',
  message: 'Scenaria could not verify this request. Check the site address and allow cookies, then check your session.',
};

function signInFailure(error: unknown, verifying: boolean): SignInFeedback {
  if (error instanceof JobHttpError) {
    if (error.status === 429 && verifying) return {
      action: 'check', message: 'Too many session checks. Wait a minute, then check your session again.',
    };
    if (error.status === 429) return {
      action: 'wait', message: 'Too many sign-in attempts. Wait one minute before trying again.',
    };
    if (error.status === 403 || (verifying && error.status === 401)) return rejectedRequest;
    if (!verifying && [400, 401].includes(error.status)) return rejectedCredentials;
    return { action: 'check', message: 'Scenaria could not confirm sign-in. Wait a moment, then check your session.' };
  }
  if (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name)) {
    return { action: 'check', message: 'Sign-in timed out. Check your session before trying again.' };
  }
  return { action: 'check', message: 'Could not confirm sign-in. Check your connection, then check your session.' };
}

export function SignIn({ session, signal, updateSession, phase, setPhase }: {
  session: Session; signal: AbortSignal; updateSession: (session: Session) => void;
  phase: SignInPhase; setPhase: (phase: SignInPhase) => void;
}) {
  const [feedback, setFeedback] = useState<SignInFeedback>();
  const limited = feedback?.action === 'wait';
  const pending = phase === 'submitting' || phase === 'checking';
  const checking = phase === 'checking' || feedback?.action === 'check';
  useEffect(() => {
    if (!limited) return;
    const timer = setTimeout(() => setFeedback(undefined), 60000);
    return () => clearTimeout(timer);
  }, [limited]);

  const form = <form className="sign-in-form" onSubmit={event => {
    void (async () => {
      event.preventDefault();
      if (pending || limited) return;
      setPhase(checking ? 'checking' : 'submitting');
      setFeedback(undefined);
      let issued: Session | undefined;
      let nextPhase: SignInPhase;
      try {
        // A lost response may already have installed a valid session. Recovery
        // is read-only, even when the form is submitted with Enter.
        if (!checking) {
          const fields = Object.fromEntries(new FormData(event.currentTarget));
          issued = await read('/session', Session, signal, session.csrfToken, fields);
        }
        // A successful POST alone does not prove the browser kept the cookie.
        const current = await readSession(signal);
        if (issued) {
          if (!current.account) return setFeedback({
            action: 'check',
            message: 'Scenaria accepted your sign-in, but the session was not saved. Allow cookies and check your session.',
          });
          if (current.account.id !== issued.account?.id || current.csrfToken !== issued.csrfToken) {
            nextPhase = 'unconfirmed';
            return setFeedback({
              action: 'check', message: 'Your session changed during sign-in. Check your session before continuing.',
            });
          }
        } else if (!current.account) {
          // A new guest token must survive a round trip before another POST.
          const unchanged = current.csrfToken === session.csrfToken;
          if (!unchanged && (await readSession(signal)).csrfToken !== current.csrfToken) {
            return setFeedback({ action: 'check', message: 'Allow cookies for this site, then check your session again.' });
          }
          setFeedback({ message: unchanged && feedback === rejectedRequest
            ? 'No active session. Sign in from your usual Scenaria address.' : 'No active session. Sign in again.' });
        }
        updateSession(current);
      } catch (error) {
        if (signal.aborted) return;
        const failure = signInFailure(error, checking || !!issued);
        if (failure.action === 'check') nextPhase = 'unconfirmed';
        setFeedback(failure);
      } finally {
        setPhase(nextPhase);
      }
    })();
  }}>
    <div className="sign-in-field">
      <label htmlFor="sign-in-username">Username</label>
      <Field id="sign-in-username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
        required maxLength={64} />
    </div>
    <div className="sign-in-field">
      <label htmlFor="sign-in-password">Password</label>
      <Field id="sign-in-password" name="password" type="password" autoComplete="current-password" required
        aria-invalid={feedback === rejectedCredentials} aria-describedby={feedback && 'login-error'} />
    </div>
    {feedback && <FieldError id="login-error">{feedback.message}</FieldError>}
    <Button type="submit" tone="primary" className="sign-in-submit" disabled={pending || limited} formNoValidate={checking}>
      {checking ? (pending ? 'Checking…' : 'Check session') : (pending ? 'Signing in…' : 'Sign in')}
    </Button>
  </form>;

  return <div className="ember sign-in-page">
    <header className="sign-in-top">
      <a className="brand" href="/" aria-label="Scenaria Home"><BrandMark />Scenaria</a>
    </header>
    <div className="sign-in-body">
      <SignInBackdrop />
      <main className="sign-in-layout">
        <div className="sign-in-panel">
          <div>
            <h1 className="sign-in-heading">
              <span className="sign-in-heading-lead">Sign in to</span>{' '}
              <span className="sign-in-heading-brand">Scenaria</span>
            </h1>
            <p className="sign-in-lead">{session.generationDisabled
              ? 'Open your saved projects. Generation is disabled.'
              : 'Open your projects or start a new scene.'}</p>
          </div>
          {form}
        </div>
        <Suspense fallback={<div className="sign-in-carousel-loading" />}><SignInCarousel /></Suspense>
      </main>
      <footer className="sign-in-footer">© 2026 Dylan Heyes</footer>
    </div>
  </div>;
}
