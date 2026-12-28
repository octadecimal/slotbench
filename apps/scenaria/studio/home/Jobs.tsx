import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { ChatMessage, JobControl, JobSnapshot, JobView } from '../../../../libs/scenaria/contracts/index.ts';
import { Button, ErrorState } from '../../../../libs/scenaria/ui/index.tsx';
import { denied } from './http.ts';
import type { jobClient } from '../../../../libs/scenaria/job-client/index.ts';
import { repairLayerText, splitMethodText } from '../../../../libs/scenaria/splits/saved.ts';
import { groupComparisonPrompts } from '../../../../libs/scenaria/job-client/index.ts';

type Client = ReturnType<typeof jobClient>;

export function messageText(message: ChatMessage) {
  switch (message.kind) {
    case 'prompt': return message.prompt;
    case 'action': return message.action.kind === 'splitAgain' ? `Split again with ${splitMethodText[message.action.method].name}`
      : message.action.kind === 'repairSplit' ? `${message.action.fill ? 'Local fill' : 'New edge'} requested for the ${repairLayerText[message.action.layer]}` : ({
      cancel: 'Cancellation requested', pause: 'Pause requested', resume: 'Resume requested',
      retry: 'Retry requested', dismiss: 'Interruption dismissed', build: 'Build approved',
      refine: 'Refinement requested', retryElement: 'Element retry requested', select: 'Candidate selected',
      step: 'Step requested', pickTry: 'Try picked',
    })[message.action.kind];
    default: return message.text;
  }
}

export type Page = JobSnapshot['chat'];
export type IssueEntry = Page['entries'][number] & { message: Extract<ChatMessage, { kind: 'issue' }> };
const History = createContext<[Page, Dispatch<SetStateAction<Page>>] | null>(null);

export function ChatHistory({ initial, children }: { initial: Page; children: ReactNode }) {
  const history = useState(initial);
  return <History value={history}>{children}</History>;
}

