import { isLamp, isSun, propContact } from '@slotbench/scene';
import { SelectField } from '@slotbench/ui/field';
import { useRef, type CSSProperties, type PointerEvent } from 'react';
import type { BuiltScene, Element, Layout, Placement } from '../../../../libs/scenaria/contracts/index.ts';
import { lightKindOf, readSceneLight, type SetLightShadows } from '../../../../libs/scenaria/scene/lights.ts';
import { Button, capturePointer } from '../../../../libs/scenaria/ui/index.tsx';
import type { Artwork } from './Canvas.tsx';
import { ColorField, NumberField } from './Inspector.tsx';
import type { Change } from './revisions.ts';

export type LightingDraft = { direction: number; rise: number } | { ground: NonNullable<Layout['ground']> };

type Controls = {
  scene: BuiltScene; element?: Element | undefined; disabled: boolean; artwork: Artwork;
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

export function AddSceneLight({ scene, element, disabled, select, edit }: Controls) {
  const lamps = scene.hierarchy.elements.some(isLamp);
  const suns = scene.hierarchy.elements.some(isSun);
  const lampReason = lamps ? 'This scene already has a lamp.' : element?.kind === 'prop' && element.lit
    ? 'A piece that takes a shadow from the light cannot carry a lamp.' : undefined;
  function add(lightKind: 'lamp' | 'sun') {
    const id = crypto.randomUUID();
    const parent = lightKind === 'lamp' && element?.kind === 'prop' ? element : undefined;
    const { width } = scene.layouts.landscape.size;
    const pose = (layout: Layout): Placement => ({
      position: parent ? { x: 0, y: -layout.size.width / 30 }
        : { x: layout.size.width / 2 - layout.safeArea.x, y: layout.size.height * 0.65 - layout.safeArea.y },
      rotation: 0, scaleX: 1, scaleY: 1, opacity: 0.6, visible: true,
    });
    const definition = lightKind === 'lamp'
      ? { tint: '#ffb254', reach: width / 3, height: width / 30 }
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

export function SceneLightingFields({ scene, element, disabled, artwork, edit, preview, draft }: Controls & { draft?: LightingDraft | undefined }) {
  const lightKind = lightKindOf(element);
  const ground = scene.layouts.landscape.ground ?? { top: scene.layouts.landscape.size.height / 3, depth: 0.3 };
  const background = scene.hierarchy.elements.find(node => node.kind === 'background')!;
  const setGround = (value: typeof ground) => edit({
    target: background.id, edit: { type: 'SetSceneGround', layout: 'landscape', ground: value },
  });
  if (!element || element.kind === 'background') {
    if (!scene.hierarchy.elements.some(node => node.kind === 'light')) return null;
    return <fieldset className="scene-fields" disabled={disabled}>
      <NumberField label="Ground" value={ground.top} min={0} max={scene.layouts.landscape.size.height}
        commit={top => setGround({ ...ground, top })} />
      <NumberField label="Ground flatness" value={ground.depth} min={0.1} max={1}
        commit={depth => setGround({ ...ground, depth })} />
    </fieldset>;
  }
  if (lightKind) {
    const { id } = element;
    const saved = readSceneLight(scene, id)!;
    const writeLight = (light: typeof saved | null) => edit({ target: id, edit: { type: 'SetSceneLight', lightKind, light } });
    const pieces = scene.hierarchy.elements.filter(node => node.kind === 'prop' && !carries(scene, node));
    return <fieldset className="scene-fields" disabled={disabled}>
      <NumberField label="Strength" value={saved.landscape.opacity} min={0} max={1}
        commit={opacity => writeLight({ ...saved, landscape: { ...saved.landscape, opacity } })} />
      {isLamp(element) && <>
        <NumberField label="Reach" value={element.reach} min={Number.MIN_VALUE}
          commit={reach => writeLight({ ...saved, element: { ...element, reach } })} />
        <NumberField label="Height" value={element.height} min={Number.MIN_VALUE}
          commit={height => writeLight({ ...saved, element: { ...element, height } })} />
        <ColorField value={element.tint} commit={tint => writeLight({ ...saved, element: { ...element, tint } })} />
      </>}
      {isSun(element) && <>
        <NumberField label="How high" value={element.sun.rise} min={15} max={80}
          commit={rise => writeLight({ ...saved, element: { ...element, sun: { ...element.sun, rise } } })} />
        <label>Direction
          <LightingSlider label="Direction" value={draft && 'direction' in draft ? draft.direction : element.sun.direction}
            max={359} disabled={disabled} revision={scene.revisionId} className="scene-sun-dial" circular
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
    {carrier && <p>This piece carries the lamp.</p>}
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
      event.currentTarget.focus();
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
