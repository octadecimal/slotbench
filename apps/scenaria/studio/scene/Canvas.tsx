import { chipClassName, Dot } from '@slotbench/ui/chip';
import { isLamp, prepareSceneDrawing } from '@slotbench/scene';
import { MenuKey } from '@slotbench/ui/menu';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import type { BuiltScene, Placement, Point } from '../../../../libs/scenaria/contracts/index.ts';
import { createSceneRenderer, prepareSceneView, sceneView, type View } from '../../../../libs/scenaria/renderer/index.ts';
import { drawScene, LAYOUT_STANDARD, reelGridSpan, reelLength, ReelMaskError, suggestPortraitLayout, transformPoint, type LayoutViewName } from '../../../../libs/scenaria/scene/index.ts';
import { Button, capturePointer, Divider, FieldError, segmentedClassName } from '../../../../libs/scenaria/ui/index.tsx';
import { tour } from '../tours/controls.ts';
import { readSceneLight } from '../../../../libs/scenaria/scene/lights.ts';
import type { Change } from './revisions.ts';
import { LightingSlider, type LightingDraft } from './Lighting.tsx';
import type { Turn } from './spin.ts';
import { useSpin } from './useSpin.ts';

type Renderer = Awaited<ReturnType<typeof createSceneRenderer>>;
// Capture and bubble share the native event, even across a synchronous render.
const pickPoints = new WeakMap<Event, Point>();
export type Artwork = (scene: BuiltScene) => ReadonlyMap<string, Uint8Array>;
type Drag = {
  id: number; base: BuiltScene; layoutName: LayoutViewName; target: string; select?: string; resize: boolean;
  clientX: number; clientY: number;
  pose: Placement; change?: Change; invalid?: boolean;
  lampId?: string;
  lampStart?: {
    lampId: string; startFlameY: number; startFloorY: number;
    lampScale: number; minSceneHeight: number; carrierId?: string;
  };
  nextHeight?: number;
  lampPreview?: { height: number; flameY?: number | undefined; lampScale?: number | undefined };
};

function layoutOf(scene: BuiltScene, layoutName: LayoutViewName) {
  return layoutName === 'portrait' ? (scene.layouts.portrait ?? scene.layouts.landscape) : scene.layouts.landscape;
}

function samePlacement(drag: Pick<Drag, 'base' | 'target' | 'lampId' | 'lampStart'>, scene: BuiltScene, layoutName: LayoutViewName) {
  const before = layoutOf(drag.base, layoutName);
  const after = layoutOf(scene, layoutName);
  if (JSON.stringify(before.safeArea) !== JSON.stringify(after.safeArea)) return false;
  const lightId = drag.lampStart?.lampId ?? drag.lampId;
  if (lightId) {
    if ((before.ground?.top ?? before.size.height / 3) !== (after.ground?.top ?? after.size.height / 3)) return false;
    const oldLamp = readSceneLight(drag.base, lightId);
    const newLamp = readSceneLight(scene, lightId);
    if (!oldLamp || !newLamp || JSON.stringify(oldLamp) !== JSON.stringify(newLamp)) return false;
  }
  const parent = (s: BuiltScene, id: string) =>
    s.hierarchy.elements.find(e => 'children' in e && e.children.includes(id))?.id;
  let id: string | undefined = drag.target;
  while (id) {
    if (JSON.stringify(before.placements[id]) !== JSON.stringify(after.placements[id])) return false;
    const previous = parent(drag.base, id);
    if (previous !== parent(scene, id)) return false;
    id = previous;
  }
  return true;
}

function refreshDrag(drag: Drag, scene: BuiltScene, layoutName: LayoutViewName): Drag | undefined {
  if (drag.layoutName !== layoutName) return;
  if (drag.base === scene) return drag;
  const pose = layoutOf(scene, layoutName).placements[drag.target];
  if (!pose) return;
  // Hidden subtrees lose their bounds. An already transparent effect still
  // has a resize handle, even when a save replaces the scene object.
  const { sprites } = sceneView(scene, drag.target, 0, { layout: layoutName });
  const light = scene.hierarchy.elements.find(e => e.id === drag.target)?.kind === 'light';
  if (!light && (!sprites.length || (!sprites.some(sprite => sprite.opacity > 0)
    && sceneView(drag.base, drag.target, 0, { layout: layoutName }).sprites.some(sprite => sprite.opacity > 0)))) return;
  // A press has no movement to lose yet. Use the new pose for its full
  // pointer delta. A moved resize handle or an active/lamp drag needs a fresh start.
  if ((drag.change || drag.resize || drag.lampStart || drag.lampId) && !samePlacement(drag, scene, layoutName)) return;
  return { ...drag, base: scene, pose: drag.change ? drag.pose : pose };
}

