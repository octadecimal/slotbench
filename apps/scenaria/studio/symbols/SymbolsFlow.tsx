import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import {
  GamePlan, SymbolLook, validateSymbolShape,
  type BuiltScene, type GamePlanSymbol,
} from '../../../../libs/scenaria/contracts/index.ts';
import { sceneView } from '../../../../libs/scenaria/renderer/index.ts';
import { Button, Dot, Field, FieldError, MenuKey, SelectField, segmentedClassName } from '../../../../libs/scenaria/ui/index.tsx';
import { request } from '../home/http.ts';
import type { SceneController } from '../scene/controller.ts';
import type { Inspection } from '../scene/Canvas.tsx';
import type { DocumentSession } from '../live/session.ts';
import { WorkbenchIcon } from '../Workbench.tsx';
import { SymbolTilePreview } from './SymbolTilePreview.tsx';
import {
  applyPreviewSymbols,
  buildSceneSymbolsAndGrid,
  fetchPlanStatus,
  fetchSteps,
  FORM_OPTIONS,
  lookLineToOutlineOption,
  OUTLINE_OPTIONS,
  outlineOptionToLookLine,
  postSymbolPlan,
  parseRetrySetTarget,
  requestMoreSheetTries,
  retryFailedSetTry,
  startSymbolSheetJob,
  type PlanStatus,
  type SetSymbolCandidate,
  type StepSummaryView,
  type StepTryPiece,
} from './types.ts';
import './symbols.css';

export type SymbolsMode = 'scene' | 'names' | 'wait' | 'look' | 'check';

interface DraftSymbol {
  id: string;
  name: string;
  shape?: string;
  userShape?: boolean;
  proposedByAgent?: boolean;
  why?: string;
  better?: string;
}

interface DraftLook {
  style: string;
  line: '' | (typeof OUTLINE_OPTIONS)[number];
  form: '' | (typeof FORM_OPTIONS)[number];
  material: string;
  light: string;
}

const PendingRetrySchema = z.strictObject({
  symbolId: z.string(),
  previousFirstJobId: z.string().optional(),
  retryFirstJobId: z.string().optional(),
  preserved: z.array(z.tuple([
    z.string(),
    z.strictObject({
      symbolId: z.string(),
      name: z.string(),
      jobId: z.string(),
      variantId: z.string(),
      pieceIndex: z.int(),
      finishedId: z.string(),
      shadowId: z.string(),
      dimensions: z.strictObject({ width: z.int().positive(), height: z.int().positive() }),
    }),
  ])),
});

interface PendingRetry {
  symbolId: string;
  previousFirstJobId: string | undefined;
  retryFirstJobId: string | undefined;
  preserved: Map<string, SetSymbolCandidate>;
}

interface SetTryData {
  setNumber: number;
  tryIndex: number;
  jobId: string;
  firstJobId: string;
  status: 'ready' | 'failed' | 'busy' | 'queued' | 'paused' | 'interrupted';
  variantId?: string;
  reason?: string;
  pieces: StepTryPiece[];
  symbolNames: string[];
  assignments: Map<string, StepTryPiece>;
}

const DEFAULT_SYMBOL_IDS = ['symbol-1', 'symbol-2', 'symbol-3', 'symbol-4', 'symbol-5', 'symbol-6'] as const;

const STAND_IN_SVGS = [
  <svg key="sun" className="art" viewBox="-60 -60 120 120" aria-hidden="true"><circle r="24" fill="#ffac3c" /></svg>,
  <svg key="moon" className="art" viewBox="-60 -60 120 120" aria-hidden="true"><path d="M8-28A29 29 0 1 0 29 0 24 24 0 0 1 8-28Z" fill="#a5cbff" /></svg>,
  <svg key="star" className="art" viewBox="-60 -60 120 120" aria-hidden="true"><polygon points="0,-32 9,-10 32,-10 14,5 21,28 0,15 -21,28 -14,5 -32,-10 -9,-10" fill="#ffef9d" /></svg>,
];

function emptyDraftSymbols(scene: BuiltScene): DraftSymbol[] {
  const existing = scene.symbols ?? [];
  return DEFAULT_SYMBOL_IDS.map((id, i) => ({
    id: existing[i]?.id ?? id,
    name: existing[i]?.name ?? '',
  }));
}

function emptyDraftLook(): DraftLook {
  return { style: '', line: '', form: '', material: '', light: '' };
}

function autoAssignPieces(
  pieces: readonly StepTryPiece[],
  symbolIds: readonly string[],
): Map<string, StepTryPiece> {
  const map = new Map<string, StepTryPiece>();
  for (let i = 0; i < Math.min(pieces.length, symbolIds.length); i++) {
    const id = symbolIds[i]!;
    const piece = pieces[i]!;
    map.set(id, piece);
  }
  return map;
}

