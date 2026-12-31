import { drawScene, isLamp, isSun, propContact, transformPoint } from '@slotbench/scene';
import { SelectField } from '@slotbench/ui/field';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { BuiltScene, Element, Layout, Placement, SceneNight } from '../../../../libs/scenaria/contracts/index.ts';
import type { LayoutViewName } from '../../../../libs/scenaria/scene/index.ts';
import { flameOnProp, lightKindOf, readSceneLight, tieSceneLight, type SetLightShadows } from '../../../../libs/scenaria/scene/lights.ts';
import { Button, capturePointer, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import type { Artwork } from './Canvas.tsx';
import { ColorField, NumberField } from './Inspector.tsx';
import type { Change } from './revisions.ts';

export type LightingDraft =
  | { direction: number; rise: number }
  | { ground: NonNullable<Layout['ground']> }
  | { height: number; flameY?: number | undefined; lampScale?: number | undefined }
  | { night: SceneNight | false };

type Controls = {
  scene: BuiltScene; element?: Element | undefined; disabled: boolean; artwork: Artwork;
  layoutName?: LayoutViewName | undefined; hasSavedPortrait?: boolean | undefined;
  edit: (change: Change) => true | undefined; select: (id: string) => void;
  preview: (draft?: LightingDraft) => void;
};

const carries = (scene: BuiltScene, element: Element | undefined) => element?.kind === 'prop'
  && scene.hierarchy.elements.some(node => isLamp(node) && element.children.includes(node.id));

function frameFeet(scene: BuiltScene, frame: Extract<Element, { kind: 'frame' }>, artwork: Artwork) {
  const pictures = new Set([frame.variantId, scene.layouts.portrait?.pictures?.[frame.id],
    ...(scene.looks ?? []).flatMap(l => [l.pictures?.[frame.id], l.portraitPictures?.[frame.id]])]);
  const images = artwork(scene);
  const feet: NonNullable<SetLightShadows['pieces'][number]['feet']> = {};
  for (const variant of scene.variants) {
    if (!pictures.has(variant.id)) continue;
    const bytes = images.get(variant.id);
    if (!bytes) continue;
    const size = variant.crop.output;
    const { width, height } = size;
    const alpha = new Uint8Array(width * height);
    for (let pixel = 0; pixel < alpha.length; pixel++) alpha[pixel] = bytes[pixel * 4 + 3]!;
    const foot = propContact(size, alpha)?.pivot;
    if (foot) feet[variant.id] = foot;
  }
  return feet;
}

function groundRingFloorY(
  layout: Layout,
  nodes: ReturnType<typeof drawScene>['nodes'],
  parentId: string | undefined,
  flameY: number,
) {
  const top = layout.ground?.top ?? layout.size.height / 3;
  const minSceneHeight = layout.size.height * 0.03;
  const quarterGroundY = top + (layout.size.height - top) * 0.25;
  const parentFootY = parentId ? nodes.get(parentId)?.world.ty : undefined;
  return parentFootY !== undefined && parentFootY > top && parentFootY > flameY
    ? Math.max(parentFootY, flameY + minSceneHeight)
    : Math.max(quarterGroundY, flameY + minSceneHeight);
}

const defaultNightTint = '#263666';

export function SceneNightFields({ scene, disabled, edit, preview, draft }: {
  scene: BuiltScene; disabled: boolean; edit: (change: Change) => true | undefined;
  preview: (draft?: LightingDraft) => void; draft?: LightingDraft | undefined;
}) {
  const [localNight, setLocalNight] = useState<{
    baseNight: SceneNight | undefined; value: SceneNight | false;
  }>();
  const sliderRef = useRef<HTMLInputElement>(null);
  const cancelledGestureRef = useRef(false);
  const dragRef = useRef<{
    pointerId: number; baseNight: SceneNight | undefined; tint: string; reels: number; latest: SceneNight | null;
    cleanup: () => void;
  } | undefined>(undefined);
  const background = scene.hierarchy.elements.find(node => node.kind === 'background');
  const bgArtworkLocked = background?.lock === 'artwork' || background?.lock === 'all';
  const sameNight = (a: SceneNight | undefined, b: SceneNight | undefined) =>
    a === b || (a !== undefined && b !== undefined && a.amount === b.amount && a.tint === b.tint && a.reels === b.reels);

  const cancelDrag = () => {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = undefined;
    cancelledGestureRef.current = true;
    active.cleanup();
    setLocalNight(undefined);
    preview();
  };

  useEffect(() => {
    const active = dragRef.current;
    if (!active) return;
    if (disabled || bgArtworkLocked || !sameNight(scene.night, active.baseNight)) {
      cancelDrag();
    }
  }, [disabled, bgArtworkLocked, scene.night]);

  useEffect(() => () => {
    cancelDrag();
  }, []);

  const activeDraft = draft && 'night' in draft ? draft.night
    : localNight && sameNight(localNight.baseNight, scene.night) ? localNight.value : undefined;
  const night = activeDraft === false ? undefined : (activeDraft ?? scene.night);
  const amountPct = Math.round((night?.amount ?? 0) * 100);
  const reelsPct = Math.round((night?.reels ?? dragRef.current?.reels ?? 0.5) * 100);
  const tint = night?.tint ?? dragRef.current?.tint ?? defaultNightTint;

  const commitNight = (next: SceneNight | null) => {
    setLocalNight(undefined);
    preview();
    if (!background) return;
    const same = next === null
      ? scene.night === undefined
      : scene.night !== undefined
        && scene.night.amount === next.amount
        && scene.night.tint === next.tint
        && scene.night.reels === next.reels;
    if (!same) edit({ target: background.id, edit: { type: 'SetSceneNight', night: next } });
  };

  const endDrag = () => {
    const active = dragRef.current;
    if (!active) return;
    dragRef.current = undefined;
    active.cleanup();
    commitNight(active.latest);
  };

  const startDrag = (pointerId: number, trackSlider = false) => {
    cancelledGestureRef.current = false;
    if (dragRef.current) return;
    const onPointerUp = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      endDrag();
    };
    const onPointerCancel = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      cancelDrag();
    };
    const onPointerMove = (event: globalThis.PointerEvent) => {
      if (!trackSlider || !dragRef.current || !sliderRef.current) return;
      if (event.pointerId !== pointerId) return;
      if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) return;
      const rect = sliderRef.current.getBoundingClientRect();
      const pct = Math.max(0, Math.min(100, Math.round(((event.clientX - rect.left) / Math.max(1, rect.width)) * 100)));
      applyAmountPct(pct);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelDrag();
      }
    };
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('keydown', onKeyDown);
    dragRef.current = {
      pointerId,
      baseNight: scene.night,
      tint: night?.tint ?? defaultNightTint,
      reels: night?.reels ?? 0.5,
      latest: night ?? null,
      cleanup: () => {
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('keydown', onKeyDown);
      },
    };
  };

  const updateSlide = (next: SceneNight | null) => {
    const active = dragRef.current;
    if (active) {
      active.latest = next;
      const value = next ?? false;
      setLocalNight({ baseNight: active.baseNight, value });
      preview({ night: value });
    } else if (!cancelledGestureRef.current) {
      commitNight(next);
    }
  };

  const applyAmountPct = (pct: number) => {
    const active = dragRef.current;
    updateSlide(pct === 0 ? null : {
      amount: pct / 100,
      tint: active?.tint ?? night?.tint ?? defaultNightTint,
      reels: active?.reels ?? night?.reels ?? 0.5,
    });
  };

  const hasLamp = scene.hierarchy.elements.some(isLamp);
  const hasSun = scene.hierarchy.elements.some(isSun);
  const props = scene.hierarchy.elements.filter(node => node.kind === 'prop');
  const pieces = props.filter(node => !carries(scene, node));
  const allLit = pieces.length > 0 && pieces.every(piece => Boolean(piece.lit));

  return <fieldset className="scene-fields la-time" disabled={disabled || bgArtworkLocked}>
    <strong>Night</strong>
    <label className="wg-slide">
      <span>Day to night<output>{amountPct ? amountPct + '%' : 'Day'}</output></span>
      <input ref={sliderRef} type="range" min={0} max={100} value={amountPct} aria-label="Day to night"
        onPointerDown={event => {
          if (event.button !== 0) return;
          startDrag(event.pointerId, true);
        }}
        onKeyDown={() => { cancelledGestureRef.current = false; }}
        onChange={event => applyAmountPct(Number(event.target.value))} />
    </label>
    {amountPct > 0 ? <>
      <label className="wg-slide">
        <span>Keep the reels bright<output>{reelsPct}%</output></span>
        <input type="range" min={0} max={100} value={reelsPct} aria-label="Keep the reels bright"
          onPointerDown={event => {
            if (event.button !== 0) return;
            startDrag(event.pointerId, false);
          }}
          onKeyDown={() => { cancelledGestureRef.current = false; }}
          onChange={event => {
            const pct = Number(event.target.value);
            const active = dragRef.current;
            if (active) active.reels = pct / 100;
            updateSlide({
              amount: night?.amount ?? active?.latest?.amount ?? 1,
              tint: active?.tint ?? night?.tint ?? defaultNightTint,
              reels: pct / 100,
            });
          }} />
      </label>
      <label>Color of the night
        <input type="color" value={tint}
          onChange={event => commitNight({
            amount: night?.amount ?? 1,
            tint: event.target.value,
            reels: night?.reels ?? 0.5,
          })} />
      </label>
      {!hasLamp ? (
        <p>Add a lamp, and it lights the dark.</p>
      ) : pieces.length === 0 ? null : allLit ? (
        <p>
          The pieces cast soft shadows from the lamp.
          {hasSun ? ' By day the sun casts them.' : ' By day they are hard. Add a sun, and it takes over by day.'}
        </p>
      ) : (
        <div className="la-hint">
          <p>The pieces keep the shadows from the picture.</p>
          <Button size="small" tone="primary" onClick={() => {
            edit({ target: pieces[0]!.id, edit: {
              type: 'SetLightShadows', pieces: pieces.map(piece => ({ id: piece.id, amount: 1 })),
            } });
          }}>Soft shadows from the lamp</Button>
        </div>
      )}
      <Button onClick={() => commitNight(null)}>Back to day</Button>
    </> : (
      <p>Darkens the scene and lets its lamp do the work. Your pictures stay as they are.</p>
    )}
  </fieldset>;
}