function bounds(view: View, crop = { x: 0, y: 0, ...view.size }) {
  // Partial symbols past the grid don't change the box that resizing uses.
  const corners = view.sprites.filter(sprite => !sprite.extra && sprite.kind !== 'lightEffect').flatMap(({ transform, size }) =>
    [0, size.width].flatMap(x => [0, size.height].map(y => transformPoint(transform, { x, y }))));
  if (!corners.length) return;
  const xs = corners.map(p => p.x);
  const ys = corners.map(p => p.y);
  return {
    left: (Math.min(...xs) - crop.x) / crop.width * 100 + '%',
    top: (Math.min(...ys) - crop.y) / crop.height * 100 + '%',
    width: (Math.max(...xs) - Math.min(...xs)) / crop.width * 100 + '%',
    height: (Math.max(...ys) - Math.min(...ys)) / crop.height * 100 + '%',
  };
}

function adjust(drag: Drag, start: Point, point: Point, nodes: ReturnType<typeof drawScene>['nodes'], wholeGame: boolean): Drag {
  const { base, target, layoutName } = drag;
  const pose = layoutOf(base, layoutName).placements[target]!;
  const withLayout = wholeGame ? { layout: layoutName } : {};
  const { tx, ty } = nodes.get(target)!.world;
  if (drag.resize) {
    const distance = (p: Point) => Math.hypot(p.x - tx, p.y - ty);
    const factor = Math.max(0.01, distance(point) / Math.max(0.01, distance(start)));
    const scaleX = pose.scaleX * factor;
    const scaleY = pose.scaleY * factor;
    return { ...drag, pose: { ...pose, scaleX, scaleY }, change: { target, edit: { type: 'ResizeElement', scaleX, scaleY, ...withLayout } } };
  }
  const parent = base.hierarchy.elements.find(e => 'children' in e && e.children.includes(target));
  const { a, b, c, d } = parent ? nodes.get(parent.id)!.world : { a: 1, b: 0, c: 0, d: 1 };
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const position = {
    x: pose.position.x + (d * dx - c * dy) / (a * d - b * c),
    y: pose.position.y + (a * dy - b * dx) / (a * d - b * c),
  };
  if (drag.lampStart) {
    const { lampId, startFlameY, startFloorY, lampScale, minSceneHeight, carrierId } = drag.lampStart;
    const saved = readSceneLight(base, lampId);
    if (saved && isLamp(saved.element)) {
      const nextHeight = Math.max(minSceneHeight, startFloorY - (startFlameY + dy)) / lampScale;
      const change: Change = carrierId
        ? {
            target: lampId,
            edit: {
              type: 'SetSceneLight',
              lightKind: 'lamp',
              light: { ...saved, element: { ...saved.element, height: nextHeight } },
              carrier: { id: carrierId, position, ...withLayout },
            },
          }
        : {
            target: lampId,
            edit: {
              type: 'SetSceneLight',
              lightKind: 'lamp',
              light: {
                ...saved,
                element: { ...saved.element, height: nextHeight },
                ...(layoutName === 'portrait'
                  ? { portrait: { ...(saved.portrait ?? saved.landscape), position } }
                  : { landscape: { ...saved.landscape, position } }),
              },
            },
          };
      return { ...drag, pose: { ...pose, position }, nextHeight, change };
    }
  }
  return { ...drag, pose: { ...pose, position }, change: { target, edit: { type: 'MoveElement', position, ...withLayout } } };
}

export type Inspection = {
  label: string; view: View; before?: View; crop: import('../../../../libs/scenaria/contracts/index.ts').Region;
  overlay?: React.ReactNode; revealed?: boolean; initialSplit?: number; sides?: [string, string] | undefined;
  previewStatus?: string;
  previewTone?: 'preview' | undefined;
  statusControls?: React.ReactNode;
  hideReturnButton?: boolean | undefined;
  spinScene?: BuiltScene | undefined;
  allowSpin?: boolean | undefined;
  candidateFocus?: View;
};

