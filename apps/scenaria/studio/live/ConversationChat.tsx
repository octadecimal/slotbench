import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, fieldClassName, FieldError, MenuKey, segmentedClassName } from '../../../../libs/scenaria/ui/index.tsx';
import { EarlierMessages, HistoryControls, messageText, type IssueEntry, type useChatHistory } from '../home/Jobs.tsx';
import { WorkbenchIcon } from '../Workbench.tsx';
import type { ConversationComparison, ConversationEntry, projectConversation } from './conversation.ts';
import './conversation.css';
import { tour } from '../tours/controls.ts';

type Conversation = ReturnType<typeof projectConversation>;
type Filter = typeof filters[number];
type Entry = Extract<ConversationEntry, { kind: 'entry' }>;
const filters = ['All', 'Prompts', 'Comparisons', 'Issues'] as const;
const phaseNames = { concept: 'Concept', build: 'Build', redesign: 'Redesign' };
const routineActions = new Set(['pause', 'resume', 'cancel', 'retry', 'dismiss', 'select', 'refine']);
function routine({ entry }: Entry) {
  const { message } = entry;
  return message.kind === 'summary' || (message.kind === 'action' && routineActions.has(message.action.kind));
}
function attention(comparison: ConversationComparison) {
  return comparison.methods.filter(method => method.warnings.length || method.availability === 'blocked');
}
function highlighted(text: string, query: string) {
  const index = text.toLowerCase().indexOf(query);
  return index < 0 ? text : <>{text.slice(0, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>;
}

type PhaseOwner = { key: string; phase: ConversationEntry['phase'] };

function identifyRuns(runs: ConversationEntry[][], previous: Map<string, PhaseOwner>, overrides: Map<string, boolean>) {
  const claims = runs.flatMap((run, index) => {
    const overlaps = new Map<string, { count: number; samePhase: boolean }>();
    for (const row of run) {
      const owner = previous.get(row.key);
      if (!owner) continue;
      overlaps.set(owner.key, { count: (overlaps.get(owner.key)?.count ?? 0) + 1, samePhase: owner.phase === row.phase });
    }
    return [...overlaps].map(([key, match]) => ({ index, key, ...match }));
  });

  // A split keeps the old identity on the portion that still represents its
  // phase. A merge keeps the largest matching portion, with transcript order
  // breaking ties. Each prior identity can be inherited at most once.
  claims.sort((a, b) => Number(b.samePhase) - Number(a.samePhase) || b.count - a.count || a.index - b.index);
  const inherited = new Map<number, string>();
  const taken = new Set<string>();
  for (const { index, key } of claims) {
    if (inherited.has(index) || taken.has(key)) continue;
    inherited.set(index, key);
    taken.add(key);
  }
  const reserved = new Set([...previous.values()].map(owner => owner.key));
  return runs.map((list, index) => {
    const prior = inherited.get(index);
    if (prior) return { list, key: prior };
    const first = list[0]!;
    const base = 'phase:' + (first.phase ?? 'unclassified') + ':' + first.key;
    let key = base;
    for (let suffix = 2; reserved.has(key) || overrides.has(key) || taken.has(key); suffix++) key = base + ':' + suffix;
    taken.add(key);
    return { list, key };
  });
}

export function useConversationChat({ conversation, reader, selected, select, renderIssue, card, thumbnail, targetName,
  available }: {
  conversation: Conversation; reader: ReturnType<typeof useChatHistory>;
  selected: string; select: (id: string) => void; renderIssue: (entry: IssueEntry) => ReactNode;
  card: (comparison: ConversationComparison, open: boolean, actionable: boolean) => ReactNode;
  targetName: (comparison: ConversationComparison) => string;
  thumbnail: (comparison: ConversationComparison) => ReactNode;
  available: (comparison: ConversationComparison, jobId?: string) => boolean;
}) {
  const [filter, setFilter] = useState<Filter>('All');
  const [query, setQuery] = useState('');
  const [finding, setFinding] = useState(false);
  const [attentionOpen, setAttention] = useState(false);
  const [overrides, setOverrides] = useState(new Map<string, boolean>());
  const [destination, setDestination] = useState<string>();
  const [highlight, setHighlight] = useState<string>();
  const [away, setAway] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLElement>(null);
  const position = useRef<{ key: string; offset: number } | undefined>(undefined);
  const following = useRef(true);
  const explicitLayout = useRef(false);
  const scrollState = useRef({ top: 0, height: 0, viewport: 0 });
  const tailSeen = useRef<number | undefined>(undefined);
  const phaseKeys = useRef(new Map<string, PhaseOwner>());
  const earlierFallback = useCallback(() => search.current, []);
  const pairs = [...conversation.comparisons.values()];
  const attentionItems = pairs.flatMap(pair => attention(pair).map(method => ({ pair, method })));
  const blockedCount = attentionItems.filter(({ method }) => method.availability === 'blocked').length;
  const warningCount = attentionItems.length - blockedCount;
  const initialPairs = useRef(new Set(pairs.map(pair => pair.key)));
  const earlier = conversation.earlierComparisons.comparisons;
  const attached = new Set(pairs.map(pair => pair.receipt.request.actionId));
  const rows = conversation.entries.filter(row => row.kind === 'comparison'
    || !row.entry.comparisonId || !attached.has(row.entry.comparisonId) || row.entry.message.kind === 'issue');
  const phaseRuns: ConversationEntry[][] = [];
  for (const row of rows) {
    const tail = phaseRuns.at(-1);
    if (tail && tail[0]?.phase === row.phase) tail.push(row);
    else phaseRuns.push([row]);
  }
  const latestSelected = pairs.findLast(pair => pair.receipt.request.elementId === selected);
  const selectedPairKey = latestSelected?.key;
  useLayoutEffect(() => {
    if (!selectedPairKey) return;
    // A newer receipt should leave the currently expanded comparison in place.
    setOverrides(previous => previous.has(selectedPairKey) ? previous : new Map(previous).set(selectedPairKey, true));
  }, [selectedPairKey]);

  const matches = (row: ConversationEntry) => filter === 'All' ||
    (row.kind === 'comparison' ? filter !== 'Issues' || attention(row.comparison).length > 0
      : filter === 'Prompts' ? row.entry.message.kind === 'prompt'
        : filter === 'Issues' && row.entry.message.kind === 'issue');
  const toggle = (key: string, open: boolean) => setOverrides(previous => new Map(previous).set(key, open));
  const isOpen = (key: string, fallback = false) => overrides.get(key) ?? fallback;

  function reveal(key: string, pair?: ConversationComparison, selectLayer = true) {
    if (pair && !available(pair, key.startsWith('method:') ? key.slice('method:'.length) : undefined)) return;
    explicitLayout.current = true;
    if (selectLayer && pair && pair.receipt.request.elementId !== selected) select(pair.receipt.request.elementId);
    setFilter('All');
    setFinding(false);
    setDestination(key);
    setHighlight(key);
    if (pair) toggle(pair.key, true);
  }
  function remember(preferred?: HTMLElement) {
    const scroll = timeline.current?.parentElement;
    if (!scroll || !scroll.clientHeight) return;
    const top = scroll.getBoundingClientRect().top;
    const first = preferred ?? [...scroll.querySelectorAll<HTMLElement>('[data-chat-anchor]')]
      .find(node => !node.matches('.conversation-phase-heading') && node.getClientRects().length &&
        node.getBoundingClientRect().bottom > top);
    position.current = first?.dataset.chatAnchor ? {
      key: first.dataset.chatAnchor, offset: first.getBoundingClientRect().top - top,
    } : undefined;
  }
  function toggleAt(event: React.MouseEvent<HTMLElement>, key: string, open: boolean) {
    explicitLayout.current = true;
    remember(event.currentTarget.closest<HTMLElement>('[data-chat-anchor]') ?? undefined);
    toggle(key, open);
  }

  const latestSequence = conversation.entries.at(-1)?.sequence ?? 0;
  const newComparison = rows.findLast(row => row.kind === 'comparison' &&
    tailSeen.current !== undefined && row.sequence > tailSeen.current);
  function recordScroll(scroll: HTMLElement) {
    scrollState.current = { top: scroll.scrollTop, height: scroll.scrollHeight, viewport: scroll.clientHeight };
    remember();
    setAway(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight >= 24);
  }

  const runs = identifyRuns(phaseRuns, phaseKeys.current, overrides).map(run => ({
    ...run, newPair: newComparison && run.list.includes(newComparison),
  }));
  useLayoutEffect(() => {
    phaseKeys.current = new Map(runs.flatMap(({ list, key }) => list.map(row => [row.key, { key, phase: row.phase }])));
    const scroll = timeline.current?.parentElement;
    if (!scroll?.clientHeight) return;
    const newTail = tailSeen.current === undefined || latestSequence > tailSeen.current;
    tailSeen.current = latestSequence;
    const nextRun = runs.find(run => run.newPair);
    if (nextRun) setOverrides(previous => previous.get(nextRun.key) === false
      ? new Map(previous).set(nextRun.key, true) : previous);
    const anchors = [...scroll.querySelectorAll<HTMLElement>('[data-chat-anchor]')]
      .filter(node => node.getClientRects().length);
    const findAnchor = (key: string) => anchors.find(node => node.dataset.chatAnchor === key);
    const revealAnchor = (element: HTMLElement) => {
      const heading = element.closest('.conversation-phase')?.querySelector('.conversation-phase-heading');
      const inset = (heading?.getBoundingClientRect().height ?? 0) + 8;
      scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - inset;
    };
    const target = destination && findAnchor(destination);
    if (destination === 'latest') {
      following.current = true;
      scroll.scrollTop = scroll.scrollHeight;
    } else if (target) {
      revealAnchor(target);
      const control = target.querySelector<HTMLElement>('button:not(:disabled)');
      (control ?? target).focus({ preventScroll: true });
      // In a short window the control can be lower than the part of the card that fits.
      if (control) scroll.scrollTop += Math.max(0, control.getBoundingClientRect().bottom + 8 - scroll.getBoundingClientRect().bottom);
    } else if (newTail && following.current && !explicitLayout.current) {
      const pair = newComparison && findAnchor(newComparison.key);
      if (pair) revealAnchor(pair);
      else scroll.scrollTop = scroll.scrollHeight;
    } else if (position.current) {
      const { key, offset } = position.current;
      const anchor = findAnchor(key);
      if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top - offset;
    }
    // A reveal or toggle establishes a reading position. Passive reflow can
    // change the distance from the end without changing the artist's intent.
    if (explicitLayout.current) {
      explicitLayout.current = false;
      following.current = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 24;
    }
    recordScroll(scroll);
    // The whole panel scrolls in a short window. Bring the messages into it, with Find above them.
    const pane = scroll.parentElement;
    if (pane && (destination === 'latest' || target)) {
      pane.scrollTop += scroll.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom;
    }
    if (destination) setDestination(undefined);
  });
  useEffect(() => {
    const content = timeline.current;
    const scroll = content?.parentElement;
    if (!scroll || !content) return;
    const onScroll = () => {
      if (!scroll.clientHeight) return;
      const { top, height, viewport } = scrollState.current;
      if (height === scroll.scrollHeight && viewport === scroll.clientHeight) {
        if (top === scroll.scrollTop) return;
        following.current = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 24;
      }
      recordScroll(scroll);
    };
    const sizeChanges = new ResizeObserver(() => {
      if (scroll.clientHeight && (scrollState.current.height !== scroll.scrollHeight ||
        scrollState.current.viewport !== scroll.clientHeight)) recordScroll(scroll);
    });
    sizeChanges.observe(scroll);
    sizeChanges.observe(content);
    scroll.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      sizeChanges.disconnect();
      scroll.removeEventListener('scroll', onScroll);
    };
  }, []);
  function entry(row: Entry) {
    const { message } = row.entry;
    const issue = message.kind === 'issue' && renderIssue({ ...row.entry, message });
    const found = highlight === row.key ? ' found' : '';
    if (message.kind === 'prompt') {
      const open = isOpen(row.key) || highlight === row.key;
      return <div key={row.key} data-chat-anchor={row.key} {...found && tour('found')} className={'conversation-entry prompt' + found}>
        <button aria-expanded={open} onClick={event => { setHighlight(undefined); toggleAt(event, row.key, !open); }}>
          <span className="conversation-prompt-author"><strong>You</strong>
            <WorkbenchIcon name={open ? 'down' : 'right'} small />
          </span>
          <span className="conversation-prompt-text">{message.prompt}</span>
        </button>
      </div>;
    }
    return <div key={row.key} data-chat-anchor={row.key} tabIndex={-1}
      className={'conversation-entry' + (message.kind === 'issue' ? ' issue' : '') + found}>
      {issue || messageText(message)}
    </div>;
  }
  function activity(list: Entry[]) {
    const chunks: Entry[][] = [];
    let run: Entry[] = [];
    for (const row of list) {
      if (routine(row)) run.push(row);
      else {
        if (run.length) chunks.push(run);
        run = [];
        chunks.push([row]);
      }
    }
    if (run.length) chunks.push(run);
    return chunks.map(chunk => {
      if (chunk.length < 3) return chunk.map(entry);
      const first = chunk[0]!;
      const key = 'updates:' + first.key;
      const open = isOpen(key) || chunk.some(row => row.key === highlight);
      return <div key={key} data-chat-anchor={key}>
        <button className="conversation-fold" aria-expanded={open} onClick={event => { setHighlight(undefined); toggleAt(event, key, !open); }}>
          <WorkbenchIcon name={open ? 'down' : 'right'} small /><b>{chunk.length} routine updates</b>
          <span>{messageText(first.entry.message)}</span>
        </button>
        {open && <div className="conversation-folded">{chunk.map(entry)}</div>}
      </div>;
    });
  }
  function comparison(pair: ConversationComparison) {
    const methodActivity = rowsForPair(pair, conversation.entries);
    const open = isOpen(pair.key, latestSelected === pair || !initialPairs.current.has(pair.key) ||
      (pair.receipt.request.elementId === selected && attention(pair).some(method => method.warnings.length)));
    const actionable = pair.methods.some(method => method.job &&
      ['waiting', 'queued', 'running', 'paused', 'interrupted', 'failed', 'cancelled'].includes(method.job.state));
    return <section key={pair.key} aria-label={'Local comparison ' + (pairs.indexOf(pair) + 1)}
      data-chat-anchor={pair.key} tabIndex={-1}
      className={'conversation-card' + (open ? ' open' : '') + (highlight === pair.key ? ' found' : '')}>
      <button className="conversation-card-heading" aria-expanded={open} onClick={event => toggleAt(event, pair.key, !open)}>
        <WorkbenchIcon name={open ? 'down' : 'right'} small />
        <span><b>{targetName(pair)}</b> <small>Local comparison #{pairs.indexOf(pair) + 1}</small></span>
        {!open && <span className="conversation-minis">{thumbnail(pair)}</span>}
      </button>
      <p className="conversation-card-prompt chat-prompt">{highlight === pair.key && needle ? highlighted(pair.receipt.request.prompt, needle) : pair.receipt.request.prompt}</p>
      {card(pair, open, actionable)}
      {open && methodActivity.length > 0 && <div className="conversation-card-body">
        <small>Activity · {methodActivity.length}</small>{activity(methodActivity)}
      </div>}
    </section>;
  }

  const needle = query.trim().toLowerCase();
  const hits = needle ? [
    ...pairs.map(pair => ({ key: pair.key, text: pair.receipt.request.prompt, pair })),
    ...conversation.entries.flatMap(row => row.kind === 'entry'
      ? [{ key: row.key, text: messageText(row.entry.message),
          pair: conversation.comparisons.get(row.entry.comparisonId ?? '') }] : []),
  ].filter(hit => hit.text.toLowerCase().includes(needle)) : [];
  const entryCount = conversation.entries.length + earlier.length;
  const showing = finding && !!needle;
  useLayoutEffect(() => {
    if (showing) results.current?.scrollIntoView({ block: 'nearest' });
  }, [showing, hits.length]);
  return {
    revealComparison: (pair: ConversationComparison, jobId?: string) =>
      reveal(jobId ? 'method:' + jobId : pair.key, pair, false),
    rail: { entries: entryCount, attention: attentionItems.length },
    header: <span className="conversation-count">{entryCount} loaded entries · {pairs.length} comparisons</span>,
    latest: (away || filter !== 'All' || highlight) && <Button className="conversation-latest" onClick={() => {
      setFilter('All'); setQuery(''); setFinding(false); setHighlight(undefined); setDestination('latest');
      search.current?.focus({ preventScroll: true });
      setFinding(false);
    }}><WorkbenchIcon name="down" small />Back to latest</Button>,
    top: <>
      {attentionItems.length > 0 && <div className="conversation-attention">
        <button aria-label={attentionItems.length + ' need attention'} aria-expanded={attentionOpen} onClick={() => setAttention(!attentionOpen)}>
          <WorkbenchIcon name="warning" small /><strong>{attentionItems.length} need attention</strong>
          {!attentionOpen && <span className="conversation-attention-summary">
            {[warningCount && (warningCount + (warningCount === 1 ? ' warning' : ' warnings')), blockedCount && (blockedCount + ' blocked')].filter(Boolean).join(', ')}
          </span>}
          <WorkbenchIcon name={attentionOpen ? 'right' : 'down'} small />
        </button>
        {attentionOpen && <ul>{attentionItems.map(({ pair, method }) => {
          const name = method.member.workflow.id === 'flux-control' ? 'Structure Control' : 'Kontext';
          return <li key={method.member.jobId}><WorkbenchIcon name="warning" small />
            <span><strong>{targetName(pair)}</strong><small>{name} · {method.availability === 'blocked' ? 'Blocked' : 'Warning'}</small></span>
            <Button wrap onClick={() => reveal('method:' + method.member.jobId, pair)}>Show method</Button></li>;
        })}</ul>}
      </div>}
      <div className="conversation-find" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFinding(false);
      }} onKeyDown={event => {
        if (event.key !== 'Escape' || !finding) return;
        event.stopPropagation();
        setFinding(false);
        search.current?.focus();
      }}>
        <label className={fieldClassName()}><WorkbenchIcon name="search" small />
          <input {...tour('find')} type="search" ref={search} aria-label="Find in Chat" placeholder="Find a prompt or message"
            value={query} onFocus={() => setFinding(true)}
            onChange={event => { setQuery(event.target.value); setFinding(true); }} /><MenuKey>/</MenuKey>
        </label>
        <div className={segmentedClassName('conversation-filters')} role="group" aria-label="Show">{filters.map(name =>
          <button key={name} type="button" aria-pressed={filter === name} onClick={() => setFilter(name)}>{name}</button>)}</div>
        {showing && <section ref={results} className="conversation-results" aria-label="Find results">
          <h3>{hits.length ? hits.length + (hits.length === 1 ? ' match in Chat' : ' matches in Chat') : 'No loaded matches'}</h3>
          {hits.slice(0, 8).map(hit => <button key={hit.key} {...tour('hit')} onClick={() => reveal(hit.key, hit.pair)}>
            {hit.pair ? thumbnail(hit.pair) : <WorkbenchIcon name="Chat" small />}
            <span>{hit.pair && <small>{targetName(hit.pair)} · Local comparison #{pairs.indexOf(hit.pair) + 1}</small>}{highlighted(hit.text, needle)}</span>
          </button>)}
          <p>Searching loaded messages and all saved comparisons.{hits.length > 8 ? ' Showing the first 8.' : ''}</p>
          {reader.history.before && <EarlierMessages reader={reader} fallback={earlierFallback} />}
          {reader.earlierFailed && <FieldError id="conversation-earlier-error">Could not load earlier messages. Try again.</FieldError>}
        </section>}
      </div>
    </>,
    timeline: <div ref={timeline} className="conversation-timeline">
      <HistoryControls reader={reader} hideEarlier={showing} earlierFallback={earlierFallback} />
      {earlier.length > 0 && <section className="conversation-phase" hidden={filter === 'Issues' && !earlier.some(pair => attention(pair).length)}>
        <h3>Earlier comparisons</h3>
        {earlier.map(pair => <div key={pair.key} hidden={filter === 'Issues' && !attention(pair).length}>{comparison(pair)}</div>)}
      </section>}
      {runs.map(({ list, key, newPair }) => {
        const phase = list[0]!.phase;
        const visible = list.filter(matches);
        const heading = phase ? phaseNames[phase] : undefined;
        const open = newPair || isOpen(key, true) || list.some(row => row.key === highlight ||
          (row.kind === 'comparison' && row.comparison.methods.some(method => highlight === 'method:' + method.member.jobId
            || method.activity.some(item => highlight === 'entry:' + item.sequence))));
        return <section key={key} className="conversation-phase" hidden={!visible.length}>
          {heading && <button className="conversation-phase-heading" data-chat-anchor={key} aria-expanded={open}
            onClick={event => { setHighlight(undefined); toggleAt(event, key, !open); }}>
            <WorkbenchIcon name={open ? 'down' : 'right'} small /><strong>{heading}</strong>
            <span>{visible.length} entries</span>
          </button>}
          <div className="conversation-phase-entries" hidden={!open}>{list.flatMap((row, index) => {
            if (row.kind === 'comparison') return [<div key={row.key} hidden={!matches(row)}>{comparison(row.comparison)}</div>];
            if (list[index - 1]?.kind === 'entry') return [];
            const end = list.findIndex((item, next) => next > index && item.kind === 'comparison');
            return activity(list.slice(index, end < 0 ? undefined : end)
              .filter((item): item is Entry => item.kind === 'entry' && matches(item)));
          })}</div>
        </section>;
      })}
    </div>,
  };
}

function rowsForPair(pair: ConversationComparison, entries: ConversationEntry[]) {
  return entries.filter((row): row is Entry => row.kind === 'entry' &&
    row.entry.comparisonId === pair.receipt.request.actionId && row.entry.message.kind !== 'issue');
}
