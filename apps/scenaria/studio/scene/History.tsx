import { Field } from '@slotbench/ui/field';
import { useEffect, useState } from 'react';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { Button, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import type { SceneController } from './controller.ts';
import type { Change, Entry, Review, Revisions } from './revisions.ts';
import { tour } from '../tours/controls.ts';

function describe(scene: BuiltScene, { target, edit }: Change) {
  const name = (id: string) => scene.hierarchy.elements.find(e => e.id === id)?.name ?? id;
  const parent = scene.hierarchy.elements.find(e => 'children' in e && e.children.includes(target));
  const layoutTag = 'layout' in edit && typeof edit.layout === 'string' ? (edit.layout === 'portrait' ? 'Portrait · ' : 'Landscape · ') : '';
  const label = (parent ? parent.name + ' / ' : '') + name(target) + ' · ' + layoutTag;
  switch (edit.type) {
    case 'SetGridOpening': return label + 'Change grid placement';
    case 'SetVisibility': return label + (edit.visible ? 'Show' : 'Hide');
    case 'SetLock': return label + (edit.lock ? 'Lock ' + edit.lock : 'Unlock');
    case 'SetPivot': return label + edit.variantId + (edit.pivot ? ' pivot ' + edit.pivot.x + ', ' + edit.pivot.y : ' reset pivot');
    case 'SelectVariant': return label + 'Use ' + edit.variantId;
    case 'AdjustEffect': return label + [edit.tint, edit.opacity !== undefined && 'opacity ' + edit.opacity].filter(Boolean).join(', ');
    case 'ResizeElement': return label + 'Scale ' + (edit.scaleX ?? 'unchanged') + ' × ' + (edit.scaleY ?? 'unchanged');
    case 'MoveElement': return label + 'Move to ' + edit.position.x + ', ' + edit.position.y;
    case 'SwapSplit': return 'Every layer · Use another split of the picture';
    case 'ReorderElement': return label + 'Front to back · ' + edit.siblings.map(name).join(', ');
    case 'SetSceneLight': return label + (edit.light ? (edit.light.parent ? 'Tie to ' + name(edit.light.parent) : 'Update light') : 'Remove light');
    case 'SetLightShadows': return label + 'Light shadows';
    case 'SetSceneGround': return label + (edit.ground ? 'Set ground' : 'Reset ground');
    case 'SetSceneNight': return label + (edit.night ? `Night ${Math.round(edit.night.amount * 100)}%` : 'Back to day');
    case 'SetPortraitLayout': return label + 'Set Portrait layout';
    case 'RemovePortraitLayout': return label + 'Remove Portrait layout';
  }
}

export function Conflict({ controller }: { controller: SceneController }) {
  const [selected, set] = useState(new Set<number>());
  return <section className="scene-fields">
    <h3>Resolve conflict</h3>
    <p>Compare the saved scene on the left with your pending edits on the right. Choose edits to keep. Undo will start from the saved scene.</p>
    {controller.pending.map((change, i) => <label className="scene-choice" key={i}>
      <input type="checkbox" checked={selected.has(i)} onChange={e => {
        const next = new Set(selected);
        if (e.target.checked) next.add(i);
        else next.delete(i);
        set(next);
      }} />{describe(controller.scene, change)}
    </label>)}
    <Button tone="primary" disabled={!selected.size} onClick={() => controller.resolve(selected)}>Reapply selected</Button>
    <Button onClick={() => controller.resolve(new Set())}>Discard pending edits</Button>
  </section>;
}

function title(point: Entry) {
  switch (point.kind) {
    case 'manual': return 'Manual edits (' + point.changes.length + ')';
    case 'named': return point.name;
    case 'restore': return 'Whole scene restored';
    case 'prompt': return 'Prompt · ' + point.promptId;
  }
}

export function History({ controller, api, review, compare }: {
  controller: SceneController; api: Revisions; review: Review | undefined; compare: (value?: Review) => void;
}) {
  const [entries, list] = useState<Entry[]>([]);
  const name = controller.snapshotName;
  const [target, select] = useState<{ base: string; id: string }>();
  const [loadError, setLoadError] = useState('');
  const [compareError, setCompareError] = useState('');
  const ready = controller.ready;
  const canBrowse = controller.editable && !controller.dirty && !controller.offline;
  const revision = controller.scene.revisionId;
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    function load() {
      api.list().then(values => {
        if (!cancelled) {
          list(values);
          setLoadError('');
        }
      }, () => { if (!cancelled) setLoadError('Could not load history.'); });
    }
    load();
    const timer = setInterval(load, 30_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [api, revision, ready]);
  useEffect(() => {
    if (!target || !ready) return;
    if (target.base !== revision) {
      select(undefined);
      setCompareError('The scene changed. Review again.');
      return;
    }
    let cancelled = false;
    api.compare(target.id).then(value => {
      if (cancelled) return;
      if (value.current.revisionId !== revision) {
        select(undefined);
        setCompareError('The scene changed. Review again.');
        controller.retry();
      } else {
        select(undefined);
        compare(value);
      }
    }, () => {
      if (!cancelled) { select(undefined); setCompareError('Could not compare this revision.'); }
    });
    return () => { cancelled = true; };
  }, [target, api, revision, ready, compare, controller]);
  return <section className="scene-fields">
    <h3>History</h3>
    {loadError && <FieldError id="history-load-error">{loadError}</FieldError>}
    {compareError && <FieldError id="history-error">{compareError}</FieldError>}
    {review ? <>
      {review.changes === null ? <>
        <strong>View only</strong>
        <p>The snapshot on the left cannot be restored because its artwork or structure differs from the current scene.</p>
      </> : <>
        <strong {...tour(`review-${review.target.revisionId}`)}>Whole scene restore</strong>
        <p>The left side shows the snapshot. Restoring changes the following values and keeps your locks and available variants.</p>
        {review.changes.map((change, i) => <div key={i}>{describe(review.current, change)}</div>)}
        {!review.changes.length && <p>No restorable differences.</p>}
      </>}
      <Button {...tour('restore')} tone="primary" disabled={!ready || !review.changes?.length}
        onClick={() => controller.restore(review)}>Restore scene</Button>
      <Button onClick={() => { select(undefined); compare(); }}>Back to history</Button>
    </> : <>
      <label>Snapshot name<Field value={name} maxLength={160} onChange={e => controller.draftName(e.target.value)} /></label>
      <Button disabled={!ready || !name.trim()} onClick={() => controller.name(name)}>Save snapshot</Button>
      <p>Manual edits appear after 30 seconds idle.</p>
      {entries.map(point => <Button key={point.commandId} className="history-entry" wrap disabled={!canBrowse}
        {...point.kind === 'named' && tour(`snapshot-${point.commandId}`)}
        onClick={() => { setCompareError(''); select({ base: revision, id: point.revisionId }); }}>
        {title(point)}<small>{new Date(point.at).toLocaleString()}</small>
      </Button>)}
    </>}
  </section>;
}