export function Canvas({ scene, artwork, selected, select, edit, localActions, solo, before, editable, comparison, inspection,
  exitInspection, currentArtwork, spinning = false, lighting, layoutName = 'landscape', onLayoutChange, wholeGame = false,
  guides = false, onToggleGuides, suggested = [], hasSavedPortrait = true }: {
  inspection?: Inspection | undefined;
  exitInspection?: (() => void) | undefined;
  currentArtwork?: string | undefined;
  /** Scroll the reels in place. This is only a view of the scene. */
  spinning?: boolean;
  scene: BuiltScene; artwork: Artwork; selected: string; select: (id: string) => void;
  localActions: number;
  edit: (change: Change) => void; solo: boolean; before: BuiltScene | undefined; editable: boolean; comparison: string;
  lighting?: { draft?: LightingDraft | undefined; preview: (draft?: LightingDraft) => void } | undefined;
  layoutName?: LayoutViewName | undefined;
  onLayoutChange?: ((layout: LayoutViewName) => void) | undefined;
  wholeGame?: boolean | undefined;
  guides?: boolean | undefined;
  onToggleGuides?: (() => void) | undefined;
  suggested?: readonly string[] | undefined;
  hasSavedPortrait?: boolean | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const id = useId();
  const [renderer, setRenderer] = useState<Renderer>();
  const [error, setError] = useState('');
  const hit = useRef<ReturnType<Renderer['render']> | undefined>(undefined);
  const [manualSplit, setSplit] = useState<number>();
  const split = manualSplit ?? inspection?.initialSplit ?? 50;
  const splitKey = inspection?.sides ? 'labeled comparison' : inspection?.label;
  useLayoutEffect(() => { setSplit(undefined); }, [splitKey, selected]);
  const [drag, setDrag] = useState<Drag>();
  const [ringDrag, setRingDrag] = useState<{
    id: number; layoutName: LayoutViewName; startY: number; startFloorY: number; flameY: number; lampScale: number; minSceneHeight: number;
    lampId: string; base: BuiltScene; moved: boolean; nextHeight?: number;
  }>();
  const [ringTipped, setRingTipped] = useState(false);
  const turn = useRef<Turn>({ offset: 0 });
  const paint = useRef<() => void>(undefined);
  const [cancelled, setCancelled] = useState(false);
  const layout = layoutOf(scene, layoutName);
  const preparedView = useMemo(() => prepareSceneView(scene), [scene]);
  const preparedDraw = useMemo(() => prepareSceneDrawing(scene), [scene]);
  const anchors = useMemo(() => preparedDraw(0, { lighting: false, layout: layoutName }).nodes, [preparedDraw, layoutName]);
  useLayoutEffect(() => { setCancelled(false); }, [localActions, selected]);
  useLayoutEffect(() => {
    if (!drag) return;
    if (drag.layoutName !== layoutName || selected !== (drag.select ?? drag.target)) {
      if (drag.nextHeight !== undefined || (lighting?.draft && 'height' in lighting.draft)) lighting?.preview();
      setDrag(undefined);
      return;
    }
    if (drag.invalid) return;
    const next = editable && !error && refreshDrag(drag, scene, layoutName);
    if (next) {
      if (next !== drag) {
        setDrag(next);
        if (next.lampPreview && next.base !== drag.base) lighting?.preview(next.lampPreview);
      }
    } else if (drag.change) {
      if (drag.nextHeight !== undefined || drag.lampPreview || (lighting?.draft && 'height' in lighting.draft)) lighting?.preview();
      setDrag(undefined);
      setCancelled(true);
    } else {
      // Keep the captured press until we can distinguish a click from a drag.
      setDrag({ ...drag, invalid: true });
    }
  }, [drag, editable, lighting, scene, selected, error, layoutName]);
  const draft = lighting?.draft;
  const groundDraft = draft && 'ground' in draft ? draft.ground : undefined;
  const heightDraft = draft && 'height' in draft ? draft.height : undefined;
  const ground = layout.ground ?? { top: layout.size.height / 3, depth: 0.3 };
  const display = drag?.change && drag.resize ? {
    ...scene,
    layouts: layoutName === 'portrait' && scene.layouts.portrait
      ? { ...scene.layouts, portrait: { ...scene.layouts.portrait, placements: { ...scene.layouts.portrait.placements, [drag.target]: drag.pose } } }
      : { ...scene, layouts: { ...scene.layouts, landscape: { ...scene.layouts.landscape, placements: { ...scene.layouts.landscape.placements, [drag.target]: drag.pose } } } }.layouts,
  } : scene;
  const positions = useMemo(() => drag?.change && !drag.resize ? new Map([[drag.target, drag.pose.position]]) : undefined, [drag]);
  const isolate = solo && !before && layout.placements[selected] ? selected : undefined;
  useLayoutEffect(() => {
    if (!ringDrag) return;
    const active = editable && !error && !before && !inspection && !isolate && !!lighting
      && ringDrag.layoutName === layoutName
      && selected === ringDrag.lampId
      && samePlacement({ base: ringDrag.base, target: ringDrag.lampId, lampId: ringDrag.lampId }, scene, layoutName)
      && scene.hierarchy.elements.some(e => e.id === ringDrag.lampId && isLamp(e));
    if (!active) {
      lighting?.preview();
      setRingDrag(undefined);
    } else if (ringDrag.base !== scene) {
      setRingDrag({ ...ringDrag, base: scene });
      if (ringDrag.moved && ringDrag.nextHeight !== undefined) lighting?.preview({ height: ringDrag.nextHeight });
    }
  }, [ringDrag, editable, error, before, inspection, isolate, lighting, selected, scene, layoutName]);
  useEffect(() => {
    if (!drag && !ringDrag) return;
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (ringDrag) setRingDrag(undefined);
      if (drag) setDrag(undefined);
      lighting?.preview();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drag, ringDrag, lighting]);
  useEffect(() => {
    const canvas = document.createElement('canvas');
    host.current!.append(canvas);
    let disposed = false;
    let instance: Renderer | undefined;
    createSceneRenderer(canvas).then(value => {
      if (disposed) return value.destroy();
      instance = value;
      setRenderer(value);
    }, () => { if (!disposed) setError('WebGL is unavailable. Check graphics support and reopen.'); });
    return () => {
      disposed = true;
      // A spin can outlive this canvas. It draws again once the next one is ready.
      paint.current = undefined;
      instance?.destroy();
      canvas.remove();
      // A hidden scene keeps its state, and must not draw with this renderer when it returns.
      setRenderer(undefined);
      hit.current = undefined;
    };
  }, []);
  // A comparison or review always shows the reels at rest unless spinning is explicitly enabled.
  const still = !!before || (!!inspection && !inspection.allowSpin);
  const spinTarget = inspection?.spinScene ?? scene;
  useLayoutEffect(() => {
    if (!renderer) return;
    if (still) turn.current = { offset: 0 };
    paint.current = () => {
      try {
        const images = inspection?.spinScene
          ? artwork(inspection.spinScene)
          : before ? new Map([...artwork(before), ...artwork(display)]) : artwork(display);
        const compatibleBefore = before && layoutName === 'portrait' && !before.layouts.portrait
          ? { ...before, layouts: { ...before.layouts, portrait: suggestPortraitLayout(before).layout } }
          : before;
        const previous = compatibleBefore ? sceneView(compatibleBefore, undefined, 0, { layout: layoutName }) : inspection?.before;
        const options = {
          ...(layoutName === 'portrait' && !inspection?.spinScene && { layout: 'portrait' as const }),
          ...(draft && 'direction' in draft && { sun: draft }),
          ...(draft && 'night' in draft && { night: draft.night }),
          ...(groundDraft && { ground: groundDraft }),
          ...(heightDraft !== undefined && { height: heightDraft }),
        };
        const view = inspection?.spinScene
          ? sceneView(inspection.spinScene, undefined, turn.current.offset, { ...options, layout: 'landscape' })
          : inspection?.view ?? (display === scene ? preparedView(isolate, turn.current.offset, options, positions)
          : sceneView(display, isolate, turn.current.offset, options));
        hit.current = renderer.render(view, images, {
          ...(inspection && { crop: inspection.crop }),
          ...(previous && { compare: { before: previous, split: split / 100 } }),
        });
        setError('');
      } catch (error) {
        hit.current = undefined;
        setError(error instanceof ReelMaskError ? 'This scene’s reel mask can’t be used. It must be a solid gray picture.'
          : 'Artwork unavailable. Check the loaded scene.');
      }
    };
    paint.current();
  }, [renderer, display, scene, preparedView, positions, isolate, before, split, artwork, inspection, still, draft, groundDraft, heightDraft, layoutName]);
  useSpin({ turn, paint, spinning, still, length: reelLength(spinTarget.grid, spinTarget.symbols) });

  function point(event: { clientX: number; clientY: number }) {
    const rect = host.current!.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * layout.size.width / rect.width,
      y: (event.clientY - rect.top) * layout.size.height / rect.height };
  }

  function prepareSelection(event: PointerEvent<HTMLDivElement>) {
    if (!editable || before || event.button !== 0) return;
    const isRing = event.target instanceof HTMLButtonElement && !!event.target.dataset.ring;
    const isLampBtn = event.target instanceof HTMLButtonElement && !!event.target.dataset.lamp;
    const isResize = event.target instanceof HTMLButtonElement && 'resize' in event.target.dataset;
    if (!isRing && !isLampBtn && !isResize && (event.target instanceof HTMLButtonElement
      || (event.target instanceof Element && event.target.closest('[role="slider"]')))) return;
    const field = event.currentTarget.ownerDocument.activeElement;
    if (field instanceof HTMLInputElement && field.closest('.workspace-inspector')) {
      // Committing the draft can remove a warning and shift the board.
      // Keep the original scene point for canvas picking against the updated hit map.
      if (!isRing && !isLampBtn && !isResize) pickPoints.set(event.nativeEvent, point(event));
      flushSync(() => field.blur());
    }
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (!editable || before || !hit.current || event.button !== 0) return;
    // After a native dialog, the next down may precede any hover or loss of capture.
    if (drag && drag.id !== event.pointerId) return;
    const cur = latest.current;
    const pressedLampId = event.target instanceof HTMLButtonElement ? event.target.dataset.lamp : undefined;
    const resize = event.target instanceof HTMLButtonElement && !pressedLampId;
    const origin = pickPoints.get(event.nativeEvent) ?? point(event);
    setCancelled(false);
    const path = hit.current.hitTest(origin);
    const selectionTarget = pressedLampId ?? (resize ? selected : event.ctrlKey ? path.at(-1) : path.includes(selected) ? selected : path[0]);
    select(selectionTarget ?? '');
    if (!selectionTarget) return;
    const target = pressedLampId && cur.lampCarrier && pressedLampId === cur.lamp?.id ? cur.lampCarrier.id : selectionTarget;
    const lampId = cur.showLighting && cur.lamp && (cur.layoutName !== 'portrait' || hasSavedPortrait)
      && (target === cur.lamp.id || target === cur.lampCarrier?.id)
      ? cur.lamp.id : undefined;
    let lampStart: Drag['lampStart'];
    if (!resize && lampId && cur.lamp) {
      const heightLocked = cur.lamp.lock === 'artwork' || cur.lamp.lock === 'all';
      const stands = cur.lampCarrier ? cur.anchors.get(cur.lampCarrier.id)!.world.ty > cur.ground.top : false;
      if (!heightLocked && (!cur.lampCarrier || !stands)) {
        const lampWorld = cur.anchors.get(cur.lamp.id)!.world;
        const lampScale = (Math.hypot(lampWorld.a, lampWorld.b) + Math.hypot(lampWorld.c, lampWorld.d)) / 2 || 1;
        lampStart = {
          lampId: cur.lamp.id,
          startFlameY: lampWorld.ty,
          startFloorY: lampWorld.ty + cur.lamp.height * lampScale,
          lampScale,
          minSceneHeight: cur.layout.size.height * 0.03,
          ...(cur.lampCarrier && { carrierId: cur.lampCarrier.id }),
        };
      }
    }
    capturePointer(event);
    setDrag({ resize, id: event.pointerId, base: cur.scene, layoutName: cur.layoutName, target, select: selectionTarget, pose: cur.layout.placements[target]!,
      clientX: event.clientX, clientY: event.clientY, ...(lampId && { lampId }), ...(lampStart && { lampStart }) });
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag?.id !== event.pointerId) return;
    if (drag.nextHeight !== undefined || drag.lampPreview || (showLighting?.draft && 'height' in showLighting.draft)) showLighting?.preview();
    setDrag(undefined);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    if (drag?.id !== event.pointerId) return;
    if (drag.nextHeight !== undefined || drag.lampPreview || (showLighting?.draft && 'height' in showLighting.draft)) showLighting?.preview();
    setDrag(undefined);
    if (event.button === 0 && drag.change && editable && drag.layoutName === layoutName) edit(drag.change);
  }
  const viewOpts = layoutName === 'portrait' ? { layout: 'portrait' as const } : undefined;
  const box = layout.placements[selected] && !before && !inspection && !error && bounds(display === scene
    ? preparedView(selected, 0, viewOpts, positions) : sceneView(display, selected, 0, viewOpts));
  const suggestedBoxes = !before && !inspection && !error ? suggested.flatMap(id => {
    if (!layout.placements[id]?.visible) return [];
    const sBox = bounds(display === scene ? preparedView(id, 0, viewOpts, positions) : sceneView(display, id, 0, viewOpts));
    return sBox ? [{ id, box: sBox }] : [];
  }) : [];
  const candidateBox = !error && inspection?.candidateFocus && bounds(inspection.candidateFocus, inspection.crop);
  const label = inspection?.label ?? (before ? comparison : spinning ? 'Spin preview' : isolate ? 'Solo' : 'Current scene');
  const selection = scene.hierarchy.elements.find(element => element.id === selected);
  const showLighting = !before && !inspection && !isolate && !error ? lighting : undefined;
  const liveNodes = useMemo(() => positions ? preparedDraw(0, { lighting: false, layout: layoutName }, positions).nodes : anchors,
    [preparedDraw, anchors, positions, layoutName]);
  const lamp = showLighting && scene.hierarchy.elements.find(isLamp);
  const lampCarrier = lamp && scene.hierarchy.elements.find(node => node.kind === 'prop' && node.children.includes(lamp.id));
  const flame = lamp && liveNodes.get(lamp.id)?.world;
  const background = showLighting && scene.hierarchy.elements.find(node => node.kind === 'background');
  const latest = useRef({ scene, layout, layoutName, anchors, ground, showLighting, lamp, lampCarrier, flame, heightDraft });
  latest.current = { scene, layout, layoutName, anchors, ground, showLighting, lamp, lampCarrier, flame, heightDraft };
  const artboardStyle: CSSProperties & { '--art-ratio': number } = {
    '--art-ratio': inspection ? inspection.crop.width / inspection.crop.height : layout.size.width / layout.size.height,
  };
  const splitStyle: CSSProperties & { '--split': string } = { '--split': split + '%' };
  const isSelectedSuggested = !!selection && suggested.includes(selection.id) && !!layout.placements[selection.id]?.visible;
  const isSelectedHidden = !!selection && !layout.placements[selection.id]?.visible;
  const gridSpan = wholeGame && guides && !error && !before && !inspection
    ? reelGridSpan(scene, layoutName, liveNodes)
    : undefined;
  return <>
    <div className={'workbench-scene-status' + (inspection?.statusControls || inspection?.hideReturnButton ? ' wg-status' : '')}>
      <strong className={chipClassName({ className: inspection ? 'preview' : undefined })}><Dot />{inspection?.previewStatus ?? label}</strong>
      {inspection?.statusControls}
      {cancelled ? <FieldError id={id + '-drag'}>Drag cancelled. Try again.</FieldError>
        : inspection?.previewStatus && !inspection.hideReturnButton ? <Button onClick={exitInspection} className="comparison-return">Return to current scene <MenuKey>Esc</MenuKey></Button>
        : !inspection?.hideReturnButton ? <span>{selection ? selection.name + (isSelectedSuggested ? ' · suggested' : isSelectedHidden ? ' · hidden' : !inspection && !before && !isolate && currentArtwork
          ? ' · ' + currentArtwork + ' in scene' : ' selected') : 'Nothing selected'}</span> : null}
      {wholeGame && !before && !inspection && <div className="scene-layout">
        <Button tone="quiet" aria-pressed={guides} onClick={onToggleGuides}
          title="Safe square: scenery that every screen shows. Dark areas: keep them quiet for buttons.">Guides</Button>
        <div className={segmentedClassName()} role="group" aria-label="Layout">
          {(['portrait', 'landscape'] as const).map(name => (
            <button key={name} type="button" aria-pressed={layoutName === name} onClick={() => onLayoutChange?.(name)}>
              {name === 'portrait' ? 'Portrait' : 'Landscape'}
            </button>
          ))}
        </div>
      </div>}
      {!inspection?.hideReturnButton && <span className="workbench-dimensions">{wholeGame ? '' : 'Landscape · '}{layout.size.width.toLocaleString('en-US')} × {layout.size.height.toLocaleString('en-US')}</span>}
    </div>
    <div className="workbench-grid">
      <div className="artboard" style={artboardStyle}>
        {/* A tour can press the canvas only once there is a renderer to find what is under the pointer. */}
        <div {...renderer && tour('board')} className="artboard-image scene-board" data-preview={!!inspection}
          data-comparison={!!inspection?.previewStatus} style={splitStyle}
          onPointerDownCapture={prepareSelection} onPointerDown={start}
          onDoubleClick={event => {
            if (before || !editable) return;
            const path = hit.current?.hitTest(point(event)) ?? [];
            select(path[path.indexOf(selected) + 1] ?? selected);
          }}
          onPointerMove={event => {
            if (drag?.id !== event.pointerId) return;
            // Releasing the primary button while another is held sends a move
            // with button 0. An ordinary hover after a dialog has button -1.
            if (!(event.buttons & 1)) return finish(event);
            if (!drag.change && Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < 4) return;
            if (drag.invalid) {
              setDrag(undefined);
              setCancelled(true);
              return;
            }
            // Map both ends through the current board rectangle after a refresh.
            const nextDrag = adjust(drag, point(drag), point(event), anchors, wholeGame);
            let lampPreview: Drag['lampPreview'];
            if (showLighting && lamp && (nextDrag.nextHeight !== undefined
              || nextDrag.target === lamp.id || nextDrag.target === lampCarrier?.id)) {
              const live = preparedDraw(0, { lighting: false, layout: layoutName }, new Map([[nextDrag.target, nextDrag.pose.position]])).nodes.get(lamp.id)?.world;
              const liveScale = live ? (Math.hypot(live.a, live.b) + Math.hypot(live.c, live.d)) / 2 || 1 : undefined;
              lampPreview = {
                height: nextDrag.nextHeight ?? lamp.height,
                ...(live && { flameY: live.ty, lampScale: liveScale }),
              };
              showLighting.preview(lampPreview);
            }
            setDrag(lampPreview ? { ...nextDrag, lampPreview } : nextDrag);
          }}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onPointerUp={finish}>
          <div id={id} ref={host} hidden={!!error} />
          {lamp && flame && <button type="button" data-lamp={lamp.id} aria-label="Move lamp"
            aria-pressed={selected === lamp.id} className="scene-lamp-mark" disabled={!editable || (layoutName === 'portrait' && !hasSavedPortrait)}
            style={{ left: flame.tx / layout.size.width * 100 + '%',
              top: flame.ty / layout.size.height * 100 + '%' }}
            onClick={event => { if (event.detail === 0) select(lamp.id); }}
            onKeyDown={event => {
              const steps: Record<string, Point> = {
                ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
                ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
              };
              const step = steps[event.key];
              if (!step) return;
              event.preventDefault();
              event.stopPropagation();
              const scale = event.shiftKey ? 10 : 1;
              const moveTarget = lampCarrier ? lampCarrier.id : lamp.id;
              const moveParent = scene.hierarchy.elements.find(node => 'children' in node && node.children.includes(moveTarget));
              const { a, b, c, d } = moveParent ? liveNodes.get(moveParent.id)!.world : { a: 1, b: 0, c: 0, d: 1 };
              const det = a * d - b * c;
              if (!det || !Number.isFinite(det)) return;
              const pose = layout.placements[moveTarget]!;
              const dx = step.x * scale, dy = step.y * scale;
              const position = { x: pose.position.x + (d * dx - c * dy) / det, y: pose.position.y + (a * dy - b * dx) / det };
              const heightLocked = lamp.lock === 'artwork' || lamp.lock === 'all';
              const stands = lampCarrier ? liveNodes.get(lampCarrier.id)!.world.ty > ground.top : false;
              if (dy !== 0 && !heightLocked && (!lampCarrier || !stands)) {
                const saved = readSceneLight(scene, lamp.id);
                if (saved && isLamp(saved.element)) {
                  const lampScale = (Math.hypot(flame.a, flame.b) + Math.hypot(flame.c, flame.d)) / 2 || 1;
                  const minSceneHeight = layout.size.height * 0.03;
                  const oldFloorY = flame.ty + lamp.height * lampScale;
                  const nextHeight = Math.max(minSceneHeight, oldFloorY - (flame.ty + dy)) / lampScale;
                  edit({
                    target: lamp.id,
                    edit: lampCarrier
                      ? { type: 'SetSceneLight', lightKind: 'lamp',
                        light: { ...saved, element: { ...saved.element, height: nextHeight } },
                        carrier: { id: lampCarrier.id, position, ...(wholeGame && { layout: layoutName }) } }
                      : { type: 'SetSceneLight', lightKind: 'lamp',
                        light: { ...saved, element: { ...saved.element, height: nextHeight },
                          ...(layoutName === 'portrait'
                            ? { portrait: { ...(saved.portrait ?? saved.landscape), position } }
                            : { landscape: { ...saved.landscape, position } }) } },
                  });
                  return;
                }
              }
              edit({ target: moveTarget, edit: { type: 'MoveElement', ...(wholeGame && { layout: layoutName }), position } });
            }} />}
          {lamp && flame && selected === lamp.id && (() => {
            const lightEditable = editable && !(wholeGame && layoutName === 'portrait' && !hasSavedPortrait);
            const lampScale = (Math.hypot(flame.a, flame.b) + Math.hypot(flame.c, flame.d)) / 2 || 1;
            const minSceneHeight = layout.size.height * 0.03;
            const liveHeight = heightDraft ?? lamp.height;
            const floorY = flame.ty + liveHeight * lampScale;
            const ringY = Math.min(layout.size.height - 8, floorY);
            const isDark = floorY <= ground.top;
            const cancelRing = (event: PointerEvent<HTMLButtonElement>) => {
              if (ringDrag?.id !== event.pointerId) return;
              event.stopPropagation();
              setRingDrag(undefined);
              showLighting.preview();
            };
            const commitHeight = (nextHeight: number) => {
              const saved = readSceneLight(scene, lamp.id);
              if (!saved || !isLamp(saved.element) || nextHeight === lamp.height) return;
              edit({ target: lamp.id, edit: { type: 'SetSceneLight', lightKind: 'lamp',
                light: { ...saved, element: { ...saved.element, height: nextHeight } } } });
            };
            return <>
              {ringY - 8 > flame.ty + 14 && <svg className="scene-ring-line"
                viewBox={`0 0 ${layout.size.width} ${layout.size.height}`} preserveAspectRatio="none" aria-hidden="true">
                <path d={`M${flame.tx} ${flame.ty + 14}V${ringY - 8}`} />
              </svg>}
              <button type="button" data-ring={lamp.id} aria-label="Spot on the ground"
                className={'scene-lamp-ring' + (isDark ? ' dark' : '')} disabled={!lightEditable}
                style={{ left: flame.tx / layout.size.width * 100 + '%', top: ringY / layout.size.height * 100 + '%' }}
                onPointerDown={event => {
                  event.stopPropagation();
                  if (!lightEditable || event.button !== 0 || ringDrag) return;
                  event.preventDefault();
                  const cur = latest.current;
                  const curLamp = cur.lamp;
                  const curFlame = cur.flame;
                  if (!curLamp || !curFlame) return;
                  const curScale = (Math.hypot(curFlame.a, curFlame.b) + Math.hypot(curFlame.c, curFlame.d)) / 2 || 1;
                  const curMinHeight = cur.layout.size.height * 0.03;
                  const curHeight = cur.heightDraft ?? curLamp.height;
                  const curFloorY = curFlame.ty + curHeight * curScale;
                  const curRingY = Math.min(cur.layout.size.height - 8, curFloorY);
                  capturePointer(event);
                  setRingDrag({ id: event.pointerId, layoutName: cur.layoutName, startY: event.clientY,
                    startFloorY: curFloorY > cur.layout.size.height ? curRingY : curFloorY,
                    flameY: curFlame.ty, lampScale: curScale, minSceneHeight: curMinHeight,
                    lampId: curLamp.id, base: cur.scene, moved: false });
                }}
                onPointerMove={event => {
                  if (!ringDrag || ringDrag.id !== event.pointerId) return;
                  event.stopPropagation();
                  if (!lightEditable || ringDrag.layoutName !== layoutName || !samePlacement({ base: ringDrag.base, target: ringDrag.lampId, lampId: ringDrag.lampId }, scene, layoutName)
                    || !(event.buttons & 1)) return cancelRing(event);
                  if (!ringDrag.moved && Math.abs(event.clientY - ringDrag.startY) < 4) return;
                  if (!ringDrag.moved) setRingTipped(true);
                  const rect = host.current?.getBoundingClientRect();
                  const dy = (event.clientY - ringDrag.startY) * layout.size.height / (rect?.height || 1);
                  const nextFloorY = Math.max(ringDrag.flameY + ringDrag.minSceneHeight,
                    Math.min(layout.size.height, ringDrag.startFloorY + dy));
                  const nextHeight = (nextFloorY - ringDrag.flameY) / ringDrag.lampScale;
                  setRingDrag(cur => cur && cur.id === event.pointerId ? { ...cur, moved: true, nextHeight } : cur);
                  showLighting.preview({ height: nextHeight });
                }}
                onPointerUp={event => {
                  if (!ringDrag || ringDrag.id !== event.pointerId) return;
                  event.stopPropagation();
                  const rect = host.current?.getBoundingClientRect();
                  const dy = (event.clientY - ringDrag.startY) * layout.size.height / (rect?.height || 1);
                  const nextFloorY = Math.max(ringDrag.flameY + ringDrag.minSceneHeight,
                    Math.min(layout.size.height, ringDrag.startFloorY + dy));
                  const nextHeight = (nextFloorY - ringDrag.flameY) / ringDrag.lampScale;
                  const valid = lightEditable
                    && ringDrag.layoutName === layoutName
                    && samePlacement({ base: ringDrag.base, target: ringDrag.lampId, lampId: ringDrag.lampId }, scene, layoutName)
                    && ringDrag.moved;
                  setRingDrag(undefined);
                  showLighting.preview();
                  if (valid) commitHeight(nextHeight);
                }}
                onPointerCancel={cancelRing} onLostPointerCapture={cancelRing}
                onKeyDown={event => {
                  if (event.key === 'Escape' && ringDrag) {
                    event.stopPropagation();
                    setRingDrag(undefined);
                    showLighting.preview();
                    return;
                  }
                  if (!lightEditable) return;
                  const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
                  if (!dy) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setRingTipped(true);
                  const step = event.shiftKey ? 10 : 1;
                  const nextFloorY = Math.max(flame.ty + minSceneHeight, floorY + dy * step);
                  commitHeight((nextFloorY - flame.ty) / lampScale);
                }} />
              {!ringTipped && <span className={'la-tip' + (flame.tx > layout.size.width * 0.7 ? ' left' : '')}
                style={{ left: flame.tx / layout.size.width * 100 + '%', top: ringY / layout.size.height * 100 + '%' }}>
                Drag it nearer or farther
              </span>}
            </>;
          })()}
          {showLighting && background && selected === background.id && scene.hierarchy.elements.some(node => node.kind === 'light') &&
            <LightingSlider label="Ground line" value={groundDraft?.top ?? ground.top} max={layout.size.height}
              disabled={!editable || (layoutName === 'portrait' && !hasSavedPortrait)} revision={`${scene.revisionId}:${layoutName}`} className="scene-ground-line"
              preview={top => showLighting.preview(top === undefined ? undefined : { ground: { ...ground, top } })}
              commit={top => {
                if (top !== ground.top) edit({ target: background.id,
                  edit: { type: 'SetSceneGround', layout: layoutName, ground: { ...ground, top } } });
              }} />}
          {wholeGame && guides && !error && !before && !inspection && (() => {
            const stdView = LAYOUT_STANDARD[layoutName].view;
            return <div className="scene-guides" aria-hidden="true">
              {LAYOUT_STANDARD[layoutName].reserves.map((r, i) => (
                <div key={i} className={'reserve' + ('kind' in r && r.kind ? ' ' + r.kind : '')} style={{
                  left: r.x / stdView.width * 100 + '%',
                  top: r.y / stdView.height * 100 + '%',
                  width: r.width / stdView.width * 100 + '%',
                  height: r.height / stdView.height * 100 + '%',
                }}><span>{r.label}</span></div>
              ))}
              <div className="safe" style={{
                left: (stdView.width - LAYOUT_STANDARD.safe) / 2 / stdView.width * 100 + '%',
                top: (stdView.height - LAYOUT_STANDARD.safe) / 2 / stdView.height * 100 + '%',
                width: LAYOUT_STANDARD.safe / stdView.width * 100 + '%',
                height: LAYOUT_STANDARD.safe / stdView.height * 100 + '%',
              }}><span>Safe square</span></div>
              {gridSpan && <div className={'reels-span' + (gridSpan.belowTarget ? ' below' : '')}>
                <span>{gridSpan.label}</span>
                {gridSpan.hint && <small>{gridSpan.hint}</small>}
              </div>}
            </div>;
          })()}
          {suggestedBoxes.map(({ id: suggestedId, box: sBox }) => (
            <div key={suggestedId} className={'scene-suggested' + (suggestedId === selected ? ' selected' : '')} style={sBox} aria-hidden="true">
              <span>Suggested</span>
            </div>
          ))}
          {box && <div {...tour('selection')} className="scene-box" style={box}><button {...tour('resize')} data-resize="" aria-label="Resize selection" disabled={!editable}
            onKeyDown={event => {
              const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
              if (!direction) return;
              event.preventDefault();
              const { scaleX, scaleY } = layout.placements[selected]!;
              const factor = 1.05 ** direction;
              edit({ target: selected, edit: { type: 'ResizeElement', scaleX: scaleX * factor, scaleY: scaleY * factor, ...(wholeGame && { layout: layoutName }) } });
            }} /></div>}
          {!error && inspection?.overlay}
          {candidateBox && <div className="scene-candidate-focus" aria-hidden="true">
            <div className="scene-box" style={candidateBox} />
          </div>}
          {!error && inspection?.sides && <div className="scene-comparison-labels">
            <span>{inspection.sides[0]}</span><span>{inspection.sides[1]}</span>
          </div>}
          {(before || inspection?.before) && <Divider {...tour('divider')} label="Compare scenes" controls={id} axis="x" className="ember-comparison-divider"
            value={split} min={0} max={100} step={5} unitsPerPixel={() => 100 / (host.current?.clientWidth || 1)}
            onChange={setSplit} />}
        </div>
        {error && <FieldError id={id + '-error'}>{error}</FieldError>}
      </div>
      {wholeGame && guides && !error && !before && !inspection && gridSpan && (
        <div className={'scene-guides-readout' + (gridSpan.belowTarget ? ' below' : '')} aria-hidden="true">
          <span>{gridSpan.label}</span>
          {gridSpan.hint && <small>{gridSpan.hint}</small>}
        </div>
      )}
    </div>
  </>;
}