export function useChatHistory(snapshot: JobSnapshot, client: Pick<Client, 'history'>, expire: () => void) {
  const standalone = useState(snapshot.chat);
  const [history, setHistory] = useContext(History) ?? standalone;
  const [earlierFailed, setEarlierFailed] = useState(false);
  const earlierPending = useRef(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [batch, setBatch] = useState<JobSnapshot['chat']>();
  const [failed, fail] = useState(false);
  const { before, entries } = history;
  const last = entries.at(-1)?.sequence ?? 0;

  // Finish bridging the current gap even when a newer snapshot arrives.
  useEffect(() => {
    if (!batch && !failed && (snapshot.chat.entries.at(-1)?.sequence ?? 0) > last) setBatch(snapshot.chat);
  }, [snapshot.chat, last, batch, failed]);

  useEffect(() => {
    if (!batch) return;
    let active = true;
    async function append(page: JobSnapshot['chat']) {
      let incoming = page.entries;
      // Chat shares the project's event sequence. Pages must overlap to
      // establish continuity, since skipped numbers can also be job events.
      while (active && page.before && page.before > last) {
        page = await client.history(page.before);
        incoming = [...page.entries, ...incoming];
      }
      if (!active) return;
      const added = incoming.filter(entry => entry.sequence > last);
      setHistory(previous => ({ ...previous, entries: [...previous.entries, ...added] }));
      setBatch(undefined);
    }
    void append(batch).catch(error => {
      if (!active) return;
      setBatch(undefined);
      if (denied(error)) expire();
      else fail(true);
    });
    return () => { active = false; };
  }, [batch, last, client, expire, setHistory]);

  async function earlier() {
    if (!before || earlierPending.current) return;
    earlierPending.current = true;
    setLoadingEarlier(true);
    try {
      const page = await client.history(before);
      setHistory(previous => previous.before !== before ? previous
        : { before: page.before, entries: [...page.entries, ...previous.entries] });
      setEarlierFailed(false);
    } catch (error) {
      if (denied(error)) expire();
      else setEarlierFailed(true);
    } finally {
      earlierPending.current = false;
      setLoadingEarlier(false);
    }
  }
  return { history, earlier, loadingEarlier, earlierFailed, failed, retry: () => fail(false) };
}

export function EarlierMessages({ reader, fallback }: {
  reader: ReturnType<typeof useChatHistory>; fallback?: (() => HTMLElement | null) | undefined;
}) {
  const button = useRef<HTMLButtonElement>(null);
  // While a request is pending the button stays focusable. On the last page
  // restore focus only if the artist is still using that button.
  useLayoutEffect(() => {
    const control = button.current;
    return () => {
      if (control && document.activeElement === control) fallback?.()?.focus({ preventScroll: true });
    };
  }, [fallback]);
  return reader.history.before ? <Button ref={button} aria-disabled={reader.loadingEarlier}
    aria-busy={reader.loadingEarlier} onClick={() => { void reader.earlier(); }}>Earlier messages</Button> : null;
}

export function HistoryControls({ reader, hideEarlier = false, earlierFallback }: {
  reader: ReturnType<typeof useChatHistory>; hideEarlier?: boolean; earlierFallback?: (() => HTMLElement | null) | undefined;
}) {
  return <>
    {!hideEarlier && reader.history.before && <EarlierMessages reader={reader} fallback={earlierFallback} />}
    {reader.earlierFailed && <p role="alert">Could not load earlier messages. Try Earlier messages again.</p>}
    {reader.failed && <ErrorState title="Could not load new messages." onRetry={reader.retry} retryLabel="Retry Chat" />}
  </>;
}

export function Chat({ snapshot, client, expire, renderIssue }: {
  snapshot: JobSnapshot; client: Pick<Client, 'history'>; expire: () => void; renderIssue?: (entry: IssueEntry) => ReactNode;
}) {
  const reader = useChatHistory(snapshot, client, expire);
  return <>
    <HistoryControls reader={reader} />
    {groupComparisonPrompts(reader.history.entries).map(entry => {
      const issue = entry.message.kind === 'issue' && renderIssue
        ? renderIssue({ ...entry, message: entry.message }) : null;
      return <Fragment key={entry.sequence}>
        {issue == null || typeof issue === 'boolean'
          ? <p className={entry.message.kind === 'prompt' ? 'chat-prompt' : ''}>{messageText(entry.message)}</p>
          : issue}
      </Fragment>;
    })}
  </>;
}

export const GenerationReady = createContext(true);

export function JobStatus({ job, busy, control, production, conceptProgress, stage, allowRestart = true }: {
  production?: boolean;
  /** What a running job is doing, where no other place says it. */
  stage?: string | undefined;
  conceptProgress?: { steps?: { step: number; total: number } | undefined } | undefined;
  allowRestart?: boolean;
  job: JobView; busy: boolean; control: (job: JobView, command: JobControl) => void;
}) {
  const canGenerate = useContext(GenerationReady);
  const { state, warning, attempt } = job;
  const active = ['waiting', 'queued', 'running', 'paused'].includes(state);
  const concept = state === 'running' && conceptProgress;
  const steps = concept ? concept.steps : undefined;
  const label = concept ? 'Generating concept' : production && state === 'waiting' ? 'Waiting for ComfyUI'
    : state === 'queued' ? 'Pending' : state[0]!.toUpperCase() + state.slice(1);
  return <div className="job">
    <strong><span role="status">{label}</span>{steps && ` · Step ${steps.step} of ${steps.total}`}</strong>
    {active && stage && <p>{stage}</p>}
    {active && <><progress aria-label={concept ? 'Concept generation progress' : 'Job progress'}
      value={concept ? steps?.step : job.progress} max={steps?.total ?? 1} />
      <div className="cr-row">
        <Button disabled={busy} onClick={() => control(job, { kind: 'cancel' })}>Cancel job</Button>
        {production && state !== 'paused' && <Button disabled={busy || job.pauseRequested}
          onClick={() => control(job, { kind: 'pause' })}>{job.pauseRequested ? 'Pausing…' : 'Pause'}</Button>}
        {allowRestart && state === 'paused' && <Button disabled={busy} onClick={() => control(job, { kind: 'resume' })}>Resume</Button>}
      </div></>}
    {state === 'interrupted' && <>
      <p role="alert">{warning}</p>
      <div className="cr-row">
        {allowRestart && <Button wrap disabled={!canGenerate || !warning || busy} onClick={() => control(job, { kind: 'retry', attempt, acknowledged: true })}>
          Retry anyway
        </Button>}
        <Button wrap disabled={busy} onClick={() => control(job, { kind: 'dismiss', attempt })}>Dismiss</Button>
      </div>
    </>}
  </div>;
}

export async function controlJob(client: Pick<Client, 'control' | 'job'>, job: JobView, command: JobControl) {
  try {
    await client.control(job.id, command);
  } catch (error) {
    if (denied(error)) throw error;
    // A prior response may have been lost. Reconcile even a conflict without replaying the control.
    const current = await client.job(job.id);
    if (command.kind === 'pause' && (current.pauseRequested || current.state === 'paused')) return;
    if (command.kind === 'retry' && current.attempt > job.attempt) return;
    if (command.kind === 'resume' && current.state !== 'paused') return;
    if (['dismiss', 'cancel'].includes(command.kind) && current.state === 'cancelled') return;
    throw error;
  }
}