export function AddSceneLight({ scene, element, disabled, select, edit }: Controls) {
  const lamps = scene.hierarchy.elements.some(isLamp);
  const suns = scene.hierarchy.elements.some(isSun);
  const lampReason = lamps ? 'This scene already has a lamp.' : element?.kind === 'prop' && element.lit
    ? 'A piece that takes a shadow from the light cannot carry a lamp.' : undefined;
  function add(lightKind: 'lamp' | 'sun') {
    const id = crypto.randomUUID();
    const parent = lightKind === 'lamp' && element?.kind === 'prop' ? element : undefined;
    const { width, height: layoutHeight } = scene.layouts.landscape.size;
    let lampHeight = width / 30;
    if (lightKind === 'lamp') {
      if (parent) {
        const nodes = drawScene(scene, 0, { lighting: false, layout: 'landscape' }).nodes;
        const m = nodes.get(parent.id)!.world;
        const parentScale = (Math.hypot(m.a, m.b) + Math.hypot(m.c, m.d)) / 2 || 1;
        const flameY = transformPoint(m, { x: 0, y: -width / 30 }).y;
        lampHeight = (groundRingFloorY(scene.layouts.landscape, nodes, parent.id, flameY) - flameY) / parentScale;
      } else {
        const flameY = layoutHeight * 0.45;
        lampHeight = groundRingFloorY(scene.layouts.landscape, new Map(), undefined, flameY) - flameY;
      }
    }
    const pose = (layout: Layout): Placement => ({
      position: parent ? { x: 0, y: -width / 30 }
        : { x: layout.size.width / 2 - layout.safeArea.x, y: layout.size.height * (lightKind === 'lamp' ? 0.45 : 0.65) - layout.safeArea.y },
      rotation: 0, scaleX: 1, scaleY: 1, opacity: 0.6, visible: true,
    });
    const definition = lightKind === 'lamp'
      ? { tint: '#ffb254', reach: width / 3, height: lampHeight }
      : { sun: { direction: 45, rise: 45 } };
    if (edit({ target: id, edit: { type: 'SetSceneLight', lightKind, light: {
      element: { kind: 'light', id, name: lightKind === 'lamp' ? 'Lamp' : 'Sun', ...definition },
      ...(parent && { parent: parent.id }), landscape: pose(scene.layouts.landscape),
      ...(scene.layouts.portrait && { portrait: pose(scene.layouts.portrait) }),
    } } })) select(id);
  }
  return <fieldset className="scene-fields" disabled={disabled}>
    <label>Add light
      <SelectField value="" onChange={event => {
        const kind = event.target.value;
        if (kind === 'lamp' || kind === 'sun') add(kind);
      }}>
        <option value="">Choose a light</option>
        <option value="lamp" disabled={!!lampReason}>Lamp</option>
        <option value="sun" disabled={suns}>Sun</option>
      </SelectField>
    </label>
    {(lampReason || suns) && <p>{lampReason} {suns && 'This scene already has a sun.'}</p>}
  </fieldset>;
}

