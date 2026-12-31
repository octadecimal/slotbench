import { Brand } from '../BrandMark.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { shownSplit, suggestPortraitLayout, type LayoutViewName } from '../../../../libs/scenaria/scene/index.ts';
import { Button, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import { Workbench, WorkbenchIcon, WorkbenchSection, type PaneDestination } from '../Workbench.tsx';
import '../workspace.css';
import { Canvas, type Artwork, type Inspection } from './Canvas.tsx';
import { GridFitNotice } from './GridFitNotice.tsx';
import { SceneController, type Session } from './controller.ts';
import { Conflict, History } from './History.tsx';
import { Inspector } from './Inspector.tsx';
import { AddSceneLight, SceneLightingFields, SceneNightFields, type LightingDraft } from './Lighting.tsx';
import type { Review } from './revisions.ts';
import { tour } from '../tours/controls.ts';
import './scene.css';

export function SceneEditor({ controller, session, artwork, title, chat, controls, account, production, sceneLighting, wholeGame = false }: {
  production?: {
    chatHeader?: ReactNode; chatTop?: ReactNode; chatFooter?: ((canGenerate: boolean) => ReactNode) | undefined;
    chatRail?: { entries: number; attention: number };
    preferredChatWidth?: number | undefined;
    selected: string; select: (id: string) => void; flag: (id: string) => ReactNode;
    inspection: Inspection | undefined; pending: boolean; inspector: ReactNode; toolbar: ReactNode;
    canvasOverride?: ReactNode | undefined; wrapCanvas?: ((canvas: ReactNode) => ReactNode) | undefined; inspectorOverride?: ReactNode | undefined;
    disableSceneTools?: boolean | undefined;
    /** Stays outside the toolbar, whose Tools menu hides its content when it closes. */
    dialog?: ReactNode;
    reviewControls?: ReactNode; maskActions?: ReactNode; currentArtwork?: string | undefined; onReviewControlsReady?: () => void;
    destination?: PaneDestination | undefined;
    keepChatDuringReview?: boolean;
    stripEdge?: boolean;
    exitInspection: () => void; exitLabel: string; exitInspectionOnEscape: boolean; actionError: string;
  };
  controller: SceneController; session: Session; artwork: Artwork; title: string;
  chat: (selected: string, canGenerate: boolean) => ReactNode; controls?: ReactNode;
  account?: ReactNode | { bar: ReactNode; menu: ReactNode };
  sceneLighting?: boolean | undefined;
  wholeGame?: boolean | undefined;
}) {
  useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [local, setLocal] = useState('');
  const selected = production?.selected ?? local;
  const select = production?.select ?? setLocal;
  const [solo, isolate] = useState(false);
  const [spin, turn] = useState(false);
  const [history, show] = useState(false);
  const [layersOpen, setLayersOpen] = useState(true);
  const layersPanel = useRef<HTMLDivElement>(null);
  const [placementOpen, setPlacementOpen] = useState(true);
  const [review, compare] = useState<Review>();
  const [layoutName, setLayoutName] = useState<LayoutViewName>('landscape');
  const [guides, setGuides] = useState(false);
  type SuggestedSnapshot = { state: Record<LayoutViewName, string[]>; kind: 'controller' | 'keep' };
  const [suggestedState, setSuggestedState] = useState<Record<LayoutViewName, string[]>>({ portrait: [], landscape: [] });
  const [suggestedPast, setSuggestedPast] = useState<SuggestedSnapshot[]>([]);
  const [suggestedFuture, setSuggestedFuture] = useState<SuggestedSnapshot[]>([]);
  const { scene, conflict, error, dirty, offline, owner } = controller;
  useEffect(() => {
    setLayoutName('landscape');
    setGuides(false);
    setSuggestedState({ portrait: [], landscape: [] });
    setSuggestedPast([]);
    setSuggestedFuture([]);
  }, [scene.projectId, scene.sceneId]);
  // Reset suggestion stacks whenever controller history is cleared (e.g., Restore or Conflict resolution).
  useEffect(() => {
    if (!controller.canUndo && !controller.canRedo && controller.edits === 0) {
      setSuggestedState({ portrait: [], landscape: [] });
      setSuggestedPast([]);
      setSuggestedFuture([]);
    }
  }, [controller.canUndo, controller.canRedo, controller.edits]);
  const activeLayoutName: LayoutViewName = wholeGame ? layoutName : 'landscape';
  const portraitSuggestion = useMemo(
    () => (wholeGame && !scene.layouts.portrait ? suggestPortraitLayout(scene) : undefined),
    [wholeGame, scene],
  );
  const displayScene = useMemo(
    () => (activeLayoutName === 'portrait' && portraitSuggestion
      ? { ...scene, layouts: { ...scene.layouts, portrait: portraitSuggestion.layout } }
      : scene),
    [activeLayoutName, portraitSuggestion, scene],
  );
  const activeLayout = activeLayoutName === 'portrait'
    ? (displayScene.layouts.portrait ?? displayScene.layouts.landscape)
    : displayScene.layouts.landscape;
  const activeSuggested = activeLayoutName === 'portrait' && portraitSuggestion
    ? portraitSuggestion.suggestedIds
    : suggestedState[activeLayoutName];
  const elements = scene.hierarchy.elements;
  const element = elements.find(e => e.id === selected);
  const reels = shownSplit(scene, {}) && elements.find(e => e.kind === 'reels');
  const mask = reels && scene.grid.maskId ? artwork(scene).get(scene.grid.maskId) : undefined;
  const gridKey = mask ? JSON.stringify(scene.grid) : '';
  const { size } = scene.layouts.landscape;
  const current = review?.current.revisionId === scene.revisionId ? review : undefined;
  const inspection = !current && !conflict ? production?.inspection : undefined;
  const editable = controller.editable && !current && !inspection;
  const [lightPreview, setLightPreview] = useState<{
    draft: LightingDraft; revision: string; selected: string; night?: typeof scene.night;
  }>();
  useLayoutEffect(() => {
    setLightPreview(currentPreview => currentPreview && 'night' in currentPreview.draft ? currentPreview : undefined);
  }, [selected]);
  const bgElement = elements.find(e => e.kind === 'background');
  const pushSuggested = (layout: LayoutViewName, id: string, kind: 'controller' | 'keep', baseIds?: readonly string[]) => {
    const prevSnapshot: SuggestedSnapshot = {
      state: { portrait: [...suggestedState.portrait], landscape: [...suggestedState.landscape] },
      kind,
    };
    setSuggestedPast(past => [...past, prevSnapshot]);
    setSuggestedFuture([]);
    setSuggestedState(prev => ({
      ...prev,
      [layout]: (baseIds ?? prev[layout]).filter(item => item !== id),
    }));
  };
  const commitEdit = (change: Parameters<typeof controller.edit>[0]): true | undefined => {
    const beforeScene = controller.scene;
    if (wholeGame && activeLayoutName === 'portrait' && !scene.layouts.portrait && portraitSuggestion && bgElement
      && (change.edit.type === 'MoveElement' || change.edit.type === 'ResizeElement'
        || change.edit.type === 'SetVisibility'
        || (change.edit.type === 'AdjustEffect' && change.edit.opacity !== undefined && change.edit.tint === undefined))) {
      const nextLayout = structuredClone(portraitSuggestion.layout);
      const pose = nextLayout.placements[change.target];
      if (change.edit.type === 'MoveElement' && pose) pose.position = change.edit.position;
      else if (change.edit.type === 'ResizeElement' && pose) {
        if (change.edit.scaleX !== undefined) pose.scaleX = change.edit.scaleX;
        if (change.edit.scaleY !== undefined) pose.scaleY = change.edit.scaleY;
      } else if (change.edit.type === 'SetVisibility' && pose) pose.visible = change.edit.visible;
      else if (change.edit.type === 'AdjustEffect' && pose && change.edit.opacity !== undefined) pose.opacity = change.edit.opacity;
      const ok = controller.edit({ target: bgElement.id, edit: { type: 'SetPortraitLayout', layout: nextLayout } });
      if (ok && controller.scene !== beforeScene) {
        pushSuggested('portrait', change.target, 'controller', portraitSuggestion.suggestedIds);
      }
      return ok;
    }
    const ok = controller.edit(change);
    if (ok && controller.scene !== beforeScene) {
      if (change.edit.type === 'MoveElement' || change.edit.type === 'ResizeElement' || change.edit.type === 'SetVisibility') {
        pushSuggested(activeLayoutName, change.target, 'controller');
      } else {
        setSuggestedPast(past => [...past, {
          state: { portrait: [...suggestedState.portrait], landscape: [...suggestedState.landscape] },
          kind: 'controller',
        }]);
        setSuggestedFuture([]);
      }
    }
    return ok;
  };
  const keepSuggested = (id: string) => {
    const beforeScene = controller.scene;
    if (wholeGame && activeLayoutName === 'portrait' && !scene.layouts.portrait && portraitSuggestion && bgElement) {
      const ok = controller.edit({ target: bgElement.id, edit: { type: 'SetPortraitLayout', layout: portraitSuggestion.layout } });
      if (ok && controller.scene !== beforeScene) {
        pushSuggested('portrait', id, 'controller', portraitSuggestion.suggestedIds);
      }
      return;
    }
    pushSuggested(activeLayoutName, id, 'keep');
  };
  const canUndo = controller.canUndo || (wholeGame && suggestedPast.at(-1)?.kind === 'keep');
  const canRedo = controller.canRedo || (wholeGame && suggestedFuture.at(-1)?.kind === 'keep');
  const stepUndoRedo = (redo: boolean) => {
    if (redo) {
      const top = suggestedFuture.at(-1);
      if (top?.kind === 'keep') {
        setSuggestedFuture(f => f.slice(0, -1));
        setSuggestedPast(p => [...p, { state: { portrait: [...suggestedState.portrait], landscape: [...suggestedState.landscape] }, kind: 'keep' }]);
        setSuggestedState(top.state);
        return;
      }
      if (!controller.canRedo) return;
      const beforeScene = controller.scene;
      controller.step('redo');
      if (controller.scene !== beforeScene && top) {
        setSuggestedFuture(f => f.slice(0, -1));
        setSuggestedPast(p => [...p, { state: { portrait: [...suggestedState.portrait], landscape: [...suggestedState.landscape] }, kind: 'controller' }]);
        setSuggestedState(top.state);
      }
      return;
    }
    const top = suggestedPast.at(-1);
    if (top?.kind === 'keep') {
      setSuggestedPast(p => p.slice(0, -1));
      setSuggestedFuture(f => [...f, { state: { portrait: [...suggestedState.portrait], landscape: [...suggestedState.landscape] }, kind: 'keep' }]);
      setSuggestedState(top.state);
      return;
    }
    if (!controller.canUndo) return;
    const beforeScene = controller.scene;
    controller.step('undo');
    if (controller.scene !== beforeScene && top) {
      setSuggestedPast(p => p.slice(0, -1));
      setSuggestedFuture(f => [...f, { state: { portrait: [...suggestedState.portrait], landscape: [...suggestedState.landscape] }, kind: 'controller' }]);
      setSuggestedState(top.state);
    }
  };
  const bgArtworkLocked = bgElement?.lock === 'artwork' || bgElement?.lock === 'all';
  const sameNight = (a: typeof scene.night, b: typeof scene.night) =>
    a === b || (a !== undefined && b !== undefined && a.amount === b.amount && a.tint === b.tint && a.reels === b.reels);
  const draft = editable && lightPreview && (
    'night' in lightPreview.draft
      ? !bgArtworkLocked && sameNight(lightPreview.night, scene.night)
      : lightPreview.revision === scene.revisionId && lightPreview.selected === selected
  ) ? lightPreview.draft : undefined;
  const preview = (draft?: LightingDraft) =>
    setLightPreview(draft ? { draft, revision: scene.revisionId, selected, night: scene.night } : undefined);
  const lightingFields = { scene, element, artwork, disabled: !editable, layoutName: activeLayoutName, hasSavedPortrait: !!scene.layouts.portrait,
    edit: commitEdit, select, preview };
  // Spin only changes the view. A comparison or review needs the reels at rest unless enabled.
  const canSpin = owner && !current && !conflict && (!inspection || !!inspection.allowSpin);
  useEffect(() => { if (!canSpin) turn(false); }, [canSpin]);
  useLayoutEffect(() => {
    const list = layersPanel.current?.querySelector<HTMLElement>(':scope > div');
    const selection = list?.querySelector<HTMLElement>('.scene-layer > button:first-child[aria-pressed="true"]');
    if (!list || !selection || !layersOpen) return;
    function revealSelection() {
      if (!list || !selection || list.scrollHeight <= list.clientHeight || !list.clientHeight) return;
      const view = list.getBoundingClientRect();
      const row = selection.getBoundingClientRect();
      if (row.top < view.top) list.scrollTop += row.top - view.top;
      else if (row.bottom > view.bottom) list.scrollTop += row.bottom - view.bottom;
    }
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(list);
    return () => observer.disconnect();
  }, [selected, layersOpen, owner, elements]);
  useLayoutEffect(() => {
    if (production?.destination?.side === 'Inspector' && !conflict) {
      show(false);
      compare(undefined);
    }
  }, [production?.destination?.side, conflict]);
  useEffect(() => {
    if ((production?.pending || production?.inspection) && !conflict) {
      show(false);
      compare(undefined);
    }
  }, [production?.pending, production?.inspection, conflict]);
  const status = conflict ? 'Conflict' : offline ? (dirty ? 'Offline · unsaved' : 'Offline') : dirty ? 'Saving…' : 'Saved';

  useEffect(() => {
    const disconnect = controller.connect();
    const warn = (event: BeforeUnloadEvent) => {
      if (controller.owner && controller.dirty) { event.preventDefault(); event.returnValue = true; }
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('offline', controller.disconnect);
    window.addEventListener('online', controller.retry);
    if (!navigator.onLine) controller.disconnect();
    const timer = setInterval(() => {
      if (controller.offline && navigator.onLine && controller.owner) controller.retry();
    }, 5000);
    return () => {
      clearInterval(timer);
      disconnect();
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('offline', controller.disconnect);
      window.removeEventListener('online', controller.retry);
    };
  }, [controller]);
  useEffect(() => {
    if (!current) compare(undefined);
  }, [current]);
  useEffect(() => {
    if (owner) return;
    setLocal('');
    isolate(false);
    show(false);
    compare(undefined);
    setLayersOpen(true);
    setPlacementOpen(true);
  }, [owner]);
  function escape(closeOverlay: () => boolean) {
    if (closeOverlay()) return true;
    if (inspection && production?.exitInspectionOnEscape) {
      production.exitInspection();
      return 'review';
    }
    if (!editable || !selected) return false;
    const parent = elements.find(e => 'children' in e && e.children.includes(selected));
    select(parent?.id ?? '');
    return true;
  }

  function layers(ids: string[]): ReactNode {
    return <ul className="layer-list">{ids.map(id => {
      const node = elements.find(e => e.id === id)!;
      return <li key={id}><div className="scene-layer">
        <Button {...tour(`layer-${id}`)} tone="quiet" aria-label={node.name} aria-pressed={id === selected}
          onClick={() => { select(id); show(false); compare(undefined); }}>
          <span className={'layer-mark ' + node.kind} /><span className="workbench-layer-name">{node.name}</span>
          {!activeLayout.placements[id]!.visible ? <small>Hidden</small>
            : activeSuggested.includes(id) ? <small className="suggested">Suggested</small> : null}
        </Button>
        {production?.flag(id)}
        <Button {...tour(`lock-${id}`)} tone="quiet" disabled={!editable} aria-label={'Lock ' + node.name} aria-pressed={!!node.lock}
          onClick={() => commitEdit({ target: id, edit: { type: 'SetLock', lock: node.lock ? null : 'all' } })}>
          {node.lock ?? 'Lock'}
        </Button>
      </div>{'children' in node && layers(node.children)}</li>;
    })}</ul>;
  }

  const accountBar = typeof account === 'object' && account !== null && 'bar' in account ? account.bar : account;
  // A folded Placement hides its controls, and a tour can't open it.
  return <main {...!placementOpen && tour('folded')} className="ember scenaria scene-editor">
    {!owner ? <>
      <header className="app-bar"><Brand /><span className="app-status" role="status">Account changed · paused</span>
        {(controls || accountBar) && <span className="user-menu">{controls}{accountBar}</span>}</header>
      <p className="panel-copy">Return to the original account to resume this scene.</p>
    </> : <Workbench
        identity={<><Brand /><span className="app-location">{title}</span></>}
        status={<>
          {(error || controller.snapshotError) && <div className="scene-notices">
            {error && <FieldError id="save-error">{error}</FieldError>}
            {controller.snapshotError && <FieldError id="snapshot-error">{controller.snapshotError}</FieldError>}
          </div>}
          <span className="app-status" role="status">{status}</span>
          {offline && <Button onClick={controller.retry}>Retry</Button>}
          {offline && controller.hasCandidate && <Button tone="quiet" onClick={() => controller.abandonCandidate()}>Cancel apply</Button>}
          {controls}
        </>}
        account={account}
        onEscape={escape}
        destination={history && !conflict ? undefined : production?.destination}
        keepChatDuringReview={production?.keepChatDuringReview}
        lightingStrip={sceneLighting}
        actionError={production?.actionError}
        onUndo={redo => {
          if (!editable) return false;
          stepUndoRedo(redo);
          return true;
        }}
        {...(element && { selection: element.name })}
        toolbar={<>
          <Button tone="quiet" {...tour('undo')} disabled={!canUndo || !editable || !!production?.disableSceneTools} onClick={() => stepUndoRedo(false)}>Undo</Button>
          <Button tone="quiet" {...tour('redo')} disabled={!canRedo || !editable || !!production?.disableSceneTools} onClick={() => stepUndoRedo(true)}>Redo</Button>
          <Button tone="quiet" disabled={!element || !!current || !!conflict || !!inspection || !!production?.disableSceneTools} aria-pressed={solo && !!element}
            onClick={() => isolate(!solo)}>Solo</Button>
          <Button tone="quiet" {...tour(spin ? 'stop' : 'spin')} className={'spin-button' + (spin ? ' spinning' : '')} aria-label={spin ? 'Stop' : 'Spin'} disabled={!canSpin || !!production?.disableSceneTools}
            title={spin ? 'Stop the reels' : 'Spin the reels to preview them. Nothing is saved.'} onClick={() => turn(!spin)}>
            <WorkbenchIcon name={spin ? 'stop' : 'spin'} small />
            {/* Both words hold their place, so the button keeps its width. */}
            <span className="spin-label"><span>Spin</span><span>Stop</span></span></Button>
          <Button tone="quiet" {...tour('history')} disabled={!!conflict || !!inspection || production?.pending || !!production?.disableSceneTools} aria-pressed={history}
            onClick={() => { show(!history); compare(undefined); }}>History</Button>
          {!conflict && !history && production?.toolbar}
        </>}
        chatHeader={production?.chatHeader} chatTop={production?.chatTop} chatFooter={production?.chatFooter?.(controller.ready && !current && !history)}
        chatRail={production?.chatRail}
        preferredChatWidth={production?.preferredChatWidth}
        chat={production ? chat(selected, controller.ready && !current && !history)
          : <div className="chat-content"><strong>{element?.name ?? 'Whole scene'}</strong>
            {chat(selected, controller.ready && !current && !history)}</div>}
        canvas={production?.canvasOverride ?? (() => {
          const baseCanvas = <><Canvas {...{ artwork, selected, solo, editable, inspection }}
            scene={displayScene}
            layoutName={activeLayoutName}
            onLayoutChange={setLayoutName}
            wholeGame={wholeGame}
            guides={guides}
            hasSavedPortrait={!!scene.layouts.portrait}
            onToggleGuides={() => setGuides(g => !g)}
            suggested={activeSuggested}
            lighting={sceneLighting ? { draft, preview } : undefined}
            spinning={spin && canSpin}
            currentArtwork={production?.currentArtwork}
            exitInspection={production?.exitInspection}
            localActions={controller.localActions}
            select={id => { select(id); show(false); }}
            edit={commitEdit} before={conflict ?? current?.target}
            comparison={conflict ? 'Saved / Local' : 'Snapshot / Current'} />
            {reels && mask && <GridFitNotice key={`${size.width}x${size.height}:${gridKey}`} {...{ gridKey, size, editable }}
              pixels={mask} visible={!conflict && !current && !inspection} centerStrips={production?.stripEdge}
              apply={opening => commitEdit({ target: reels.id, edit: { type: 'SetGridOpening', opening } })} />}
          </>;
          return production?.wrapCanvas ? production.wrapCanvas(baseCanvas) : baseCanvas;
        })()}
        inspectorAttention={conflict ? 'conflict' : history ? 'history' : inspection ? 'inspection' : undefined}
        inspectorFooter={inspection && production?.reviewControls}
        onReviewControlsReady={inspection ? production?.onReviewControlsReady : undefined}
        sceneActions={inspection && production && (production.reviewControls ?? production.maskActions ?? <Button onClick={() => {
          production.exitInspection();
        }}>
          {production.exitLabel}
        </Button>)}
        inspector={production?.inspectorOverride ?? <>
          <div className="workbench-layers" ref={layersPanel}>
            <WorkbenchSection label="Layers" count={elements.length} open={layersOpen}
              onToggle={() => setLayersOpen(!layersOpen)}>{layers(scene.hierarchy.roots)}
            </WorkbenchSection>
          </div>
          {sceneLighting && !conflict && !history && !inspection && <>
            <SceneNightFields {...lightingFields} draft={draft} />
            {editable && <AddSceneLight {...lightingFields} />}
          </>}
          {conflict ? <Conflict controller={controller} />
            : history ? <History controller={controller} api={session.api} review={current} compare={compare} />
            : inspection ? production?.inspector
            : element ? <><h3 className="workbench-selected-layer">{element.name}</h3>{production?.inspector}
              {sceneLighting && <SceneLightingFields {...lightingFields} draft={draft} />}
              <WorkbenchSection label="Placement" meta={wholeGame ? (activeLayoutName === 'portrait' ? 'Portrait' : 'Landscape') : undefined}
                open={placementOpen} onToggle={() => setPlacementOpen(!placementOpen)}>
              <Inspector key={`${element.id}:${activeLayoutName}`} scene={displayScene} element={element} disabled={!editable}
                layoutName={activeLayoutName} wholeGame={wholeGame}
                suggested={activeSuggested.includes(element.id)}
                onKeepSuggested={() => keepSuggested(element.id)}
                edit={edit => commitEdit({ target: selected, edit })} />
            </WorkbenchSection></>
            : <>{production?.inspector}
              {sceneLighting && <SceneLightingFields {...lightingFields} draft={draft} />}
              <p className="panel-copy">Select a layer or click the canvas to edit. Double-click to go deeper, Ctrl-click for a single layer and Escape to move up.</p>
            </>}
        </>}
      />}
    {production?.dialog}
  </main>;
}
