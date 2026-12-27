import { z } from 'zod';
import { ChatPage, ComparisonReadiness, ComparisonReceipt, Id, SubmitComparison, JobControl, JobSnapshot, JobView, LiveJobProgress, ProjectEvent, SubmitJob } from '../contracts/index.ts';

export class JobHttpError extends Error {
  readonly status: number;
  /** Why the server refused the request, in words for the artist. */
  readonly reason: string | undefined;
  constructor(status: number, reason?: string) {
    super('Job API returned ' + status);
    this.status = status;
    this.reason = reason;
  }
}

function projectPath(id: string) {
  return '/projects/' + Id.parse(id);
}

function requestDeadline(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(5000)]);
}

async function read<T>(path: string, schema: z.ZodType<T>, init: RequestInit) {
  const response = await fetch(path, { ...init, cache: 'no-store', mode: 'same-origin' });
  if (!response.ok) throw new JobHttpError(response.status);
  return schema.parse(await response.json());
}

export function jobClient(project: string, csrf: string, signal: AbortSignal) {
  const base = projectPath(project);
  function post<T>(path: string, body: unknown, schema: z.ZodType<T>) {
    return read(base + path, schema, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body), signal: requestDeadline(signal),
    });
  }
  return {
    comparisonReadiness: () => read(base + '/comparisons', ComparisonReadiness, { signal: requestDeadline(signal) }),
    compare: (command: SubmitComparison) => post('/comparisons', SubmitComparison.parse(command), ComparisonReceipt),
    submit: (command: z.input<typeof SubmitJob>) => post('/jobs', SubmitJob.parse(command), JobView),
    control: (id: string, action: JobControl) =>
      post('/jobs/' + Id.parse(id) + '/control', JobControl.parse(action), JobView),
    job: (id: string) => read(base + '/jobs/' + Id.parse(id), JobView, { signal: requestDeadline(signal) }),
    history: (before: number) => read(base + '/chat?before=' + before, ChatPage, { signal: requestDeadline(signal) }),
    file: (id: string) => base + '/files/' + Id.parse(id),
    follow: (sink: Sink) => followProject(project, sink, signal),
  };
}

// Pass the combined chronological pages for one project. Keep the journal
// and pagination cursors intact, including both openings for recovery.
export function groupComparisonPrompts(entries: JobSnapshot['chat']['entries']) {
  const actions = new Set<string>();
  return entries.filter(({ message, comparisonId }) => {
    if (!comparisonId || message.kind !== 'prompt') return true;
    if (actions.has(comparisonId)) return false;
    actions.add(comparisonId);
    return true;
  });
}

interface Sink {
  snapshot(state: JobSnapshot): void;
  event(item: ProjectEvent): void;
  denied(): void;
  reconnecting?(): void;
  progress?(state: LiveJobProgress): void;
}

interface ProjectStream {
  close(): void;
  addEventListener: EventTarget['addEventListener'];
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
}

const browser: {
  read(path: string, signal: AbortSignal): Promise<JobSnapshot>;
  open(path: string): ProjectStream;
} = {
  read: (path: string, signal: AbortSignal) => read(path, JobSnapshot, { signal }),
  open: (path: string) => new EventSource(path),
};

export function followProject(project: string, sink: Sink, signal: AbortSignal, transport = browser) {
  const base = projectPath(project);
  let current: ProjectStream | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function close() {
    clearTimeout(timer);
    current?.close();
    current = undefined;
  }
  signal.addEventListener('abort', close, { once: true });

  // Reconnect through an authenticated read. A missing event may change
  // both the Chat page and the job list, so never skip past a gap.
  async function connect() {
    if (signal.aborted) return;
    let state: JobSnapshot;
    try {
      state = await transport.read(base + '/jobs', requestDeadline(signal));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof JobHttpError && [401, 403, 404].includes(error.status)) {
        sink.denied();
        return;
      }
      sink.reconnecting?.();
      timer = setTimeout(() => { void connect(); }, 1500);
      return;
    }
    if (signal.aborted) return;
    if (state.projectId !== project) return sink.denied();
    sink.snapshot(state);
    if (signal.aborted) return;
    let cursor = state.cursor;
    const source = transport.open(base + '/events?after=' + cursor);
    current = source;
    function refresh() {
      if (current !== source) return;
      close();
      sink.reconnecting?.();
      void connect();
    }
    source.addEventListener('reset', refresh);
    if (sink.progress) source.addEventListener('job-progress', message => {
      if (current !== source || !(message instanceof MessageEvent)) return;
      try {
        const data: unknown = message.data;
        if (typeof data !== 'string') return;
        const progress = LiveJobProgress.parse(JSON.parse(data));
        if (progress.projectId === project) sink.progress?.(progress);
      } catch {
        // An optional update never invalidates the durable project cursor.
      }
    });
    source.onerror = () => {
      if (current !== source) return;
      close();
      sink.reconnecting?.();
      timer = setTimeout(() => { void connect(); }, 1000);
    };
    source.onmessage = message => {
      if (current !== source) return;
      let item: ProjectEvent;
      try {
        const data: unknown = message.data;
        if (typeof data !== 'string') return refresh();
        item = ProjectEvent.parse(JSON.parse(data));
      } catch {
        return refresh();
      }
      if (item.projectId !== project) return refresh();
      if (item.sequence <= cursor) return;
      if (item.sequence !== cursor + 1) return refresh();
      cursor = item.sequence;
      sink.event(item);
    };
  }
  void connect();
}