export function SceneLightingFields({ scene, element, disabled, artwork, edit, preview, draft, layoutName = 'landscape', hasSavedPortrait = true }: Controls & { draft?: LightingDraft | undefined }) {
  const [tieError, setTieError] = useState('');
  useEffect(() => { setTieError(''); }, [scene.revisionId, element?.id]);
  const layoutDisabled = disabled || (layoutName === 'portrait' && !hasSavedPortrait);
  const activeLayout = layoutName === 'portrait' ? (scene.layouts.portrait ?? scene.layouts.landscape) : scene.layouts.landscape;
  const activeNodes = useMemo(
    () => drawScene(scene, 0, { lighting: false, layout: layoutDisabled ? 'landscape' : layoutName }).nodes,
    [scene, layoutName, layoutDisabled],
  );
  const lampSavedForMemo = element && isLamp(element) ? readSceneLight(scene, element.id) : undefined;
  const nearId = useMemo(
    () => (element && isLamp(element) && !lampSavedForMemo?.parent
      ? flameOnProp(scene, element.id, artwork(scene), layoutDisabled ? 'landscape' : layoutName)
      : undefined),
    [scene, element, lampSavedForMemo?.parent, artwork, layoutName, layoutDisabled],
  );
  const tie = (lampId: string, nextParentId: string | undefined) => {
    const result = tieSceneLight(scene, lampId, nextParentId);
    if (!result.ok) {
      setTieError(result.reason);
      return;
    }
    setTieError('');
    edit({ target: lampId, edit: result.edit });
  };
  const lightKind = lightKindOf(element);
  const ground = activeLayout.ground ?? { top: activeLayout.size.height / 3, depth: 0.3 };
  const background = scene.hierarchy.elements.find(node => node.kind === 'background')!;
  const setGround = (value: typeof ground) => edit({
    target: background.id, edit: { type: 'SetSceneGround', layout: layoutName, ground: value },
  });
  if (!element || element.kind === 'background') {
    if (!scene.hierarchy.elements.some(node => node.kind === 'light')) return null;
    return <fieldset className="scene-fields" disabled={layoutDisabled}>
      <NumberField label="Ground" value={ground.top} min={0} max={activeLayout.size.height}
        commit={top => setGround({ ...ground, top })} />
      <NumberField label="Ground flatness" value={ground.depth} min={0.1} max={1}
        commit={depth => setGround({ ...ground, depth })} />
    </fieldset>;
  }
  if (lightKind) {
    const { id } = element;
    const saved = readSceneLight(scene, id)!;
    const writeLight = (light: typeof saved | null) => edit({ target: id, edit: { type: 'SetSceneLight', lightKind, light } });
    const props = scene.hierarchy.elements.filter(node => node.kind === 'prop');
    const pieces = props.filter(node => !carries(scene, node));
    const parentNode = saved.parent ? scene.hierarchy.elements.find(node => node.id === saved.parent) : undefined;
    const nearProp = nearId ? props.find(node => node.id === nearId) : undefined;
    const otherLit = props.some(node => node.id !== saved.parent && Boolean(node.lit));
    const layoutOpacity = layoutName === 'portrait' ? (saved.portrait?.opacity ?? saved.landscape.opacity) : saved.landscape.opacity;
    return <fieldset className="scene-fields" disabled={layoutDisabled}>
      {isLamp(element) && <>
        <label>Moves with
          <SelectField value={saved.parent ?? ''} onChange={event => tie(id, event.target.value || undefined)}>
            <option value="">Nothing, it stands alone</option>
            {parentNode?.kind === 'group' && <option value={parentNode.id}>{parentNode.name}</option>}
            {props.map(prop => <option key={prop.id} value={prop.id}>{prop.name}</option>)}
          </SelectField>
        </label>
        {parentNode && <div className="la-tied">
          <p>Move {parentNode.name} or the light, and both go.</p>
          <Button size="small" onClick={() => tie(id, undefined)}>Untie</Button>
        </div>}
        {!saved.parent && nearProp && <div className="la-hint">
          <p>The light is on {nearProp.name}.{nearProp.lit ? ' Its shadow then comes from the picture.' : ''}</p>
          <Button size="small" tone="primary" onClick={() => tie(id, nearProp.id)}>Tie them together</Button>
        </div>}
        {otherLit && <p className="la-note">A piece that carries the lamp takes its shadow from the picture.</p>}
        {tieError && <FieldError id="lighting-tie-error">{tieError}</FieldError>}
      </>}
      <NumberField label="Strength" value={layoutOpacity} min={0} max={1}
        commit={opacity => writeLight(layoutName === 'portrait'
          ? { ...saved, portrait: { ...(saved.portrait ?? saved.landscape), opacity } }
          : { ...saved, landscape: { ...saved.landscape, opacity } })} />
      {isLamp(element) && (() => {
        const lampWorld = activeNodes.get(id)!.world;
        const lampScale = (Math.hypot(lampWorld.a, lampWorld.b) + Math.hypot(lampWorld.c, lampWorld.d)) / 2 || 1;
        const minSceneHeight = activeLayout.size.height * 0.03;
        const minLampHeight = minSceneHeight / lampScale;
        const effectiveFlameY = draft && 'flameY' in draft && draft.flameY !== undefined ? draft.flameY : lampWorld.ty;
        const effectiveScale = draft && 'lampScale' in draft && draft.lampScale !== undefined ? draft.lampScale : lampScale;
        const effectiveHeight = draft && 'height' in draft ? draft.height : element.height;
        const floorY = effectiveFlameY + effectiveHeight * effectiveScale;
        const groundTop = draft && 'ground' in draft ? draft.ground.top : ground.top;
        const reachGround = floorY > groundTop;
        return <>
          <NumberField label="Reach" value={element.reach} min={Number.MIN_VALUE} maxDecimals={1}
            commit={reach => writeLight({ ...saved, element: { ...element, reach } })} />
          <div>
            <NumberField label="Height above the ground" value={effectiveHeight} min={minLampHeight} maxDecimals={1}
              commit={height => writeLight({ ...saved, element: { ...element, height } })} />
            <p className={'la-note' + (reachGround ? '' : ' wg-warn')}>
              {reachGround
                ? 'The ring in the picture shows where it lights the ground. Drag it nearer or farther.'
                : 'The ring is above the ground, so the ground stays dark.'}
            </p>
            {!reachGround && <Button size="small" onClick={() => {
              const targetFloorY = groundRingFloorY(activeLayout, activeNodes, saved.parent, effectiveFlameY);
              writeLight({ ...saved, element: { ...element, height: (targetFloorY - effectiveFlameY) / effectiveScale } });
            }}>Put it on the ground</Button>}
          </div>
          <ColorField value={element.tint} commit={tint => writeLight({ ...saved, element: { ...element, tint } })} />
        </>;
      })()}
      {isSun(element) && <>
        <NumberField label="How high" value={element.sun.rise} min={15} max={80}
          commit={rise => writeLight({ ...saved, element: { ...element, sun: { ...element.sun, rise } } })} />
        <label>Direction
          <LightingSlider label="Direction" value={draft && 'direction' in draft ? draft.direction : element.sun.direction}
            max={359} disabled={layoutDisabled} revision={`${scene.revisionId}:${layoutName}`} className="scene-sun-dial" circular
            preview={direction => preview(direction === undefined ? undefined : { ...element.sun, direction })}
            commit={direction => {
              if (direction !== element.sun.direction) writeLight({ ...saved, element: { ...element, sun: { ...element.sun, direction } } });
            }} />
        </label>
      </>}
      <Button disabled={!pieces.length} onClick={() => {
        if (!pieces.length) return;
        edit({ target: pieces[0]!.id, edit: {
          type: 'SetLightShadows', pieces: pieces.map(piece => ({ id: piece.id, amount: 1 })),
        } });
      }}>Use the light on every piece</Button>
      <Button onClick={() => writeLight(null)}>Remove {lightKind}</Button>
    </fieldset>;
  }
  if ((element.kind !== 'frame' && element.kind !== 'prop')
    || !element.lit && !scene.hierarchy.elements.some(node => node.kind === 'light')) return null;
  const carrier = carries(scene, element);
  const lamp = element.kind === 'prop' ? scene.hierarchy.elements.find(isLamp) : undefined;
  const lampSaved = lamp ? readSceneLight(scene, lamp.id) : undefined;
  function setShadow(amount: number | null, measure = false) {
    if (measure && element?.kind === 'frame') {
      edit({ target: element.id, edit: { type: 'SetLightShadows',
        pieces: [{ id: element.id, amount, feet: frameFeet(scene, element, artwork) }] } });
    } else if (element) {
      edit({ target: element.id, edit: { type: 'SetLightShadows', pieces: [{ id: element.id, amount }] } });
    }
  }
  return <fieldset className="scene-fields" disabled={disabled}>
    <label>Shadow
      <SelectField value={element.lit ? 'light' : 'picture'} disabled={carrier}
        onChange={event => event.target.value === 'picture' ? setShadow(null) : setShadow(1, true)}>
        <option value="picture">From the picture</option><option value="light">From the light</option>
      </SelectField>
    </label>
    {carrier && lamp && <div className="la-tied">
      <p>The lamp moves with this piece.</p>
      <Button size="small" onClick={() => tie(lamp.id, undefined)}>Untie</Button>
    </div>}
    {!carrier && lamp && !lampSaved?.parent && <>
      <Button onClick={() => tie(lamp.id, element.id)}>Tie the lamp to it</Button>
      {element.lit && <p className="la-note">Its shadow then comes from the picture.</p>}
    </>}
    {tieError && <FieldError id="lighting-tie-error">{tieError}</FieldError>}
    {element.lit && <NumberField label="Amount" value={element.lit.amount} min={0} max={1} commit={setShadow} />}
  </fieldset>;
}