export function useSymbolsFlow({
  projectId,
  csrf,
  scene,
  conceptId,
  conceptPrompt,
  wholeGame,
  controller,
  document,
  signal,
  onApplied,
}: {
  projectId: string;
  csrf: string;
  scene: BuiltScene;
  conceptId: string | undefined;
  conceptPrompt: string;
  wholeGame: boolean;
  controller: SceneController;
  document: DocumentSession;
  signal: AbortSignal;
  onApplied?: () => void;
}) {
  const [mode, setMode] = useState<SymbolsMode>('scene');
  const [steps, setSteps] = useState<StepSummaryView[]>([]);
  const [planStatus, setPlanStatus] = useState<PlanStatus>();
  const [draftSymbols, setDraftSymbols] = useState<DraftSymbol[]>(() => emptyDraftSymbols(scene));
  const [draftLook, setDraftLook] = useState<DraftLook>(emptyDraftLook);
  const [lookSourceNote, setLookSourceNote] = useState('');
  const [agentBusy, setAgentBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [actionError, setActionError] = useState('');
  const [activeSet, setActiveSet] = useState<number>(1);
  const [activeSymbolId, setActiveSymbolId] = useState<string | null>(null);
  const [closeUp, setCloseUp] = useState(false);
  const [picks, setPicks] = useState<Map<string, SetSymbolCandidate>>(new Map());
  const [customAssignments, setCustomAssignments] = useState<Map<string, Map<string, StepTryPiece>>>(new Map());
  const [checkSetNumber, setCheckSetNumber] = useState<number>(1);
  const [appliedState, setAppliedState] = useState<{ beforeRevisionId: string; appliedRevisionId?: string; summary: string } | null>(null);
  const [artworkTick, setArtworkTick] = useState(0);
  const [spin, setSpin] = useState(false);
  const proposedOnce = useRef(false);
  const hydratedStepRef = useRef<string | undefined>(undefined);
  const lookSeqRef = useRef(0);
  const suggestSeqRef = useRef(0);
  const checkSeqRef = useRef(0);
  const agentBusyCountRef = useRef(0);
  const beginAgentBusy = useCallback(() => {
    agentBusyCountRef.current += 1;
    setAgentBusy(true);
  }, []);
  const endAgentBusy = useCallback(() => {
    agentBusyCountRef.current = Math.max(0, agentBusyCountRef.current - 1);
    if (agentBusyCountRef.current === 0) setAgentBusy(false);
  }, []);
  const checkedNamesKeyRef = useRef('');
  const draftSymbolsRef = useRef(draftSymbols);
  draftSymbolsRef.current = draftSymbols;
  const retryStorageKey = `scenaria:pendingRetry:${projectId}`;
  const [pendingSingleRetry, setPendingSingleRetry] = useState<PendingRetry | null>(() => {
    if (!wholeGame) return null;
    try {
      const raw = sessionStorage.getItem(retryStorageKey);
      if (!raw) return null;
      const parsed = PendingRetrySchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      return {
        symbolId: parsed.data.symbolId,
        previousFirstJobId: parsed.data.previousFirstJobId,
        retryFirstJobId: parsed.data.retryFirstJobId,
        preserved: new Map(parsed.data.preserved),
      };
    } catch {
      return null;
    }
  });
  const persistPendingRetry = useCallback((next: PendingRetry | null) => {
    setPendingSingleRetry(next);
    if (!wholeGame) return;
    try {
      if (!next) {
        sessionStorage.removeItem(retryStorageKey);
      } else {
        sessionStorage.setItem(retryStorageKey, JSON.stringify({
          symbolId: next.symbolId,
          ...(next.previousFirstJobId !== undefined && { previousFirstJobId: next.previousFirstJobId }),
          ...(next.retryFirstJobId !== undefined && { retryFirstJobId: next.retryFirstJobId }),
          preserved: [...next.preserved.entries()],
        }));
      }
    } catch {
      // Ignore storage errors in restricted environments.
    }
  }, [retryStorageKey, wholeGame]);
  const [picksBaseSet, setPicksBaseSet] = useState<number | null>(null);

  const [openRouterConsented, setOpenRouterConsented] = useState(false);

  const agentSource = useMemo<'subscription' | 'openrouter' | null>(() => {
    if (!planStatus) return null;
    if (planStatus.subscription.enabled && planStatus.subscription.installed) return 'subscription';
    if (planStatus.openrouter.hasKey && openRouterConsented) return 'openrouter';
    return null;
  }, [planStatus, openRouterConsented]);

  const reloadSteps = useCallback(async () => {
    if (!wholeGame) return;
    try {
      const list = await fetchSteps(projectId, signal);
      setSteps(list.filter(s => s.step === 'symbol-sheet'));
    } catch (err) {
      if (signal.aborted) return;
      setActionError(err instanceof Error ? err.message : 'Could not load symbol sets.');
    }
  }, [projectId, signal, wholeGame]);

  useEffect(() => {
    if (!wholeGame) return;
    void reloadSteps();
    void fetchPlanStatus(signal)
      .then(setPlanStatus)
      .catch(err => {
        if (!signal.aborted) {
          setActionError(err instanceof Error ? err.message : 'Could not check planning status.');
        }
      });
  }, [wholeGame, reloadSteps, signal]);

  const latestStep = steps.at(-1);
  const latestPlan = useMemo(() => GamePlan.safeParse(latestStep?.plan).data, [latestStep]);

  // Hydrate draftSymbols and draftLook from the saved step after reload.
  useEffect(() => {
    if (!latestStep || hydratedStepRef.current === latestStep.firstJobId) return;
    hydratedStepRef.current = latestStep.firstJobId;
    if (latestPlan) {
      const ids = latestPlan.conceptSymbols ?? latestPlan.symbols.slice(0, 6).map(s => s.id);
      const byId = new Map(latestPlan.symbols.map(s => [s.id, s]));
      setDraftSymbols(ids.map(id => {
        const s = byId.get(id);
        return {
          id,
          name: s?.name ?? '',
          ...(s?.shape !== undefined && { shape: s.shape, userShape: true }),
        };
      }));
    }
    const savedLook = latestStep.look ?? (() => {
      for (const job of latestStep.jobs) {
        if (!job.details) continue;
        for (const d of Object.values(job.details)) {
          if (d.look) return d.look;
        }
      }
      return undefined;
    })();
    if (savedLook) {
      const formParsed = z.enum(FORM_OPTIONS).safeParse(savedLook.form).data ?? '';
      setDraftLook({
        style: savedLook.style,
        line: lookLineToOutlineOption(savedLook.line),
        form: formParsed,
        material: savedLook.material,
        light: savedLook.light,
      });
      proposedOnce.current = true;
    }
  }, [latestStep, latestPlan]);

  // Poll while any symbol-sheet job is non-terminal.
  const hasActiveJob = useMemo(() => {
    if (!latestStep) return false;
    return latestStep.jobs.some(j => !['completed', 'cancelled', 'blocked', 'failed'].includes(j.state));
  }, [latestStep]);

  useEffect(() => {
    if (!wholeGame || !hasActiveJob) return;
    const timer = setInterval(() => { void reloadSteps(); }, 1500);
    return () => clearInterval(timer);
  }, [wholeGame, hasActiveJob, reloadSteps]);

  // Flatten tries across jobs of the latest step into Set 1..N.
  // Dedicated failed-set retries (retrySet__<targetJobId>__<tryIndex>__...) replace their target slot in-place without phantom slots.
  const sets = useMemo<SetTryData[]>(() => {
    if (!latestStep) return [];
    const symbolIds = latestPlan?.symbols.slice(0, 6).map(s => s.id)
      ?? draftSymbols.map(s => s.id);
    const out: SetTryData[] = [];
    const slotByKey = new Map<string, number>();
    let counter = 0;

    const toSetData = (
      setNumber: number,
      job: StepSummaryView['jobs'][number],
      entry: StepSummaryView['jobs'][number]['tries'][number],
    ): SetTryData => {
      if (entry.status === 'ready') {
        const detail = job.details?.[entry.variantId];
        const pieces = detail?.pieces ?? [];
        const overrides = customAssignments.get(entry.variantId);
        const assignments = overrides ?? autoAssignPieces(pieces, symbolIds);
        return {
          setNumber,
          tryIndex: entry.index,
          jobId: job.id,
          firstJobId: latestStep.firstJobId,
          status: 'ready',
          variantId: entry.variantId,
          pieces,
          symbolNames: detail?.symbolNames ?? draftSymbols.map(s => s.name),
          assignments,
        };
      }
      return {
        setNumber,
        tryIndex: entry.index,
        jobId: job.id,
        firstJobId: latestStep.firstJobId,
        status: 'failed',
        reason: entry.reason,
        pieces: [],
        symbolNames: draftSymbols.map(s => s.name),
        assignments: new Map(),
      };
    };

    for (const job of latestStep.jobs) {
      const retryTarget = parseRetrySetTarget(job.requestId);
      if (retryTarget) {
        const targetKey = `${retryTarget.targetJobId}:${retryTarget.tryIndex}`;
        const slotIdx = slotByKey.get(targetKey);
        if (slotIdx !== undefined) {
          const existing = out[slotIdx]!;
          const entry = job.tries[0];
          if (!entry && job.state === 'cancelled') {
            continue;
          }
          const updated: SetTryData = entry
            ? toSetData(existing.setNumber, job, entry)
            : {
                setNumber: existing.setNumber,
                tryIndex: 1,
                jobId: job.id,
                firstJobId: latestStep.firstJobId,
                status: job.state === 'interrupted' ? 'interrupted'
                  : job.state === 'paused' ? 'paused'
                  : ['queued', 'waiting', 'running'].includes(job.state) ? 'busy'
                  : 'failed',
                ...(job.warning && { reason: job.warning }),
                pieces: [],
                symbolNames: draftSymbols.map(s => s.name),
                assignments: new Map(),
              };
          out[slotIdx] = updated;
          slotByKey.set(`${job.id}:1`, slotIdx);
        }
        continue;
      }

      for (const entry of job.tries) {
        counter += 1;
        const idx = out.length;
        out.push(toSetData(counter, job, entry));
        slotByKey.set(`${job.id}:${entry.index}`, idx);
      }
      const remaining = 3 - job.tries.length;
      if (remaining > 0) {
        const jobStatus = job.state === 'interrupted' ? 'interrupted'
          : job.state === 'paused' ? 'paused'
          : ['queued', 'waiting', 'running'].includes(job.state) ? 'busy'
          : 'failed';
        for (let r = 0; r < remaining; r++) {
          counter += 1;
          const tryIndex = job.tries.length + r + 1;
          const idx = out.length;
          out.push({
            setNumber: counter,
            tryIndex,
            jobId: job.id,
            firstJobId: latestStep.firstJobId,
            status: r === 0 ? jobStatus : (jobStatus === 'busy' ? 'queued' : jobStatus),
            ...(job.warning && { reason: job.warning }),
            pieces: [],
            symbolNames: draftSymbols.map(s => s.name),
            assignments: new Map(),
          });
          slotByKey.set(`${job.id}:${tryIndex}`, idx);
        }
      }
    }
    return out;
  }, [latestStep, draftSymbols, customAssignments]);

  // Preload finished/shadow RGBA images for ready sets so Canvas and previews render immediately.
  useEffect(() => {
    if (!wholeGame || sets.length === 0) return;
    let active = true;
    const loads: Promise<void>[] = [];
    for (const set of sets) {
      if (set.status !== 'ready') continue;
      for (const piece of set.pieces) {
        loads.push(
          document.image(piece.finishedId, piece.dimensions).catch(err => {
            if (!signal.aborted) {
              setActionError(err instanceof Error ? err.message : 'Could not load symbol picture.');
            }
          }),
          document.image(piece.shadowId, piece.dimensions).catch(err => {
            if (!signal.aborted) {
              setActionError(err instanceof Error ? err.message : 'Could not load symbol shadow.');
            }
          }),
        );
      }
    }
    if (loads.length > 0) {
      void Promise.all(loads).then(() => {
        if (active && !signal.aborted) setArtworkTick(t => t + 1);
      });
    }
    return () => { active = false; };
  }, [wholeGame, sets, document, signal]);

  useEffect(() => {
    if (!appliedState) return;
    if (appliedState.appliedRevisionId === undefined && scene.revisionId !== appliedState.beforeRevisionId) {
      setAppliedState({ ...appliedState, appliedRevisionId: scene.revisionId });
    } else if (appliedState.appliedRevisionId !== undefined && scene.revisionId !== appliedState.appliedRevisionId) {
      setAppliedState(null);
    }
  }, [appliedState, scene.revisionId]);

  const orderedSymbolIds = useMemo(() => {
    if (latestPlan) return latestPlan.conceptSymbols ?? latestPlan.symbols.slice(0, 6).map(s => s.id);
    return draftSymbols.map(s => s.id);
  }, [latestPlan, draftSymbols]);

  const symbolNameById = useMemo(() => {
    const map = new Map<string, string>();
    if (latestPlan) {
      for (const s of latestPlan.symbols) map.set(s.id, s.name);
    } else {
      for (const s of draftSymbols) map.set(s.id, s.name || s.id);
    }
    return map;
  }, [latestPlan, draftSymbols]);

  const candidatesForSet = useCallback((setNum: number): Map<string, SetSymbolCandidate> => {
    const target = sets.find(s => s.setNumber === setNum && s.status === 'ready');
    const next = new Map<string, SetSymbolCandidate>();
    if (!target || !target.variantId) return next;
    for (const id of orderedSymbolIds) {
      const piece = target.assignments.get(id);
      if (!piece) continue;
      next.set(id, {
        symbolId: id,
        name: symbolNameById.get(id) ?? id,
        jobId: target.jobId,
        variantId: target.variantId,
        pieceIndex: piece.index,
        finishedId: piece.finishedId,
        shadowId: piece.shadowId,
        dimensions: piece.dimensions,
      });
    }
    return next;
  }, [sets, orderedSymbolIds, symbolNameById]);

  // Browsing switches which set is previewed on the reels without overwriting adopted picks.
  const browseSet = useCallback((setNum: number) => {
    setActiveSet(setNum);
    setActiveSymbolId(null);
  }, []);

  // Keyboard shortcuts 0..9 in look mode
  useEffect(() => {
    if (mode !== 'look') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      if (/^[0-9]$/.test(e.key)) {
        const num = Number(e.key);
        if (num === 0 || sets.some(s => s.setNumber === num && s.status === 'ready')) {
          browseSet(num);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, sets, browseSet]);

  const proposeLookIfNeeded = useCallback(async () => {
    if (proposedOnce.current || !agentSource || !conceptPrompt) return;
    proposedOnce.current = true;
    const seq = ++lookSeqRef.current;
    beginAgentBusy();
    try {
      const reply = await postSymbolPlan(projectId, csrf, {
        mode: 'look',
        conceptPrompt,
        ...(conceptId && { conceptId }),
        source: agentSource,
      }, signal);
      if (lookSeqRef.current !== seq) return;
      if (reply.look) {
        setDraftLook(prev => ({
          style: prev.style || reply.look!.style,
          line: prev.line || reply.look!.line,
          form: prev.form || reply.look!.form,
          material: prev.material || reply.look!.material,
          light: prev.light || reply.look!.light,
        }));
        setLookSourceNote(
          reply.usedImage
            ? 'Scenaria read this from your picture and your words. The symbols are painted the same way, so put right what is wrong.'
            : 'Proposed from the scene text alone; this source cannot read pictures. Put right what is wrong.',
        );
      }
    } catch (err) {
      if (lookSeqRef.current === seq && !signal.aborted) {
        setLookSourceNote(err instanceof Error
          ? `Could not propose the look (${err.message}). Fill in each field below.`
          : 'Could not propose the look automatically. Fill in each field below.');
      }
    } finally {
      endAgentBusy();
    }
  }, [agentSource, conceptPrompt, conceptId, projectId, csrf, signal, beginAgentBusy, endAgentBusy]);

  useEffect(() => {
    if (mode === 'names' && agentSource && !proposedOnce.current) {
      void proposeLookIfNeeded();
    }
  }, [mode, agentSource, proposeLookIfNeeded]);

  const openNames = useCallback(async () => {
    setFormError('');
    setActionError('');
    setMode('names');
    if (!proposedOnce.current && agentSource && conceptPrompt) {
      await proposeLookIfNeeded();
    } else if (!agentSource) {
      setLookSourceNote('No agent is available. Choose outlines and shapes, and write the style, material and light.');
    }
  }, [agentSource, conceptPrompt, proposeLookIfNeeded]);

  const suggestSix = useCallback(async () => {
    if (!agentSource) return;
    const seq = ++suggestSeqRef.current;
    beginAgentBusy();
    setFormError('');
    try {
      const reply = await postSymbolPlan(projectId, csrf, {
        mode: 'suggest',
        conceptPrompt: conceptPrompt || 'Slot game scene',
        ...(conceptId && { conceptId }),
        source: agentSource,
        symbols: draftSymbolsRef.current.map(s => ({
          id: s.id,
          name: s.name,
          ...(s.shape !== undefined && { shape: s.shape }),
        })),
        userShapes: draftSymbolsRef.current.filter(s => s.userShape).map(s => s.id),
      }, signal);
      if (suggestSeqRef.current !== seq) return;
      if (reply.symbols) {
        setDraftSymbols(prev => reply.symbols!.map((s, i) => {
          const old = prev[i];
          if (old?.userShape) {
            return { ...old, name: s.name };
          }
          return {
            id: s.id,
            name: s.name,
            ...(s.shape !== undefined && { shape: s.shape, proposedByAgent: true }),
          };
        }));
        checkedNamesKeyRef.current = reply.symbols.map(s => s.name.trim()).join('\0');
      }
    } catch (err) {
      if (suggestSeqRef.current === seq && !signal.aborted) {
        setFormError(err instanceof Error ? err.message : 'Could not suggest six symbols right now. You can type them yourself.');
      }
    } finally {
      endAgentBusy();
    }
  }, [agentSource, projectId, csrf, conceptPrompt, conceptId, signal, beginAgentBusy, endAgentBusy]);

  const checkNamesWithAgent = useCallback(async (): Promise<DraftSymbol[]> => {
    const currentDraft = draftSymbolsRef.current;
    if (!agentSource) return currentDraft;
    if (currentDraft.some(s => !s.name.trim())) return currentDraft;
    const namesKey = currentDraft.map(s => s.name.trim()).join('\0');
    if (checkedNamesKeyRef.current === namesKey) return currentDraft;
    const seq = ++checkSeqRef.current;
    const sentNames = new Map(currentDraft.map(s => [s.id, s.name.trim()]));
    beginAgentBusy();
    try {
      const reply = await postSymbolPlan(projectId, csrf, {
        mode: 'check',
        conceptPrompt: conceptPrompt || 'Slot game scene',
        ...(conceptId && { conceptId }),
        source: agentSource,
        symbols: currentDraft.map(s => ({
          id: s.id,
          name: s.name.trim(),
          ...(s.shape !== undefined && { shape: s.shape }),
        })),
        userShapes: currentDraft.filter(s => s.userShape).map(s => s.id),
      }, signal);
      if (checkSeqRef.current !== seq) return draftSymbolsRef.current;
      checkedNamesKeyRef.current = namesKey;
      if (reply.notes) {
        const byId = new Map(reply.notes.map(n => [n.id, n]));
        const applyNotes = (list: DraftSymbol[]) => list.map(s => {
          if (s.name.trim() !== sentNames.get(s.id)) return s;
          const note = byId.get(s.id);
          if (!note) return s;
          return {
            ...s,
            ...(note.why && { why: note.why }),
            ...(note.better && { better: note.better }),
            ...(!s.userShape && s.shape === undefined && note.proposedShape !== undefined && {
              shape: note.proposedShape,
              proposedByAgent: true,
            }),
          };
        });
        const updated = applyNotes(draftSymbolsRef.current);
        setDraftSymbols(applyNotes);
        return updated;
      }
      return draftSymbolsRef.current;
    } catch {
      // Rule check is advisory and never blocks painting.
      return draftSymbolsRef.current;
    } finally {
      endAgentBusy();
    }
  }, [agentSource, projectId, csrf, conceptPrompt, conceptId, signal, beginAgentBusy, endAgentBusy]);

  const submitPaint = useCallback(async (onlySymbolId?: string) => {
    setFormError('');
    setActionError('');
    const reportErr = (msg: string) => {
      if (onlySymbolId) setActionError(msg);
      else setFormError(msg);
    };

    const missingLook: string[] = [];
    if (!draftLook.style.trim()) missingLook.push('Style');
    if (!draftLook.line) missingLook.push('Outlines');
    if (!draftLook.form) missingLook.push('Shapes');
    if (!draftLook.material.trim()) missingLook.push('Material');
    if (!draftLook.light.trim()) missingLook.push('Light');
    if (missingLook.length > 0) {
      reportErr(`Fill in ${missingLook.join(', ')} before painting.`);
      return;
    }

    const emptyNames = draftSymbols.filter(s => !s.name.trim());
    if (emptyNames.length > 0) {
      reportErr('Enter a name for all six symbols.');
      return;
    }
    const lowerNames = draftSymbols.map(s => s.name.trim().toLowerCase());
    if (new Set(lowerNames).size !== 6) {
      reportErr('All six symbol names must be distinct.');
      return;
    }
    for (const s of draftSymbols) {
      if (s.shape !== undefined && s.shape.trim() !== '') {
        const checked = validateSymbolShape(s.shape, s.name);
        if (!checked.ok) {
          reportErr(checked.message);
          return;
        }
      }
    }

    if (!conceptId) {
      reportErr('This scene has no source concept to match.');
      return;
    }

    const checkedSymbols = (!onlySymbolId && agentSource)
      ? await checkNamesWithAgent()
      : draftSymbols;

    const lookParsed = SymbolLook.safeParse({
      style: draftLook.style.trim(),
      line: outlineOptionToLookLine(draftLook.line),
      form: draftLook.form,
      material: draftLook.material.trim(),
      light: draftLook.light.trim(),
    });
    if (!lookParsed.success) {
      reportErr(lookParsed.error.issues[0]?.message ?? 'Check the look fields.');
      return;
    }

    const planSymbolsList: GamePlanSymbol[] = checkedSymbols.map(s => ({
      id: s.id,
      name: s.name.trim(),
      ...(s.shape !== undefined && s.shape.trim() !== '' && { shape: s.shape.trim() }),
    }));
    const plan = GamePlan.parse({
      placeAndMood: conceptPrompt || 'Slot game scene',
      title: scene.sceneId,
      grid: { columns: scene.grid.columns, rows: scene.grid.rows },
      windows: 'columns',
      bonusLook: false,
      symbols: planSymbolsList,
      conceptSymbols: planSymbolsList.map(s => s.id),
    });

    let pendingRetryDraft: PendingRetry | null = null;
    if (onlySymbolId) {
      const savedPicks = new Map<string, SetSymbolCandidate>();
      for (const sym of scene.symbols ?? []) {
        const variant = scene.variants.find(v => v.id === sym.variantId);
        if (!variant) continue;
        savedPicks.set(sym.id, {
          symbolId: sym.id,
          name: sym.name,
          jobId: latestStep?.firstJobId ?? '',
          variantId: sym.variantId,
          pieceIndex: 0,
          finishedId: sym.variantId,
          shadowId: sym.shadow?.variantId ?? sym.variantId,
          dimensions: variant.crop.output,
        });
      }
      const basePicks = picks.size > 0 && picksBaseSet === activeSet
        ? new Map(picks)
        : (savedPicks.size > 0
          ? savedPicks
          : (activeSet > 0 ? candidatesForSet(activeSet) : new Map<string, SetSymbolCandidate>()));
      basePicks.delete(onlySymbolId);
      pendingRetryDraft = {
        symbolId: onlySymbolId,
        previousFirstJobId: latestStep?.firstJobId,
        retryFirstJobId: undefined,
        preserved: basePicks,
      };
      persistPendingRetry(pendingRetryDraft);
    } else {
      persistPendingRetry(null);
      setPicks(new Map());
      setPicksBaseSet(null);
    }

    try {
      const startedJob = await startSymbolSheetJob(projectId, csrf, {
        requestId: crypto.randomUUID(),
        sourceId: conceptId,
        plan,
        look: lookParsed.data,
        boardState: 'empty_reels',
        hasFigure: scene.hierarchy.elements.some(e => e.kind === 'prop'),
        boardOpening: scene.grid.opening,
      }, signal);
      if (pendingRetryDraft) {
        persistPendingRetry({ ...pendingRetryDraft, retryFirstJobId: startedJob.id });
        setPicks(new Map());
        setPicksBaseSet(null);
      }
      await reloadSteps();
      setMode('wait');
    } catch (err) {
      persistPendingRetry(null);
      reportErr(err instanceof Error ? err.message : 'Could not start symbol painting.');
    }
  }, [
    draftLook, draftSymbols, conceptId, agentSource, checkNamesWithAgent,
    conceptPrompt, scene, picks, picksBaseSet, candidatesForSet, activeSet, latestStep,
    projectId, csrf, signal, reloadSteps, persistPendingRetry,
  ]);

  const requestMore = useCallback(async () => {
    if (!latestStep) return;
    setActionError('');
    try {
      const lastJob = latestStep.jobs.at(-1)!;
      await requestMoreSheetTries(projectId, lastJob.id, csrf, crypto.randomUUID(), signal);
      await reloadSteps();
      setMode('wait');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not request three more sets.');
    }
  }, [latestStep, projectId, csrf, signal, reloadSteps]);

  const retryFailedSet = useCallback(async (jobId: string, tryIndex: number) => {
    setActionError('');
    try {
      await retryFailedSetTry(projectId, jobId, csrf, { requestId: crypto.randomUUID(), tryIndex }, signal);
      await reloadSteps();
      setMode('wait');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not retry that set.');
    }
  }, [projectId, csrf, signal, reloadSteps]);

  const savedScenePicks = useMemo(() => {
    const map = new Map<string, SetSymbolCandidate>();
    for (const sym of scene.symbols ?? []) {
      const variant = scene.variants.find(v => v.id === sym.variantId);
      if (!variant) continue;
      map.set(sym.id, {
        symbolId: sym.id,
        name: sym.name,
        jobId: latestStep?.firstJobId ?? '',
        variantId: sym.variantId,
        pieceIndex: 0,
        finishedId: sym.variantId,
        shadowId: sym.shadow?.variantId ?? sym.variantId,
        dimensions: variant.crop.output,
      });
    }
    return map;
  }, [scene.symbols, scene.variants, latestStep?.firstJobId]);

  const isSingleRetryActive = useMemo(() => {
    if (!pendingSingleRetry || !latestStep) return false;
    return pendingSingleRetry.retryFirstJobId !== undefined
      ? latestStep.firstJobId === pendingSingleRetry.retryFirstJobId
      : latestStep.firstJobId !== pendingSingleRetry.previousFirstJobId;
  }, [pendingSingleRetry, latestStep]);

  const hasTodayEdits = activeSet === 0 && picks.size > 0 && picksBaseSet === 0;

  const displayedPicks = useMemo(() => {
    if (activeSet === 0) {
      return hasTodayEdits ? picks : savedScenePicks;
    }
    const setCandidates = candidatesForSet(activeSet);
    if (isSingleRetryActive && pendingSingleRetry) {
      const merged = new Map(pendingSingleRetry.preserved);
      const retried = setCandidates.get(pendingSingleRetry.symbolId);
      if (retried) merged.set(pendingSingleRetry.symbolId, retried);
      if (picks.size > 0 && picksBaseSet === activeSet) {
        for (const [id, c] of picks) merged.set(id, c);
      }
      return merged;
    }
    if (picks.size === 0 || (picksBaseSet !== null && picksBaseSet !== activeSet)) return setCandidates;
    const merged = new Map(setCandidates);
    for (const [id, c] of picks) merged.set(id, c);
    return merged;
  }, [activeSet, hasTodayEdits, picks, savedScenePicks, candidatesForSet, isSingleRetryActive, pendingSingleRetry, picksBaseSet]);

  const applyPicksToScene = useCallback(async () => {
    if (!latestStep || hasActiveJob) return;
    if (activeSet === 0 && !hasTodayEdits) return;
    const effective = displayedPicks;
    if (effective.size === 0) return;
    setActionError('');
    const reels = scene.hierarchy.elements.find(e => e.kind === 'reels');
    if (!reels) return;

    try {
      const { symbols, gridSymbols, variants } = buildSceneSymbolsAndGrid(scene, orderedSymbolIds, effective);
      await Promise.all(variants.map(v => document.variant(v)));
      const reviewPromise = controller.applyReviewed(scene.revisionId, {
        target: reels.id,
        edit: {
          type: 'SetSymbols',
          symbols,
          grid: { columns: scene.grid.columns, rows: scene.grid.rows, symbols: gridSymbols },
          variants,
        },
      });
      if (!reviewPromise || !(await reviewPromise)) {
        setActionError('Could not apply symbols. The scene may have changed or is locked.');
        return;
      }

      const setCounts = new Map<string, number>();
      for (const c of effective.values()) {
        const setObj = sets.find(s => s.variantId === c.variantId);
        const label = setObj ? `Set ${setObj.setNumber}` : 'New set';
        setCounts.set(label, (setCounts.get(label) ?? 0) + 1);
      }
      const primaryLabel = [...setCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'New symbols';
      setAppliedState({
        beforeRevisionId: scene.revisionId,
        summary: `${primaryLabel} applied (${effective.size} of ${orderedSymbolIds.length} symbols). Nothing else in the picture changed.`,
      });
      persistPendingRetry(null);
      setPicks(new Map());
      setPicksBaseSet(null);
      setMode('scene');
      onApplied?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not apply symbols. The scene may have changed.');
    }
  }, [latestStep, hasActiveJob, activeSet, hasTodayEdits, displayedPicks, scene, orderedSymbolIds, document, controller, sets, persistPendingRetry, onApplied]);

  const previewScene = useMemo(() => {
    if (mode !== 'look' || (activeSet === 0 && !hasTodayEdits)) return scene;
    return applyPreviewSymbols(scene, orderedSymbolIds, displayedPicks);
  }, [mode, activeSet, hasTodayEdits, scene, orderedSymbolIds, displayedPicks]);

  const inspection = useMemo<Inspection | undefined>(() => {
    if (mode !== 'look') return undefined;
    const { size } = previewScene.layouts.landscape;
    const opening = previewScene.grid.opening;
    const padX = Math.max(24, Math.round(opening.width * 0.08));
    const padY = Math.max(24, Math.round(opening.height * 0.08));
    const crop = closeUp
      ? {
          x: Math.max(0, opening.x - padX),
          y: Math.max(0, opening.y - padY),
          width: Math.min(size.width, opening.width + padX * 2),
          height: Math.min(size.height, opening.height + padY * 2),
        }
      : { x: 0, y: 0, width: size.width, height: size.height };
    const statusText = spin ? 'Spin preview' : 'Not in the scene yet';
    const setNote = activeSet ? `Set ${activeSet} on your reels` : 'What the scene shows today';
    return {
      label: statusText,
      previewStatus: statusText,
      view: sceneView(previewScene, undefined, 0),
      spinScene: previewScene,
      allowSpin: true,
      hideReturnButton: true,
      crop,
      statusControls: (
        <>
          <span>{setNote}</span>
          <span className="wg-views">
            <div className={segmentedClassName()} role="group" aria-label="View">
              <button type="button" aria-pressed={!closeUp} onClick={() => setCloseUp(false)}>Whole scene</button>
              <button type="button" aria-pressed={closeUp} onClick={() => setCloseUp(true)}>Close up</button>
            </div>
          </span>
          <Button className="comparison-return" onClick={() => { setSpin(false); setMode('scene'); }}>Back to the scene</Button>
        </>
      ),
    };
  }, [mode, previewScene, closeUp, spin, activeSet, artworkTick]);

  const renderInspectorPanel = () => {
    const currentSyms = scene.symbols ?? [];
    return (
      <div className="scene-fields sy-own">
        <strong>Symbols</strong>
        {currentSyms.length > 0 ? (
          <>
            <ul className="sy-six">
              {currentSyms.map(sym => (
                <li key={sym.id}>
                  <img src={`/projects/${projectId}/files/${sym.variantId}`} alt={sym.name} />
                  <small>{sym.name}</small>
                </li>
              ))}
            </ul>
            <div className="scene-row">
              {sets.some(s => s.status === 'ready') && (
                <Button onClick={() => { browseSet(1); setMode('look'); }}>Change them</Button>
              )}
              <Button onClick={() => { void openNames(); }}>Paint new ones</Button>
            </div>
            {hasActiveJob && (
              <Button onClick={() => setMode('wait')}>View painting progress</Button>
            )}
            {!hasActiveJob && sets.some(s => s.status === 'failed' || s.status === 'interrupted') && (
              <Button onClick={() => setMode('wait')}>View painting status</Button>
            )}
          </>
        ) : (
          <>
            <ul className="sy-six">
              {['Sun', 'Moon', 'Star'].map((name, i) => (
                <li key={name}>{STAND_IN_SVGS[i]}<small>{name}</small></li>
              ))}
            </ul>
            <p>These three are stand-ins. They are the same in every scene.</p>
            <Button tone="primary" onClick={() => { void openNames(); }}>Paint symbols for this scene</Button>
            {hasActiveJob && (
              <Button onClick={() => setMode('wait')}>View painting progress</Button>
            )}
            {!hasActiveJob && sets.some(s => s.status === 'ready') && (
              <Button onClick={() => { browseSet(1); setMode('look'); }}>Look at the three sets</Button>
            )}
            {!hasActiveJob && sets.some(s => s.status === 'failed' || s.status === 'interrupted') && (
              <Button onClick={() => setMode('wait')}>View painting status</Button>
            )}
          </>
        )}
      </div>
    );
  };

  const renderLookInspector = () => {
    if (activeSymbolId) {
      const name = symbolNameById.get(activeSymbolId) ?? activeSymbolId;
      const current = displayedPicks.get(activeSymbolId);
      const draftSym = draftSymbols.find(s => s.id === activeSymbolId);
      const shapeVal = draftSym?.shape ?? '';
      return (
        <>
          <div className="wg-peek">
            <SymbolTilePreview scene={previewScene} artwork={document.artwork} preload={document.variant} width={560} height={464} />
          </div>
          <div className="wg-back">
            <Button tone="quiet" size="small" onClick={() => setActiveSymbolId(null)}>
              <WorkbenchIcon name="left" small />All six
            </Button>
          </div>
          <h3 className="workbench-selected-layer">{name}</h3>
          <div className="scene-fields">
            <div className="sy-large">
              {current
                ? <img src={`/projects/${projectId}/files/${current.finishedId}`} alt={name} />
                : STAND_IN_SVGS[0]}
            </div>
            <strong>Take it from</strong>
            <div className="wg-three sy-from">
              {sets.filter(s => s.status === 'ready').map(set => {
                const piece = set.assignments.get(activeSymbolId);
                const none = !piece;
                const pressed = current?.variantId === set.variantId && current?.pieceIndex === piece?.index;
                return (
                  <button
                    key={set.setNumber}
                    type="button"
                    aria-pressed={pressed}
                    disabled={none}
                    onClick={() => {
                      if (!piece || !set.variantId) return;
                      setPicksBaseSet(activeSet);
                      setPicks(prev => {
                        const base = prev.size > 0 && picksBaseSet === activeSet
                          ? prev
                          : isSingleRetryActive
                            ? displayedPicks
                            : (activeSet > 0 ? candidatesForSet(activeSet) : savedScenePicks);
                        const next = new Map(base);
                        next.set(activeSymbolId, {
                          symbolId: activeSymbolId,
                          name,
                          jobId: set.jobId,
                          variantId: set.variantId!,
                          pieceIndex: piece.index,
                          finishedId: piece.finishedId,
                          shadowId: piece.shadowId,
                          dimensions: piece.dimensions,
                        });
                        return next;
                      });
                    }}
                  >
                    {none
                      ? <svg className="art" viewBox="-60 -60 120 120"><path d="M-18 0H18" stroke="currentColor" strokeWidth="4" opacity=".5" /></svg>
                      : <img src={`/projects/${projectId}/files/${piece.finishedId}`} alt={`${name} in Set ${set.setNumber}`} />}
                    <small>{none ? 'Not there' : `Set ${set.setNumber}`}</small>
                  </button>
                );
              })}
            </div>
            <p>The other five stay as they are.</p>
            <strong>Not what you meant?</strong>
            <p>Say what its outline looks like, then try again.</p>
            <div className="sy-shape">
              <label htmlFor="swap-shape">shaped like</label>
              <Field
                id="swap-shape"
                value={shapeVal}
                placeholder="a few words"
                maxLength={120}
                onChange={e => {
                  const val = e.target.value;
                  setDraftSymbols(prev => prev.map(s => s.id === activeSymbolId ? { ...s, shape: val, userShape: true } : s));
                }}
              />
            </div>
            {actionError && <FieldError id="swap-shape-error">{actionError}</FieldError>}
            <Button onClick={() => { void submitPaint(activeSymbolId); }}>Try this one again</Button>
          </div>
        </>
      );
    }

    const mixed = displayedPicks.size > 0 && (
      isSingleRetryActive
      || hasTodayEdits
      || new Set([...displayedPicks.values()].map(p => p.variantId)).size > 1
    );
    return (
      <>
        <h3 className="workbench-selected-layer">
          {activeSet ? `Set ${activeSet}` : 'Today'}
          {mixed && <small>changed by you</small>}
        </h3>
        <div className="scene-fields">
          <p>{activeSet ? 'Click a symbol to see it large, or to take it from another set.' : 'Click a symbol to take just that one from a set, or pick a whole set below.'}</p>
          <ul className="sy-list">
            {orderedSymbolIds.map((id, i) => {
              const name = symbolNameById.get(id) ?? id;
              const picked = displayedPicks.get(id);
              const setObj = picked ? sets.find(s => s.variantId === picked.variantId) : undefined;
              return (
                <li key={id}>
                  <Button tone="quiet" onClick={() => setActiveSymbolId(id)}>
                    {picked
                      ? <img src={`/projects/${projectId}/files/${picked.finishedId}`} alt={name} />
                      : STAND_IN_SVGS[i % 3]}
                    <span>
                      <strong>{name}</strong>
                      <small className={picked || activeSet === 0 ? '' : 'wg-warn'}>
                        {picked
                          ? (setObj ? `Set ${setObj.setNumber}` : 'In scene')
                          : (activeSet === 0 ? 'Keeps the stand-in' : 'Not in this set. Keeps the stand-in')}
                      </small>
                    </span>
                    <WorkbenchIcon name="right" small />
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      </>
    );
  };

  const renderNamesPage = () => (
    <>
      <div className="workbench-scene-status wg-status">
        <strong className="ui-chip preview"><Dot />New symbols</strong>
        <span>Six names</span>
        <Button className="comparison-return" onClick={() => setMode('scene')}>Back to the scene</Button>
      </div>
      <div className="sy-page">
        <div className="sy-form">
          <h2>Which six symbols should this scene have?</h2>
          <p>Name things that people know at a glance and that belong to your scene. Say the color or the material too.</p>
          <ol>
            {draftSymbols.map((sym, i) => (
              <li key={sym.id}>
                <label htmlFor={`sym-name-${i}`}>{i + 1}</label>
                <div>
                  <div className="sy-name">
                    <Field
                      id={`sym-name-${i}`}
                      value={sym.name}
                      aria-describedby={sym.why ? `sym-why-${i}` : undefined}
                      onChange={e => {
                        const val = e.target.value;
                        checkSeqRef.current += 1;
                        setDraftSymbols(prev => prev.map((s, idx) => {
                          if (idx !== i) return s;
                          const copy = { ...s, name: val };
                          delete copy.why;
                          delete copy.better;
                          if (s.proposedByAgent) {
                            delete copy.shape;
                            delete copy.proposedByAgent;
                          }
                          return copy;
                        }));
                      }}
                      onBlur={() => { void checkNamesWithAgent(); }}
                    />
                    {sym.shape === undefined && (
                      <Button
                        size="small"
                        aria-label={`Add the shape of ${sym.name || `symbol ${i + 1}`}`}
                        onClick={() => {
                          checkSeqRef.current += 1;
                          setDraftSymbols(prev => prev.map((s, idx) => idx === i ? { ...s, shape: '', userShape: true } : s));
                        }}
                      >
                        + Shape
                      </Button>
                    )}
                  </div>
                  {sym.shape !== undefined && (
                    <div className="sy-shape">
                      <label htmlFor={`sym-shape-${i}`}>shaped like</label>
                      <Field
                        id={`sym-shape-${i}`}
                        value={sym.shape}
                        placeholder="a few words about its outline"
                        maxLength={120}
                        onChange={e => {
                          const val = e.target.value;
                          checkSeqRef.current += 1;
                          setDraftSymbols(prev => prev.map((s, idx) => idx === i ? { ...s, shape: val, userShape: true, proposedByAgent: false } : s));
                        }}
                      />
                      <Button
                        tone="quiet"
                        aria-label={`Remove the shape of ${sym.name || `symbol ${i + 1}`}`}
                        onClick={() => {
                          checkSeqRef.current += 1;
                          setDraftSymbols(prev => prev.map((s, idx) => {
                            if (idx !== i) return s;
                            const copy = { ...s, userShape: true, proposedByAgent: false };
                            delete copy.shape;
                            return copy;
                          }));
                        }}
                      >
                        Remove
                      </Button>
                      {sym.proposedByAgent && (
                        <small>Scenaria added this because the name can be painted as another thing. Only the painting uses it.</small>
                      )}
                    </div>
                  )}
                  {sym.why && (
                    <div className="wg-why" id={`sym-why-${i}`}>
                      {sym.why}
                      {sym.better && (
                        <Button
                          tone="quiet"
                          onClick={() => setDraftSymbols(prev => prev.map((s, idx) => {
                            if (idx !== i) return s;
                            const copy = { ...s, name: sym.better! };
                            delete copy.why;
                            delete copy.better;
                            return copy;
                          }))}
                        >
                          Use “{sym.better}”
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
          <div className="scene-row">
            {agentSource ? (
              <>
                <Button disabled={agentBusy} onClick={() => { void suggestSix(); }}>Suggest six for me</Button>
                <small>{agentSource === 'subscription' ? 'Your own subscription reads the names and suggests new ones. It costs nothing extra.' : `Using OpenRouter (${planStatus?.openrouter.model ?? 'configured model'}).`}</small>
              </>
            ) : planStatus?.openrouter.hasKey ? (
              <>
                <Button disabled={agentBusy} onClick={() => setOpenRouterConsented(true)}>
                  Use OpenRouter ({planStatus.openrouter.model}, ~${planStatus.openrouter.estimatedCostUsd.toFixed(4)})
                </Button>
                <small>Optional paid suggestions. You can also type all six names manually above.</small>
              </>
            ) : (
              <small>No agent is available. Type six distinct symbol names above.</small>
            )}
          </div>
          <h2 className="sy-second">How are things drawn in this scene?</h2>
          <p>{lookSourceNote || 'The symbols are painted the same way, so put right what is wrong.'}</p>
          <div className="sy-look-words">
            <label>
              Style
              <Field value={draftLook.style} onChange={e => setDraftLook(prev => ({ ...prev, style: e.target.value }))} />
            </label>
            <label>
              Outlines
              <SelectField value={draftLook.line} onChange={e => {
                const line = z.union([z.literal(''), z.enum(OUTLINE_OPTIONS)]).safeParse(e.target.value).data ?? '';
                setDraftLook(prev => ({ ...prev, line }));
              }}>
                <option value="">Choose outlines…</option>
                {OUTLINE_OPTIONS.map(opt => <option key={opt} value={opt}>{opt}</option>)}
              </SelectField>
            </label>
            <label>
              Shapes
              <SelectField value={draftLook.form} onChange={e => {
                const form = z.union([z.literal(''), z.enum(FORM_OPTIONS)]).safeParse(e.target.value).data ?? '';
                setDraftLook(prev => ({ ...prev, form }));
              }}>
                <option value="">Choose shapes…</option>
                {FORM_OPTIONS.map(opt => <option key={opt} value={opt}>{opt}</option>)}
              </SelectField>
            </label>
            <label>
              Material
              <Field value={draftLook.material} onChange={e => setDraftLook(prev => ({ ...prev, material: e.target.value }))} />
            </label>
            <div className="wide">
              <label>
                Light
                <Field value={draftLook.light} onChange={e => setDraftLook(prev => ({ ...prev, light: e.target.value }))} />
              </label>
            </div>
          </div>
          {formError && <FieldError id="symbol-form-error">{formError}</FieldError>}
        </div>
      </div>
      <footer className="workbench-footer wg-foot">
        <p>Three sets, about two minutes. You can go on working meanwhile.</p>
        <div>
          <Button tone="primary" disabled={agentBusy} onClick={() => { void submitPaint(); }}>Paint three sets</Button>
        </div>
      </footer>
    </>
  );

  const renderWaitPage = () => {
    const readyCount = sets.filter(s => s.status === 'ready').length;
    const anyFailed = sets.some(s => s.status === 'failed' || s.status === 'interrupted' || s.status === 'paused');
    const summaryText = readyCount === 1 ? '1 of 3 sets is ready' : `${readyCount} of ${Math.max(3, sets.length)} sets are ready`;
    return (
      <>
        <div className="workbench-scene-status wg-status">
          <strong className="ui-chip preview"><Dot />New symbols</strong>
          <span>{summaryText}</span>
          <Button className="comparison-return" onClick={() => setMode('scene')}>Back to the scene</Button>
        </div>
        <div className="sy-page">
          <div className="sy-three">
            {sets.slice(-3).map(set => {
              const setScene = set.status === 'ready'
                ? applyPreviewSymbols(scene, orderedSymbolIds, new Map(
                  [...set.assignments.entries()].map(([id, piece]) => [id, {
                    symbolId: id,
                    name: symbolNameById.get(id) ?? id,
                    jobId: set.jobId,
                    variantId: set.variantId!,
                    pieceIndex: piece.index,
                    finishedId: piece.finishedId,
                    shadowId: piece.shadowId,
                    dimensions: piece.dimensions,
                  }]),
                ))
                : scene;
              const missingIds = orderedSymbolIds.filter(id => !set.assignments.has(id));
              const note = set.status === 'ready'
                ? (missingIds.length === 1
                  ? `Ready. The ${symbolNameById.get(missingIds[0]!) ?? missingIds[0]} is missing`
                  : missingIds.length > 1 ? `Ready. ${missingIds.length} missing` : 'Ready')
                : set.status === 'busy' ? 'Being painted'
                : set.status === 'queued' ? 'Waits in queue'
                : set.status === 'paused' ? 'Paused'
                : (set.reason ?? 'Stopped');
              return (
                <div key={set.setNumber} className={`wg-try sy-wait ${set.status}`}>
                  <span className="wg-pic" aria-hidden="true">
                    <SymbolTilePreview scene={setScene} artwork={document.artwork} preload={document.variant} width={560} height={464} emptySlots={set.status !== 'ready'} />
                  </span>
                  <span className="wg-cap">
                    <strong>Set {set.setNumber}</strong>
                    <small className={set.status === 'failed' || set.status === 'interrupted' ? 'wg-warn' : ''}>{note}</small>
                  </span>
                  {set.status === 'busy' && <span className="sy-bar"><i /></span>}
                  {set.status === 'failed' && (
                    <span className="sy-again">
                      <Button size="small" disabled={hasActiveJob} onClick={() => { void retryFailedSet(set.jobId, set.tryIndex); }}>Paint Set {set.setNumber} again</Button>
                    </span>
                  )}
                  {set.status === 'interrupted' && (() => {
                    const jobObj = latestStep?.jobs.find(j => j.id === set.jobId);
                    if (!jobObj) return null;
                    return (
                      <span className="sy-again">
                        <Button size="small" onClick={() => {
                          void request(`/projects/${projectId}/jobs/${set.jobId}/control`, signal, csrf, {
                            kind: 'retry',
                            attempt: jobObj.attempt,
                            acknowledged: true,
                          }).then(reloadSteps, err => setActionError(err instanceof Error ? err.message : 'Could not retry job.'));
                        }}>Retry Set {set.setNumber}</Button>
                        <Button size="small" tone="quiet" onClick={() => {
                          void request(`/projects/${projectId}/jobs/${set.jobId}/control`, signal, csrf, {
                            kind: 'dismiss',
                            attempt: jobObj.attempt,
                          }).then(reloadSteps, err => setActionError(err instanceof Error ? err.message : 'Could not dismiss job.'));
                        }}>Dismiss</Button>
                      </span>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        </div>
        <footer className="workbench-footer wg-foot">
          <p>{anyFailed ? 'You can pick from the sets that are ready.' : 'You can leave this page. What is ready stays.'}</p>
          <div>
            {hasActiveJob && latestStep && (
              <Button onClick={() => {
                const active = latestStep.jobs.find(j => !['completed', 'cancelled', 'blocked', 'failed'].includes(j.state));
                if (active) {
                  void request(`/projects/${projectId}/jobs/${active.id}/control`, signal, csrf, { kind: 'cancel' }).then(reloadSteps);
                }
              }}>Stop</Button>
            )}
            <Button
              tone="primary"
              disabled={readyCount === 0}
              onClick={() => {
                const firstReady = sets.find(s => s.status === 'ready')?.setNumber ?? 1;
                browseSet(firstReady);
                setMode('look');
              }}
            >
              Look at them on the reels
            </Button>
          </div>
        </footer>
      </>
    );
  };

  const renderCheckPage = () => {
    const target = sets.find(s => s.setNumber === checkSetNumber) ?? sets.find(s => s.status === 'ready');
    if (!target || !target.variantId) return null;
    const assignedIds = new Set(target.assignments.keys());
    const unassigned = orderedSymbolIds.filter(id => !assignedIds.has(id));
    const pieceCount = target.pieces.length;

    return (
      <>
        <div className="workbench-scene-status wg-status">
          <strong className="ui-chip preview"><Dot />New symbols</strong>
          <span>Set {target.setNumber}</span>
          <Button className="comparison-return" onClick={() => setMode('look')}>Back to the scene</Button>
        </div>
        <div className="sy-page">
          <div className="sy-check">
            <h2>Set {target.setNumber} has {pieceCount} pictures for six symbols</h2>
            <p>Scenaria guessed which is which. Put right what is wrong. A picture that is not used stays in the set.</p>
            <div className="sy-pieces">
              {target.pieces.map(piece => {
                const assignedId = [...target.assignments.entries()].find(([, p]) => p.index === piece.index)?.[0] ?? '';
                return (
                  <div key={piece.index} className={`sy-piece${assignedId ? '' : ' off'}`}>
                    <img src={`/projects/${projectId}/files/${piece.finishedId}`} alt={`Picture ${piece.index + 1}`} />
                    <label>
                      <span className="sr">Picture {piece.index + 1} is</span>
                      <SelectField
                        value={assignedId}
                        onChange={e => {
                          const nextSymId = e.target.value;
                          setCustomAssignments(prev => {
                            const nextMap = new Map(prev);
                            const current = new Map(target.assignments);
                            for (const [k, p] of current) {
                              if (p.index === piece.index || (nextSymId && k === nextSymId)) {
                                current.delete(k);
                              }
                            }
                            if (nextSymId) current.set(nextSymId, piece);
                            nextMap.set(target.variantId!, current);
                            return nextMap;
                          });
                        }}
                      >
                        {orderedSymbolIds.map(id => (
                          <option key={id} value={id}>{symbolNameById.get(id) ?? id}</option>
                        ))}
                        <option value="">Not used</option>
                      </SelectField>
                    </label>
                  </div>
                );
              })}
            </div>
            {unassigned.length > 0 && (
              <p className="shape-note">
                No picture for: {unassigned.map(id => symbolNameById.get(id) ?? id).join(', ')}. You can take it from another set, or try this one again.
                <Button size="small" onClick={() => {
                  if (unassigned.length === 1) {
                    void submitPaint(unassigned[0]);
                  } else {
                    void requestMore();
                  }
                }}>Try this one again</Button>
              </p>
            )}
          </div>
        </div>
        <footer className="workbench-footer wg-foot">
          <p>{target.assignments.size} of 6 symbols have a picture.</p>
          <div>
            <Button tone="primary" onClick={() => { browseSet(target.setNumber); setMode('look'); }}>
              Show Set {target.setNumber} on the reels
            </Button>
          </div>
        </footer>
      </>
    );
  };

  const renderLookTilesAndFooter = (canvasNode: React.ReactNode) => {
    const viewed = sets.find(s => s.setNumber === activeSet);
    const canApply = activeSet > 0 ? displayedPicks.size > 0 : hasTodayEdits;
    const mixed = displayedPicks.size > 0 && (
      isSingleRetryActive
      || hasTodayEdits
      || new Set([...displayedPicks.values()].map(p => p.variantId)).size > 1
    );
    const missingCount = activeSet ? orderedSymbolIds.length - displayedPicks.size : 0;
    const showCheckButton = !!viewed && viewed.status === 'ready' && (viewed.pieces.length !== 6 || missingCount > 0);
    const effectiveCount = displayedPicks.size;
    const applyLabel = activeSet === 0
      ? (!hasTodayEdits
        ? 'Use a set'
        : effectiveCount === 1
          ? 'Use this one'
          : effectiveCount < orderedSymbolIds.length
            ? `Use these ${effectiveCount}`
            : 'Use these six')
      : (mixed
        ? (effectiveCount < orderedSymbolIds.length ? `Use these ${effectiveCount}` : 'Use these six')
        : `Use Set ${activeSet}`);
    return (
      <>
        <div className="sy-look">
          <div className="sy-look-stage">{canvasNode}</div>
          <div className="sy-tiles">
            <button
              type="button"
              className="wg-try sy-tile"
              aria-pressed={activeSet === 0}
              onClick={() => browseSet(0)}
            >
              <span className="wg-pic" aria-hidden="true">
                <SymbolTilePreview scene={scene} artwork={document.artwork} preload={document.variant} />
              </span>
              <span className="wg-cap">
                <strong>Today</strong>
                <small>{scene.symbols?.length ? `${scene.symbols.length} symbols` : 'Stand-ins'}</small>
              </span>
            </button>
            {sets.filter(s => s.status === 'ready').map(set => {
              const setPicks = candidatesForSet(set.setNumber);
              const setScene = applyPreviewSymbols(scene, orderedSymbolIds, setPicks);
              const missingInSet = orderedSymbolIds.filter(id => !set.assignments.has(id));
              return (
                <button
                  key={set.setNumber}
                  type="button"
                  className="wg-try sy-tile"
                  aria-pressed={activeSet === set.setNumber}
                  onClick={() => browseSet(set.setNumber)}
                >
                  <span className="wg-pic" aria-hidden="true">
                    <SymbolTilePreview scene={setScene} artwork={document.artwork} preload={document.variant} />
                  </span>
                  <span className="wg-cap">
                    <strong>Set {set.setNumber}</strong>
                    <small className={missingInSet.length > 0 ? 'wg-warn' : ''}>
                      {missingInSet.length > 0
                        ? `No ${symbolNameById.get(missingInSet[0]!) ?? missingInSet[0]}`
                        : 'Six of six'}
                    </small>
                    {set.setNumber <= 9 && <MenuKey>{set.setNumber}</MenuKey>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <footer className="workbench-footer wg-foot">
          <p>
            {actionError
              ? <span className="wg-warn">{actionError}</span>
              : hasActiveJob ? 'Finish or stop painting before applying symbols to the scene.'
              : !activeSet ? 'Pick a set to see it here.'
              : mixed ? 'You mixed two sets. Look whether they still match.'
              : missingCount > 0 ? 'Missing symbols keep their stand-ins.'
              : 'Do they fit the style, the light and the lines of the scene?'}
          </p>
          <div>
            {showCheckButton && (
              <Button onClick={() => { setCheckSetNumber(viewed.setNumber); setMode('check'); }}>
                Say which is which
              </Button>
            )}
            <Button disabled={hasActiveJob} onClick={() => { void requestMore(); }}>Three more sets</Button>
            <Button
              tone="primary"
              disabled={!canApply || hasActiveJob}
              onClick={() => { void applyPicksToScene(); }}
            >
              {applyLabel}
            </Button>
          </div>
        </footer>
      </>
    );
  };

  const chatCard = useMemo(() => {
    if (!wholeGame) return null;
    if (appliedState) {
      return (
        <section className="conversation-card open wg-chat-card">
          <div className="wg-card">
            <b>New symbols are in the scene</b>
            <p>{appliedState.summary}</p>
          </div>
          <div className="conversation-card-links">
            <Button size="small" onClick={() => { setAppliedState(null); controller.step('undo'); }}>Undo</Button>
            {sets.some(s => s.status === 'ready') && (
              <Button size="small" onClick={() => { browseSet(1); setMode('look'); }}>Change them</Button>
            )}
          </div>
        </section>
      );
    }
    if (mode === 'wait' && sets.length > 0) {
      return (
        <section className="conversation-card open wg-chat-card">
          <div className="wg-card">
            <b>Painting symbols</b>
            <ol>
              {sets.slice(-3).map(s => {
                const done = s.status === 'ready';
                const note = done ? 'Ready to look at'
                  : s.status === 'busy' ? 'Being painted'
                  : s.status === 'paused' ? 'Paused'
                  : s.status === 'failed' || s.status === 'interrupted' ? `Stopped. ${s.reason ?? ''}`
                  : 'Waits for earlier set';
                return (
                  <li key={s.setNumber} className={`wg-step ${done ? 'done' : 'now'}`}>
                    <span><WorkbenchIcon name={done ? 'right' : 'spin'} small /></span>
                    <div><strong>Set {s.setNumber}</strong><small>{note}</small></div>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>
      );
    }
    if ((mode === 'look' || mode === 'check') && sets.some(s => s.status === 'ready')) {
      return (
        <section className="conversation-card open wg-chat-card">
          <div className="wg-card">
            <b>Three sets of symbols are ready</b>
            <p>Look at them on your reels and pick one. The scene stays as it is until you do.</p>
          </div>
        </section>
      );
    }
    return null;
  }, [wholeGame, appliedState, controller, sets, browseSet, mode]);

  return {
    mode,
    setMode,
    inspection,
    chatCard,
    renderInspectorPanel,
    renderLookInspector,
    renderNamesPage,
    renderWaitPage,
    renderCheckPage,
    renderLookTilesAndFooter,
  };
}
