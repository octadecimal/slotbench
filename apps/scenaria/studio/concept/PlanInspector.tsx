import { useId, useState } from 'react';
import { frameOpeningFits, frameRailClearanceMessage } from '../../../../libs/scenaria/contracts/index.ts';
import { Button, Field, FieldError, PanelToggle } from '../../../../libs/scenaria/ui/index.tsx';
import { isSplitPlan } from '../../../../libs/scenaria/splits/saved.ts';
import { tour, type Control } from '../tours/controls.ts';
import { canGroup, group, regionOf, setRegion, siblings, ungroup, type Edit, type Plan } from './plan.ts';

type Props = {
  plan: Plan;
  newBuild: boolean;
  editing: boolean;
  invalid: boolean;
  selected: string;
  select: (id: string) => void;
  edit: (change: Edit) => void;
  stageGrid: (columns: number, rows: number) => void;
  commitGrid: () => void;
  toggleEdit: () => void;
};

function NumberField({ label, name, value, onChange, onCommit }: {
  label: string; name?: Control | undefined; value: number; onChange: (value: number) => void; onCommit?: () => void;
}) {
  return <label>{label}<Field {...name && tour(name)} type="number" step="1" value={Number.isFinite(value) ? value : ''}
    onBlur={onCommit} onKeyDown={event => {
      if (onCommit && event.key === 'Enter') event.currentTarget.blur();
    }}
    onChange={event => onChange(event.target.valueAsNumber)} /></label>;
}

const examples: { [kind: string]: string | undefined } = { background: 'Harbor at dusk', frame: 'Carved oak frame', prop: 'Red enamel kettle' };

export function PlanInspector({ plan, newBuild, editing, invalid, selected, select, edit,
  stageGrid, commitGrid, toggleEdit }: Props) {
  const prefix = useId();
  const [open, setOpen] = useState(true);
  const [checked, check] = useState<string[]>([]);
  const groupable = canGroup(plan, checked);
  const { elements, roots, grid } = plan;
  const active = elements.find(item => item.id === selected);
  const split = isSplitPlan(plan);
  const example = newBuild && !split && active && 'region' in active ? examples[active.kind] : undefined;
  const region = active && regionOf(plan, active);
  const family = siblings(plan, selected);
  const index = family.indexOf(selected);
  function move(delta: number) {
    edit(draft => {
      const list = siblings(draft, selected);
      list.splice(index, 1);
      list.splice(index + delta, 0, selected);
    });
  }
  function tree(ids: string[], ancestors: string[] = []) {
    return <ul className="layer-list">{ids.map(id => {
      const item = elements.find(node => node.id === id);
      if (!item || ancestors.includes(id)) return null;
      return <li key={id}>
        <div className="cr-row">
          {editing && !split && <input type="checkbox" aria-label={'Group ' + item.name}
            checked={checked.includes(id)} disabled={!!checked.length && !ids.includes(checked[0]!)}
            onChange={event => check(event.target.checked ? [...checked, id] : checked.filter(key => key !== id))} />}
          <Button tone="quiet" wrap aria-pressed={editing && selected === id} onClick={() => {
            if (!editing) toggleEdit();
            select(id);
          }}>
            <span className={'layer-mark ' + item.kind} aria-hidden="true" />
            <span>{item.name || 'Untitled'}</span><small>{item.kind}</small>
          </Button>
        </div>
        {item.kind === 'group' && tree(item.children, [...ancestors, id])}
      </li>;
    })}</ul>;
  }

  return <>
    {/* Being edited, or another layer than the reels chosen: a tour can't fit the grid from here. */}
    <div {...(editing || active?.kind !== 'reels') && tour('plan-moved')} className="cr-heading">
      <PanelToggle label="Build plan" controls={prefix} expanded={open} onToggle={() => setOpen(!open)} />
      <span>{split ? '3 layers' : elements.length + ' elements'}</span>
      <Button {...tour('edit-plan')} onClick={() => { setOpen(true); check([]); toggleEdit(); }}>{editing ? 'Done' : 'Edit'}</Button>
    </div>
    {invalid && <FieldError id={prefix + '-invalid'}>{!frameOpeningFits(plan)
      ? 'Keep the entire reel opening inside the frame. Adjust the opening or the frame region.'
      : newBuild && !frameOpeningFits(plan, 1) ? frameRailClearanceMessage
        : 'Check names, required roles and source bounds. Use a valid grid with room for each cell.'}</FieldError>}
    <div id={prefix} hidden={!open}>
      {newBuild && <p className="panel-copy">
        {split ? 'The build splits the picture into these layers and finds their edges itself. '
          + 'Check only that the reel grid sits inside the frame.'
          : 'Your prompt sets the theme. Descriptive names guide the background, frame and props. '
          + 'The regions and reel opening set the layout.'}
      </p>}
      {tree(roots)}
      {!editing ? <p className="panel-copy">{grid.columns} × {grid.rows} reels · Revision {plan.planRevision}</p> :
        <div className="cr-fields">
          {!split && <div className="cr-row">
            <Button disabled={!groupable} onClick={() => {
              edit(draft => select(group(draft, checked)));
              check([]);
            }}>Group selected</Button>
            {active?.kind === 'group' && <Button onClick={() => {
              edit(draft => ungroup(draft, active));
              check([]);
              select(active.children[0]!);
            }}>Ungroup</Button>}
          </div>}
          {checked.length > 1 && !groupable && <p>Choose adjacent elements at the same level to preserve layer order.</p>}
          {active && <>
            <label>{split ? 'Layer name' : 'Element name'}
              <Field value={active.name} aria-describedby={example ? prefix + '-guide' : undefined} onChange={event => {
                const value = event.target.value;
                edit(draft => { draft.elements.find(item => item.id === selected)!.name = value; });
              }} />
            </label>
            {example && <p id={prefix + '-guide'}>
              Keep the default or guide the {active.kind} with a name like “{example}”.
            </p>}
            {!split && <div className="cr-row">
              <Button disabled={index <= 0} onClick={() => move(-1)}>Move up</Button>
              <Button disabled={index < 0 || index === family.length - 1} onClick={() => move(1)}>Move down</Button>
            </div>}
            {region && <>
              <strong>{split ? 'Grid position' : active.kind === 'reels' ? 'Opening' : 'Subject'} · source pixels</strong>
              <div className="cr-numbers">
                {(['x', 'y', 'width', 'height'] as const).map(key => <NumberField key={key}
                  label={key[0]!.toUpperCase() + key.slice(1)} value={region[key]}
                  name={active.kind === 'reels' ? `grid-${key}` : undefined}
                  onChange={value => edit(setRegion(selected, { ...region, [key]: value }))} />)}
              </div>
            </>}
          </>}
          <strong>Reel grid</strong>
          <div className="cr-numbers">
            <NumberField label="Columns" value={grid.columns} onChange={n => stageGrid(n, grid.rows)} onCommit={commitGrid} />
            <NumberField label="Rows" value={grid.rows} onChange={n => stageGrid(grid.columns, n)} onCommit={commitGrid} />
          </div>
        </div>}
    </div>
  </>;
}