export function LightingSlider({ label, value, max, circular = false, disabled, revision, className, preview, commit }: {
  label: string; value: number; max: number; circular?: boolean; disabled: boolean; revision: string; className: string;
  preview: (value?: number) => void; commit: (value: number) => void;
}) {
  const drag = useRef<{ id: number; start: number; y: number; scale: number; revision: string }>(undefined);
  const style: CSSProperties & { '--lighting-value': string } = {
    '--lighting-value': circular ? value + 'deg' : value / max * 100 + '%',
  };
  const normalize = (next: number) => circular ? (Math.round(next) + 360) % 360 : Math.max(0, Math.min(max, Math.round(next)));
  function position(event: PointerEvent, active: NonNullable<typeof drag.current>) {
    if (!circular) return event.clientY === active.y ? active.start : normalize(active.start + (event.clientY - active.y) * active.scale);
    const rect = event.currentTarget.getBoundingClientRect();
    return normalize(Math.atan2(event.clientY - rect.top - rect.height / 2,
      event.clientX - rect.left - rect.width / 2) * 180 / Math.PI);
  }
  function cancel(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = undefined;
    preview();
  }
  return <div role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-valuemin={0} aria-valuemax={max}
    aria-valuenow={Math.round(value)} aria-valuetext={circular ? Math.round(value) + ' degrees' : undefined}
    aria-disabled={disabled || undefined} aria-orientation={circular ? undefined : 'vertical'} className={className} style={style}
    onPointerDown={event => {
      event.stopPropagation();
      if (disabled || event.button !== 0 || drag.current) return;
      event.preventDefault();
      capturePointer(event);
      const height = event.currentTarget.parentElement?.getBoundingClientRect().height || 1;
      const active = { id: event.pointerId, start: value, y: event.clientY, scale: max / height, revision };
      drag.current = active;
      if (circular) preview(position(event, active));
    }}
    onPointerMove={event => {
      const active = drag.current;
      if (active?.id !== event.pointerId) return;
      event.stopPropagation();
      if (active.revision !== revision || disabled) return cancel(event);
      preview(position(event, active));
    }}
    onPointerUp={event => {
      const active = drag.current;
      if (active?.id !== event.pointerId) return;
      event.stopPropagation();
      cancel(event);
      if (!disabled && active.revision === revision) commit(position(event, active));
    }}
    onPointerCancel={cancel} onLostPointerCapture={cancel}
    onKeyDown={event => {
      if (disabled) return;
      const steps: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1,
        PageDown: 15, PageUp: -15 };
      const step = steps[event.key];
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? max : step === undefined ? undefined : normalize(value + step);
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (next !== value) commit(next);
    }} />;
}
