import { Field, SelectField } from '@slotbench/ui/field';
import { useEffect, useId, useRef, useState } from 'react';
import { Lock, type BuiltScene, type Element } from '../../../../libs/scenaria/contracts/index.ts';
import { canChangePicture, type Edit, type LayoutViewName } from '../../../../libs/scenaria/scene/index.ts';
import { Button, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import { tour } from '../tours/controls.ts';
import { displayedVariantForInspector } from './layout-suggestions.ts';
import { pictureProtectionReason } from './protection.ts';

export function NumberField({ label, value, commit, min, max, maxDecimals, disabled }: {
  label: string; value: number; commit: (n: number) => void; min?: number; max?: number; maxDecimals?: number; disabled?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const shown = maxDecimals === undefined ? value : Math.round(value * 10 ** maxDecimals) / 10 ** maxDecimals;
  const invalid = draft !== undefined && (!draft || !Number.isFinite(Number(draft))
    || (min !== undefined && Number(draft) < min) || (max !== undefined && Number(draft) > max));
  return <label>{label}
    <Field type="number" step="any" min={min} max={max} disabled={disabled ?? false} aria-label={label} aria-invalid={invalid}
      aria-describedby={invalid ? id : undefined} value={draft ?? shown}
      onChange={e => setDraft(e.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') { event.stopPropagation(); setDraft(undefined); }
      }}
      onBlur={() => {
        if (draft !== undefined && !invalid && Number(draft) !== shown) commit(Number(draft));
        setDraft(undefined);
      }} />
    {invalid && <FieldError id={id}>Check the range</FieldError>}
  </label>;
}

export function ColorField({ value, commit }: { value: string; commit: (tint: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field = input.current!;
    // Let the native picker hold its intermediate colors. React's onChange
    // fires on every input, whereas native change ends one adjustment.
    function finish() {
      const tint = field.value;
      if (tint === value.toLowerCase()) return;
      field.value = value; // A cancelled lock override must revert the picker.
      commit(tint);
    }
    field.addEventListener('change', finish);
    field.addEventListener('blur', finish);
    return () => {
      field.removeEventListener('change', finish);
      field.removeEventListener('blur', finish);
    };
  }, [value, commit]);
  return <label>Color<input key={value} type="color" defaultValue={value} ref={input} /></label>;
}

export function Inspector({ scene, element, disabled, edit, layoutName = 'landscape', wholeGame = false, suggested = false, onKeepSuggested }: {
  scene: BuiltScene; element: Element; disabled: boolean; edit: (edit: Edit) => void;
  layoutName?: LayoutViewName | undefined; wholeGame?: boolean | undefined;
  suggested?: boolean | undefined; onKeepSuggested?: (() => void) | undefined;
}) {
  const { id } = element;
  const parent = scene.hierarchy.elements.find(e => 'children' in e && e.children.includes(id));
  const order = parent && 'children' in parent ? parent.children : scene.hierarchy.roots;
  const index = order.indexOf(id);
  function reorder(offset: number) {
    const siblings = [...order];
    siblings.splice(index, 1);
    siblings.splice(index + offset, 0, id);
    edit({ type: 'ReorderElement', siblings });
  }
  const layout = layoutName === 'portrait' ? (scene.layouts.portrait ?? scene.layouts.landscape) : scene.layouts.landscape;
  const pose = layout.placements[id]!;
  const withLayout = wholeGame ? { layout: layoutName } : {};
  const layoutLabel = layoutName === 'portrait' ? 'Portrait' : 'Landscape';
  const { variant, pivot, pivotDiffers } = displayedVariantForInspector(scene, element, layoutName);
  return <fieldset className="scene-fields" disabled={disabled}>
    {suggested && pose.visible && <div className="la-hint scene-place-hint">
      <p>Suggested place. Move it, resize it or keep it here.</p>
      <Button onClick={onKeepSuggested}>Keep here</Button>
    </div>}
    <div className="scene-row">
      <Button {...tour('visibility')} onClick={() => edit({ type: 'SetVisibility', visible: !pose.visible, ...withLayout })}>
        {pose.visible ? 'Hide' : 'Show'}{wholeGame ? ' in ' + layoutLabel : ''}
      </Button>
      <Button disabled={!index} onClick={() => reorder(-1)}>Raise</Button>
      <Button disabled={index === order.length - 1} onClick={() => reorder(1)}>Lower</Button>
    </div>
    <label>Protection
      <SelectField value={element.lock ?? ''} onChange={e => edit({ type: 'SetLock',
        lock: e.target.value ? Lock.parse(e.target.value) : null })}>
        <option value="">Unlocked</option><option value="layout">Lock layout</option>
        <option value="artwork">Lock artwork</option><option value="all">Lock all</option>
      </SelectField>
    </label>
    {element.kind !== 'light' && <><strong>Transform</strong>
    <div className="scene-grid">
      {(['x', 'y'] as const).map(axis => <NumberField key={axis} label={axis.toUpperCase()} value={pose.position[axis]}
        commit={value => edit({ type: 'MoveElement', position: { ...pose.position, [axis]: value }, ...withLayout })} />)}
      {(['scaleX', 'scaleY'] as const).map(axis => <NumberField key={axis} label={'Scale ' + axis.slice(-1)}
        min={Number.MIN_VALUE} value={pose[axis]} commit={value => edit({ type: 'ResizeElement', [axis]: value, ...withLayout })} />)}
    </div>
    {'tint' in element && <div className="scene-grid">
      <NumberField label="Opacity" min={0} max={1} value={pose.opacity}
        commit={opacity => edit({ type: 'AdjustEffect', opacity, ...withLayout })} />
      <ColorField value={element.tint} commit={tint => edit({ type: 'AdjustEffect', tint })} />
    </div>}</>}
    {variant && pivot && <>
      {canChangePicture(scene, element.id) ? <label>Artwork variant<SelectField value={variant.id}
        onChange={e => edit({ type: 'SelectVariant', variantId: e.target.value })}>
        {scene.variants.filter(v => v.assetId === variant.assetId).map(v =>
          <option key={v.id}>{v.id}</option>)}
      </SelectField></label> : <p>{pictureProtectionReason(scene, element.id)}</p>}
      <div className="scene-grid">
        {(['x', 'y'] as const).map(axis => <NumberField key={axis} label={'Pivot ' + axis.toUpperCase()} value={pivot[axis]}
          disabled={pivotDiffers}
          commit={value => edit({ type: 'SetPivot', variantId: variant.id, pivot: { ...pivot, [axis]: value } })} />)}
      </div>
      <Button disabled={pivotDiffers} onClick={() => edit({ type: 'SetPivot', variantId: variant.id, pivot: null })}>Reset pivot</Button>
    </>}
  </fieldset>;
}
